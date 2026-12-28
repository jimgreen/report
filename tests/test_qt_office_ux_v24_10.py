"""v24.10 借鉴 Qt / Word / Excel 高效交互增强回归测试。"""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_modified_frontend_modules_syntax_ok() -> None:
    """验证本次改造的全部前端 ES 模块语法 100% 合法。"""
    targets = [
        "frontend/js/api.js",
        "frontend/js/designer_sheet.js",
        "frontend/js/designer_screen.js",
        "frontend/js/designer_doc.js",
    ]
    for rel in targets:
        res = subprocess.run(
            ["node", "--check", str(ROOT / rel)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        assert res.returncode == 0, f"node --check failed for {rel}: {res.stderr}"


def test_html_and_css_hooks_present() -> None:
    """校验三端历史下拉微按钮、大纲重排与快速分析、底栏缩放条样式均完整注册。"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    for btn_id in (
        "btnRptUndoHist",
        "btnRptRedoHist",
        "btnBiUndoHist",
        "btnBiRedoHist",
        "btnDocUndoHist",
        "btnDocRedoHist",
    ):
        assert f'id="{btn_id}"' in html, f"index.html 缺少历史下拉按钮 {btn_id}"
    for css_cls in (
        ".undo-hist-pop",
        ".undo-hist-item.is-range",
        ".doc-outline-acts",
        ".doc-outline-item.drag-over-bottom",
        ".rpt-qa-trigger",
        ".rpt-qa-pop",
        ".bi-bottom-status",
        ".bi-bz-slider",
    ):
        assert css_cls in css, f"app.css 缺少样式 {css_cls}"


def test_multistep_undo_redo_and_outline_and_quick_summary_live_node() -> None:
    """在 Node.js 中真运行多步撤销/重做直跳、Word 章节边界整块重排、Excel 快速汇总公式与 Qt 底部状态栏逻辑。"""
    script = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

// 极简浏览器环境桩
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = {
  innerWidth: 1440,
  innerHeight: 900,
  location: { origin: "http://127.0.0.1:18085", href: "http://127.0.0.1:18085/" },
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.document = {
  body: { appendChild: () => {}, classList: { contains: () => false } },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, remove() {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
};

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. 表格设计器：多步撤销直跳 + Excel 快速汇总 (_applyQuickSummary)
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.report = {
  id: 1,
  config: {
    sheets: [
      {
        name: "Sheet1",
        rows: 5,
        cols: 4,
        cells: {
          "0,0": { value: "项目" },
          "0,1": { value: "一月" },
          "0,2": { value: "二月" },
          "1,0": { value: "风电" },
          "1,1": { value: 100 },
          "1,2": { value: 120 },
          "2,0": { value: "光伏" },
          "2,1": { value: 80 },
          "2,2": { value: 90 },
        },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 2, c2: 2 };

// 1a. 底行自动求和（应跳过第 0 行文本表头，在第 3 行生成 =SUM(B2:B3) 与 =SUM(C2:C3)）
const okSum = rpt._applyQuickSummary("sum_bottom");
assert.equal(okSum, true);
assert.equal(rpt.sheet.cells["3,0"].value, "合计");
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)");
assert.equal(rpt.sheet.cells["3,2"].value, "=SUM(C2:C3)");

// 1b. 再执行 2 步带标签快照，验证多步直跳 undo(3) 一步回到最初态，再 redo(2) 前进 2 步
rpt.snapshot("修改A1");
rpt.sheet.cells["0,0"].value = "能源类型";
rpt.snapshot("修改B2");
rpt.sheet.cells["1,1"].value = 150;
assert.equal(rpt.undoStack.length, 3);
assert.equal(rpt.undoStack[2].label, "修改B2");

rpt.undo(3);
assert.equal(rpt.sheet.cells["0,0"].value, "项目");
assert.equal(rpt.sheet.cells["3,1"], undefined);
assert.equal(rpt.redoStack.length, 3);

rpt.redo(2);
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)");
assert.equal(rpt.sheet.cells["0,0"].value, "能源类型");
assert.equal(rpt.sheet.cells["1,1"].value, 100);

// 2. 文档设计器：章节整块区间计算 + 多步撤销直跳
const doc = new docMod.DocDesigner({});
doc.renderAll = () => {};
doc.config = {
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章" },
    { id: "p1", type: "paragraph", text: "正文1" },
    { id: "h1_1", type: "heading", level: 2, text: "1.1 小节" },
    { id: "p1_1", type: "paragraph", text: "子正文" },
    { id: "h2", type: "heading", level: 1, text: "第二章" },
    { id: "p2", type: "paragraph", text: "正文2" },
  ],
};
assert.deepEqual(doc._getOutlineSectionBounds(doc.config.blocks, 0), [0, 4]);
assert.deepEqual(doc._getOutlineSectionBounds(doc.config.blocks, 2), [2, 4]);
assert.deepEqual(doc._getOutlineSectionBounds(doc.config.blocks, 4), [4, 6]);

doc._pushUndo("改标题1");
doc.config.blocks[0].text = "第一章·改";
doc._pushUndo("改标题2");
doc.config.blocks[4].text = "第二章·改";
doc.undo(2);
assert.equal(doc.config.blocks[0].text, "第一章");
assert.equal(doc.config.blocks[4].text, "第二章");
doc.redo(1);
assert.equal(doc.config.blocks[0].text, "第一章·改");
assert.equal(doc.config.blocks[4].text, "第二章");

// 3. 大屏设计器：Qt 底栏实时几何文案格式化 + 多步撤销直跳
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.dashboard = {
  id: 1,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [{ name: "主页面", widgets: [{ id: "w1", type: "kpi", x: 20, y: 30, w: 240, h: 120, style: {} }] }],
    widgets: [{ id: "w1", type: "kpi", x: 20, y: 30, w: 240, h: 120, style: {} }],
  },
};
scr.selectedId = "w1";
assert.equal(scr._formatBottomGeomText(), "X:20 Y:30 · 240×120");
scr.multiSelected = new Set(["w1", "w2"]);
assert.equal(scr._formatBottomGeomText(), "已选 2 项");
scr.multiSelected.clear();

scr.snapshot("移动1");
scr.widgets[0].x = 100;
scr.snapshot("移动2");
scr.widgets[0].x = 200;
scr.undo(2);
assert.equal(scr.widgets[0].x, 20);
scr.redo(2);
assert.equal(scr.widgets[0].x, 200);

console.log("QT_OFFICE_UX_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node UX test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "QT_OFFICE_UX_PASS" in res.stdout


def test_formula_ref_parser_and_qt_layout_and_locator_live_node() -> None:
    """真运行验证：Excel 公式引用解析跳过字符串与跨表引用、Qt 一键布局装入容器、Qt Locator 跨页/跨弹窗检索与跳转聚焦。"""
    script = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
globalThis.CSS = { escape: (s) => String(s) };
globalThis.window = {
  innerWidth: 1440,
  innerHeight: 900,
  location: { origin: "http://127.0.0.1:18085", href: "http://127.0.0.1:18085/" },
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.document = {
  body: { appendChild: () => {}, classList: { contains: () => false } },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {}, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, remove() {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
};

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const screenMod = await import(pathToFileURL(process.argv[2]).href);

// 1. Excel 公式引用解析：跳过双引号文本 "B2:B5" 和跨表 Sheet2!D1:D4，仅提取本表 $A$1 与 C2:C5
const rpt = new sheetMod.SheetDesigner({});
const refs = rpt._extractFormulaRefRanges('=IF($A$1>0, SUM(C2:C5) + Sheet2!D1:D4, "B2:B5正常")');
assert.deepEqual(refs.map((r) => r.tok), ["A1", "C2:C5"]);
assert.equal(refs[1].r1, 1);
assert.equal(refs[1].r2, 4);
assert.equal(refs[1].c1, 2);
assert.equal(refs[1].c2, 2);
// Python 单元格公式不误触发 A1 高亮
assert.deepEqual(rpt._extractFormulaRefRanges('=PY(a1 + b2)'), []);

// 2. Qt Designer 一键水平/网格弹性布局 (wrapSelectionInLayout)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.dashboard = {
  id: 2,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [
      {
        name: "主控页",
        widgets: [
          { id: "w_right", type: "kpi", title: "右卡片", x: 300, y: 40, w: 200, h: 100, style: {} },
          { id: "w_left", type: "kpi", title: "左卡片", x: 40, y: 40, w: 200, h: 100, style: {} },
        ],
      },
      {
        name: "详情页",
        widgets: [
          { id: "dlg_p2", type: "ctrl_dialog", title: "参数弹窗", x: 200, y: 120, w: 460, h: 260, style: {} },
          { id: "inp_mw", type: "ctrl_spinbox", title: "出力设定", objectName: "spinMw", parentId: "dlg_p2", x: 16, y: 16, w: 300, h: 40, style: { bindVar: "target_mw" } },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["w_right", "w_left"]);
scr.selectedId = "w_right";
const layBox = scr.wrapSelectionInLayout("row");
assert.ok(layBox && layBox.type === "ctrl_layout_box");
assert.equal(layBox.style.direction, "row");
// 按从左到右自动排序 layoutOrder
const wL = scr.widgets.find((x) => x.id === "w_left");
const wR = scr.widgets.find((x) => x.id === "w_right");
assert.equal(wL.parentId, layBox.id);
assert.equal(wR.parentId, layBox.id);
assert.equal(wL.layoutOrder, 0);
assert.equal(wR.layoutOrder, 1);

// 3. Qt Creator Locator：按绑定内存变量名 target_mw 跨页检索并一键直达第 2 页 + 自动聚焦打开 dlg_p2
const hits = scr._searchAllPageWidgets("target_mw");
assert.equal(hits.length, 1);
assert.equal(hits[0].pageIdx, 1);
assert.equal(hits[0].dialogId, "dlg_p2");
assert.equal(hits[0].widget.id, "inp_mw");

const okLoc = scr.locateWidgetAcrossPages(hits[0].pageIdx, hits[0].widget.id);
assert.equal(okLoc, true);
assert.equal(scr.activePageIdx, 1);
assert.equal(scr.activeDesignDialogId, "dlg_p2");
assert.equal(scr.selectedId, "inp_mw");

console.log("FORMULA_QT_LOCATOR_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Formula/Locator test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "FORMULA_QT_LOCATOR_PASS" in res.stdout


def test_round3_heading_fold_qt_transfer_and_eval_formula_runtime():
    """第 3 轮真运行态测试：Word 标题章节折叠、Qt 跨子页复制/移动组件、Excel 公式求值检查器及快捷键表"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'id="btnDocFoldAll"' in html and 'id="btnDocUnfoldAll"' in html
    assert 'id="btnBiPropModified"' in html
    assert 'data-rrib-cmd="evalFormula"' in html
    assert 'data-bi-mact="copy_to_page"' in html and 'data-bi-mact="move_to_page"' in html
    assert "Ctrl + Shift + O" in app_js and "Ctrl + Shift + 8" in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const docMod = await import(pathToFileURL(process.argv[1]).href);
const screenMod = await import(pathToFileURL(process.argv[2]).href);
const sheetMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Word 标题章节一键折叠 / 展开（纯视图层隐藏，不改动 blocks 数据）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1_a", type: "heading", level: 1, text: "第一章 总览" },
    { id: "p_a1", type: "paragraph", text: "总览正文" },
    { id: "h2_a", type: "heading", level: 2, text: "1.1 指标" },
    { id: "p_a2", type: "paragraph", text: "指标详情" },
    { id: "h1_b", type: "heading", level: 1, text: "第二章 结论" },
    { id: "p_b1", type: "paragraph", text: "结论正文" },
  ],
};
assert.equal(doc.toggleHeadingCollapse("h1_a"), true);
const fold1 = doc._getCollapsedHiddenBlockIds();
assert.equal(fold1.hiddenCounts.get("h1_a"), 3);
assert.equal(fold1.hiddenIds.has("p_a1"), true);
assert.equal(fold1.hiddenIds.has("h2_a"), true);
assert.equal(fold1.hiddenIds.has("p_a2"), true);
assert.equal(fold1.hiddenIds.has("h1_b"), false);
assert.equal(fold1.hiddenIds.has("p_b1"), false);
assert.equal(doc.config.blocks.length, 6);
assert.equal(doc.toggleHeadingCollapse("h1_a"), false);
assert.equal(doc._getCollapsedHiddenBlockIds().hiddenIds.size, 0);

// 2. Qt 跨子页复制 / 移动组件（自动携带容器后代 + 内部信号槽克隆 / 移动保原 ID）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderPagesBar = () => {};
scr.dashboard = {
  id: 3,
  config: {
    canvas: { width: 1280, height: 740 },
    interactions: [
      { id: "ix_in", sourceId: "btn_run", targetId: "lbl_val", event: "click", action: "set_text" },
      { id: "ix_ext", sourceId: "btn_run", targetId: "p2_target", event: "click", action: "set_text" },
    ],
    pages: [
      {
        name: "总控页",
        widgets: [
          { id: "grp_box", type: "ctrl_groupbox", title: "指令组", objectName: "grpCmd", x: 20, y: 20, w: 300, h: 160, style: {} },
          { id: "btn_run", type: "ctrl_button", title: "执行", objectName: "btnRun", parentId: "grp_box", x: 10, y: 10, w: 100, h: 32, style: {} },
          { id: "lbl_val", type: "kpi", title: "状态", objectName: "lblVal", parentId: "grp_box", x: 120, y: 10, w: 120, h: 32, style: {} },
        ],
      },
      {
        name: "执行页",
        widgets: [
          { id: "p2_target", type: "kpi", title: "回执", x: 40, y: 40, w: 200, h: 80, style: {} },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "grp_box";
scr.multiSelected.clear();
const cpRes = scr.transferSelectionToPage(1, "copy");
assert.equal(cpRes.count, 3);
assert.equal(scr.pages[0].widgets.length, 3);
assert.equal(scr.pages[1].widgets.length, 4);
const copiedBox = scr.pages[1].widgets.find((x) => x.objectName === "grpCmd_copy");
const copiedBtn = scr.pages[1].widgets.find((x) => x.objectName === "btnRun_copy");
assert.ok(copiedBox && copiedBtn);
assert.notEqual(copiedBox.id, "grp_box");
assert.equal(copiedBtn.parentId, copiedBox.id);
// 仅容器内部联动被克隆并重映射
assert.equal(scr.dashboard.config.interactions.length, 3);
assert.equal(scr.dashboard.config.interactions[2].sourceId, copiedBtn.id);

// 测试 move：保留原 ID 与跨页联动，源页清空
scr.selectedId = "grp_box";
const mvRes = scr.transferSelectionToPage(1, "move");
assert.equal(mvRes.count, 3);
assert.equal(scr.pages[0].widgets.length, 0);
assert.equal(scr.pages[1].widgets.some((x) => x.id === "grp_box"), true);
assert.equal(scr.pages[1].widgets.some((x) => x.id === "btn_run" && x.parentId === "grp_box"), true);

// 3. Excel 公式求值检查器 (_evaluateFormulaBreakdown)
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.report = {
  config: {
    sheets: [{
      name: "Sheet1",
      rows: 10,
      cols: 6,
      cells: {
        "1,1": { value: 12 }, // B2
        "2,1": { value: 18 }, // B3
        "1,2": { value: 12 }, // C2
        "3,2": { value: 0 },  // C4
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
const bd = rpt._evaluateFormulaBreakdown("=SUM(B2:B3)+C2");
assert.equal(bd.status, "ok");
assert.equal(bd.refs.length, 2);
assert.equal(bd.refs[0].tok, "B2:B3");
assert.equal(bd.refs[0].isRange, true);
assert.equal(bd.refs[0].sum, 30);
assert.equal(bd.refs[1].tok, "C2");
assert.equal(bd.refs[1].numericVal, 12);
assert.equal(Number(bd.finalValue), 42);
assert.ok(bd.expandedExpr.includes("{12,18}") && bd.expandedExpr.includes("+12"));

const errBd = rpt._evaluateFormulaBreakdown("=B2/C4");
assert.equal(errBd.status, "error");
assert.equal(errBd.finalValue, "#DIV/0!");

console.log("ROUND3_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-3 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND3_ALL_PASS" in res.stdout


def test_round4_watch_window_text_to_table_bookmarks_and_qt_measure_runtime():
    """第 4 轮真运行态测试：Excel 跨 Sheet 监视窗口、Word 文本转表格与书签管理、Qt 同类型全选/隐藏恢复/Alt 像素测距"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'id="btnRptWatchWindow"' in html and 'id="rptWatchDrawer"' in html
    assert 'id="btnDocBookmarks"' in html and 'data-rib-cmd="textToTable"' in html
    assert 'data-rib-cmd="manageBookmarks"' in html
    assert "Alt + 悬停" in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 跨 Sheet 公式监视窗口（Watch Window）
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.report = {
  config: {
    sheets: [
      { name: "数据源", rows: 10, cols: 5, cells: { "0,0": { value: 100 }, "1,0": { value: 250 } } },
      { name: "汇总表", rows: 10, cols: 5, cells: { "0,0": { value: "=数据源!A1+数据源!A2" } } },
    ],
  },
};
rpt.activeSheetIdx = 0;
assert.equal(rpt.addWatchCell(1, 0, 0), true);
assert.equal(rpt.addWatchCell(1, 0, 0), false); // 去重
let entries = rpt._computeWatchEntries();
assert.equal(entries.length, 1);
assert.equal(entries[0].sheetName, "汇总表");
assert.equal(entries[0].addr, "A1");
assert.equal(Number(entries[0].displayValue), 350);
// 在 Sheet0 修改参数后，监视窗口跨 Sheet 实时刷新最新值
rpt.report.config.sheets[0].cells["0,0"].value = 400;
entries = rpt._computeWatchEntries();
assert.equal(Number(entries[0].displayValue), 650);

// 2. Word 文本转表格 + 书签导航采集
const doc = new docMod.DocDesigner({});
const tbl1 = doc._parseLinesToStaticTableBlock([
  "指标名称 | 当前值 | 单位",
  "有功出力 | 220.5 | MW",
  "负载率 | 78.2 | %",
], "auto", true);
assert.ok(tbl1 && tbl1.type === "table");
assert.equal(tbl1.staticGrid.rows, 3);
assert.equal(tbl1.staticGrid.cols, 3);
assert.equal(tbl1.staticGrid.cells["0,0"].style.bold, true);
assert.equal(tbl1.staticGrid.cells["1,1"].display, "220.5");

const tbl2 = doc._parseLinesToStaticTableBlock([
  "电压等级：220kV",
  "责任值长：张工",
], "colon", false);
assert.equal(tbl2.staticGrid.rows, 2);
assert.equal(tbl2.staticGrid.cols, 2);
assert.equal(tbl2.staticGrid.cells["0,1"].display, "220kV");

doc.config = {
  page: {},
  blocks: [
    { id: "b1", type: "heading", level: 1, text: "运行概览", bookmark: "bm_overview" },
    { id: "b2", type: "paragraph", text: "普通正文" },
    { id: "b3", type: "paragraph", text: "关键结论段落", bookmark: "bm_conclusion" },
  ],
};
const bms = doc._collectBookmarks();
assert.equal(bms.length, 2);
assert.equal(bms[0].name, "bm_overview");
assert.equal(bms[1].blockId, "b3");

// 3. Qt 同类型组件全选 + 隐藏恢复 + Alt 悬停像素测距纯算法
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderLayers = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 4,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [{
      name: "监控页",
      widgets: [
        { id: "k1", type: "kpi", title: "KPI1", x: 100, y: 100, w: 200, h: 80, visible: true, style: {} },
        { id: "k2", type: "kpi", title: "KPI2", x: 340, y: 100, w: 200, h: 80, visible: true, style: {} },
        { id: "k3", type: "kpi", title: "KPI3隐藏", x: 580, y: 100, w: 200, h: 80, visible: false, style: {} },
        { id: "b1", type: "ctrl_button", title: "按钮", x: 100, y: 240, w: 120, h: 36, visible: true, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
assert.equal(scr.selectSameTypeWidgets(scr.widgets[0]), 2);
assert.equal(scr.multiSelected.has("k1") && scr.multiSelected.has("k2"), true);
assert.equal(scr.multiSelected.has("k3"), false);

assert.equal(scr.restoreAllHiddenWidgets(), 1);
assert.equal(scr.widgets.find((x) => x.id === "k3").visible, true);

// Alt 测距：k1(100..300) 与 k2(340..540) 水平净距 40px
const gPair = scr._computeDistanceGuides(
  { x: 100, y: 100, w: 200, h: 80 },
  { x: 340, y: 100, w: 200, h: 80 }
);
assert.ok(gPair.some((g) => g.axis === "h" && g.dist === 40));
// 与画布 1280x740 的四边距：左100 / 右980 / 上100 / 下560
const gCanvas = scr._computeDistanceGuides(
  { x: 100, y: 100, w: 200, h: 80 },
  { x: 0, y: 0, w: 1280, h: 740, isCanvas: true }
);
assert.equal(gCanvas.length, 4);
assert.ok(gCanvas.some((g) => g.axis === "h" && g.dist === 100));
assert.ok(gCanvas.some((g) => g.axis === "h" && g.dist === 980));
assert.ok(gCanvas.some((g) => g.axis === "v" && g.dist === 560));

console.log("ROUND4_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-4 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND4_ALL_PASS" in res.stdout


def test_round5_goal_seek_reveal_formatting_and_qt_audit_gap_runtime():
    """第 5 轮真运行态测试：Excel 单变量求解(Goal Seek)、Word 样式检查器(Shift+F1)、Qt 信号-槽健康体检与精确像素间距排布"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="goalSeek"' in html
    assert 'data-rib-cmd="revealFormat"' in html
    assert 'id="biLayerTypeFilter"' in html and 'data-bi-mact="fixed_gap"' in html
    assert "Shift + F1" in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 模拟分析 · 单变量求解 (Goal Seek)：线性 + 非线性公式反推并自动还原原值不污染画布
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.report = {
  config: {
    sheets: [{
      name: "财务测算",
      rows: 10,
      cols: 6,
      cells: {
        "0,0": { value: 10 },              // A1: 单价 (可变单元格)
        "0,1": { value: 25 },              // B1: 数量
        "0,2": { value: "=A1*B1+50" },     // C1: 总价 = 10*25+50 = 300
        "1,0": { value: 2 },               // A2: 非线性自变量
        "1,1": { value: "=A2*A2+3*A2" },   // B2: x^2 + 3x，目标 18 -> 正根 x = 3
        "2,0": { value: 99 },              // A3: 无关单元格
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 1a. 线性求解：令 C1 = 550，应反推出 A1 = 20
const gs1 = rpt._solveGoalSeek("C1", 550, "A1");
assert.equal(gs1.ok, true);
assert.equal(gs1.converged, true);
assert.ok(Math.abs(gs1.solvedChangeVal - 20) < 1e-4);
assert.equal(rpt.sheet.cells["0,0"].value, 10); // 试算后原值必须完整保留

// 1b. 非线性求解：令 B2 = 18，应反推出 A2 = 3
const gs2 = rpt._solveGoalSeek("B2", 18, "A2");
assert.equal(gs2.ok, true);
assert.equal(gs2.converged, true);
assert.ok(Math.abs(gs2.solvedChangeVal - 3) < 1e-4);

// 1c. 无关变量保护：C1 不依赖 A3，应返回清晰失败原因
const gs3 = rpt._solveGoalSeek("C1", 550, "A3");
assert.equal(gs3.ok, false);

// 2. Word 样式检查器 (Reveal Formatting / Shift+F1)
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.syncToolbarUI = () => {};
doc.renderProps = () => {};
doc.config = {
  page: { fontFamily: "Microsoft YaHei", fontSize: 12, lineHeight: 1.65 },
  blocks: [
    { id: "p1", type: "paragraph", text: "测试段落", fontSize: 16, color: "#DC2626", align: "center", firstLineIndent: 2 },
  ],
};
const fmtInfo = doc._inspectBlockFormatting(doc.config.blocks[0]);
assert.equal(fmtInfo.label, "正文段落");
assert.equal(fmtInfo.modifiedCount, 4);
assert.equal(fmtInfo.rows.find((r) => r.key === "fontSize").modified, true);
assert.equal(fmtInfo.rows.find((r) => r.key === "color").modified, true);
// 清除局部覆写后，差异数归零
doc._clearBlockFormatOverrides(doc.config.blocks[0]);
assert.equal(doc._inspectBlockFormatting(doc.config.blocks[0]).modifiedCount, 0);

// 3. Qt 信号-槽健康体检 + 多选精确像素间距排布
const scr = new screenMod.ScreenDesigner({});
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 5,
  config: {
    canvas: { width: 1280, height: 740 },
    vars: { target_mw: 200 },
    interactions: [
      { id: "ix_ok", sourceId: "btn1", signal: "click", slot: "set_var", targetId: "__var__", params: { varKey: "target_mw", value: 300 } },
      { id: "ix_bad_src", sourceId: "ghost_btn", signal: "click", slot: "set_text", targetId: "kpi1", params: {} },
      { id: "ix_bad_pg", sourceId: "btn1", signal: "click", slot: "switch_page", targetId: "__page__", params: { pageIndex: 9 } },
      { id: "ix_undef_var", sourceId: "btn1", signal: "click", slot: "set_var", targetId: "__var__", params: { varKey: "missing_var", value: 1 } },
    ],
    pages: [{
      name: "主控页",
      widgets: [
        { id: "btn1", type: "ctrl_button", title: "按钮1", x: 50, y: 40, w: 100, h: 36, style: {} },
        { id: "kpi1", type: "kpi", title: "指标1", x: 300, y: 40, w: 120, h: 36, style: { bindVar: "undeclared_kpi_var" } },
        { id: "kpi2", type: "kpi", title: "指标2", x: 600, y: 40, w: 80, h: 36, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const audit = scr.auditScreenInteractions();
assert.equal(audit.totalRules, 4);
assert.equal(audit.brokenRuleIds.length, 2); // ix_bad_src + ix_bad_pg
assert.ok(audit.issues.some((x) => x.kind === "broken_source"));
assert.ok(audit.issues.some((x) => x.kind === "invalid_page"));
assert.ok(audit.issues.some((x) => x.kind === "undeclared_var"));
assert.ok(audit.issues.some((x) => x.kind === "undeclared_bindvar"));

// 固定像素间距水平排布（12px）：btn1(x=50,w=100) -> kpi1(x=162,w=120) -> kpi2(x=294,w=80)
scr.multiSelected = new Set(["kpi2", "btn1", "kpi1"]);
const movedCnt = scr.distributeSelectionWithGap("h", 12);
assert.equal(movedCnt, 3);
assert.equal(scr.widgets.find((x) => x.id === "btn1").x, 50);
assert.equal(scr.widgets.find((x) => x.id === "kpi1").x, 162);
assert.equal(scr.widgets.find((x) => x.id === "kpi2").x, 294);

console.log("ROUND5_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-5 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND5_ALL_PASS" in res.stdout


def test_round6_wb_stats_custom_views_quick_parts_doc_inspect_and_qt_guides_runtime():
    """第 6 轮真运行态测试：Excel 工作簿统计/自定义视图、Word 快速部件/文档规范体检、Qt 对齐网格与构图参考线"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="workbookStats"' in html and 'data-rrib-cmd="customViews"' in html
    assert 'data-rib-cmd="quickParts"' in html and 'data-rib-cmd="docInspect"' in html
    assert 'id="btnBiGuidesMgr"' in html and 'data-bi-mact="snap_grid"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const lsMap = new Map();
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 工作簿统计信息 + 自定义视图
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    namedRanges: { total_sales: "Sheet1!B2:B5" },
    sheets: [
      {
        name: "主表",
        rows: 10,
        cols: 6,
        merges: [{ r1: 0, c1: 0, r2: 0, c2: 2 }],
        hiddenRows: [4, 5],
        hiddenCols: [3],
        freeze: { row: 1, col: 0 },
        cells: {
          "0,0": { value: "月度统计" },
          "1,1": { value: "#{sales.amount}", comment: "核心字段" },
          "2,1": { value: "=SUM(B2:B2)" },
        },
      },
      {
        name: "附表",
        rows: 5,
        cols: 5,
        cells: { "0,0": { value: 123 } },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;
const wbs = rpt._computeWorkbookStats();
assert.equal(wbs.sheetCount, 2);
assert.equal(wbs.current.usedRange, "A1:B3");
assert.equal(wbs.current.nonEmpty, 3);
assert.equal(wbs.current.formulas, 1);
assert.equal(wbs.current.bindings, 1);
assert.equal(wbs.current.comments, 1);
assert.equal(wbs.workbook.nonEmpty, 4);
assert.equal(wbs.workbook.namedRanges, 1);

// 保存精简视图 -> 改动隐藏与冻结 -> 一键应用还原
assert.ok(rpt.saveCustomView("汇报精简视图"));
rpt.sheet.hiddenRows = [];
rpt.sheet.freeze = null;
rpt.zoom = 1.25;
assert.equal(rpt.applyCustomView("汇报精简视图"), true);
assert.deepEqual(rpt.sheet.hiddenRows, [4, 5]);
assert.deepEqual(rpt.sheet.hiddenCols, [3]);
assert.equal(rpt.sheet.freeze.row, 1);

// 2. Word 快速部件库 + 文档规范性一键体检
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
const savedQp = doc._saveBlockAsQuickPart("标准声明", { id: "p_orig", type: "paragraph", text: "本报告数据仅供参考。" });
assert.equal(savedQp.name, "标准声明");
assert.equal(doc._loadQuickParts().length, 1);
assert.equal(doc._loadQuickParts()[0].block.id, undefined);

doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "报告正文", bookmark: "bm_dup" },
    { id: "e1", type: "paragraph", text: "" },
    { id: "e2", type: "paragraph", text: "" },
    { id: "e3", type: "paragraph", text: "" },
    { id: "p_bad", type: "paragraph", text: "当日总出力 #{unit.mw 未闭合", bookmark: "bm_dup" },
    { id: "img_bad", type: "chart", chartType: "image", style: { url: "" } },
  ],
};
const qi = doc._inspectDocumentQuality();
assert.equal(qi.extraEmptyCount, 2);
assert.ok(qi.issues.some((x) => x.kind === "consecutive_empty"));
assert.ok(qi.issues.some((x) => x.kind === "unclosed_expr"));
assert.ok(qi.issues.some((x) => x.kind === "missing_image"));
assert.ok(qi.issues.some((x) => x.kind === "dup_bookmark"));
assert.equal(doc._cleanConsecutiveEmptyParagraphs(), 2);
assert.equal(doc.config.blocks.length, 4);

// 3. Qt 批量对齐到网格 + 构图参考线预设
const scr = new screenMod.ScreenDesigner({});
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.gridStep = 8;
scr.dashboard = {
  id: 6,
  config: {
    canvas: { width: 1200, height: 600 },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "w1", type: "kpi", title: "卡1", x: 13, y: 27, w: 199, h: 77, style: {} },
        { id: "w2", type: "kpi", title: "卡2", x: 251, y: 29, w: 101, h: 61, locked: true, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["w1", "w2"]);
assert.equal(scr.snapSelectionToGrid(8), 1); // 跳过锁定组件 w2
const w1 = scr.widgets.find((x) => x.id === "w1");
assert.equal(w1.x, 16);
assert.equal(w1.y, 24);
assert.equal(w1.w, 200);
assert.equal(w1.h, 80);

const gCenter = scr.applyGuidePreset("center");
assert.deepEqual(gCenter.v, [600]);
assert.deepEqual(gCenter.h, [300]);
const gThirds = scr.applyGuidePreset("thirds");
assert.deepEqual(gThirds.v, [400, 600, 800]);
assert.deepEqual(gThirds.h, [200, 300, 400]);
const gClear = scr.applyGuidePreset("clear");
assert.deepEqual(gClear.v, []);
assert.deepEqual(gClear.h, []);

console.log("ROUND6_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-6 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND6_ALL_PASS" in res.stdout


def test_round7_screen_pages_lifecycle_sheet_dup_and_doc_f9_fields_runtime():
    """第 7 轮真运行态测试：Qt 大屏子页复制/调序/删页(含switch_page索引同步)与画布居中、Excel 高亮重复/唯一值、Word F9 更新全文域"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-bi-mact="center_canvas_h"' in html and 'data-bi-mact="center_canvas_v"' in html
    assert 'id="docSecPages"' in html and 'data-rib-cmd="updateFields"' in html
    assert '"F9"' in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const screenMod = await import(pathToFileURL(process.argv[1]).href);
const sheetMod = await import(pathToFileURL(process.argv[2]).href);
const docMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 大屏子页完整管理：复制整页含页内联动 + 左右调序/删页自动同步 switch_page 索引 + 画布居中
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderPagesBar = () => {};
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 7,
  config: {
    canvas: { width: 1200, height: 600 },
    interactions: [
      { id: "ix_p0_in", sourceId: "b0", signal: "click", slot: "set_text", targetId: "k0", params: {} },
      { id: "ix_go_p1", sourceId: "b0", signal: "click", slot: "switch_page", targetId: "__page__", params: { pageIndex: 1 } },
    ],
    pages: [
      {
        name: "总控页",
        widgets: [
          { id: "b0", type: "ctrl_button", title: "按钮", objectName: "btnGo", x: 10, y: 20, w: 100, h: 40, style: {} },
          { id: "k0", type: "kpi", title: "指标", objectName: "kpiMain", x: 130, y: 20, w: 100, h: 40, style: {} },
        ],
      },
      { name: "详情页", widgets: [] },
    ],
  },
};
scr._normalizePagesAndWidgets();
// 复制第 0 页 -> 插到 idx=1，原「详情页」顺移到 idx=2，ix_go_p1 的 pageIndex 同步更新为 2！
const dupIdx = scr.duplicatePage(0);
assert.equal(dupIdx, 1);
assert.equal(scr.pages.length, 3);
assert.equal(scr.pages[2].name, "详情页");
assert.equal(scr.dashboard.config.interactions.find((x) => x.id === "ix_go_p1").params.pageIndex, 2);
// 源页内部联动已深拷贝且重映射到新组件 ID
assert.equal(scr.dashboard.config.interactions.length, 3);
assert.notEqual(scr.dashboard.config.interactions[2].sourceId, "b0");

// 左移 idx=2（详情页）至 idx=1，ix_go_p1 索引应同步变为 1
assert.equal(scr.movePage(2, -1), true);
assert.equal(scr.pages[1].name, "详情页");
assert.equal(scr.dashboard.config.interactions.find((x) => x.id === "ix_go_p1").params.pageIndex, 1);

// 删除 idx=0，ix_go_p1 指向的 idx=1 应顺移变为 0
assert.equal(scr.deletePage(0), true);
assert.equal(scr.pages.length, 2);
assert.equal(scr.dashboard.config.interactions.find((x) => x.id === "ix_go_p1").params.pageIndex, 0);

// 测试画布居中：切换到原副本页（idx=1，含 2 个组件包围盒宽 220、高 40）
scr.activePageIdx = 1;
scr.multiSelected = new Set(scr.widgets.map((w) => w.id));
assert.equal(scr.centerSelectionOnCanvas("h"), 2);
const xs = scr.widgets.map((w) => w.x).sort((a, b) => a - b);
// 画布宽 1200，包围盒宽 220 -> 左缘应为 (1200-220)/2 = 490
assert.equal(xs[0], 490);
assert.equal(xs[1], 610);

// 2. Excel 选区高亮重复值 / 唯一值（不删行只标色）
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "Sheet1",
      rows: 8,
      cols: 4,
      cells: {
        "0,0": { value: "华东" },
        "1,0": { value: "西南" },
        "2,0": { value: "华东" },
        "3,0": { value: "华北" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const dupRes = rpt._highlightDuplicateValues("dup");
assert.equal(dupRes.hitCount, 2);
assert.equal(dupRes.groups, 1);
assert.equal(rpt.sheet.cells["0,0"].style.bg, "#FFE4E6");
assert.equal(rpt.sheet.cells["2,0"].style.bg, "#FFE4E6");
assert.equal(rpt.sheet.cells["1,0"].style?.bg, undefined);

const uniqRes = rpt._highlightDuplicateValues("unique");
assert.equal(uniqRes.hitCount, 2);
assert.equal(rpt.sheet.cells["1,0"].style.bg, "#E0F2FE");
assert.equal(rpt.sheet.cells["3,0"].style.bg, "#E0F2FE");

// 3. Word F9 一键更新全文域（自动标题编号 + TOC 目录同步）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc._updateStatusBar = () => {};
doc.config = {
  page: { autoHeadingNumber: true },
  blocks: [
    { id: "toc1", type: "toc_preview", maxLevel: 2, items: [] },
    { id: "h1", type: "heading", level: 1, text: "运行概览" },
    { id: "h2", type: "heading", level: 2, text: "指标明细" },
  ],
};
const uf = doc.updateAllDocumentFields();
assert.equal(uf.tocUpdated, 1);
assert.equal(uf.headingsUpdated, 2);
assert.equal(doc.config.blocks[1].text, "1 运行概览");
assert.equal(doc.config.blocks[2].text, "1.1 指标明细");
assert.equal(doc.config.blocks[0].items.length, 2);
assert.equal(doc.config.blocks[0].items[1].text, "1.1 指标明细");

console.log("ROUND7_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-7 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND7_ALL_PASS" in res.stdout


def test_round8_sheet_comments_consolidate_doc_markdown_and_qt_tab_presets_runtime():
    """第 8 轮真运行态测试：Excel 批注总览与多表合并计算、Word Markdown 双向互转、Qt Tab 顺次切焦/样式预设/一键全部解锁"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="allComments"' in html and 'data-rrib-cmd="consolidate"' in html
    assert 'data-rib-cmd="markdownIo"' in html
    assert "Tab / Shift + Tab" in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const lsMap = new Map();
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 全工作簿批注总览 + 多表数值合并计算 (Consolidate)
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderAll = () => {};
rpt.report = {
  config: {
    sheets: [
      {
        name: "一季度",
        rows: 5,
        cols: 4,
        cells: {
          "0,0": { value: "项目" },
          "0,1": { value: "产值" },
          "1,0": { value: "光伏" },
          "1,1": { value: 120, comment: "Q1 实测" },
        },
      },
      {
        name: "二季度",
        rows: 5,
        cols: 4,
        cells: {
          "0,0": { value: "项目" },
          "0,1": { value: "产值" },
          "1,0": { value: "光伏" },
          "1,1": { value: 180, comment: "Q2 实测" },
        },
      },
    ],
  },
};
const cmts = rpt._collectAllComments();
assert.equal(cmts.length, 2);
assert.equal(cmts[0].sheetName, "一季度");
assert.equal(cmts[1].addr, "B2");

const sumRes = rpt._consolidateSheets([0, 1], "sum");
assert.equal(sumRes.aggregatedCount, 1);
assert.equal(rpt.report.config.sheets.length, 3);
assert.equal(rpt.report.config.sheets[2].cells["1,0"].value, "光伏");
assert.equal(rpt.report.config.sheets[2].cells["1,1"].value, 300);

const avgRes = rpt._consolidateSheets([0, 1], "avg");
assert.equal(rpt.report.config.sheets[avgRes.sheetIdx].cells["1,1"].value, 150);

// 2. Word Markdown 双向互转（标题 / 摘要 / 表格 / 代码块 / 列表）
const doc = new docMod.DocDesigner({});
const mdSrc = [
  "# 运行日报",
  "",
  "> 核心摘要：系统平稳运行。",
  "",
  "| 指标 | 数值 |",
  "| --- | --- |",
  "| 负荷 | 220MW |",
  "",
  "- 检查项一",
  "1. 步骤一",
  "",
  "```python",
  "print(42)",
  "```",
  "---",
].join("\n");

const parsedBlks = doc._markdownToDocBlocks(mdSrc);
assert.equal(parsedBlks[0].type, "heading");
assert.equal(parsedBlks[0].level, 1);
assert.equal(parsedBlks[1].type, "callout");
assert.equal(parsedBlks[2].type, "table");
assert.equal(parsedBlks[2].staticGrid.rows, 2);
assert.equal(parsedBlks[2].staticGrid.cells["1,1"].display, "220MW");
assert.equal(parsedBlks[3].listType, "ul");
assert.equal(parsedBlks[4].listType, "ol");
assert.equal(parsedBlks[5].type, "code");
assert.equal(parsedBlks[5].lang, "python");
assert.equal(parsedBlks[6].type, "divider");

const mdBack = doc._docBlocksToMarkdown(parsedBlks);
assert.ok(mdBack.includes("# 运行日报"));
assert.ok(mdBack.includes("| 负荷 | 220MW |"));
assert.ok(mdBack.includes("```python"));

// 3. Qt Tab/Shift+Tab 顺次切焦 + 外观样式预设库 + 一键全部解锁
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderLayers = () => {};
scr.renderInspector = () => {};
scr._rerenderSingleWidget = () => {};
scr._syncSelectionVisuals = () => {};
scr.dashboard = {
  id: 8,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [{
      name: "主控页",
      widgets: [
        { id: "w_b", type: "kpi", title: "右下", x: 300, y: 200, w: 100, h: 60, locked: true, style: {} },
        { id: "w_a", type: "kpi", title: "左上", x: 40, y: 40, w: 100, h: 60, locked: false, style: { frame: "tech", borderRadius: 10, fontSize: 16 } },
        { id: "w_c", type: "kpi", title: "右上", x: 300, y: 40, w: 100, h: 60, locked: true, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "w_a";
// 阅读序：w_a(40,40) -> w_c(300,40) -> w_b(300,200)
assert.equal(scr.cycleWidgetSelection(1).id, "w_c");
assert.equal(scr.cycleWidgetSelection(1).id, "w_b");
assert.equal(scr.cycleWidgetSelection(-1).id, "w_c");

// 保存外观样式预设并套用到 w_b
const sp = scr._saveWidgetStylePreset("科技发光卡", scr.widgets.find((w) => w.id === "w_a"));
assert.equal(sp.style.frame, "tech");
assert.equal(scr._loadStylePresets().length, 1);
scr.selectedId = "w_b";
scr.multiSelected.clear();
assert.equal(scr._applyStylePresetToSelection(sp), 1);
assert.equal(scr.widgets.find((w) => w.id === "w_b").style.frame, "tech");
assert.equal(scr.widgets.find((w) => w.id === "w_b").style.borderRadius, 10);

// 一键解锁全部锁定组件
assert.equal(scr.unlockAllWidgets(), 2);
assert.equal(scr.widgets.some((w) => w.locked), false);

console.log("ROUND8_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-8 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND8_ALL_PASS" in res.stdout


def test_round9_sheet_fill_transform_doc_cjk_and_qt_autoname_flip_runtime():
    """第 9 轮真运行态测试：Excel 空白补齐与数值批量变换、Word 中英数字规范空格、Qt 批量规范 objectName 与选区镜像翻转"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="fillBlanks"' in html and 'data-rrib-cmd="transformNums"' in html
    assert 'id="docOutlineFilter"' in html and 'data-rib-cmd="cjkSpace"' in html and 'data-rib-cmd="toggleParaFocus"' in html
    assert 'id="btnBiAutoObjName"' in html and 'data-bi-mact="flip_h"' in html and 'data-bi-mact="flip_v"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 空白格向下补齐 + 数值批量单位换算 (跳过公式与文本)
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "Sheet1",
      rows: 6,
      cols: 4,
      cells: {
        "0,0": { value: "华东电网" },
        "1,0": { value: "" },
        "2,0": { value: "" },
        "3,0": { value: "西南电网" },
        "4,0": { value: "" },
        "0,1": { value: 250000 },
        "1,1": { value: 185000 },
        "2,1": { value: "=SUM(B1:B2)" },
        "3,1": { value: "备注文本" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
assert.equal(rpt._fillBlankCells("above"), 3);
assert.equal(rpt.sheet.cells["1,0"].value, "华东电网");
assert.equal(rpt.sheet.cells["2,0"].value, "华东电网");
assert.equal(rpt.sheet.cells["4,0"].value, "西南电网");

rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
assert.equal(rpt._transformSelectedNumbers("div10000"), 2);
assert.equal(rpt.sheet.cells["0,1"].value, 25);
assert.equal(rpt.sheet.cells["1,1"].value, 18.5);
assert.equal(rpt.sheet.cells["2,1"].value, "=SUM(B1:B2)"); // 公式原样保护
assert.equal(rpt.sheet.cells["3,1"].value, "备注文本");     // 文本原样保护

// 2. Word 中英数字自动规范空格（严格保护 #{...} 动态表达式与 URL）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
assert.equal(
  doc._applyCjkAutoSpacing("220kV变电站CPU负载78%详见https://example.com/a1数值#{unit.mw}完毕"),
  "220kV 变电站 CPU 负载 78%详见https://example.com/a1数值#{unit.mw}完毕"
);
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "本次巡检共发现3台风机A1告警" },
    { id: "p2", type: "paragraph", text: "已经规范的 100 MW 文案" },
  ],
};
assert.equal(doc._autoSpaceDocumentCjk(), 1);
assert.equal(doc.config.blocks[0].text, "本次巡检共发现 3 台风机 A1 告警");

// 3. Qt 批量规范化 objectName + 选区水平镜像翻转 + 查找直连关联组件
const scr = new screenMod.ScreenDesigner({});
scr.renderLayers = () => {};
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 9,
  config: {
    canvas: { width: 1280, height: 740 },
    interactions: [
      { id: "ix1", sourceId: "w_btn", signal: "click", slot: "set_text", targetId: "w_kpi", params: {} },
    ],
    pages: [{
      name: "主控页",
      widgets: [
        { id: "w_btn", type: "ctrl_button", title: "提交", x: 100, y: 50, w: 80, h: 36, style: {} },
        { id: "w_btn2", type: "ctrl_button", title: "已命名", objectName: "btn_1", x: 200, y: 50, w: 80, h: 36, style: {} },
        { id: "w_kpi", type: "kpi", title: "负荷", x: 320, y: 50, w: 120, h: 36, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
assert.equal(scr.autoAssignObjectNames(), 2); // 不覆盖已有 btn_1，自动避重分配 btn_2 与 kpi_1
assert.equal(scr.widgets.find((w) => w.id === "w_btn").objectName, "btn_2");
assert.equal(scr.widgets.find((w) => w.id === "w_btn2").objectName, "btn_1");
assert.equal(scr.widgets.find((w) => w.id === "w_kpi").objectName, "kpi_1");

// 水平镜像：w_btn(x=100,w=80) 与 w_kpi(x=320,w=120) 包围盒 [100..440] -> 互换后 w_kpi.x=100, w_btn.x=360
scr.multiSelected = new Set(["w_btn", "w_kpi"]);
assert.equal(scr.flipSelectionLayout("h"), 2);
assert.equal(scr.widgets.find((w) => w.id === "w_kpi").x, 100);
assert.equal(scr.widgets.find((w) => w.id === "w_btn").x, 360);

const peers = scr._findConnectedPeerWidgets("w_btn");
assert.equal(peers.length, 1);
assert.equal(peers[0].dir, "out");
assert.equal(peers[0].widget.id, "w_kpi");

console.log("ROUND9_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-9 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND9_ALL_PASS" in res.stdout


def test_round10_qt_array_doc_findall_and_sheet_clean_transpose_runtime():
    """第 10 轮真运行态测试：Qt 矩阵阵列克隆(含后代与联动)、Word 查找全部命中结果清单、Excel 文本批量清洗与原地转置"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="btnDocFindAll"' in html and 'id="docFindAllList"' in html
    assert 'data-rrib-cmd="cleanText"' in html and 'data-rrib-cmd="transposeSel"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const screenMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const sheetMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 选中组件矩阵阵列克隆 (2行 × 3列，含容器后代与内部信号-槽联动)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.dashboard = {
  id: 10,
  config: {
    canvas: { width: 1280, height: 740 },
    interactions: [
      { id: "ix_base", sourceId: "btn_in", signal: "click", slot: "set_text", targetId: "lbl_in", params: {} },
    ],
    pages: [{
      name: "阵列页",
      widgets: [
        { id: "card_0", type: "ctrl_groupbox", title: "机组卡", objectName: "grpUnit_1", x: 20, y: 20, w: 200, h: 100, style: {} },
        { id: "btn_in", type: "ctrl_button", title: "启停", objectName: "btnOp_1", parentId: "card_0", x: 10, y: 10, w: 60, h: 28, style: {} },
        { id: "lbl_in", type: "kpi", title: "出力", objectName: "kpiOut_1", parentId: "card_0", x: 80, y: 10, w: 90, h: 28, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const arrRes = scr.duplicateWidgetArray(scr.widgets[0], { rows: 2, cols: 3, gapX: 12, gapY: 16 });
assert.equal(arrRes.totalCells, 6);
assert.equal(arrRes.createdRootIds.length, 5);
assert.equal(scr.widgets.length, 18); // 6 组 × 3 节点
assert.equal(scr.dashboard.config.interactions.length, 6); // 原 1 条 + 5 份内部联动副本
// 验证第 (r=1, c=2) 的坐标：x = 20 + 2*(200+12) = 444, y = 20 + 1*(100+16) = 136
const lastRoot = scr.widgets.find((x) => x.id === arrRes.createdRootIds[4]);
assert.equal(lastRoot.x, 444);
assert.equal(lastRoot.y, 136);
assert.equal(scr.multiSelected.size, 6);

// 2. Word 查找全部命中结果导航清单（覆盖标题/正文/表格单元格）
const doc = new docMod.DocDesigner({});
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "220kV 变电站运行分析" },
    { id: "p1", type: "paragraph", text: "本次巡检共排查 220kV 线路 3 条，一切正常。" },
    {
      id: "t1",
      type: "table",
      staticGrid: { rows: 1, cols: 2, cells: { "0,0": { display: "电压等级" }, "0,1": { display: "220kV" } }, merges: [] },
    },
  ],
};
const hits = doc._collectDocFindMatches("220kV");
assert.equal(hits.length, 3);
assert.equal(hits[0].tag, "H1");
assert.equal(hits[1].tag, "正文");
assert.equal(hits[2].tag, "表格");
assert.equal(hits[0].matchText, "220kV");

// 3. Excel 选区文本批量清洗（Trim / 全角转半角 / 后缀，跳过公式）+ 选区原地行列转置
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "清洗测试",
      rows: 6,
      cols: 6,
      merges: [],
      cells: {
        "0,0": { value: "  华东   片区  " },
        "0,1": { value: "２２０ｋＶ" },
        "0,2": { value: "=SUM(A1:A1)" },
        "1,0": { value: "A1" },
        "1,1": { value: "B1" },
        "1,2": { value: "C1" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 0, c2: 2 };
assert.equal(rpt._cleanSelectedText("trim"), 1);
assert.equal(rpt.sheet.cells["0,0"].value, "华东 片区");
assert.equal(rpt._cleanSelectedText("halfwidth"), 1);
assert.equal(rpt.sheet.cells["0,1"].value, "220kV");
assert.equal(rpt._cleanSelectedText("suffix", "_站"), 2);
assert.equal(rpt.sheet.cells["0,0"].value, "华东 片区_站");
assert.equal(rpt.sheet.cells["0,2"].value, "=SUM(A1:A1)"); // 公式保护

// 原地转置 2×3 -> 3×2
rpt.sel = { r1: 0, c1: 0, r2: 1, c2: 2 };
assert.equal(rpt._transposeSelectionInPlace(), true);
assert.equal(rpt.sel.r2, 2);
assert.equal(rpt.sel.c2, 1);
assert.equal(rpt.sheet.cells["0,1"].value, "A1");
assert.equal(rpt.sheet.cells["1,0"].value, "220kV_站");
assert.equal(rpt.sheet.cells["2,1"].value, "C1");

console.log("ROUND10_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-10 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND10_ALL_PASS" in res.stdout


def test_round11_sheet_descstats_doc_expr_and_qt_canvas_scale_runtime():
    """第 11 轮真运行态测试：Excel 描述性统计与删除空白行、Word 表达式清点与批量换数据集、Qt 画布分辨率等比缩放与Z-Order调整"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="descStats"' in html and 'data-rrib-cmd="delBlankRows"' in html
    assert 'data-rib-cmd="goTo"' in html and 'data-rib-cmd="exprInspect"' in html
    assert 'id="btnBiCanvasScale"' in html
    assert "Ctrl + G" in app_js and "Ctrl + [ / ]" in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 描述性统计 (均值/中位数/Q1/Q3/标准差/导表) + 一键删除空白行
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "统计源",
      rows: 7,
      cols: 3,
      merges: [],
      cells: {
        "0,0": { value: 10 },
        "1,0": { value: 20 },
        "2,0": { value: "" },   // 空白行 2
        "3,0": { value: 30 },
        "4,0": { value: 40 },
        "5,0": { value: "" },   // 空白行 5
        "6,0": { value: 50 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 6, c2: 0 };
const st = rpt._computeDescriptiveStats();
assert.equal(st.count, 5);
assert.equal(st.sum, 150);
assert.equal(st.mean, 30);
assert.equal(st.median, 30);
assert.equal(st.q1, 20);
assert.equal(st.q3, 40);
assert.equal(st.range, 40);
assert.ok(Math.abs(st.stdDevSample - Math.sqrt(250)) < 1e-4);

// 删除选区内 2 个完全空白行（行 2 和行 5），剩余 5 行连续紧排
const delCnt = rpt._deleteBlankRowsInSelection();
assert.equal(delCnt, 2);
assert.equal(rpt.sheet.rows, 5);
assert.equal(rpt.sheet.cells["2,0"].value, 30);
assert.equal(rpt.sheet.cells["4,0"].value, 50);

// 导表生成「描述统计」新工作表
const stSheet = rpt._exportDescriptiveStatsToSheet(st);
assert.equal(stSheet, "描述统计");
assert.equal(rpt.report.config.sheets.length, 2);

// 2. Word 动态绑定清点与一键批量换数据集编码
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.renderProps = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "当日电量 #{old_ds.kwh}，负荷 #{old_ds.mw}，日期 #{_today}" },
    { id: "k1", type: "kpi", items: [{ label: "总计", expr: "#{old_ds.sum(kwh)}" }] },
    { id: "t1", type: "table", title: "明细", datasetCode: "old_ds", columns: ["kwh"] },
  ],
};
const ex1 = doc._collectDocumentExpressions();
assert.equal(ex1.items.length, 5); // 3 段落表达式 + 1 KPI + 1 动态表
assert.deepEqual(ex1.datasetCodes, ["old_ds"]);
const repCnt = doc._batchRenameExpressionDataset("old_ds", "new_ds");
assert.equal(repCnt, 4); // 2 段落 + 1 KPI + 1 动态表 datasetCode（不改动 #{_today}）
assert.ok(doc.config.blocks[0].text.includes("#{new_ds.kwh}") && doc.config.blocks[0].text.includes("#{_today}"));
assert.equal(doc.config.blocks[1].items[0].expr, "#{new_ds.sum(kwh)}");
assert.equal(doc.config.blocks[2].datasetCode, "new_ds");

// 3. Qt 画布分辨率等比缩放全部子页组件 + Z-Order 快捷键调整
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderLayers = () => {};
scr.applyCanvasScale = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 11,
  config: {
    canvas: { width: 1000, height: 500 },
    guides: { v: [500], h: [250] },
    pages: [
      { name: "页1", widgets: [{ id: "w1", type: "kpi", x: 100, y: 50, w: 200, h: 100, zIndex: 2, style: {} }, { id: "w2", type: "kpi", x: 400, y: 50, w: 200, h: 100, zIndex: 5, style: {} }] },
      { name: "页2", widgets: [{ id: "w3", type: "kpi", x: 200, y: 100, w: 100, h: 50, zIndex: 1, style: {} }] },
    ],
  },
};
scr._normalizePagesAndWidgets();
const scRes = scr.scaleCanvasAndWidgets(2000, 1000, true);
assert.equal(scRes.scaledCount, 3);
assert.equal(scr.pages[0].widgets[0].x, 200);
assert.equal(scr.pages[0].widgets[0].w, 400);
assert.equal(scr.pages[1].widgets[0].y, 200);
assert.deepEqual(scr.dashboard.config.guides.v, [1000]);

scr.selectedId = "w1";
scr.multiSelected.clear();
assert.equal(scr.adjustSelectionZOrder("top"), 1);
assert.equal(scr.widgets.find((x) => x.id === "w1").zIndex, 6);
assert.equal(scr.adjustSelectionZOrder("down"), 1);
assert.equal(scr.widgets.find((x) => x.id === "w1").zIndex, 5);

console.log("ROUND11_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-11 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND11_ALL_PASS" in res.stdout


def test_round12_qt_bulk_table_sheet_totals_and_doc_section_stats_runtime():
    """第 12 轮真运行态测试：Qt 批量属性表原子提交与同尺寸对齐、Excel 交叉总计与公式转静态值、Word 章节字数占比与全文首行缩进"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="btnBiBulkTable"' in html and 'data-bi-malign="sameWH"' in html
    assert 'data-rrib-cmd="quickTotals"' in html and 'data-rrib-cmd="formulasToValues"' in html
    assert 'data-rib-cmd="bodyIndent2"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const screenMod = await import(pathToFileURL(process.argv[1]).href);
const sheetMod = await import(pathToFileURL(process.argv[2]).href);
const docMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 批量组件属性表（含对象名重名拦截）+ 一键同尺寸 (sameWH)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 12,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [{
      name: "主控页",
      widgets: [
        { id: "w1", type: "kpi", title: "旧1", x: 10, y: 20, w: 180, h: 90, style: {} },
        { id: "w2", type: "kpi", title: "旧2", x: 220, y: 20, w: 120, h: 60, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
// 重名拦截校验
const badBulk = scr.applyBulkPropertyEdits([
  { id: "w1", objectName: "sameName" },
  { id: "w2", objectName: "sameName" },
]);
assert.ok(badBulk.errors.length > 0);
assert.equal(badBulk.changed, 0);

// 合法原子提交
const okBulk = scr.applyBulkPropertyEdits([
  { id: "w1", title: "总负荷", objectName: "kpiLoad", x: 40, y: 40, w: 200, h: 100, bindVar: "total_mw", locked: false },
  { id: "w2", title: "出力率", objectName: "kpiRate", x: 260, y: 40, w: 140, h: 70, bindVar: "rate_pct", locked: false },
]);
assert.equal(okBulk.errors.length, 0);
assert.equal(okBulk.changed, 2);
assert.equal(scr.widgets[0].objectName, "kpiLoad");
assert.equal(scr.widgets[0].style.bindVar, "total_mw");

// 一键同尺寸 (sameWH)
scr.selectedId = "w1";
scr.multiSelected = new Set(["w1", "w2"]);
scr.alignSelected("sameWH");
assert.equal(scr.widgets[1].w, 200);
assert.equal(scr.widgets[1].h, 100);

// 2. Excel 选区行列交叉总计 + 公式转静态值（保护动态绑定）
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "汇总表",
      rows: 6,
      cols: 6,
      cells: {
        "1,1": { value: 10 }, // B2
        "1,2": { value: 20 }, // C2
        "2,1": { value: 30 }, // B3
        "2,2": { value: 40 }, // C3
        "4,1": { value: "=SUM(#{ds.val})" }, // 动态绑定公式，转值时必须保留
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 2, c2: 2 };
const tot = rpt._addQuickTotalsRowAndCol();
assert.equal(tot.totalRow, 3);
assert.equal(tot.totalCol, 3);
assert.equal(tot.formulaCount, 5); // 2 行合计 + 2 列合计 + 1 右下角总计
assert.equal(rpt.sheet.cells["1,3"].value, "=SUM(B2:C2)");
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)");
assert.equal(rpt.sheet.cells["3,3"].value, "=SUM(D2:D3)");

// 将整个含动态公式的区域固化为静态值
rpt.sel = { r1: 1, c1: 1, r2: 4, c2: 3 };
const convCnt = rpt._convertFormulasToValues();
assert.equal(convCnt, 5);
assert.equal(Number(rpt.sheet.cells["1,3"].value), 30);
assert.equal(Number(rpt.sheet.cells["3,1"].value), 40);
assert.equal(Number(rpt.sheet.cells["3,3"].value), 100);
assert.equal(rpt.sheet.cells["4,1"].value, "=SUM(#{ds.val})"); // 动态绑定完好保留

// 3. Word 章节字数篇幅占比统计 + 全文正文首行缩进 2 字符开关
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.renderProps = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章" },
    { id: "p1", type: "paragraph", text: "一二三四五六七八九十" },
    { id: "p2", type: "paragraph", text: "居中跳过段落", align: "center" },
    { id: "h2", type: "heading", level: 1, text: "第二章" },
    { id: "p3", type: "paragraph", text: "一二三四五", listType: "ul" },
  ],
};
const secSt = doc._computeSectionWordStats();
assert.equal(secSt.sections.length, 2);
assert.equal(secSt.sections[0].blockCount, 2);
assert.ok(secSt.sections[0].words > secSt.sections[1].words);

// 一键首行缩进 2 字符（仅作用于普通正文 p1，跳过居中 p2、列表 p3 与标题）
const indOn = doc._toggleAllBodyFirstLineIndent();
assert.equal(indOn.applied, true);
assert.equal(indOn.count, 1);
assert.equal(doc.config.blocks[1].firstLineIndent, 2);
assert.equal(doc.config.blocks[2].firstLineIndent, undefined);
assert.equal(doc.config.blocks[4].firstLineIndent, undefined);
// 再次点击取消
const indOff = doc._toggleAllBodyFirstLineIndent();
assert.equal(indOff.applied, false);
assert.equal(doc.config.blocks[1].firstLineIndent, undefined);

console.log("ROUND12_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-12 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND12_ALL_PASS" in res.stdout


def test_round13_sheet_derived_doc_headings_punct_and_qt_swap_frag_runtime():
    """第 13 轮真运行态测试：Excel 派生占比/增量列与批量锁解引用、Word 全文标题升降级与智能标点、Qt 互换两组件与局部片段 JSON 导出/导入"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-rrib-cmd="derivedCol"' in html and 'data-rrib-cmd="toggleAbsRefs"' in html
    assert 'id="btnDocHeadPromoteAll"' in html and 'id="btnDocHeadDemoteAll"' in html and 'data-rib-cmd="smartPunct"' in html
    assert 'data-bi-mact="swap_two"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Excel 派生占比列 / 逐行增量列 + 选区批量锁定/解锁绝对引用
const rpt = new sheetMod.SheetDesigner({ getDatasets: () => [], getScenes: () => [] });
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  config: {
    sheets: [{
      name: "分析表",
      rows: 6,
      cols: 6,
      cells: {
        "0,1": { value: "发电量" },
        "1,1": { value: 100 }, // B2
        "2,1": { value: 300 }, // B3
        "3,1": { value: "=B2+B3" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 2, c2: 1 };
const shCol = rpt._addDerivedAnalysisColumn("share");
assert.equal(shCol.dstCol, 2);
assert.equal(shCol.formulaCount, 2);
assert.equal(rpt.sheet.cells["1,2"].value, "=B2/SUM($B$2:$B$3)");
assert.equal(rpt.sheet.cells["1,2"].style.format, "percent_ratio");

rpt.sel = { r1: 1, c1: 1, r2: 2, c2: 2 };
const dlCol = rpt._addDerivedAnalysisColumn("delta");
assert.equal(dlCol.dstCol, 3);
assert.equal(rpt.sheet.cells["1,3"].value, "—");
assert.equal(rpt.sheet.cells["2,3"].value, "=B3-B2");

// 批量切换绝对/相对引用
rpt.sel = { r1: 3, c1: 1, r2: 3, c2: 1 };
const lockRes = rpt._batchToggleFormulaAbsRefs(null);
assert.equal(lockRes.toAbsolute, true);
assert.equal(rpt.sheet.cells["3,1"].value, "=$B$2+$B$3");
const unlockRes = rpt._batchToggleFormulaAbsRefs(null);
assert.equal(unlockRes.toAbsolute, false);
assert.equal(rpt.sheet.cells["3,1"].value, "=B2+B3");

// 2. Word 全文标题统一升降级 + 中文智能标点（保护小数点/时间/表达式）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.renderProps = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章" },
    { id: "h2", type: "heading", level: 2, text: "第一节" },
    { id: "p1", type: "paragraph", text: "注意:负荷(峰值)于12:30达到1,234.5MW,详见#{ds.val}!" },
  ],
};
assert.equal(doc._shiftAllHeadingsLevel(1), 2);
assert.equal(doc.config.blocks[0].level, 2);
assert.equal(doc.config.blocks[1].level, 3);
assert.equal(doc._shiftAllHeadingsLevel(-1), 2);
assert.equal(doc.config.blocks[0].level, 1);

assert.equal(doc._smartPunctDocument(), 1);
assert.equal(
  doc.config.blocks[2].text,
  "注意：负荷（峰值）于12:30达到1,234.5MW,详见#{ds.val}!"
);

// 3. Qt 互换两组件位置 + 局部组件子树 JSON 导出/导入（含后代、联动与变量合并）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 13,
  config: {
    canvas: { width: 1280, height: 740 },
    vars: { unit_mw: 200 },
    interactions: [
      { id: "ix_sub", sourceId: "b_in", signal: "click", slot: "set_text", targetId: "k_in", params: {} },
    ],
    pages: [{
      name: "页1",
      widgets: [
        { id: "g1", type: "ctrl_groupbox", title: "组1", objectName: "grpA", x: 40, y: 50, w: 220, h: 120, style: {} },
        { id: "b_in", type: "ctrl_button", title: "按钮", objectName: "btnA", parentId: "g1", x: 10, y: 10, w: 80, h: 32, style: {} },
        { id: "k_in", type: "kpi", title: "指标", objectName: "kpiA", parentId: "g1", x: 100, y: 10, w: 100, h: 32, style: { bindVar: "unit_mw" } },
        { id: "g2", type: "kpi", title: "右侧卡", objectName: "kpiB", x: 400, y: 80, w: 180, h: 90, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["g1", "g2"]);
assert.equal(scr.swapSelectedWidgets(), true);
assert.equal(scr.widgets.find((x) => x.id === "g1").x, 400);
assert.equal(scr.widgets.find((x) => x.id === "g2").x, 40);

// 导出 g1 子树 JSON 片段并导入至一个全新大屏实例
scr.selectedId = "g1";
scr.multiSelected.clear();
const frag = scr.exportSelectionFragment();
assert.equal(frag.format, "report_bi_fragment_v1");
assert.equal(frag.widgets.length, 3);
assert.equal(frag.interactions.length, 1);
assert.equal(frag.vars.unit_mw, 200);

const scr2 = new screenMod.ScreenDesigner({});
scr2.renderAll = () => {};
scr2.dashboard = { id: 14, config: { canvas: { width: 1280, height: 740 }, pages: [{ name: "新屏", widgets: [] }] } };
scr2._normalizePagesAndWidgets();
const imp = scr2.importSelectionFragment(frag);
assert.equal(imp.importedCount, 3);
assert.equal(imp.importedIx, 1);
assert.equal(scr2.dashboard.config.vars.unit_mw, 200);
assert.notEqual(scr2.widgets[0].id, "g1");

console.log("ROUND13_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-13 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND13_ALL_PASS" in res.stdout


def test_round14_qt_findreplace_cloneall_sheet_vc_swap_and_doc_stbl_sort_runtime():
    """第 14 轮真运行态测试：Qt 跨子页查找替换与同步克隆全部子页、Excel 分类频次统计表与首尾列对调、Word 静态表按列排序与对象导航清单"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'id="btnBiFindReplace"' in html and 'data-bi-mact="clone_all_pages"' in html
    assert 'data-rrib-cmd="valueCounts"' in html and 'data-rrib-cmd="swapEdgeCols"' in html
    assert 'data-rib-cmd="docObjects"' in html
    assert '"Ctrl + H"' in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 全大屏跨子页查找替换 (Ctrl+H) + 选中组件（含后代与联动）一键同步克隆至其余全部子页
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderInspector = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 14,
  config: {
    canvas: { width: 1280, height: 740 },
    interactions: [
      { id: "ix_hdr", sourceId: "b_nav", signal: "click", slot: "set_text", targetId: "t_nav", params: {} },
    ],
    pages: [
      {
        name: "总览页",
        widgets: [
          { id: "hdr", type: "ctrl_groupbox", title: "1号机组监控栏", objectName: "hdrBox", x: 0, y: 0, w: 1280, h: 64, style: { subtitle: "1号机组状态" } },
          { id: "b_nav", type: "ctrl_button", title: "1号机组按钮", objectName: "btnNav", parentId: "hdr", x: 12, y: 12, w: 100, h: 36, style: { label: "刷新1号机组" } },
          { id: "t_nav", type: "kpi", title: "状态", objectName: "kpiNav", parentId: "hdr", x: 130, y: 12, w: 160, h: 36, style: {} },
        ],
      },
      {
        name: "运行页",
        widgets: [
          { id: "p2_w", type: "kpi", title: "1号机组有功", x: 40, y: 100, w: 200, h: 80, style: { text: "1号机组实时值" } },
        ],
      },
      {
        name: "告警页",
        widgets: [],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();

// 先 dryRun 预览命中，再正式跨页替换
const dry = scr.searchAndReplaceInScreen("1号机组", "2号机组", { dryRun: true });
assert.equal(dry.replacedCount, 6);
assert.equal(scr.pages[1].widgets[0].title, "1号机组有功");
const rep = scr.searchAndReplaceInScreen("1号机组", "2号机组", { dryRun: false });
assert.equal(rep.replacedCount, 6);
assert.equal(rep.touchedWidgets, 3);
assert.equal(scr.pages[0].widgets[0].title, "2号机组监控栏");
assert.equal(scr.pages[0].widgets[0].style.subtitle, "2号机组状态");
assert.equal(scr.pages[1].widgets[0].title, "2号机组有功");
assert.equal(scr.pages[1].widgets[0].style.text, "2号机组实时值");

// 选中母版头 hdr 一键同步克隆至其余 2 个子页（含 2 个后代与 1 条内部联动）
scr.activePageIdx = 0;
scr.selectedId = "hdr";
scr.multiSelected.clear();
const cl = scr.cloneSelectionToAllPages();
assert.equal(cl.targetPages, 2);
assert.equal(cl.createdCount, 6);
assert.equal(scr.pages[1].widgets.length, 4);
assert.equal(scr.pages[2].widgets.length, 3);
assert.equal(scr.dashboard.config.interactions.length, 3);

// 2. Excel 选区分类频次统计表 (Value Counts) + 选区首尾列对调
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 14,
  config: {
    sheets: [{
      name: "工单表",
      rows: 8,
      cols: 5,
      colWidths: { 0: 140, 1: 90, 2: 200 },
      merges: [],
      cells: {
        "0,0": { value: "告警级别" }, "0,1": { value: "站点" }, "0,2": { value: "值班员" },
        "1,0": { value: "紧急" },     "1,1": { value: "甲站" }, "1,2": { value: "张工" },
        "2,0": { value: "一般" },     "2,1": { value: "乙站" }, "2,2": { value: "李工" },
        "3,0": { value: "紧急" },     "3,1": { value: "甲站" }, "3,2": { value: "王工" },
        "4,0": { value: "紧急" },     "4,1": { value: "丙站" }, "4,2": { value: "赵工" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 先对调首尾两列 (0 与 2 列)
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 2 };
assert.equal(rpt._swapEdgeColsOrRows("col"), true);
assert.equal(rpt.sheet.cells["0,0"].value, "值班员");
assert.equal(rpt.sheet.cells["0,2"].value, "告警级别");
assert.equal(rpt.sheet.colWidths[0], 200);
assert.equal(rpt.sheet.colWidths[2], 140);

// 选中第 2 列数据区 (1..4) 执行分类频次统计
rpt.sel = { r1: 1, c1: 2, r2: 4, c2: 2 };
const vc = rpt._buildValueCountsSheet();
assert.equal(vc.sheetName, "频次统计");
assert.equal(vc.categories, 2);
assert.equal(vc.totalCount, 4);
assert.equal(rpt.activeSheetIdx, 1);
assert.equal(rpt.sheet.cells["1,0"].value, "紧急");
assert.equal(rpt.sheet.cells["1,1"].value, 3);
assert.equal(rpt.sheet.cells["1,2"].value, "=B2/$B$4");
assert.equal(rpt.sheet.cells["2,0"].value, "一般");
assert.equal(rpt.sheet.cells["2,1"].value, 1);
assert.equal(rpt.sheet.cells["3,0"].value, "合计");
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)");

// 3. Word 静态表格按列升序/降序智能排序（保留首行 + 行高随动 + 跨行合并拦截）+ 全文对象导航清单
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.renderProps = () => {};
doc.config = {
  page: { pageNumberStart: 1 },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "巡检报告" },
    {
      id: "tbl1",
      type: "table",
      title: "设备负载清单",
      staticGrid: {
        rows: 5,
        cols: 2,
        rowHeights: { "1": 34, "2": 42, "3": 28, "4": 50 },
        merges: [],
        cells: {
          "0,0": { display: "设备" }, "0,1": { display: "负载(MW)" },
          "1,0": { display: "风机C" }, "1,1": { display: "120" },
          "2,0": { display: "风机A" }, "2,1": { display: "25" },
          "3,0": { display: "风机D" }, "3,1": { display: "" },
          "4,0": { display: "风机B" }, "4,1": { display: "88.5" },
        },
      },
    },
    { id: "ch1", type: "chart", title: "月度出力曲线", chartType: "line", datasetCode: "ds_power" },
    { id: "cd1", type: "code", lang: "sql", text: "SELECT * FROM turbine_log" },
  ],
};

// 按第 2 列数值升序（保留首行表头，空值固定排末位，行高同步随动）
const ascRes = doc._sortStaticTableByCol("tbl1", 1, true, true);
assert.equal(ascRes.ok, true);
const g = doc.config.blocks[1].staticGrid;
assert.equal(g.cells["0,0"].display, "设备");
assert.equal(g.cells["1,0"].display, "风机A");
assert.equal(g.cells["2,0"].display, "风机B");
assert.equal(g.cells["3,0"].display, "风机C");
assert.equal(g.cells["4,0"].display, "风机D");
assert.equal(g.rowHeights["1"], 42);
assert.equal(g.rowHeights["2"], 50);

// 降序排列（空值依旧在末尾）
const descRes = doc._sortStaticTableByCol("tbl1", 1, false, true);
assert.equal(descRes.ok, true);
assert.equal(g.cells["1,0"].display, "风机C");
assert.equal(g.cells["3,0"].display, "风机A");
assert.equal(g.cells["4,0"].display, "风机D");

// 存在跨行合并时自动拦截
g.merges = [{ r1: 1, c1: 0, r2: 2, c2: 0 }];
const blkRes = doc._sortStaticTableByCol("tbl1", 1, true, true);
assert.equal(blkRes.ok, false);
assert.equal(blkRes.reason, "cross_row_merge");

// 全文图表/表格/代码块对象导航清单
const objs = doc._collectDocMediaObjects();
assert.equal(objs.length, 3);
assert.deepEqual(objs.map((o) => o.type), ["table", "chart", "code"]);
assert.equal(objs[0].title, "设备负载清单");
assert.equal(objs[0].detail, "5×2 静态表");
assert.equal(objs[1].title, "月度出力曲线");

console.log("ROUND14_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-14 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND14_ALL_PASS" in res.stdout


def test_round15_qt_adjustsize_autotab_sheet_dedup_cmp_and_doc_transpose_merge_runtime():
    """第 15 轮真运行态测试：Qt 容器自适应包裹(Ctrl+J)与自动排Tab焦序、Excel 删重复行与跨工作表差异比对、Word 静态表转置与智能合并硬断行"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'id="btnBiAutoTabOrder"' in html
    assert 'data-rrib-cmd="removeDups"' in html and 'data-rrib-cmd="compareSheets"' in html
    assert 'data-rib-cmd="mergeBrokenLines"' in html
    assert '"Ctrl + J"' in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 容器自适应包裹子组件 (Ctrl+J) + 按视觉阅读顺序自动重排 Tab 焦点序
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 15,
  config: {
    canvas: { width: 1280, height: 740 },
    pages: [{
      name: "表单页",
      widgets: [
        { id: "grp1", type: "ctrl_group_box", title: "参数分组", x: 100, y: 80, w: 600, h: 400, style: {} },
        { id: "in_b", type: "ctrl_input", title: "右输入框", parentId: "grp1", x: 240, y: 60, w: 120, h: 32, style: {} },
        { id: "in_a", type: "ctrl_input", title: "左输入框", parentId: "grp1", x: 60, y: 64, w: 120, h: 32, style: {} },
        { id: "btn_ok", type: "ctrl_button", title: "提交", parentId: "grp1", x: 60, y: 120, w: 100, h: 36, style: {} },
        { id: "top_btn", type: "ctrl_button", title: "顶栏按钮", x: 20, y: 16, w: 90, h: 32, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const adj = scr.adjustContainerSize("grp1", 12);
assert.equal(adj.childCount, 3);
const grp1 = scr.widgets.find((x) => x.id === "grp1");
const inA = scr.widgets.find((x) => x.id === "in_a");
const inB = scr.widgets.find((x) => x.id === "in_b");
// 左上留白从 (60, 60) 收敛为 (12, 12)，子组件宽跨度 60..360 = 300 -> 容器宽 300+24=324，高跨度 60..156 = 96 -> 容器高 96+36+24=156
assert.equal(inA.x, 12);
assert.equal(inB.y, 12);
assert.equal(grp1.w, 324);
assert.equal(grp1.h, 156);

// 自动重排 Tab 焦点序：top_btn(1) -> in_a(2) -> in_b(3) -> btn_ok(4)
const tabCnt = scr.autoAssignTabOrder();
assert.equal(tabCnt, 4);
assert.equal(scr.widgets.find((x) => x.id === "top_btn").tabIndex, 1);
assert.equal(scr.widgets.find((x) => x.id === "in_a").tabIndex, 2);
assert.equal(scr.widgets.find((x) => x.id === "in_b").tabIndex, 3);
assert.equal(scr.widgets.find((x) => x.id === "btn_ok").tabIndex, 4);

// 2. Excel 删除重复行 + 跨工作表单元格差异比对 & 导出差异新表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 15,
  config: {
    sheets: [
      {
        name: "1月台账",
        rows: 7,
        cols: 4,
        rowHeights: { 1: 30, 2: 32, 3: 34, 4: 36, 5: 38 },
        merges: [],
        cells: {
          "0,0": { value: "编号" }, "0,1": { value: "名称" },
          "1,0": { value: "E01" },  "1,1": { value: "主变" },
          "2,0": { value: "E02" },  "2,1": { value: "开关" },
          "3,0": { value: "e01" },  "3,1": { value: "主变" }, // 忽略大小写与第1行重复
          "4,0": { value: "E02" },  "4,1": { value: "开关" }, // 与第2行重复
          "5,0": { value: "E03" },  "5,1": { value: "母线" },
        },
      },
      {
        name: "2月台账",
        rows: 7,
        cols: 4,
        merges: [],
        cells: {
          "0,0": { value: "编号" }, "0,1": { value: "名称" },
          "1,0": { value: "E01" },  "1,1": { value: "1号主变" }, // modified
          "2,0": { value: "E02" },  "2,1": { value: "开关" },
          "3,0": { value: "E04" },  "3,1": { value: "电容器" }, // vs E03 母线 -> modified x2
          "4,0": { value: "E05" },  "4,1": { value: "电抗器" }, // only_b x2
        },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 5, c2: 1 };
const dd = rpt._removeDuplicateRowsInSelection({ hasHeader: true, keyMode: "all", caseSensitive: false });
assert.equal(dd.ok, true);
assert.equal(dd.removedCount, 2);
assert.equal(dd.keptCount, 3);
assert.equal(rpt.sheet.rows, 5);
assert.equal(rpt.sheet.cells["3,0"].value, "E03");
assert.equal(rpt.sheet.rowHeights[3], 38);

// 跨工作表差异比对 + 导出差异新表
const cmp = rpt._compareSheets(0, 1);
assert.equal(cmp.summary.total, 5);
assert.equal(cmp.summary.modified, 3);
assert.equal(cmp.summary.onlyB, 2);
const diffSheetName = rpt._exportCompareDiffSheet(cmp);
assert.equal(diffSheetName, "差异比对");
assert.equal(rpt.report.config.sheets.length, 3);
assert.equal(rpt.sheet.cells["1,0"].value, "B2");

// 3. Word 静态表格行列转置 + 智能合并段落硬断行
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.renderProps = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "设备概况" },
    { id: "p1", type: "paragraph", text: "本季度新能源场站总发电量" },
    { id: "p2", type: "paragraph", text: "达到预期目标，设备可用率" },
    { id: "p3", type: "paragraph", text: "保持在99.2%。" },
    { id: "p4", type: "paragraph", text: "OpenAI API" },
    { id: "p5", type: "paragraph", text: "v2 specification." },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 2,
        cols: 3,
        merges: [],
        cells: {
          "0,0": { display: "指标" }, "0,1": { display: "1月" }, "0,2": { display: "2月" },
          "1,0": { display: "电量" }, "1,1": { display: "100" }, "1,2": { display: "120" },
        },
      },
    },
  ],
};

// 智能合并硬断行：p1+p2+p3 合为 1 段，p4+p5 英文间自动补单空格合为 1 段
const mb = doc._mergeBrokenParagraphLines();
assert.equal(mb.mergedCount, 3);
assert.equal(mb.removedBlocks, 3);
assert.equal(doc.config.blocks[1].text, "本季度新能源场站总发电量达到预期目标，设备可用率保持在99.2%。");
assert.equal(doc.config.blocks[2].text, "OpenAI API v2 specification.");

// 静态表 2×3 转置为 3×2
const tr = doc._transposeStaticTable("t1");
assert.equal(tr.ok, true);
assert.equal(tr.rows, 3);
assert.equal(tr.cols, 2);
const tg = doc.config.blocks.find((b) => b.id === "t1").staticGrid;
assert.equal(tg.cells["0,1"].display, "电量");
assert.equal(tg.cells["2,0"].display, "2月");
assert.equal(tg.cells["2,1"].display, "120");

// 含合并单元格时拦截转置
tg.merges = [{ r1: 0, c1: 0, r2: 0, c2: 1 }];
const trBlk = doc._transposeStaticTable("t1");
assert.equal(trBlk.ok, false);
assert.equal(trBlk.reason, "has_merge");

console.log("ROUND15_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-15 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND15_ALL_PASS" in res.stdout


def test_round16_qt_formlayout_varaudit_sheet_groupby_outliers_and_doc_total_renum_runtime():
    """第 16 轮真运行态测试：Qt 表单双列对齐与内存变量引用追踪、Excel 分组聚合与 IQR 离群体检、Word 静态表尾汇总行与手写序号重编"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-bi-mact="form_layout"' in html and 'id="btnBiVarAudit"' in html
    assert 'data-rrib-cmd="groupBySummary"' in html and 'data-rrib-cmd="highlightOutliers"' in html
    assert 'data-rib-cmd="renumberPrefixes"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 表单双列对齐 (QFormLayout) + 全大屏内存变量读写追踪与孤立体检
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 16,
  config: {
    canvas: { width: 1280, height: 740 },
    vars: {
      unit_name: "1号机组",
      orphan_var: 0,
    },
    interactions: [
      { id: "ix1", sourceId: "btn1", signal: "click", slot: "set_var", params: { varName: "unit_name", value: "2号机组" } },
      { id: "ix2", sourceId: "btn1", signal: "click", slot: "set_var", params: { varName: "ghost_var", value: 1 } },
    ],
    pages: [{
      name: "参数页",
      widgets: [
        { id: "l1", type: "ctrl_label", title: "机组名称", x: 30, y: 20, w: 80, h: 28, style: {} },
        { id: "f1", type: "ctrl_input", title: "输入", x: 160, y: 24, w: 180, h: 32, style: { bindVar: "unit_name" } },
        { id: "l2", type: "ctrl_label", title: "有功定值", x: 45, y: 80, w: 96, h: 28, style: {} },
        { id: "f2", type: "ctrl_spinbox", title: "定值", x: 140, y: 76, w: 140, h: 36, style: {} },
        { id: "btn1", type: "ctrl_button", title: "应用 {{vars.unit_name}}", x: 30, y: 150, w: 120, h: 34, style: { subtitle: "隐藏 {{vars.ghost_var}}" } },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["l1", "f1", "l2", "f2"]);
const fl = scr.arrangeAsFormLayout({ colGap: 12, rowGap: 10 });
assert.equal(fl.ok, true);
assert.equal(fl.rowCount, 2);
const l1 = scr.widgets.find((x) => x.id === "l1");
const l2 = scr.widgets.find((x) => x.id === "l2");
const f1 = scr.widgets.find((x) => x.id === "f1");
const f2 = scr.widgets.find((x) => x.id === "f2");
assert.equal(l1.x, 30);
assert.equal(l2.x, 30);
assert.equal(l1.w, 96);
assert.equal(l2.w, 96);
assert.equal(l1.style.align, "right");
assert.equal(f1.x, 30 + 96 + 12);
assert.equal(f2.x, 30 + 96 + 12);
assert.equal(f1.w, 180);
assert.equal(f2.w, 180);

// 内存变量引用追踪
const va = scr.inspectMemoryVarsUsage();
assert.equal(va.summary.total, 3);
assert.equal(va.summary.undefinedCount, 1); // ghost_var
assert.equal(va.summary.unusedCount, 1);    // orphan_var
const uRec = va.items.find((x) => x.name === "unit_name");
assert.equal(uRec.status, "ok");
assert.equal(uRec.readCount, 2);  // bindVar + title 模板
assert.equal(uRec.writeCount, 2); // bindVar(双向) + set_var
const gRec = va.items.find((x) => x.name === "ghost_var");
assert.equal(gRec.status, "undefined_ref");
const oRec = va.items.find((x) => x.name === "orphan_var");
assert.equal(oRec.status, "unused");

// 2. Excel 分组聚合汇总新表 (GroupBy) + IQR 离群异常值检测标红
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 16,
  config: {
    sheets: [{
      name: "场站发电",
      rows: 10,
      cols: 5,
      cells: {
        "0,0": { value: "区域" }, "0,1": { value: "发电量" }, "0,2": { value: "电压" },
        "1,0": { value: "华东" }, "1,1": { value: 100 },     "1,2": { value: 220 },
        "2,0": { value: "华北" }, "2,1": { value: 110 },     "2,2": { value: 221 },
        "3,0": { value: "华东" }, "3,1": { value: 105 },     "3,2": { value: 219 },
        "4,0": { value: "华北" }, "4,1": { value: 102 },     "4,2": { value: 222 },
        "5,0": { value: "华东" }, "5,1": { value: 108 },     "5,2": { value: 220 },
        "6,0": { value: "华北" }, "6,1": { value: 999 },     "6,2": { value: 221 }, // 明显偏高离群值
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 先对 B2:B7 做 IQR 离群值检测
rpt.sel = { r1: 1, c1: 1, r2: 6, c2: 1 };
const outRes = rpt._highlightOutliersInSelection(1.5);
assert.equal(outRes.ok, true);
assert.equal(outRes.count, 1);
assert.equal(outRes.highCount, 1);
assert.deepEqual(outRes.cells, ["B7"]);
assert.equal(rpt.sheet.cells["6,1"].style.bg, "#FEE2E2");
assert.ok(rpt.sheet.cells["6,1"].comment.includes("偏高离群"));

// 再对 A1:C7 做按「区域」求和分组聚合
rpt.sel = { r1: 0, c1: 0, r2: 6, c2: 2 };
const gb = rpt._buildGroupBySummarySheet({ groupCol: 0, agg: "sum", hasHeader: true });
assert.equal(gb.ok, true);
assert.equal(gb.sheetName, "分组汇总");
assert.equal(gb.groupCount, 2);
assert.equal(gb.valueCols, 2);
assert.equal(rpt.sheet.cells["1,0"].value, "华东");
assert.equal(rpt.sheet.cells["1,1"].value, 3);
assert.equal(rpt.sheet.cells["1,2"].value, 313);
assert.equal(rpt.sheet.cells["2,0"].value, "华北");
assert.equal(rpt.sheet.cells["2,2"].value, 1211);
assert.equal(rpt.sheet.cells["3,0"].value, "总计");
assert.equal(rpt.sheet.cells["3,2"].value, "=SUM(C2:C3)");

// 3. Word 静态表格一键插入表尾汇总行 + 正文手写序号智能重编
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.renderProps = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章 工作项" },
    { id: "p1", type: "paragraph", text: "1. 巡检主变" },
    { id: "p2", type: "paragraph", text: "4. 校验保护" },
    { id: "p3", type: "paragraph", text: "2. 记录负荷" },
    { id: "h2", type: "heading", level: 1, text: "第二章 措施" },
    { id: "p4", type: "paragraph", text: "（3）完善预案" },
    { id: "p5", type: "paragraph", text: "（5）演练切换" },
    { id: "p6", type: "paragraph", text: "三、总结归档" },
    { id: "p7", type: "paragraph", text: "五、上报调度" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 3,
        cols: 3,
        merges: [],
        cells: {
          "0,0": { display: "机组" }, "0,1": { display: "状态" }, "0,2": { display: "出力(MW)" },
          "1,0": { display: "1#" },   "1,1": { display: "运行" }, "1,2": { display: "150" },
          "2,0": { display: "2#" },   "2,1": { display: "运行" }, "2,2": { display: "225.5" },
        },
      },
    },
  ],
};

// 重编手写序号（按章节重置）
const rn = doc._renumberParagraphPrefixes();
assert.equal(rn.changedCount, 6);
assert.equal(doc.config.blocks[1].text, "1. 巡检主变");
assert.equal(doc.config.blocks[2].text, "2. 校验保护");
assert.equal(doc.config.blocks[3].text, "3. 记录负荷");
assert.equal(doc.config.blocks[5].text, "（1）完善预案");
assert.equal(doc.config.blocks[6].text, "（2）演练切换");
assert.equal(doc.config.blocks[7].text, "一、总结归档");
assert.equal(doc.config.blocks[8].text, "二、上报调度");

// 插入静态表格表尾汇总行并验证自动求和求值
const tr = doc._insertStaticTableTotalRow("t1");
assert.equal(tr.ok, true);
assert.deepEqual(tr.sumCols, [2]);
const tg = doc.config.blocks.find((b) => b.id === "t1").staticGrid;
assert.equal(tg.rows, 4);
assert.equal(tg.cells["3,0"].display, "合计");
assert.equal(tg.cells["3,1"].display, "—");
assert.equal(tg.cells["3,2"].formula, "=SUM(ABOVE)");
assert.equal(Number(tg.cells["3,2"].display), 375.5);

console.log("ROUND16_ALL_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-16 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND16_ALL_PASS" in res.stdout


def test_e2e_backend_export_and_seed_runtime_consistency():
    """前后端全链路端到端实测：Excel真.xlsx导出反读、Word静态表方向公式(=SUM(ABOVE)/LEFT)真.docx导出反读、Qt官方多页多弹窗种子大屏双作用域变量追踪0误报、Excel监视窗口持久化"""
    import io
    import json
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx
    from backend.seed_v21_qt_suite import _build_qt_multipage_dialog_demo

    # 1. Excel 端到端真渲染 + .xlsx 导出 + openpyxl 反读校验
    rpt_cfg = {
        "sheets": [
            {
                "name": "主表",
                "rows": 5,
                "cols": 4,
                "hiddenRows": [2],
                "customViews": [{"name": "精简视图", "hiddenRows": [2], "hiddenCols": []}],
                "cells": {
                    "0,0": {"value": "区域", "style": {"bold": True, "bg": "#EFF6FF", "border": True}},
                    "0,1": {"value": "发电量", "style": {"bold": True, "bg": "#EFF6FF", "border": True}},
                    "0,2": {"value": "占比", "style": {"bold": True, "bg": "#EFF6FF", "border": True}},
                    "1,0": {"value": "华东"},
                    "1,1": {"value": 100},
                    "1,2": {"value": "=B2/SUM($B$2:$B$3)", "style": {"format": "percent_ratio"}},
                    "2,0": {"value": "华北"},
                    "2,1": {"value": 300, "style": {"bg": "#FEE2E2"}, "comment": "偏高离群: 300"},
                    "2,2": {"value": "=B3/SUM($B$2:$B$3)", "style": {"format": "percent_ratio"}},
                    "3,0": {"value": "合计", "style": {"bold": True, "borderBottom": "double"}},
                    "3,1": {"value": "=SUM(B2:B3)", "style": {"bold": True, "borderBottom": "double"}},
                    "3,2": {"value": "=SUM(C2:C3)", "style": {"bold": True, "format": "percent_ratio", "borderBottom": "double"}},
                },
            }
        ]
    }
    r_out = render_report(rpt_cfg, {})
    sh0 = r_out["sheets"][0]
    assert sh0["cells"]["1,2"]["display"] == "25.00%"
    assert sh0["cells"]["3,1"]["display"] in ("400", "400.0")
    assert sh0["cells"]["2,1"]["comment"] == "偏高离群: 300"

    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 0.25) < 1e-6
    assert ws["C2"].number_format == "0.00%"
    assert ws["B3"].comment is not None and "偏高离群: 300" in ws["B3"].comment.text
    assert ws["B4"].border.bottom.style == "double"
    assert ws.row_dimensions[3].hidden is True  # 0-based row 2 -> Excel row 3

    # 2. Word 端到端真渲染 + .docx 导出 + word/document.xml 反读（含 =SUM(ABOVE) 与 =SUM(LEFT)）
    doc_cfg = {
        "page": {"size": "A4", "orientation": "portrait", "pageNumberStart": 1},
        "blocks": [
            {"id": "h1", "type": "heading", "level": 1, "text": "第一章 巡检综述", "bookmark": "sec_overview"},
            {"id": "p1", "type": "paragraph", "text": "本季度新能源场站总发电量达到预期目标。", "firstLineIndent": 2},
            {
                "id": "t1",
                "type": "table",
                "title": "设备出力汇总",
                "staticGrid": {
                    "rows": 4,
                    "cols": 3,
                    "merges": [],
                    "cells": {
                        "0,0": {"display": "机组", "style": {"bold": True}},
                        "0,1": {"display": "白班", "style": {"bold": True}},
                        "0,2": {"display": "全天", "style": {"bold": True}},
                        "1,0": {"display": "1#"},
                        "1,1": {"display": "150"},
                        "1,2": {"display": "150", "formula": "=SUM(LEFT)", "value": "=SUM(LEFT)"},
                        "2,0": {"display": "2#"},
                        "2,1": {"display": "225.5"},
                        "2,2": {"display": "225.5", "formula": "=SUM(LEFT)", "value": "=SUM(LEFT)"},
                        "3,0": {"display": "合计", "style": {"bold": True}},
                        "3,1": {"display": "375.5", "formula": "=SUM(ABOVE)", "value": "=SUM(ABOVE)"},
                        "3,2": {"display": "375.5", "formula": "=SUM(ABOVE)", "value": "=SUM(ABOVE)"},
                    },
                },
            },
        ],
    }
    d_out = render_document(doc_cfg, {})
    tbl_out = d_out["blocks"][2]
    assert tbl_out["rows"][-1][1] == "375.5"
    assert tbl_out["rows"][-1][2] == "375.5"

    docx_bytes = export_document_to_docx("e2e_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_text = zf.read("word/document.xml").decode("utf-8")
    assert 'w:name="sec_overview"' in xml_text
    assert "w:firstLine=" in xml_text
    assert "375.5" in xml_text

    # 3. 官方多页多弹窗种子大屏喂给 inspectMemoryVarsUsage() 必须 0 误报 + Excel watchList 持久化同步
    mp_cfg = _build_qt_multipage_dialog_demo()
    node_script = r"""
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

globalThis.window = { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), innerWidth: 1440, innerHeight: 900 };
globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, body: { classList: { toggle() {}, contains: () => false } } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const screenMod = await import(pathToFileURL(process.argv[1]).href);
const sheetMod = await import(pathToFileURL(process.argv[2]).href);
const seedCfg = JSON.parse(fs.readFileSync(0, 'utf8'));

// 官方多页多弹窗示范大屏（含 varSchema 全局变量 global.operator_shift）必须 0 未定义误报
const scr = new screenMod.ScreenDesigner({});
scr.dashboard = { id: 99, config: seedCfg };
scr._normalizePagesAndWidgets();
const audit = scr.inspectMemoryVarsUsage();
assert.equal(audit.summary.undefinedCount, 0, JSON.stringify(audit.items.filter(x => x.status === 'undefined_ref')));
assert.ok(audit.items.some(x => x.name === 'global.operator_shift' && x.defined && x.scope === 'global'));

// Excel 监视窗口 addWatchCell 同步持久化至 report.config.watchList
const rpt = new sheetMod.SheetDesigner({});
rpt.report = { id: 1, config: { sheets: [{ name: "主表", rows: 5, cols: 5, cells: {} }] } };
rpt.activeSheetIdx = 0;
assert.equal(rpt.addWatchCell(0, 2, 1), true);
assert.equal(rpt.report.config.watchList.length, 1);
assert.deepEqual(rpt.report.config.watchList[0], { sheetIdx: 0, sheetName: "主表", r: 2, c: 1 });

console.log("E2E_CONSISTENCY_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            node_script,
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
        ],
        input=json.dumps(mp_cfg, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"E2E consistency check failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "E2E_CONSISTENCY_PASS" in res.stdout


def test_round17_qt_syncstyle_layoutaudit_sheet_impute_rank_and_doc_dedup_hl_e2e():
    """第 17 轮全栈真运行态与真导出测试：Qt 样式同步与几何体检、Excel 缺失值填补与 RANK/累计列真 .xlsx 导出、Word 静态表去重与关键词高亮真 .docx 导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-bi-mact="sync_style"' in html and 'id="btnBiLayoutAudit"' in html
    assert 'data-rrib-cmd="imputeMissing"' in html and 'data-rrib-cmd="rankOrCumsum"' in html
    assert 'data-rib-cmd="batchHighlight"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 外观样式同步（保护 bindVar 与 text）+ 全大屏越界/重叠几何体检 + 一键收回
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 17,
  config: {
    canvas: { width: 1000, height: 600 },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "w1", type: "kpi", title: "卡1", x: 20, y: 20, w: 200, h: 100, style: { bg: "#1E293B", borderRadius: 12, color: "#38BDF8", bindVar: "v1" } },
        { id: "w2", type: "kpi", title: "卡2", x: 180, y: 80, w: 200, h: 100, style: { bg: "#FFFFFF", color: "#000000", bindVar: "v2", text: "保留业务文案" } }, // 与 w1 重叠 40×40
        { id: "w3", type: "kpi", title: "越界卡", x: 920, y: -30, w: 200, h: 100, style: {} }, // 上越界 -30, 右越界 +120
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "w1";
scr.multiSelected = new Set(["w1", "w2"]);
const syn = scr.syncStyleFromPrimary();
assert.equal(syn.ok, true);
assert.equal(syn.updatedCount, 1);
const w2 = scr.widgets.find((x) => x.id === "w2");
assert.equal(w2.style.bg, "#1E293B");
assert.equal(w2.style.borderRadius, 12);
assert.equal(w2.style.bindVar, "v2");
assert.equal(w2.style.text, "保留业务文案");

const geo = scr.auditLayoutGeometry();
assert.equal(geo.summary.outOfBoundsCount, 1);
assert.equal(geo.summary.overlapCount, 1);
const clp = scr.clampOutOfBoundsWidgets();
assert.equal(clp.fixedCount, 1);
const w3 = scr.widgets.find((x) => x.id === "w3");
assert.equal(w3.x, 800);
assert.equal(w3.y, 0);
assert.equal(scr.auditLayoutGeometry().summary.outOfBoundsCount, 0);

// 2. Excel 缺失值智能填补 (mean) + 降序排名列 (RANK) & 累计求和列 (Running Total)
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 17,
  config: {
    sheets: [{
      name: "指标表",
      rows: 6,
      cols: 6,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "出力" },
        "1,0": { value: "甲" },   "1,1": { value: 100 },
        "2,0": { value: "乙" },   "2,1": { value: "" },   // 缺失 -> 均值为 (100+300+200)/3 = 200
        "3,0": { value: "丙" },   "3,1": { value: 300 },
        "4,0": { value: "丁" },   "4,1": { value: 200 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 };
const imp = rpt._imputeMissingValuesInSelection("mean", { skipHeader: true });
assert.equal(imp.ok, true);
assert.equal(imp.filledCount, 1);
assert.equal(rpt.sheet.cells["2,1"].value, 200);

// 派生降序排名列 -> C 列
rpt.sel = { r1: 1, c1: 1, r2: 4, c2: 1 };
const rk = rpt._addRankOrRunningTotalColumn("rank");
assert.equal(rk.dstCol, 2);
assert.equal(rpt.sheet.cells["1,2"].value, "=RANK(B2,$B$2:$B$5,0)");
// 派生累计求和列 -> D 列
rpt.sel = { r1: 1, c1: 1, r2: 4, c2: 2 };
const cs = rpt._addRankOrRunningTotalColumn("running_total");
assert.equal(cs.dstCol, 3);
assert.equal(rpt.sheet.cells["4,3"].value, "=SUM($B$2:B5)");

// 3. Word 静态表格去重 + 全文关键词批量荧光高亮（保护 #{...}）与一键清除
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "当主变负载超过阈值时触发告警，实时值 #{ds.主变负载}。" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 5,
        cols: 2,
        merges: [],
        cells: {
          "0,0": { display: "设备" }, "0,1": { display: "状态" },
          "1,0": { display: "1#主变" }, "1,1": { display: "正常" },
          "2,0": { display: "2#主变" }, "2,1": { display: "检修" },
          "3,0": { display: "1#主变" }, "3,1": { display: "正常" }, // 重复行
          "4,0": { display: "3#主变" }, "4,1": { display: "正常" },
        },
      },
    },
  ],
};
const dd = doc._deduplicateStaticTableRows("t1");
assert.equal(dd.ok, true);
assert.equal(dd.removedCount, 1);
assert.equal(dd.keptCount, 3);
assert.equal(doc.config.blocks[1].staticGrid.rows, 4);

const hl = doc._highlightKeywordInDoc("主变", "#FEF08A");
assert.equal(hl.hitCount, 1); // #{ds.主变负载} 内的字被保护未拆断
assert.ok(doc.config.blocks[0].html.includes('style="background-color:#FEF08A">主变</span>'));
assert.ok(doc.config.blocks[0].html.includes("#{ds.主变负载}"));
const clr = doc._clearDocHighlights();
assert.equal(clr.clearedBlocks, 1);
assert.equal(doc.config.blocks[0].html, undefined);

console.log("ROUND17_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-17 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND17_NODE_PASS" in res.stdout

    # 4. 后端真导出闭环验证：Excel =RANK & =SUM($B$2:B5) 真 .xlsx 求值 + Word 荧光高亮真 .docx <w:shd>
    r_out = render_report({
        "sheets": [{
            "name": "指标表",
            "rows": 5, "cols": 4,
            "cells": {
                "0,0": {"value": "站点"}, "0,1": {"value": "出力"}, "0,2": {"value": "排名"}, "0,3": {"value": "累计和"},
                "1,0": {"value": "甲"}, "1,1": {"value": 100}, "1,2": {"value": "=RANK(B2,$B$2:$B$5,0)"}, "1,3": {"value": "=SUM($B$2:B2)"},
                "2,0": {"value": "乙"}, "2,1": {"value": 200}, "2,2": {"value": "=RANK(B3,$B$2:$B$5,0)"}, "2,3": {"value": "=SUM($B$2:B3)"},
                "3,0": {"value": "丙"}, "3,1": {"value": 300}, "3,2": {"value": "=RANK(B4,$B$2:$B$5,0)"}, "3,3": {"value": "=SUM($B$2:B4)"},
                "4,0": {"value": "丁"}, "4,1": {"value": 200}, "4,2": {"value": "=RANK(B5,$B$2:$B$5,0)"}, "4,3": {"value": "=SUM($B$2:B5)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert int(float(ws["C4"].value)) == 1   # 300 排第 1
    assert int(float(ws["C2"].value)) == 4   # 100 排第 4
    assert float(ws["D5"].value) == 800.0    # 累计求和 100+200+300+200 = 800

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "p1", "type": "paragraph",
            "text": "主变负载正常",
            "html": '<span data-doc-hl="1" style="background-color:#FEF08A">主变</span>负载正常',
        }],
    }, {})
    docx_bytes = export_document_to_docx("hl_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert 'w:fill="FEF08A"' in xml_s


def test_round18_qt_fontscale_lockbg_sheet_norm_tpl_and_doc_dates_tblstyle_e2e():
    """第 18 轮全栈真运行态与真导出测试：Qt 全局字号与锁背景、后端 STDEV 与 Excel 归一化/Z-Score/克隆模板表、Word 日期规范与全表统一样式"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="btnBiFontScale"' in html and 'id="btnBiLockBg"' in html
    assert 'data-rrib-cmd="normalizeCol"' in html and 'data-rrib-cmd="cloneTemplate"' in html
    assert 'data-rib-cmd="normalizeDates"' in html and 'data-rib-cmd="batchTableStyle"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 全局字号微调 (限幅 10~72) + 一键锁定背景/装饰与容器底座
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr._syncBottomStatusBar = () => {};
scr.dashboard = {
  id: 18,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [
      {
        name: "页1",
        widgets: [
          { id: "bg1", type: "decoration", title: "背景框", x: 0, y: 0, w: 1280, h: 720, style: {} },
          { id: "tt1", type: "title", title: "总控台", x: 20, y: 10, w: 400, h: 48, style: { fontSize: 24 } },
          { id: "k1", type: "kpi", title: "负荷", x: 40, y: 80, w: 200, h: 100, style: { fontSize: 14, valueFontSize: 28 } },
        ],
      },
      {
        name: "页2",
        widgets: [
          { id: "k2", type: "kpi", title: "电压", x: 40, y: 80, w: 200, h: 100, style: { fontSize: 71 } },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
const fsRes = scr.scaleScreenFonts(2, "all");
assert.equal(fsRes.touchedWidgets, 4);
assert.equal(scr.pages[0].widgets[1].style.fontSize, 26);
assert.equal(scr.pages[0].widgets[2].style.valueFontSize, 30);
assert.equal(scr.pages[1].widgets[0].style.fontSize, 72); // 上限 72 保护

const lkRes = scr.lockBackgroundWidgets();
assert.equal(lkRes.lockedCount, 2); // bg1(decoration) + tt1(title)
assert.equal(scr.pages[0].widgets[0].locked, true);
assert.equal(scr.pages[0].widgets[1].locked, true);
assert.ok(!scr.pages[0].widgets[2].locked);

// 2. Excel 0~100 极差归一化 + Z-Score 标准分列 + 工作表克隆为空白复用模板
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 18,
  config: {
    sheets: [{
      name: "1月月报",
      rows: 6,
      cols: 6,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "发电量" },
        "1,0": { value: "甲站" }, "1,1": { value: 100 },
        "2,0": { value: "乙站" }, "2,1": { value: 200 },
        "3,0": { value: "丙站" }, "3,1": { value: 300 },
        "4,0": { value: "合计" }, "4,1": { value: "=SUM(B2:B4)" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const mm = rpt._addNormalizedColumn("minmax");
assert.equal(mm.dstCol, 2);
assert.ok(rpt.sheet.cells["1,2"].value.includes("MIN($B$2:$B$4)"));
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 2 };
const zs = rpt._addNormalizedColumn("zscore");
assert.equal(zs.dstCol, 3);
assert.ok(rpt.sheet.cells["1,3"].value.includes("STDEV($B$2:$B$4)"));

// 克隆为空白模板：首行表头保留、所有公式保留、数据行手填静态值清空
const tpl = rpt._cloneSheetAsCleanTemplate(1);
assert.equal(tpl.ok, true);
assert.equal(tpl.sheetName, "1月月报-模板");
assert.equal(tpl.keptFormulaCount, 7); // 1 SUM + 3 minmax + 3 zscore
assert.equal(tpl.clearedCount, 7);     // 3 站点名 + 3 发电量 + "合计"静态文案
assert.equal(rpt.sheet.cells["0,0"].value, "站点");
assert.equal(rpt.sheet.cells["1,1"].value, "");
assert.equal(rpt.sheet.cells["4,1"].value, "=SUM(B2:B4)");

// 3. Word 全文日期规范（保护 #{...}）+ 全文所有静态表格一键统一为公文三线表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "巡检周期 2026/1/5 至 2026.12.9，归档日 2026-3-8，动态 #{ds.2026/1/1}。" },
    {
      id: "t1", type: "table",
      staticGrid: { rows: 2, cols: 2, cells: { "0,0": { display: "项" }, "0,1": { display: "值" }, "1,0": { display: "A" }, "1,1": { display: "10" } } },
    },
    {
      id: "t2", type: "table",
      staticGrid: { rows: 2, cols: 2, cells: { "0,0": { display: "站" }, "0,1": { display: "负荷" }, "1,0": { display: "B" }, "1,1": { display: "20" } } },
    },
  ],
};
const ndZh = doc._normalizeDocumentDates("zh");
assert.equal(ndZh.replacedDates, 3);
assert.equal(doc.config.blocks[0].text, "巡检周期 2026年01月05日 至 2026年12月09日，归档日 2026年03月08日，动态 #{ds.2026/1/1}。");
const ndIso = doc._normalizeDocumentDates("iso");
assert.equal(ndIso.replacedDates, 3);
assert.equal(doc.config.blocks[0].text, "巡检周期 2026-01-05 至 2026-12-09，归档日 2026-03-08，动态 #{ds.2026/1/1}。");

const bs = doc._batchStyleAllStaticTables("three_line");
assert.equal(bs.tableCount, 2);
assert.equal(doc.config.blocks[1].staticGrid.tblStyle, "three_line");
assert.equal(doc.config.blocks[2].staticGrid.tblStyleKey, "three_line");
assert.equal(doc.config.blocks[1].staticGrid.cells["0,0"].style.bold, true);

console.log("ROUND18_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-18 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND18_NODE_PASS" in res.stdout

    # 4. 后端公式引擎 STDEV + 归一化/Z-Score 真 .xlsx 求值反读 + Word 三线表真 .docx 导出
    r_out = render_report({
        "sheets": [{
            "name": "评估",
            "rows": 4, "cols": 4,
            "cells": {
                "0,0": {"value": "站"}, "0,1": {"value": "值"}, "0,2": {"value": "归一化"}, "0,3": {"value": "Z-Score"},
                "1,0": {"value": "A"}, "1,1": {"value": 100}, "1,2": {"value": "=IF(MAX($B$2:$B$4)=MIN($B$2:$B$4),0,ROUND((B2-MIN($B$2:$B$4))/(MAX($B$2:$B$4)-MIN($B$2:$B$4))*100,2))"}, "1,3": {"value": "=IF(STDEV($B$2:$B$4)=0,0,ROUND((B2-AVERAGE($B$2:$B$4))/STDEV($B$2:$B$4),4))"},
                "2,0": {"value": "B"}, "2,1": {"value": 200}, "2,2": {"value": "=IF(MAX($B$2:$B$4)=MIN($B$2:$B$4),0,ROUND((B3-MIN($B$2:$B$4))/(MAX($B$2:$B$4)-MIN($B$2:$B$4))*100,2))"}, "2,3": {"value": "=IF(STDEV($B$2:$B$4)=0,0,ROUND((B3-AVERAGE($B$2:$B$4))/STDEV($B$2:$B$4),4))"},
                "3,0": {"value": "C"}, "3,1": {"value": 300}, "3,2": {"value": "=IF(MAX($B$2:$B$4)=MIN($B$2:$B$4),0,ROUND((B4-MIN($B$2:$B$4))/(MAX($B$2:$B$4)-MIN($B$2:$B$4))*100,2))"}, "3,3": {"value": "=IF(STDEV($B$2:$B$4)=0,0,ROUND((B4-AVERAGE($B$2:$B$4))/STDEV($B$2:$B$4),4))"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert float(ws["C2"].value) == 0.0
    assert float(ws["C3"].value) == 50.0
    assert float(ws["C4"].value) == 100.0
    assert float(ws["D2"].value) == -1.0
    assert float(ws["D3"].value) == 0.0
    assert float(ws["D4"].value) == 1.0

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "三线表",
            "staticGrid": {
                "rows": 2, "cols": 2, "tblStyle": "three_line", "tblStyleKey": "three_line",
                "cells": {"0,0": {"display": "指标", "style": {"bold": True}}, "0,1": {"display": "数值", "style": {"bold": True}}, "1,0": {"display": "电量"}, "1,1": {"display": "123"}},
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("tl_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "指标" in xml_s and "123" in xml_s


def test_round19_qt_grid_pagenav_sheet_ma_topn_and_doc_units_csv_e2e():
    """第 19 轮全栈真运行态与真导出测试：Qt 自由宫格排布与自动子页导航条、Excel 移动平均与 Top-N 极值真 .xlsx 导出、Word 工程单位校准与静态表 CSV 导出"""
    import io
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-bi-mact="grid_arrange"' in html and 'id="btnBiGenNav"' in html
    assert 'data-rrib-cmd="movingAvg"' in html and 'data-rrib-cmd="topBottomN"' in html
    assert 'data-rib-cmd="normalizeUnits"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 自由画布宫格排布 (2列) + 一键生成全屏子页导航按钮条（含 switch_page 联动）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 19,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [],
    pages: [
      {
        name: "总控页",
        widgets: [
          { id: "c1", type: "kpi", title: "卡1", x: 30, y: 80, w: 200, h: 100, style: {} },
          { id: "c2", type: "kpi", title: "卡2", x: 310, y: 85, w: 180, h: 90, style: {} },
          { id: "c3", type: "kpi", title: "卡3", x: 50, y: 240, w: 190, h: 95, style: {} },
          { id: "c4", type: "kpi", title: "卡4", x: 320, y: 230, w: 210, h: 110, style: {} },
        ],
      },
      { name: "详情页", widgets: [] },
      { name: "告警页", widgets: [] },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "c1";
scr.multiSelected = new Set(["c1", "c2", "c3", "c4"]);
const ga = scr.arrangeSelectionAsGrid({ cols: 2, gapX: 20, gapY: 16, sameSize: true });
assert.equal(ga.ok, true);
assert.equal(ga.rows, 2);
assert.equal(ga.cols, 2);
const c2 = scr.widgets.find((x) => x.id === "c2");
const c3 = scr.widgets.find((x) => x.id === "c3");
const c4 = scr.widgets.find((x) => x.id === "c4");
assert.equal(c2.x, 30 + 200 + 20);
assert.equal(c2.y, 80);
assert.equal(c2.w, 200);
assert.equal(c3.x, 30);
assert.equal(c3.y, 80 + 100 + 16);
assert.equal(c4.x, 250);
assert.equal(c4.y, 196);

// 一键生成全屏 3 个子页导航按钮条（3页×3按钮 = 9 按钮 + 9 条 switch_page 联动）
const nav = scr.generatePageNavButtons({ syncAllPages: true, btnWidth: 120, btnHeight: 34, gap: 10 });
assert.equal(nav.ok, true);
assert.equal(nav.createdButtons, 9);
assert.equal(nav.createdIx, 9);
assert.equal(nav.pagesTouched, 3);
assert.equal(scr.pages[1].widgets.length, 3);
assert.equal(scr.dashboard.config.interactions.filter((ix) => ix.slot === "switch_page").length, 9);

// 2. Excel 3期移动平均公式列 + Top-2 极值标亮
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 19,
  config: {
    sheets: [{
      name: "时序负荷",
      rows: 7,
      cols: 6,
      cells: {
        "0,0": { value: "时段" }, "0,1": { value: "负荷" },
        "1,0": { value: "T1" },   "1,1": { value: 100 },
        "2,0": { value: "T2" },   "2,1": { value: 200 },
        "3,0": { value: "T3" },   "3,1": { value: 300 },
        "4,0": { value: "T4" },   "4,1": { value: 400 },
        "5,0": { value: "T5" },   "5,1": { value: 150 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 5, c2: 1 };
const topRes = rpt._highlightTopBottomN("top", 2);
assert.equal(topRes.ok, true);
assert.deepEqual(topRes.cells, ["B5", "B4"]); // 400(B5), 300(B4)
assert.equal(rpt.sheet.cells["4,1"].style.bg, "#DCFCE7");
assert.ok(rpt.sheet.cells["4,1"].comment.includes("Top #1"));

const ma = rpt._addMovingAverageColumn(3);
assert.equal(ma.ok, true);
assert.equal(ma.dstCol, 2);
assert.equal(ma.formulaCount, 3);
assert.equal(rpt.sheet.cells["1,2"].value, "—");
assert.equal(rpt.sheet.cells["3,2"].value, "=ROUND(AVERAGE(B2:B4),2)");
assert.equal(rpt.sheet.cells["5,2"].value, "=ROUND(AVERAGE(B4:B6),2)");

// 3. Word 工程物理单位大小写校准 + 静态表格 RFC4180 CSV 导出构建
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "装机 120mw，母线 220 kv，日发电 1500kwh，频率 50hz，面积 320m2，动态 #{ds.val_kw}。" },
    {
      id: "t1", type: "table", title: "机组参数",
      staticGrid: {
        rows: 2, cols: 2,
        cells: {
          "0,0": { display: "设备名称" }, "0,1": { display: "容量(mva)" },
          "1,0": { display: '1#主变, "A区"' }, "1,1": { display: "180mva" },
        },
      },
    },
  ],
};
const nu = doc._normalizeEngineeringUnits();
assert.equal(nu.replacedUnits, 7); // 5 in p1 + 2 in table
assert.equal(doc.config.blocks[0].text, "装机 120MW，母线 220 kV，日发电 1500kWh，频率 50Hz，面积 320m²，动态 #{ds.val_kw}。");
assert.equal(doc.config.blocks[1].staticGrid.cells["0,1"].display, "容量(MVA)");
assert.equal(doc.config.blocks[1].staticGrid.cells["1,1"].display, "180MVA");

const csvOut = doc._buildStaticTableCsv("t1");
assert.equal(csvOut.rows, 2);
assert.equal(csvOut.cols, 2);
assert.equal(csvOut.csv, '设备名称,容量(MVA)\r\n"1#主变, ""A区""' + '",180MVA');

console.log("ROUND19_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-19 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND19_NODE_PASS" in res.stdout

    # 4. 后端真 .xlsx 导出验证：移动平均公式求值 + Top-N 批注与高亮底色
    r_out = render_report({
        "sheets": [{
            "name": "时序",
            "rows": 5, "cols": 3,
            "cells": {
                "0,0": {"value": "时段"}, "0,1": {"value": "负荷"}, "0,2": {"value": "3期均线"},
                "1,0": {"value": "T1"}, "1,1": {"value": 100}, "1,2": {"value": "—"},
                "2,0": {"value": "T2"}, "2,1": {"value": 200}, "2,2": {"value": "—"},
                "3,0": {"value": "T3"}, "3,1": {"value": 300, "style": {"bg": "#DCFCE7"}, "comment": "Top #2: 300"}, "3,2": {"value": "=ROUND(AVERAGE(B2:B4),2)"},
                "4,0": {"value": "T4"}, "4,1": {"value": 400, "style": {"bg": "#DCFCE7"}, "comment": "Top #1: 400"}, "4,2": {"value": "=ROUND(AVERAGE(B3:B5),2)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert float(ws["C4"].value) == 200.0
    assert float(ws["C5"].value) == 300.0
    assert ws["B5"].comment is not None and "Top #1: 400" in ws["B5"].comment.text


def test_round20_qt_wrapdlg_recolor_sheet_growth_mask_and_doc_acronyms_space_e2e():
    """第 20 轮全栈真运行态与真导出测试：Qt 封装标准弹窗与全屏换色、Excel 环比增速真 .xlsx 导出与脱敏、Word 缩略语表真 .docx 导出与零宽空白净化"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'data-bi-mact="wrap_dialog"' in html and 'id="btnBiRecolor"' in html
    assert 'data-rrib-cmd="growthRateCol"' in html and 'data-rrib-cmd="maskSensitive"' in html
    assert 'data-rib-cmd="extractAcronyms"' in html and 'data-rib-cmd="deepCleanSpace"' in html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 封装标准确认/取消弹窗（含自动触发按钮与 open_dialog 联动）+ 全屏主色批量换肤
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.dashboard = {
  id: 20,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [],
    pages: [
      {
        name: "总控页",
        widgets: [
          { id: "in1", type: "ctrl_input", title: "定值输入", x: 100, y: 120, w: 200, h: 36, style: { borderColor: "#2563eb" } },
          { id: "in2", type: "ctrl_select", title: "模式选择", x: 100, y: 170, w: 200, h: 36, style: { borderColor: "#2563EB" } },
        ],
      },
      {
        name: "运行页",
        widgets: [
          { id: "k2", type: "kpi", title: "出力", x: 20, y: 20, w: 180, h: 90, style: { accent: "#2563EB", bg: "#0F172A" } },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["in1", "in2"]);
const wd = scr.wrapSelectionInDialog({ title: "出力修正", btnText: "打开出力修正", okText: "下发", cancelText: "取消", okDanger: true });
assert.equal(wd.ok, true);
assert.equal(wd.wrappedCount, 2);
const dlg = scr.widgets.find((w) => w.id === wd.dialogId);
assert.equal(dlg.type, "ctrl_dialog");
assert.equal(dlg.style.showFooter, true);
assert.equal(dlg.style.okDanger, true);
assert.equal(scr.widgets.find((w) => w.id === "in1").parentId, wd.dialogId);
assert.ok(scr.dashboard.config.interactions.some((ix) => ix.sourceId === wd.triggerButtonId && ix.slot === "open_dialog" && ix.targetId === wd.dialogId));

// 全屏配色盘扫描 + 批量替换 #2563EB -> #059669
const pal = scr.inspectScreenColors();
const blueRec = pal.find((c) => c.hex === "#2563EB");
assert.equal(blueRec.count, 3);
assert.equal(blueRec.widgetCount, 3);
const rc = scr.batchReplaceScreenColor("#2563eb", "#059669");
assert.equal(rc.replacedCount, 3);
assert.equal(rc.touchedWidgets, 3);
assert.equal(scr.pages[1].widgets[0].style.accent, "#059669");

// 2. Excel 环比增长率派生列 + 敏感数据一键脱敏（手机/姓名/邮箱，跳过表头与公式）
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 20,
  config: {
    sheets: [{
      name: "月报",
      rows: 6,
      cols: 6,
      cells: {
        "0,0": { value: "月份" }, "0,1": { value: "发电量" }, "0,2": { value: "负责人" }, "0,3": { value: "电话" },
        "1,0": { value: "1月" },  "1,1": { value: 200 },     "1,2": { value: "张伟" },   "1,3": { value: "13812345678" },
        "2,0": { value: "2月" },  "2,1": { value: 250 },     "2,2": { value: "欧阳锋" }, "2,3": { value: "=B2" },
        "3,0": { value: "3月" },  "3,1": { value: 200 },     "3,2": { value: "王小二" }, "3,3": { value: "13987654321" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 脱敏姓名（跳过表头）
rpt.sel = { r1: 0, c1: 2, r2: 3, c2: 2 };
const mName = rpt._maskSensitiveSelection("name", { skipHeader: true });
assert.equal(mName.maskedCount, 3);
assert.equal(rpt.sheet.cells["0,2"].value, "负责人");
assert.equal(rpt.sheet.cells["1,2"].value, "张*");
assert.equal(rpt.sheet.cells["2,2"].value, "欧*锋");
// 脱敏手机号（跳过公式格）
rpt.sel = { r1: 0, c1: 3, r2: 3, c2: 3 };
const mPhone = rpt._maskSensitiveSelection("phone", { skipHeader: true });
assert.equal(mPhone.maskedCount, 2);
assert.equal(rpt.sheet.cells["1,3"].value, "138****5678");
assert.equal(rpt.sheet.cells["2,3"].value, "=B2");

// 在 B2:B4 右侧(E列，先选 B2:D4 或只选 B2:B4 -> 验证公式本身)
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const gr = rpt._addGrowthRateColumn();
assert.equal(gr.ok, true);
assert.equal(gr.formulaCount, 2);
assert.equal(rpt.sheet.cells["1,2"].value, "—");
assert.equal(rpt.sheet.cells["2,2"].value, "=IF(B2=0,0,(B3-B2)/ABS(B2))");
assert.equal(rpt.sheet.cells["2,2"].style.format, "percent_ratio");

// 3. Word 深度净化空白与零宽字符 + 自动提取专业缩略语并在文末插入静态词汇表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "  一、SCADA 系统概览\u200B  " },
    { id: "p1", type: "paragraph", text: "\u3000\u3000本场站接入   SCADA 与 GIS 监控，实现 AGC/AVC 协同，指标 #{ds.SCADA_VAL}。" },
    { id: "cd1", type: "code", lang: "sql", text: "SELECT   HVDC   FROM  t" }, // 代码块不参与空白压缩也不参与缩略语提取
  ],
};
const cln = doc._deepCleanDocumentWhitespace();
assert.equal(cln.cleanedBlocks, 2);
assert.equal(doc.config.blocks[0].text, "一、SCADA 系统概览");
assert.equal(doc.config.blocks[1].text, "本场站接入 SCADA 与 GIS 监控，实现 AGC/AVC 协同，指标 #{ds.SCADA_VAL}。");
assert.equal(doc.config.blocks[2].text, "SELECT   HVDC   FROM  t");

const ins = doc._insertAcronymsGlossaryTable();
assert.equal(ins.ok, true);
assert.equal(ins.termCount, 4); // SCADA(2), AGC(1), AVC(1), GIS(1); HVDC in code ignored
const tbl = doc.config.blocks.find((b) => b.id === ins.tableId);
assert.equal(tbl.staticGrid.cells["1,0"].display, "SCADA");
assert.equal(tbl.staticGrid.cells["1,1"].display, "2");

console.log("ROUND20_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-20 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND20_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 环比增速防除零公式 .xlsx 求值 + Word 缩略语表 .docx 导出
    r_out = render_report({
        "sheets": [{
            "name": "增速",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "月"}, "0,1": {"value": "量"}, "0,2": {"value": "环比增速"},
                "1,0": {"value": "1月"}, "1,1": {"value": 200}, "1,2": {"value": "—"},
                "2,0": {"value": "2月"}, "2,1": {"value": 250}, "2,2": {"value": "=IF(B2=0,0,(B3-B2)/ABS(B2))", "style": {"format": "percent_ratio"}},
                "3,0": {"value": "3月"}, "3,1": {"value": 200}, "3,2": {"value": "=IF(B3=0,0,(B4-B3)/ABS(B3))", "style": {"format": "percent_ratio"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C3"].value) - 0.25) < 1e-6
    assert abs(float(ws["C4"].value) - (-0.2)) < 1e-6
    assert ws["C3"].number_format == "0.00%"

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "缩略语与术语索引表",
            "staticGrid": {
                "rows": 2, "cols": 4, "tblStyle": "three_line",
                "cells": {
                    "0,0": {"display": "缩略语"}, "0,1": {"display": "频次"}, "0,2": {"display": "首次出现章节"}, "0,3": {"display": "中文释义"},
                    "1,0": {"display": "SCADA"}, "1,1": {"display": "2"}, "1,2": {"display": "一、系统概览"}, "1,3": {"display": "—"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("acro_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "SCADA" in xml_s and "缩略语" in xml_s


def test_round21_qt_fillw_spec_sheet_heatmap_audit_and_doc_vmerge_readability_e2e():
    """第 21 轮全栈真运行态与真导出测试：Qt 铺满画布宽与 Markdown 工程说明、Excel 热力三色阶真 .xlsx 反读与公式审计清单、Word 相邻相同格合并真 .docx vMerge 与阅读统计"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'data-bi-mact="fill_canvas_w"' in html and 'id="btnBiExportSpec"' in html
    assert 'data-rrib-cmd="colorScale"' in html and 'data-rrib-cmd="formulaAuditSheet"' in html
    assert 'data-rib-cmd="docReadability"' in html
    assert 'Ctrl + 方向键' in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 多选等宽平分铺满画布宽 + 自动生成工程交付 Markdown 说明书
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 21,
  name: "主网调度大屏",
  config: {
    canvas: { width: 1000, height: 600 },
    vars: { cur_mw: 260 },
    interactions: [
      { id: "ix1", sourceId: "k1", signal: "click", slot: "set_var", targetId: "", params: { varName: "cur_mw", value: 300 } },
    ],
    pages: [{
      name: "总控页",
      widgets: [
        { id: "k2", type: "kpi", title: "卡2", objectName: "kpi2", x: 300, y: 60, w: 150, h: 90, style: {} },
        { id: "k1", type: "kpi", title: "卡1", objectName: "kpi1", x: 40, y: 40, w: 120, h: 90, style: { bindVar: "cur_mw" } },
        { id: "k3", type: "kpi", title: "卡3", objectName: "kpi3", x: 600, y: 50, w: 180, h: 90, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["k1", "k2", "k3"]);
const sw = scr.stretchSelectionToCanvasWidth({ margin: 20, gap: 10 });
assert.equal(sw.ok, true);
assert.equal(sw.count, 3);
// usable = 1000 - 40 - 20 = 940 -> eachW = 313, rem = 1 -> 313, 313, 314
const k1 = scr.widgets.find((x) => x.id === "k1");
const k2 = scr.widgets.find((x) => x.id === "k2");
const k3 = scr.widgets.find((x) => x.id === "k3");
assert.equal(k1.x, 20); assert.equal(k1.w, 313); assert.equal(k1.y, 40);
assert.equal(k2.x, 343); assert.equal(k2.w, 313); assert.equal(k2.y, 40);
assert.equal(k3.x, 666); assert.equal(k3.w, 314); assert.equal(k3.x + k3.w, 980);

const mdSpec = scr.buildScreenSpecMarkdown();
assert.ok(mdSpec.includes("# 主网调度大屏 · 工程交付设计说明书"));
assert.ok(mdSpec.includes("`kpi1`") && mdSpec.includes("`cur_mw`") && mdSpec.includes("`set_var`"));

// 2. Excel 选区三色阶热力图 + 全工作簿公式审计清单新表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 21,
  config: {
    sheets: [{
      name: "运行表",
      rows: 5,
      cols: 4,
      cells: {
        "0,0": { value: "指标" }, "0,1": { value: "数值" },
        "1,0": { value: "A" },   "1,1": { value: 10 },
        "2,0": { value: "B" },   "2,1": { value: 50 },
        "3,0": { value: "C" },   "3,1": { value: 90 },
        "4,0": { value: "总计" }, "4,1": { value: "=SUM($B$2:$B$4)" },
        "4,2": { value: "#{ds.total_mw}" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const hm = rpt._applyColorScaleHeatmap("blues");
assert.equal(hm.ok, true);
assert.equal(hm.coloredCount, 3);
assert.equal(rpt.sheet.cells["1,1"].style.bg, "#EFF6FF");
assert.equal(rpt.sheet.cells["3,1"].style.bg, "#1D4ED8");
assert.equal(rpt.sheet.cells["3,1"].style.color, "#FFFFFF"); // 深蓝底自动切白字

const fa = rpt._buildFormulaAuditSheet();
assert.equal(fa.ok, true);
assert.equal(fa.sheetName, "公式审计清单");
assert.equal(fa.formulaCount, 1);
assert.equal(fa.bindingCount, 1);
assert.equal(rpt.sheet.cells["1,1"].value, "B5");
assert.equal(rpt.sheet.cells["1,3"].value, "'=SUM($B$2:$B$4)");
assert.equal(rpt.sheet.cells["1,5"].value, "绝对引用");

// 3. Word 静态表格按列合并相邻相同值单元格 + 文档字数与阅读时长统计
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章 调度概况" },
    { id: "p1", type: "paragraph", text: "本系统 SCADA 运行稳定，出力 350 MW，动态值 #{ds.mw}。" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 5,
        cols: 2,
        merges: [],
        cells: {
          "0,0": { display: "区域" }, "0,1": { display: "站点" },
          "1,0": { display: "华东" }, "1,1": { display: "甲站" },
          "2,0": { display: "华东" }, "2,1": { display: "乙站" },
          "3,0": { display: "华北" }, "3,1": { display: "丙站" },
          "4,0": { display: "华北" }, "4,1": { display: "丁站" },
        },
      },
    },
  ],
};
const mg = doc._mergeAdjacentIdenticalCells("t1", 0);
assert.equal(mg.ok, true);
assert.equal(mg.mergedGroups, 2);
assert.equal(mg.mergedCells, 4);
const merges = doc.config.blocks[2].staticGrid.merges;
assert.deepEqual(merges, [
  { r1: 1, c1: 0, r2: 2, c2: 0 },
  { r1: 3, c1: 0, r2: 4, c2: 0 },
]);

const rd = doc._computeDocumentReadabilityStats();
assert.equal(rd.headings, 1);
assert.equal(rd.paragraphs, 1);
assert.equal(rd.tables, 1);
assert.equal(rd.dynamicBindings, 1);
assert.ok(rd.cnChars > 10 && rd.enWords >= 2 && rd.readMin >= 1);

console.log("ROUND21_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-21 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND21_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 热力色阶真 .xlsx 底色填充 + Word 纵向合并真 .docx <w:vMerge>
    r_out = render_report({
        "sheets": [{
            "name": "热力",
            "rows": 3, "cols": 2,
            "cells": {
                "0,0": {"value": "项"}, "0,1": {"value": "值"},
                "1,0": {"value": "低"}, "1,1": {"value": 10, "style": {"bg": "#EFF6FF", "color": "#0F172A"}},
                "2,0": {"value": "高"}, "2,1": {"value": 90, "style": {"bg": "#1D4ED8", "color": "#FFFFFF"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["B3"].fill.start_color.rgb.endswith("1D4ED8")

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "分组表",
            "staticGrid": {
                "rows": 3, "cols": 2,
                "merges": [{"r1": 1, "c1": 0, "r2": 2, "c2": 0}],
                "cells": {
                    "0,0": {"display": "区域"}, "0,1": {"display": "站点"},
                    "1,0": {"display": "华东"}, "1,1": {"display": "甲站"},
                    "2,0": {"display": "华东"}, "2,1": {"display": "乙站"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("vmerge_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "w:vMerge" in xml_s


def test_round22_all_palettes_qt_aspect_sheet_grade_and_doc_autofit_e2e():
    """第 22 轮全栈真运行态与真导出测试：三端 Alt+Q/Ctrl+Shift+P 命令面板目录、Qt 16:9/4:3/1:1 比例规整、Excel 分档评级真 .xlsx 求值、Word 静态表按内容自适应列宽真 .docx 导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert 'id="btnBiCmdPalette"' in html
    assert 'data-rrib-cmd="gradeBucket"' in html and 'data-rrib-cmd="actionPalette"' in html
    assert 'data-rib-cmd="actionPalette"' in html
    assert 'Alt + Q / Ctrl + Shift + P' in app_js

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 命令面板目录完整性 + 16:9 / 4:3 / 1:1 比例规整
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 22,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "v1", type: "line", title: "负荷曲线", x: 20, y: 20, w: 320, h: 100, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const scrCat = scr.getScreenActionCatalog();
assert.ok(scrCat.length >= 20);
assert.ok(scrCat.every((c) => c.id && c.label && typeof c.run === "function"));

scr.selectedId = "v1";
const r169 = scr.applyAspectRatioToSelection("16:9");
assert.equal(r169.ok, true);
assert.equal(scr.widgets[0].h, 180); // 320 / (16/9) = 180
scr.applyAspectRatioToSelection("4:3");
assert.equal(scr.widgets[0].h, 240); // 320 / (4/3) = 240
scr.applyAspectRatioToSelection("1:1");
assert.equal(scr.widgets[0].h, 320);

// 2. Excel 命令面板目录完整性 + 分档评级嵌套 IF 公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 22,
  config: {
    sheets: [{
      name: "负载监测",
      rows: 5,
      cols: 5,
      cells: {
        "0,0": { value: "主变" }, "0,1": { value: "负载率" },
        "1,0": { value: "1#" },   "1,1": { value: 92 },
        "2,0": { value: "2#" },   "2,1": { value: 72 },
        "3,0": { value: "3#" },   "3,1": { value: 45 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
const rptCat = rpt.getSheetActionCatalog();
assert.ok(rptCat.length >= 25);
assert.ok(rptCat.every((c) => c.id && c.label && typeof c.run === "function"));

rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const gb = rpt._addGradeBucketColumn("load");
assert.equal(gb.ok, true);
assert.equal(gb.dstCol, 2);
assert.equal(rpt.sheet.cells["0,2"].value, "负载分级");
assert.equal(rpt.sheet.cells["1,2"].value, '=IF(B2>=85,"高载",IF(B2>=60,"正常","轻载"))');

// 3. Word 命令面板目录完整性 + 静态表格按内容视觉宽度智能自适应列宽
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [{
    id: "t1",
    type: "table",
    staticGrid: {
      rows: 2,
      cols: 3,
      merges: [],
      cells: {
        "0,0": { display: "序号" }, "0,1": { display: "设备" }, "0,2": { display: "详细运行巡检结论与整改意见" },
        "1,0": { display: "1" },    "1,1": { display: "1#主变" }, "1,2": { display: "油温及套管绝缘一切正常无需停电消缺" },
      },
    },
  }],
};
const docCat = doc.getDocActionCatalog();
assert.ok(docCat.length >= 20);
assert.ok(docCat.every((c) => c.id && c.label && typeof c.run === "function"));

const af = doc._autoFitStaticTableColWidths("t1", { totalWidth: 600 });
assert.equal(af.ok, true);
assert.equal(af.totalWidth, 600);
// 备注列(第2列)视觉宽度显著大于序号列(第0列)
assert.ok(af.colWidths["2"] > af.colWidths["1"] && af.colWidths["1"] >= af.colWidths["0"]);

console.log("ROUND22_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-22 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND22_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 嵌套 IF 分档公式真 .xlsx 求值 + Word 自适应 colWidths 真 .docx 导出
    r_out = render_report({
        "sheets": [{
            "name": "分级",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "主变"}, "0,1": {"value": "负载率"}, "0,2": {"value": "负载分级"},
                "1,0": {"value": "1#"}, "1,1": {"value": 92}, "1,2": {"value": '=IF(B2>=85,"高载",IF(B2>=60,"正常","轻载"))'},
                "2,0": {"value": "2#"}, "2,1": {"value": 72}, "2,2": {"value": '=IF(B3>=85,"高载",IF(B3>=60,"正常","轻载"))'},
                "3,0": {"value": "3#"}, "3,1": {"value": 45}, "3,2": {"value": '=IF(B4>=85,"高载",IF(B4>=60,"正常","轻载"))'},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["C2"].value == "高载"
    assert ws["C3"].value == "正常"
    assert ws["C4"].value == "轻载"

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "自适应表",
            "staticGrid": {
                "rows": 2, "cols": 3,
                "colWidths": {"0": 60, "1": 120, "2": 420},
                "cells": {
                    "0,0": {"display": "序号"}, "0,1": {"display": "设备"}, "0,2": {"display": "备注"},
                    "1,0": {"display": "1"}, "1,1": {"display": "1#主变"}, "1,2": {"display": "运行正常"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("autofit_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "w:tblGrid" in xml_s and "运行正常" in xml_s


def test_round23_qt_scalegroup_resetcol_sheet_rmb_filter_and_doc_bullets_signoff_e2e():
    """第 23 轮全栈真运行态与真导出测试：Qt 组合等比缩放与还原主题配色、Excel 财务大写(=RMBUPPER)与关键字筛选真 .xlsx 反读、Word 表格转条目与标准签审表真 .docx 导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 多选组合等比缩放 (1.5x) + 一键清除硬编码颜色还原主题
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 23,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "总控页",
      widgets: [
        { id: "a", type: "kpi", title: "卡A", x: 100, y: 100, w: 200, h: 100, style: { bg: "#FFFFFF", color: "#000000", bindVar: "v1" } },
        { id: "b", type: "kpi", title: "卡B", x: 320, y: 100, w: 200, h: 100, style: { borderColor: "#CBD5E1" } },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["a", "b"]);
const sc = scr.scaleSelectionGroup(1.5);
assert.equal(sc.ok, true);
assert.equal(scr.widgets[0].x, 100);
assert.equal(scr.widgets[0].w, 300);
assert.equal(scr.widgets[0].h, 150);
assert.equal(scr.widgets[1].x, 100 + Math.round(220 * 1.5)); // 430
assert.equal(scr.widgets[1].w, 300);

const rst = scr.resetInlineColorsToTheme("all");
assert.equal(rst.clearedProps, 3);
assert.equal(rst.touchedWidgets, 2);
assert.equal(scr.widgets[0].style.bg, undefined);
assert.equal(scr.widgets[0].style.bindVar, "v1"); // 保留非颜色属性

// 2. Excel 财务中文大写金额列 (=RMBUPPER) 设计态求值 + 关键字快速过滤隐藏行 & 全部恢复
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 23,
  config: {
    sheets: [{
      name: "财务凭证",
      rows: 6,
      cols: 5,
      hiddenRows: [],
      hiddenCols: [],
      cells: {
        "0,0": { value: "区域" }, "0,1": { value: "金额" },
        "1,0": { value: "华东" }, "1,1": { value: 1234.5 },
        "2,0": { value: "华北" }, "2,1": { value: 500 },
        "3,0": { value: "华东" }, "3,1": { value: 88 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const rmb = rpt._addRmbUpperColumn();
assert.equal(rmb.ok, true);
assert.equal(rmb.dstCol, 2);
assert.equal(rpt.sheet.cells["1,2"].value, "=RMBUPPER(B2)");
const rmbEval = rpt._evalDesignStaticFormula("=RMBUPPER(B2)", 0, rpt.sheet, new Map());
assert.equal(rmbEval, "壹仟贰佰叁拾肆元伍角");

// 关键字过滤「华东」-> 隐藏第 2 行（华北），保留第 1、3 行
const qf = rpt._quickFilterRowsByKeyword("华东", { hasHeader: true });
assert.equal(qf.ok, true);
assert.equal(qf.visibleCount, 2);
assert.deepEqual(rpt.sheet.hiddenRows, [2]);
const uh = rpt._unhideAllRowsAndCols();
assert.equal(uh.rowsRestored, 1);
assert.deepEqual(rpt.sheet.hiddenRows, []);

// 3. Word 静态表格转结构化条目列表 + 文末插入标准四级签审栏
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [{
    id: "t1",
    type: "table",
    staticGrid: {
      rows: 3,
      cols: 3,
      cells: {
        "0,0": { display: "机组" }, "0,1": { display: "状态" }, "0,2": { display: "出力" },
        "1,0": { display: "1#机组" }, "1,1": { display: "运行" }, "1,2": { display: "200MW" },
        "2,0": { display: "2#机组" }, "2,1": { display: "备用" }, "2,2": { display: "0MW" },
      },
    },
  }],
};
const bl = doc._convertStaticTableToBulletList("t1");
assert.equal(bl.ok, true);
assert.equal(bl.createdCount, 2);
assert.equal(doc.config.blocks[1].listType, "ul");
assert.equal(doc.config.blocks[1].text, "1#机组：状态 运行；出力 200MW");

const so = doc._insertApprovalSignOffTable({ date: "2026-12-28" });
assert.equal(so.ok, true);
const signTbl = doc.config.blocks.find((b) => b.id === so.tableId);
assert.equal(signTbl.staticGrid.rows, 5);
assert.equal(signTbl.staticGrid.cells["1,0"].display, "编制");
assert.equal(signTbl.staticGrid.cells["4,0"].display, "批准");
assert.equal(signTbl.staticGrid.cells["1,3"].display, "2026-12-28");

console.log("ROUND23_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-23 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND23_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel =RMBUPPER(B2) + hiddenRows 真 .xlsx 反读 + Word 签审表真 .docx 导出
    r_out = render_report({
        "sheets": [{
            "name": "凭证",
            "rows": 3, "cols": 3,
            "hiddenRows": [2],
            "cells": {
                "0,0": {"value": "区域"}, "0,1": {"value": "金额"}, "0,2": {"value": "大写金额"},
                "1,0": {"value": "华东"}, "1,1": {"value": 1234.5}, "1,2": {"value": "=RMBUPPER(B2)"},
                "2,0": {"value": "华北"}, "2,1": {"value": 500}, "2,2": {"value": "=RMBUPPER(B3)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert "壹仟贰佰叁拾肆元伍角" in str(ws["C2"].value)
    assert ws.row_dimensions[3].hidden is True

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "sign1", "type": "table", "title": "报告审签表",
            "staticGrid": {
                "rows": 3, "cols": 4,
                "cells": {
                    "0,0": {"display": "审签环节"}, "0,1": {"display": "责任人签字"}, "0,2": {"display": "审签意见"}, "0,3": {"display": "日期"},
                    "1,0": {"display": "编制"}, "1,1": {"display": ""}, "1,2": {"display": ""}, "1,3": {"display": "2026-12-28"},
                    "2,0": {"display": "批准"}, "2,1": {"display": ""}, "2,2": {"display": ""}, "2,3": {"display": "2026-12-28"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("signoff_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "审签环节" in xml_s and "批准" in xml_s and "2026-12-28" in xml_s


def test_round24_qt_zorder_prefix_sheet_posneg_numfmt_and_doc_resettbl_cover_e2e():
    """第 24 轮全栈真运行态与真导出测试：Qt 角色重排 Z-Order 与批量改前缀、Excel 正负配色与数字格式真 .xlsx 反读、Word 清除表格式与封面分页真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 按视觉角色一键重排全页 Z-Order + 批量替换 objectName 前缀
const scr = new screenMod.ScreenDesigner({});
scr.renderCanvas = () => {};
scr.renderLayers = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 24,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "bg", type: "decoration", objectName: "u1_bg", title: "背景", x: 0, y: 0, w: 1280, h: 720, zIndex: 99, style: {} },
        { id: "dlg", type: "ctrl_dialog", objectName: "u1_dlg", title: "弹窗", x: 300, y: 120, w: 400, h: 260, zIndex: 2, style: {} },
        { id: "btn", type: "ctrl_button", objectName: "u1_btn", title: "按钮", x: 20, y: 20, w: 100, h: 36, zIndex: 5, style: {} },
        { id: "kpi", type: "kpi", objectName: "u1_mw", title: "出力", x: 20, y: 80, w: 180, h: 90, zIndex: 80, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const zr = scr.normalizeZOrderByLayerRole();
assert.equal(zr.total, 4);
const zBg = scr.widgets.find((w) => w.id === "bg").zIndex;
const zKpi = scr.widgets.find((w) => w.id === "kpi").zIndex;
const zBtn = scr.widgets.find((w) => w.id === "btn").zIndex;
const zDlg = scr.widgets.find((w) => w.id === "dlg").zIndex;
assert.ok(zBg < zKpi && zKpi < zBtn && zBtn < zDlg && zDlg >= 100);

const rn = scr.batchRenameObjectNamePrefix("u1_", "u2_", { onlySelected: false });
assert.equal(rn.renamedCount, 4);
assert.equal(scr.widgets.find((w) => w.id === "kpi").objectName, "u2_mw");
assert.equal(scr.widgets.find((w) => w.id === "btn").objectName, "u2_btn");

// 2. Excel 正负涨跌一键红绿配色 + 快捷数字格式预设
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 24,
  config: {
    sheets: [{
      name: "偏差",
      rows: 5,
      cols: 4,
      cells: {
        "0,0": { value: "项目" }, "0,1": { value: "同比偏差" }, "0,2": { value: "金额" },
        "1,0": { value: "发电" }, "1,1": { value: 12.5 },      "1,2": { value: 12345.6 },
        "2,0": { value: "线损" }, "2,1": { value: -3.2 },      "2,2": { value: 980 },
        "3,0": { value: "备品" }, "3,1": { value: 0 },         "3,2": { value: 500 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const pn = rpt._colorPositiveNegativeSelection("cn_finance");
assert.equal(pn.ok, true);
assert.equal(pn.coloredCount, 3);
assert.equal(rpt.sheet.cells["1,1"].style.color, "#DC2626"); // 正数红
assert.equal(rpt.sheet.cells["2,1"].style.color, "#16A34A"); // 负数绿
assert.equal(rpt.sheet.cells["3,1"].style.color, "#64748B"); // 零值灰

rpt.sel = { r1: 1, c1: 2, r2: 3, c2: 2 };
const nf = rpt._applyNumberFormatPreset("currency");
assert.equal(nf.ok, true);
assert.equal(rpt.sheet.cells["1,2"].style.format, "currency");
assert.equal(rpt.sheet.cells["1,2"].style.align, "right");

// 3. Word 清除静态表格杂乱格式还原干净网格 + 文首插入正式封面页（含分页符）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [{
    id: "t1",
    type: "table",
    staticGrid: {
      rows: 2,
      cols: 2,
      tblStyle: "zebra",
      cells: {
        "0,0": { display: "项", style: { bg: "#FF00FF", color: "#00FF00", fontSize: 19 } },
        "0,1": { display: "值", style: { bg: "#FFFF00" } },
        "1,0": { display: "负荷", style: { bg: "#123456", color: "#ABCDEF" } },
        "1,1": { display: "200", formula: "=SUM(ABOVE)", style: { bg: "#654321" } },
      },
    },
  }],
};
const rt = doc._resetStaticTableFormatting("t1");
assert.equal(rt.ok, true);
assert.equal(rt.cleanedCells, 4);
const g = doc.config.blocks[0].staticGrid;
assert.equal(g.tblStyle, "grid");
assert.equal(g.cells["0,0"].style.bg, "#F8FAFC");
assert.equal(g.cells["1,0"].style.bg, undefined);
assert.equal(g.cells["1,1"].formula, "=SUM(ABOVE)"); // 保留公式不丢

const cov = doc._insertFormalCoverPage({ title: "年度电力运行白皮书", subtitle: "2026 年度版", org: "运行中心", date: "2026年12月28日" });
assert.equal(cov.ok, true);
assert.equal(doc.config.blocks[1].text, "年度电力运行白皮书");
assert.equal(doc.config.blocks[5].type, "pagebreak");

console.log("ROUND24_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-24 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND24_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 正负字体色与 currency/number2 格式真 .xlsx 反读 + Word 封面分页真 .docx 反读
    r_out = render_report({
        "sheets": [{
            "name": "格式",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "项"}, "0,1": {"value": "涨跌"}, "0,2": {"value": "金额"},
                "1,0": {"value": "A"}, "1,1": {"value": 12.5, "style": {"color": "#DC2626", "bold": True, "format": "number2"}}, "1,2": {"value": 12345.6, "style": {"format": "currency"}},
                "2,0": {"value": "B"}, "2,1": {"value": -3.2, "style": {"color": "#16A34A", "bold": True, "format": "number2"}}, "2,2": {"value": 980, "style": {"format": "currency"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["B2"].font.color.rgb.endswith("DC2626")
    assert ws["B3"].font.color.rgb.endswith("16A34A")
    assert ws["B2"].number_format == "#,##0.00"
    assert "¥#,##0.00" in ws["C2"].number_format

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "c1", "type": "heading", "level": 1, "text": "年度电力运行白皮书", "align": "center"},
            {"id": "c2", "type": "paragraph", "text": "编制单位：运行中心", "align": "center"},
            {"id": "c3", "type": "pagebreak"},
            {"id": "p1", "type": "paragraph", "text": "正文第一章开始。"},
        ],
    }, {})
    docx_bytes = export_document_to_docx("cover_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "年度电力运行白皮书" in xml_s and 'w:type="page"' in xml_s


def test_round25_qt_fillh_cleanup_sheet_rulehl_clear_and_doc_rmempty_minmax_e2e():
    """第 25 轮全栈真运行态与真导出测试：Qt 铺满画布高与工程孤立资产清理、Excel 按条件高亮真 .xlsx 反读与清格式/批注、Word 删全部空段与表格极值标亮真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 等高平分铺满画布高度 + 工程孤立资产安全清理（孤立变量 + 断链联动 + 空壳子页 + switch_page 同步）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 25,
  config: {
    canvas: { width: 1280, height: 600 },
    vars: { used_v: 1, dead_v: 0 },
    interactions: [
      { id: "ix_ok", sourceId: "k1", signal: "click", slot: "switch_page", targetId: "__page__", params: { pageIndex: 2 } },
      { id: "ix_dead", sourceId: "deleted_btn", signal: "click", slot: "set_var", targetId: "", params: { varName: "used_v", value: 2 } },
    ],
    pages: [
      {
        name: "主屏",
        widgets: [
          { id: "k2", type: "kpi", title: "卡2", x: 30, y: 200, w: 220, h: 100, style: {} },
          { id: "k1", type: "kpi", title: "卡1", x: 20, y: 50, w: 220, h: 90, style: { bindVar: "used_v" } },
        ],
      },
      { name: "空壳页", widgets: [] },
      { name: "运行页", widgets: [{ id: "p3_w", type: "kpi", title: "运行指标", x: 20, y: 20, w: 200, h: 90, style: {} }] },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["k1", "k2"]);
const fh = scr.stretchSelectionToCanvasHeight({ margin: 20, gap: 10 });
assert.equal(fh.ok, true);
// usable = 600 - 40 - 10 = 550 -> 275, 275
const k1 = scr.widgets.find((w) => w.id === "k1");
const k2 = scr.widgets.find((w) => w.id === "k2");
assert.equal(k1.x, 20); assert.equal(k1.y, 20); assert.equal(k1.h, 275);
assert.equal(k2.x, 20); assert.equal(k2.y, 305); assert.equal(k2.h, 275);

const cln = scr.cleanupUnusedScreenAssets({ cleanVars: true, cleanBrokenIx: true, cleanEmptyPages: true });
assert.equal(cln.removedVars, 1);
assert.equal(cln.removedIx, 1);
assert.equal(cln.removedPages, 1);
assert.equal(scr.dashboard.config.vars.dead_v, undefined);
assert.equal(scr.dashboard.config.vars.used_v, 1);
assert.equal(scr.dashboard.config.pages.length, 2);
// 原 pageIndex=2 同步修正为 1
assert.equal(scr.dashboard.config.interactions[0].params.pageIndex, 1);

// 2. Excel 按条件规则快速高亮 + 清除格式（保留值/公式）& 清空批注
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 25,
  config: {
    sheets: [{
      name: "越限监测",
      rows: 5,
      cols: 3,
      cells: {
        "0,0": { value: "节点" }, "0,1": { value: "温度" },
        "1,0": { value: "甲" },   "1,1": { value: 95, comment: "高温预警" },
        "2,0": { value: "乙" },   "2,1": { value: 60 },
        "3,0": { value: "丙" },   "3,1": { value: 88, comment: "偏高" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const hr = rpt._highlightSelectionByRule("gte", 85, "red");
assert.equal(hr.ok, true);
assert.deepEqual(hr.cells, ["B2", "B4"]);
assert.equal(rpt.sheet.cells["1,1"].style.bg, "#FEE2E2");
assert.equal(rpt.sheet.cells["2,1"].style, undefined);

const cf = rpt._clearSelectionFormattingOnly();
assert.equal(cf.clearedCount, 2);
assert.equal(rpt.sheet.cells["1,1"].style, undefined);
assert.equal(rpt.sheet.cells["1,1"].value, 95); // 数值完整保留

const cc = rpt._clearSelectionComments();
assert.equal(cc.clearedCount, 2);
assert.equal(rpt.sheet.cells["1,1"].comment, undefined);

// 3. Word 删除全部纯空白段落（保护封面占位与书签）+ 静态表格数值列最大/最小值标亮（跳过表头与合计行）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "b_cov_sp1", type: "paragraph", text: "" },          // 封面占位段受保护
    { id: "p_bm", type: "paragraph", text: "", bookmark: "k" }, // 书签段受保护
    { id: "p_e1", type: "paragraph", text: "   " },             // 删除
    { id: "p_ok", type: "paragraph", text: "有效正文" },
    { id: "p_e2", type: "paragraph", text: "" },                // 删除
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 5,
        cols: 2,
        cells: {
          "0,0": { display: "机组" }, "0,1": { display: "出力" },
          "1,0": { display: "1#" },   "1,1": { display: "120" },
          "2,0": { display: "2#" },   "2,1": { display: "360" },
          "3,0": { display: "3#" },   "3,1": { display: "85" },
          "4,0": { display: "合计" }, "4,1": { display: "565", formula: "=SUM(ABOVE)" },
        },
      },
    },
  ],
};
const re = doc._removeAllEmptyParagraphs();
assert.equal(re.removedCount, 2);
assert.equal(doc.config.blocks.length, 4);

const mm = doc._highlightTableColMinMax("t1", 1);
assert.equal(mm.ok, true);
assert.equal(mm.maxVal, 360);
assert.equal(mm.minVal, 85);
assert.deepEqual(mm.maxRows, [2]);
assert.deepEqual(mm.minRows, [3]);
const tg = doc.config.blocks.find((b) => b.id === "t1").staticGrid;
assert.equal(tg.cells["2,1"].style.bg, "#DCFCE7");
assert.equal(tg.cells["3,1"].style.bg, "#FEE2E2");
assert.equal(tg.cells["4,1"].style, undefined); // 合计行未误标

console.log("ROUND25_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-25 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND25_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 条件高亮真 .xlsx 底色反读 + Word 表格极值标亮真 .docx 底纹反读
    r_out = render_report({
        "sheets": [{
            "name": "规则",
            "rows": 2, "cols": 2,
            "cells": {
                "0,0": {"value": "节点"}, "0,1": {"value": "温度"},
                "1,0": {"value": "甲"}, "1,1": {"value": 95, "style": {"bg": "#FEE2E2", "color": "#B91C1C", "bold": True}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["B2"].fill.start_color.rgb.endswith("FEE2E2")
    assert ws["B2"].font.color.rgb.endswith("B91C1C")

    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "极值表",
            "staticGrid": {
                "rows": 3, "cols": 2,
                "cells": {
                    "0,0": {"display": "机组"}, "0,1": {"display": "出力"},
                    "1,0": {"display": "2#"}, "1,1": {"display": "360", "style": {"bg": "#DCFCE7", "color": "#15803D", "bold": True}},
                    "2,0": {"display": "3#"}, "2,1": {"display": "85", "style": {"bg": "#FEE2E2", "color": "#B91C1C", "bold": True}},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("minmax_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert 'w:fill="DCFCE7"' in xml_s and 'w:fill="FEE2E2"' in xml_s


def test_round26_qt_i18n_stack_sheet_serial_padzero_and_doc_indexcol_fw2hw_e2e():
    """第 26 轮全栈真运行态与真导出测试：Qt 文案导出/回填与零间距紧贴、Excel 序号列与编码左补零真 .xlsx 反读、Word 表格序号列真 .docx 反读与全角英数字转半角"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 可翻译文本导出/回填 JSON + 水平/垂直零间距紧贴堆叠
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 26,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [
      {
        name: "总控台",
        widgets: [
          { id: "w_a", type: "kpi", title: "有功负荷", text: "220.5", x: 100, y: 80, w: 180, h: 90, style: { unit: "MW" } },
          { id: "w_b", type: "ctrl_button", title: "下发指令", text: "{{vars.cmd}}", okText: "确认执行", x: 350, y: 120, w: 140, h: 60, style: {} },
          { id: "w_c", type: "kpi", title: "频率监测", x: 600, y: 40, w: 160, h: 70, style: {} },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
const exp = scr.exportScreenTextsMap();
assert.equal(exp.entries["page[0].name"], "总控台");
assert.equal(exp.entries["w:w_a.title"], "有功负荷");
assert.equal(exp.entries["w:w_a.style.unit"], "MW");
assert.equal(exp.entries["w:w_b.okText"], "确认执行");
// 纯数字与纯模板变量不进入翻译字典
assert.equal(exp.entries["w:w_a.text"], undefined);
assert.equal(exp.entries["w:w_b.text"], undefined);

const imp = scr.importScreenTextsMap({
  entries: {
    "page[0].name": "Control Hub",
    "w:w_a.title": "Active Load",
    "w:w_b.okText": "Execute",
    "w:nonexist.title": "Ignored",
  },
});
assert.equal(imp.ok, true);
assert.equal(imp.updatedCount, 3);
assert.deepEqual(imp.unknownKeys, ["w:nonexist.title"]);
assert.equal(scr.pages[0].name, "Control Hub");
assert.equal(scr.widgets.find((w) => w.id === "w_a").title, "Active Load");
assert.equal(scr.widgets.find((w) => w.id === "w_b").okText, "Execute");

scr.multiSelected = new Set(["w_a", "w_b", "w_c"]);
const sh = scr.stackSelectionTightly("horizontal");
assert.equal(sh.ok, true);
assert.equal(sh.totalSpan, 180 + 140 + 160);
const wa = scr.widgets.find((w) => w.id === "w_a");
const wb = scr.widgets.find((w) => w.id === "w_b");
const wc = scr.widgets.find((w) => w.id === "w_c");
assert.equal(wa.x, 100); assert.equal(wa.y, 80);
assert.equal(wb.x, 280); assert.equal(wb.y, 80);
assert.equal(wc.x, 420); assert.equal(wc.y, 80);

const sv = scr.stackSelectionTightly("vertical");
assert.equal(sv.ok, true);
assert.equal(sv.totalSpan, 90 + 60 + 70);
assert.equal(wa.y, 80);
assert.equal(wb.y, 170);
assert.equal(wc.y, 230);

// 2. Excel 最左侧插入递增序号列 + 选区编码左补零定长规整
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 26,
  config: {
    sheets: [{
      name: "台账",
      rows: 5,
      cols: 3,
      colWidths: { "0": 110, "1": 100 },
      merges: [{ r1: 0, c1: 0, r2: 0, c2: 0 }],
      cells: {
        "0,0": { value: "设备编码", style: { bold: true, bg: "#EFF6FF" } },
        "0,1": { value: "名称", style: { bold: true } },
        "1,0": { value: 7 },
        "1,1": { value: "1#主变" },
        "2,0": { value: "42" },
        "2,1": { value: "2#主变" },
        "3,0": { value: "=SUM(A2:A3)" },
        "3,1": { value: "公式保护" },
        "4,0": { value: "合计" },
        "4,1": { value: "2台" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 1 };
const ser = rpt._insertSerialNoColumn();
assert.equal(ser.ok, true);
assert.equal(ser.headerAdded, true);
assert.equal(ser.count, 3);
assert.equal(ser.skippedSummary, true);
assert.equal(rpt.sheet.cells["0,0"].value, "序号");
assert.equal(rpt.sheet.cells["1,0"].value, 1);
assert.equal(rpt.sheet.cells["2,0"].value, 2);
assert.equal(rpt.sheet.cells["3,0"].value, 3);
assert.equal(rpt.sheet.cells["4,0"].value, ""); // 合计行留空
assert.equal(rpt.sheet.cells["1,1"].value, 7);  // 原列整体右移
assert.equal(rpt.sheet.merges[0].c1, 1);

// 对原编码列（现第 1 列）执行 5 位左补零 + 前缀
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 };
const pz = rpt._padSelectionLeadingZeros(5, { prefix: "EQ-" });
assert.equal(pz.ok, true);
assert.equal(pz.updatedCount, 2);
assert.equal(rpt.sheet.cells["0,1"].value, "设备编码"); // 表头不改
assert.equal(rpt.sheet.cells["1,1"].value, "EQ-00007");
assert.equal(rpt.sheet.cells["1,1"].style.format, "text");
assert.equal(rpt.sheet.cells["2,1"].value, "EQ-00042");
assert.equal(rpt.sheet.cells["2,1"].style.format, "text");
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)"); // 公式同步偏移且不受补零破坏

// 3. Word 静态表格最左侧插入序号列 + 全文与表格全角英数字转标准半角
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    {
      id: "p1",
      type: "paragraph",
      text: "２０２６年度ＡＢＣ－１２３运行报告，详见（第１章）；指标：#{Ａ１_VAL}。",
    },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 4,
        cols: 2,
        colWidths: [180, 180],
        merges: [{ r1: 3, c1: 0, r2: 3, c2: 1 }],
        cells: {
          "0,0": { display: "站点", style: { bold: true, bg: "#EFF6FF" } }, "0,1": { display: "编号", style: { bold: true } },
          "1,0": { display: "东区变" }, "1,1": { display: "ＳＴ－０１" },
          "2,0": { display: "西区变" }, "2,1": { display: "ＳＴ－０２" },
          "3,0": { display: "合计" },   "3,1": { display: "" },
        },
      },
    },
  ],
};
const fw = doc._normalizeFullwidthAlnum();
assert.equal(fw.changedBlocks, 2);
assert.ok(fw.convertedChars >= 16);
// 全角英数字已转半角，中文标点（，。（）；）与 #{Ａ１_VAL} 完好受保护
assert.equal(doc.config.blocks[0].text, "2026年度ABC－123运行报告，详见（第1章）；指标：#{Ａ１_VAL}。");
assert.equal(doc.config.blocks[1].staticGrid.cells["1,1"].display, "ST－01");
assert.equal(doc.config.blocks[1].staticGrid.cells["2,1"].display, "ST－02");

const ic = doc._insertStaticTableIndexCol("t1");
assert.equal(ic.ok, true);
assert.equal(ic.cols, 3);
assert.equal(ic.numberedRows, 2);
assert.equal(ic.skippedSummary, true);
const g = doc.config.blocks[1].staticGrid;
assert.equal(Object.keys(g.colWidths).length, 3);
assert.equal(g.merges[0].c1, 1);
assert.equal(g.merges[0].c2, 2);
assert.equal(g.cells["0,0"].display, "序号");
assert.equal(g.cells["1,0"].display, "1");
assert.equal(g.cells["2,0"].display, "2");
assert.equal(g.cells["3,0"].display, "");
assert.equal(g.cells["1,2"].display, "ST－01");

// 命令面板三端均收录第 26 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("texts_i18n_io") && scrIds.includes("stack_tight_h") && scrIds.includes("stack_tight_v"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("insert_serial_col") && shIds.includes("pad_leading_zeros"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("fullwidth_alnum") && docIds.includes("tbl_insert_index_col"));

console.log("ROUND26_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-26 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND26_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 补零定长前导零真 .xlsx 反读（必须保留文本前导零且格式为 "@"）
    r_out = render_report({
        "sheets": [{
            "name": "编码表",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "序号"}, "0,1": {"value": "纯数字补零"}, "0,2": {"value": "前缀编码"},
                "1,0": {"value": 1}, "1,1": {"value": "0007", "style": {"format": "text"}}, "1,2": {"value": "EQ-00007", "style": {"format": "text"}},
                "2,0": {"value": 2}, "2,1": {"value": "0042", "style": {"format": "text"}}, "2,2": {"value": "EQ-00042", "style": {"format": "text"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["B2"].value == "0007" and ws["B2"].number_format == "@"
    assert ws["B3"].value == "0042" and ws["B3"].number_format == "@"
    assert ws["C2"].value == "EQ-00007" and ws["C2"].number_format == "@"

    # 5. Word 表格插入序号列（含右移合并区）真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "带序号台账",
            "staticGrid": {
                "rows": 3, "cols": 3,
                "colWidths": [48, 160, 160],
                "merges": [{"r1": 2, "c1": 1, "r2": 2, "c2": 2}],
                "cells": {
                    "0,0": {"display": "序号", "style": {"bold": True, "align": "center"}},
                    "0,1": {"display": "站点", "style": {"bold": True}},
                    "0,2": {"display": "编号", "style": {"bold": True}},
                    "1,0": {"display": "1", "style": {"align": "center"}},
                    "1,1": {"display": "东区变"},
                    "1,2": {"display": "ST-01"},
                    "2,0": {"display": ""},
                    "2,1": {"display": "合计：1站"},
                    "2,2": {"display": ""},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("indexcol_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "序号" in xml_s and "ST-01" in xml_s and 'w:gridSpan w:val="2"' in xml_s


def test_round27_qt_array_morph_sheet_concat_rev_and_doc_headings_numfmt_e2e():
    """第 27 轮全栈真运行态与真导出测试：Qt N×M 阵列克隆与原地无损转换类型、Excel 多列拼接与行序反转真 .xlsx 反读、Word 标题整体升降级与表格数值格式真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt N×M 等距阵列克隆（智能递增标题与唯一 objectName）+ 原地无损转换类型（保留 ID、绑定与 Signal-Slot 联动）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 27,
  config: {
    canvas: { width: 1920, height: 1080 },
    interactions: [
      { id: "ix_keep", sourceId: "ch_1", signal: "click", slot: "set_var", targetId: "", params: { varName: "sel_unit", value: "1#" } },
    ],
    pages: [{
      name: "主屏",
      widgets: [
        { id: "card_1", type: "kpi", title: "1# 机组负荷", objectName: "kpi_unit_1", x: 40, y: 50, w: 200, h: 100, style: {} },
        { id: "ch_1", type: "line", title: "负荷趋势", dataset: "ds_load", xField: "ts", yField: "mw", x: 40, y: 320, w: 500, h: 260, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "card_1";
const arr = scr.duplicateWidgetAsArray(2, 2, { gapX: 20, gapY: 10, autoNumber: true });
assert.equal(arr.ok, true);
assert.equal(arr.createdCount, 3);
assert.equal(arr.totalCount, 4);
const copies = scr.widgets.filter((w) => arr.ids.includes(w.id));
assert.deepEqual(copies.map((w) => w.title), ["1# 机组负荷", "2# 机组负荷", "3# 机组负荷", "4# 机组负荷"]);
assert.equal(copies[1].x, 40 + 200 + 20);
assert.equal(copies[2].y, 50 + 100 + 10);
assert.equal(new Set(copies.map((w) => w.objectName)).size, 4);

// 原地无损把折线图 ch_1 转换为柱状图 bar
scr.multiSelected = new Set(["ch_1"]);
scr.selectedId = "ch_1";
const mph = scr.morphSelectedWidgetType("bar");
assert.equal(mph.ok, true);
assert.equal(mph.count, 1);
const ch1 = scr.widgets.find((w) => w.id === "ch_1");
assert.equal(ch1.type, "bar");
assert.equal(ch1.dataset, "ds_load");
assert.equal(ch1.xField, "ts");
assert.equal(ch1.yField, "mw");
assert.equal(scr.dashboard.config.interactions[0].sourceId, "ch_1");

// 2. Excel 多列按分隔符拼接 + 行序上下反转（保留首行表头与批注）
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 27,
  config: {
    sheets: [{
      name: "运维记录",
      rows: 4,
      cols: 4,
      cells: {
        "0,0": { value: "日期" }, "0,1": { value: "厂站" }, "0,2": { value: "间隔" },
        "1,0": { value: "2026-03", comment: "最新" }, "1,1": { value: "东区变" }, "1,2": { value: "110kV甲线" },
        "2,0": { value: "2026-02" }, "2,1": { value: "西区变" }, "2,2": { value: "220kV乙线" },
        "3,0": { value: "2026-01", comment: "期初" }, "3,1": { value: "南区变" }, "3,2": { value: "" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 行序上下反转（保留首行表头）
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 2 };
const rv = rpt._reverseSelectionRows();
assert.equal(rv.ok, true);
assert.equal(rv.keptHeader, true);
assert.equal(rv.reversedRows, 3);
assert.equal(rpt.sheet.cells["0,0"].value, "日期");
assert.equal(rpt.sheet.cells["1,0"].value, "2026-01");
assert.equal(rpt.sheet.cells["1,0"].comment, "期初");
assert.equal(rpt.sheet.cells["3,0"].value, "2026-03");
assert.equal(rpt.sheet.cells["3,0"].comment, "最新");

// 拼接第 1~2 列（厂站 + 间隔）追加到第 3 列
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const cc = rpt._concatSelectionColumns(" / ", { mode: "append" });
assert.equal(cc.ok, true);
assert.equal(cc.dstCol, 3);
assert.equal(rpt.sheet.cells["0,3"].value, "厂站 / 间隔");
assert.equal(rpt.sheet.cells["1,3"].value, "南区变"); // 空单元格不产生尾随分隔符
assert.equal(rpt.sheet.cells["3,3"].value, "东区变 / 110kV甲线");

// 3. Word 章节/全文标题整体升/降级 + 静态表格数值列千分位与百分比格式规整
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章 总览" },
    { id: "h2", type: "heading", level: 2, text: "1.1 指标" },
    { id: "p1", type: "paragraph", text: "正文内容" },
    { id: "h3", type: "heading", level: 1, text: "第二章 附录" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 4,
        cols: 3,
        cells: {
          "0,0": { display: "项目" }, "0,1": { display: "电量" }, "0,2": { display: "达成率" },
          "1,0": { display: "A" },    "1,1": { display: "1234.5", value: "1234.5" }, "1,2": { display: "0.852", value: "0.852" },
          "2,0": { display: "B" },    "2,1": { display: "98765.432", value: "98765.432" }, "2,2": { display: "0.964", value: "0.964" },
          "3,0": { display: "合计" }, "3,1": { display: "100000", formula: "=SUM(ABOVE)" }, "3,2": { display: "-" },
        },
      },
    },
  ],
};
// 仅对第一章及其子标题（h1, h2）整体降 1 级，不影响第二章 h3
doc.selectedBlockId = "h1";
const sh = doc._shiftHeadingsLevel(1, "section");
assert.equal(sh.ok, true);
assert.equal(sh.changedCount, 2);
assert.equal(doc.config.blocks[0].level, 2);
assert.equal(doc.config.blocks[1].level, 3);
assert.equal(doc.config.blocks[3].level, 1);

const f1 = doc._formatStaticTableColNumbers("t1", 1, "comma2");
assert.equal(f1.ok, true);
assert.equal(f1.formattedCount, 2); // 跳过表头与公式合计行
const g = doc.config.blocks[4].staticGrid;
assert.equal(g.cells["1,1"].display, "1,234.50");
assert.equal(g.cells["2,1"].display, "98,765.43");
assert.equal(g.cells["1,1"].style.align, "right");
assert.equal(g.cells["3,1"].display, "100000"); // 公式格未篡改

const f2 = doc._formatStaticTableColNumbers("t1", 2, "percent1");
assert.equal(f2.ok, true);
assert.equal(g.cells["1,2"].display, "85.2%");
assert.equal(g.cells["2,2"].display, "96.4%");

// 命令面板三端均收录第 27 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("duplicate_array") && scrIds.includes("morph_widget"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("concat_cols") && shIds.includes("reverse_rows"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("shift_headings") && docIds.includes("tbl_fmt_col_nums"));

console.log("ROUND27_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-27 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND27_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 反转行序+多列拼接真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "拼接反转",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "日期"}, "0,1": {"value": "组合键"}, "0,2": {"value": "备注"},
                "1,0": {"value": "2026-01", "comment": "期初"}, "1,1": {"value": "南区变", "style": {"format": "text"}}, "1,2": {"value": "正序首行"},
                "2,0": {"value": "2026-03"}, "2,1": {"value": "东区变 / 110kV甲线", "style": {"format": "text"}}, "2,2": {"value": "正序末行"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["A2"].value == "2026-01" and ws["A2"].comment is not None and "期初" in ws["A2"].comment.text
    assert ws["B3"].value == "东区变 / 110kV甲线"

    # 5. Word 标题降级与表格千分位格式真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "h1", "type": "heading", "level": 2, "text": "第一章 总览"},
            {"id": "h2", "type": "heading", "level": 3, "text": "1.1 指标"},
            {
                "id": "t1", "type": "table", "title": "千分位表",
                "staticGrid": {
                    "rows": 2, "cols": 2,
                    "cells": {
                        "0,0": {"display": "项目"}, "0,1": {"display": "电量"},
                        "1,0": {"display": "A"}, "1,1": {"display": "1,234.50", "style": {"align": "right"}},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round27_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "Heading2" in xml_s and "Heading3" in xml_s and "1,234.50" in xml_s


def test_round28_qt_wrap_tabs_rebind_sheet_split_toc_and_doc_captions_brackets_e2e():
    """第 28 轮全栈真运行态与真导出测试：Qt 封装 QTabWidget 与跨页批量换字段名、Excel 拆分数值+单位与工作簿目录索引表真 .xlsx 反读、Word 图表题注按序重编与混用括号对称规范真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 封装多选组件为 ctrl_tab_container + 跨子页批量重绑定字段名
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 28,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [
      {
        name: "总览页",
        widgets: [
          { id: "c1", type: "line", title: "有功趋势", dataset: "ds_p", xField: "ts", yField: "power_kw", yFields: ["power_kw", "reactive_kvar"], x: 40, y: 60, w: 420, h: 240, style: {} },
          { id: "c2", type: "bar", title: "负荷对比", dataset: "ds_p", xField: "ts", yField: "power_kw", x: 500, y: 60, w: 400, h: 240, style: {} },
        ],
      },
      {
        name: "明细页",
        widgets: [
          { id: "t1", type: "table", title: "明细表", dataset: "ds_p", columns: ["ts", { field: "power_kw", label: "功率" }], x: 20, y: 20, w: 600, h: 300, style: {} },
          { id: "o1", type: "kpi", title: "其他源", dataset: "ds_other", valueField: "power_kw", x: 640, y: 20, w: 200, h: 100, style: {} },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["c1", "c2"]);
const wt = scr.wrapSelectionAsTabContainer({ title: "运行曲线页签" });
assert.equal(wt.ok, true);
assert.equal(wt.tabCount, 2);
const tabBox = scr.widgets.find((w) => w.id === wt.containerId);
assert.equal(tabBox.type, "ctrl_tab_container");
assert.equal(tabBox.style.tabs.length, 2);
assert.equal(tabBox.style.tabs[0].label, "有功趋势");
assert.equal(tabBox.style.tabs[1].label, "负荷对比");
assert.equal(tabBox.style.activeTab, "tab_1");
const wC1 = scr.widgets.find((w) => w.id === "c1");
const wC2 = scr.widgets.find((w) => w.id === "c2");
assert.equal(wC1.parentId, wt.containerId);
assert.equal(wC1.parentTab, "tab_1");
assert.equal(wC2.parentId, wt.containerId);
assert.equal(wC2.parentTab, "tab_2");

// 限定 ds_p 跨两页批量把 power_kw 重绑定为 active_mw，不误伤 ds_other
const rb = scr.batchRebindFieldName("power_kw", "active_mw", { dataset: "ds_p" });
assert.equal(rb.ok, true);
assert.equal(rb.fieldHits, 4); // c1.yField + c1.yFields[0] + c2.yField + t1.columns[1].field
assert.equal(wC1.yField, "active_mw");
assert.deepEqual(wC1.yFields, ["active_mw", "reactive_kvar"]);
assert.equal(wC2.yField, "active_mw");
assert.equal(scr.pages[1].widgets[0].columns[1].field, "active_mw");
assert.equal(scr.pages[1].widgets[1].valueField, "power_kw"); // 其他数据集受保护

// 2. Excel 拆分「数值+单位」为纯数值列与单位列 + 跨工作表生成/刷新「目录」总览表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 28,
  config: {
    sheets: [
      {
        name: "负荷台账",
        rows: 5,
        cols: 4,
        cells: {
          "0,0": { value: "出力读数", style: { bold: true } },
          "1,0": { value: "220.5 MW" },
          "2,0": { value: "1,250 kWh" },
          "3,0": { value: "48.2℃" },
          "4,0": { value: "=SUM(B2:B4)" },
        },
      },
      {
        name: "电量汇总",
        rows: 3,
        cols: 2,
        cells: {
          "0,0": { value: "月份" }, "0,1": { value: "电量" },
          "1,0": { value: "1月" },  "1,1": { value: 100 },
        },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const sp = rpt._splitNumberAndUnitColumn();
assert.equal(sp.ok, true);
assert.equal(sp.splitCount, 3);
assert.equal(rpt.sheet.cells["0,1"].value, "出力读数(数值)");
assert.equal(rpt.sheet.cells["0,2"].value, "单位");
assert.strictEqual(rpt.sheet.cells["1,1"].value, 220.5);
assert.equal(rpt.sheet.cells["1,2"].value, "MW");
assert.strictEqual(rpt.sheet.cells["2,1"].value, 1250);
assert.equal(rpt.sheet.cells["2,2"].value, "kWh");
assert.strictEqual(rpt.sheet.cells["3,1"].value, 48.2);
assert.equal(rpt.sheet.cells["3,2"].value, "℃");
assert.equal(rpt.sheet.cells["4,0"].value, "=SUM(B2:B4)"); // 公式未篡改

const toc = rpt._buildWorkbookTocSheet();
assert.equal(toc.ok, true);
assert.equal(toc.sheetCount, 2);
assert.equal(rpt.report.config.sheets[0].name, "目录");
assert.equal(rpt.report.config.sheets[0].cells["1,1"].value, "负荷台账");
assert.equal(rpt.report.config.sheets[0].cells["2,1"].value, "电量汇总");
assert.equal(rpt.report.config.sheets[0].cells["3,1"].value, "合计");

// 3. Word 图表题注按序重编号 + 全文中文混用括号对称规范化
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "运行负荷(详见表1)稳定在220(MW)，参考（附录A)及(ISO 9001)，变量：#{ds(参数)}。" },
    { id: "t1", type: "table", title: "表 5 · 机组出力明细", autoCaption: false, staticGrid: { rows: 2, cols: 2, cells: { "0,0": { display: "项(含税)" }, "0,1": { display: "值(kV)" }, "1,0": { display: "甲" }, "1,1": { display: "110" } } } },
    { id: "ch1", type: "chart", title: "图 9：负荷曲线", autoCaption: false },
    { id: "img1", type: "image", caption: "Fig. 4 站区全景", autoCaption: false },
    { id: "t2", type: "table", title: "Table 8 损耗汇总", autoCaption: false, staticGrid: { rows: 1, cols: 1, cells: { "0,0": { display: "OK" } } } },
  ],
};
const cap = doc._autoNumberCaptions();
assert.equal(cap.ok, true);
assert.equal(cap.tables, 2);
assert.equal(cap.figures, 2);
assert.equal(doc.config.blocks[1].title, "机组出力明细");
assert.equal(doc.config.blocks[1].caption, "表 1 · 机组出力明细");
assert.equal(doc.config.blocks[1].autoCaption, true);
assert.equal(doc.config.blocks[2].caption, "图 1 · 负荷曲线");
assert.equal(doc.config.blocks[3].caption, "图 2 · 站区全景");
assert.equal(doc.config.blocks[4].caption, "表 2 · 损耗汇总");

const brk = doc._normalizeMixedBrackets();
assert.equal(brk.changedBlocks, 2);
assert.equal(brk.fixedCount, 3);
// 中文/混用括号已对称规范，纯英文单位 (MW)、(ISO 9001)、(kV) 与 #{ds(参数)} 受保护
assert.equal(doc.config.blocks[0].text, "运行负荷（详见表1）稳定在220(MW)，参考（附录A）及(ISO 9001)，变量：#{ds(参数)}。");
assert.equal(doc.config.blocks[1].staticGrid.cells["0,0"].display, "项（含税）");
assert.equal(doc.config.blocks[1].staticGrid.cells["0,1"].display, "值(kV)");

// 命令面板三端均收录第 28 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("wrap_tabs") && scrIds.includes("rebind_field"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("split_num_unit") && shIds.includes("build_wb_toc"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("auto_num_captions") && docIds.includes("norm_mixed_brackets"));

console.log("ROUND28_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-28 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND28_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 拆出纯数值列求和 + 目录表真 .xlsx 反读
    r_out = render_report({
        "sheets": [
            {
                "name": "目录",
                "rows": 3, "cols": 3,
                "cells": {
                    "0,0": {"value": "序号"}, "0,1": {"value": "工作表名称"}, "0,2": {"value": "有效行数"},
                    "1,0": {"value": 1}, "1,1": {"value": "负荷台账"}, "1,2": {"value": 4},
                },
            },
            {
                "name": "负荷台账",
                "rows": 4, "cols": 3,
                "cells": {
                    "0,0": {"value": "原文"}, "0,1": {"value": "数值"}, "0,2": {"value": "单位"},
                    "1,0": {"value": "220.5 MW"}, "1,1": {"value": 220.5}, "1,2": {"value": "MW"},
                    "2,0": {"value": "129.5 MW"}, "2,1": {"value": 129.5}, "2,2": {"value": "MW"},
                    "3,0": {"value": "合计"}, "3,1": {"value": "=SUM(B2:B3)"}, "3,2": {"value": "MW"},
                },
            },
        ]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=False)
    assert wb.sheetnames == ["目录", "负荷台账"]
    assert wb["目录"]["B2"].value == "负荷台账"
    assert wb["负荷台账"]["B2"].value == 220.5
    assert float(r_out["sheets"][1]["cells"]["3,1"]["display"]) == 350.0

    # 5. Word 重编题注与规范括号真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "运行负荷（详见表1）稳定在220(MW)。"},
            {
                "id": "t1", "type": "table", "title": "机组出力明细", "caption": "表 1 · 机组出力明细", "autoCaption": True,
                "staticGrid": {"rows": 2, "cols": 2, "cells": {"0,0": {"display": "项（含税）"}, "0,1": {"display": "值(kV)"}, "1,0": {"display": "甲"}, "1,1": {"display": "110"}}},
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round28_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "运行负荷（详见表1）稳定在220(MW)。" in xml_s
    assert "项（含税）" in xml_s and "值(kV)" in xml_s


def test_round29_qt_varform_transform_sheet_extract_series_and_doc_subtotals_cmtsum_e2e():
    """第 29 轮全栈真运行态与真导出测试：Qt 内存变量自动生成双列表单与批量微调尺寸、Excel 混合文本提取与等差/月份序列真 .xlsx 反读、Word 分组小计行与批注跟踪表真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 从内存变量一键生成双列 QFormLayout 参数面板 + 多选组件批量像素微调与统一尺寸
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 29,
  config: {
    canvas: { width: 1280, height: 720 },
    vars: { target_mw: 220, auto_agc: true },
    varSchema: [
      { name: "dispatch_mode", label: "调度模式", type: "string", default: "经济调度", options: ["经济调度", "调峰模式"] },
      { name: "auto_agc", label: "AGC自动", type: "boolean", default: true },
    ],
    pages: [{
      name: "参数页",
      widgets: [
        { id: "k1", type: "kpi", title: "卡1", x: 100, y: 50, w: 200, h: 90, style: {} },
        { id: "k2", type: "kpi", title: "卡2", x: 320, y: 50, w: 180, h: 110, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const gf = scr.generateFormFromMemoryVars({ title: "运行参数配置" });
assert.equal(gf.ok, true);
assert.equal(gf.fieldCount, 3); // dispatch_mode, auto_agc, target_mw
const box = scr.widgets.find((w) => w.id === gf.containerId);
assert.equal(box.type, "ctrl_group_box");
const children = scr.widgets.filter((w) => w.parentId === gf.containerId);
const ctrls = children.filter((w) => w.type !== "text");
assert.equal(ctrls.length, 3);
assert.equal(ctrls.find((c) => c.style.bindVar === "dispatch_mode").type, "ctrl_select");
assert.equal(ctrls.find((c) => c.style.bindVar === "auto_agc").type, "ctrl_switch");
assert.equal(ctrls.find((c) => c.style.bindVar === "target_mw").type, "ctrl_input");

// 批量像素微调：k1/k2 整体右移 20px、统一高度为 120px
scr.multiSelected = new Set(["k1", "k2"]);
const bt = scr.batchTransformSelection({ dx: 20, dy: -10, setH: 120 });
assert.equal(bt.ok, true);
assert.equal(bt.count, 2);
assert.equal(scr.widgets.find((w) => w.id === "k1").x, 120);
assert.equal(scr.widgets.find((w) => w.id === "k1").y, 40);
assert.equal(scr.widgets.find((w) => w.id === "k1").h, 120);
assert.equal(scr.widgets.find((w) => w.id === "k2").x, 340);
assert.equal(scr.widgets.find((w) => w.id === "k2").h, 120);

// 2. Excel 混合文本智能提取 + 选区等差/月份/季度序列填充
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 29,
  config: {
    sheets: [{
      name: "清洗",
      rows: 6,
      cols: 5,
      cells: {
        "0,0": { value: "告警原文" },
        "1,0": { value: "主变温度异常：82.5℃（上限75）" },
        "2,0": { value: "#3机组出力 120.5MW（满发）" },
        "3,0": { value: "母线电压：112kV（正常）" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const exNum = rpt._extractFromSelectionText("number");
assert.equal(exNum.ok, true);
assert.equal(exNum.extractedCount, 3);
assert.strictEqual(rpt.sheet.cells["1,1"].value, 82.5);
assert.strictEqual(rpt.sheet.cells["2,1"].value, 3); // 首个纯数值
assert.strictEqual(rpt.sheet.cells["3,1"].value, 112);

rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const exBrk = rpt._extractFromSelectionText("brackets");
assert.equal(exBrk.ok, true);
assert.equal(rpt.sheet.cells["1,1"].value, "上限75");
assert.equal(rpt.sheet.cells["2,1"].value, "满发");

// 按月递增序列（跨年 2026-11 -> 2027-02）
rpt.sel = { r1: 1, c1: 2, r2: 4, c2: 2 };
const fsM = rpt._fillSeriesInSelection({ type: "month", start: "2026-11", step: 1 });
assert.equal(fsM.ok, true);
assert.deepEqual(fsM.values, ["2026-11", "2026-12", "2027-01", "2027-02"]);
assert.equal(rpt.sheet.cells["4,2"].value, "2027-02");

// 季度递增序列
rpt.sel = { r1: 1, c1: 3, r2: 4, c2: 3 };
const fsQ = rpt._fillSeriesInSelection({ type: "quarter", start: "2026Q3", step: 1 });
assert.equal(fsQ.ok, true);
assert.deepEqual(fsQ.values, ["2026Q3", "2026Q4", "2027Q1", "2027Q2"]);

// 3. Word 静态表格按首列分组插入小计行 + 全文批注汇总生成文末「审阅意见跟踪表」
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    {
      id: "p1",
      type: "paragraph",
      text: "一季度电厂负荷运行平稳，各片区指标均达成预期。",
      comments: [
        { author: "张总工", text: "请补充同期同比增幅数据", resolved: false },
        { author: "李校核", text: "表内单位已核实无误", resolved: true },
      ],
    },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 6,
        cols: 3,
        cells: {
          "0,0": { display: "片区" }, "0,1": { display: "站点" }, "0,2": { display: "电量" },
          "1,0": { display: "东区" }, "1,1": { display: "东A站" }, "1,2": { display: "120", value: "120" },
          "2,0": { display: "东区" }, "2,1": { display: "东B站" }, "2,2": { display: "180", value: "180" },
          "3,0": { display: "西区" }, "3,1": { display: "西A站" }, "3,2": { display: "250", value: "250" },
          "4,0": { display: "西区" }, "4,1": { display: "西B站" }, "4,2": { display: "150", value: "150" },
          "5,0": { display: "合计" }, "5,1": { display: "" },      "5,2": { display: "700", value: "700" },
        },
      },
    },
  ],
};
const gs = doc._insertStaticTableGroupSubtotals("t1", 0);
assert.equal(gs.ok, true);
assert.equal(gs.insertedRows, 2);
assert.equal(gs.totalRows, 8);
const tg = doc.config.blocks[1].staticGrid;
assert.equal(tg.cells["3,0"].display, "东区 小计");
assert.equal(tg.cells["3,2"].display, "300");
assert.equal(tg.cells["3,2"].style.bg, "#F1F5F9");
assert.equal(tg.cells["6,0"].display, "西区 小计");
assert.equal(tg.cells["6,2"].display, "400");
assert.equal(tg.cells["7,0"].display, "合计"); // 保留原总计行在末尾

const cs = doc._insertCommentsSummaryTable();
assert.equal(cs.ok, true);
assert.equal(cs.count, 2);
const cTbl = doc.config.blocks[doc.config.blocks.length - 1];
assert.equal(cTbl.type, "table");
assert.equal(cTbl.staticGrid.rows, 3);
assert.equal(cTbl.staticGrid.cells["1,2"].display, "张总工");
assert.equal(cTbl.staticGrid.cells["1,4"].display, "待处理");
assert.equal(cTbl.staticGrid.cells["2,4"].display, "已关闭");

// 命令面板三端均收录第 29 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_var_form") && scrIds.includes("batch_transform"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("extract_from_text") && shIds.includes("fill_series"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_group_subtotals") && docIds.includes("comments_summary_tbl"));

console.log("ROUND29_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-29 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND29_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 混合文本提取纯数值 + 月份序列真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "清洗结果",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "月份"}, "0,1": {"value": "提取数值"}, "0,2": {"value": "状态"},
                "1,0": {"value": "2026-12", "style": {"format": "text"}}, "1,1": {"value": 82.5}, "1,2": {"value": "上限75"},
                "2,0": {"value": "2027-01", "style": {"format": "text"}}, "2,1": {"value": 112}, "2,2": {"value": "正常"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["A2"].value == "2026-12" and ws["A3"].value == "2027-01"
    assert ws["B2"].value == 82.5 and ws["B3"].value == 112

    # 5. Word 分组小计行 + 审阅意见批注跟踪表真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {
                "id": "t1", "type": "table", "title": "片区分组表",
                "staticGrid": {
                    "rows": 3, "cols": 2,
                    "cells": {
                        "0,0": {"display": "片区"}, "0,1": {"display": "电量"},
                        "1,0": {"display": "东区"}, "1,1": {"display": "300"},
                        "2,0": {"display": "东区 小计", "style": {"bold": True, "bg": "#F1F5F9"}},
                        "2,1": {"display": "300", "style": {"bold": True, "bg": "#F1F5F9", "align": "right"}},
                    },
                },
            },
            {
                "id": "t2", "type": "table", "title": "审阅意见与批注跟踪表",
                "staticGrid": {
                    "rows": 2, "cols": 3,
                    "cells": {
                        "0,0": {"display": "批注人"}, "0,1": {"display": "审阅意见内容"}, "0,2": {"display": "处理状态"},
                        "1,0": {"display": "张总工"}, "1,1": {"display": "请补充同期同比增幅数据"}, "1,2": {"display": "待处理"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round29_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "东区 小计" in xml_s and 'w:fill="F1F5F9"' in xml_s and "请补充同期同比增幅数据" in xml_s


def test_round30_qt_center_pagetpl_sheet_unpivot_splitrows_and_doc_sharecol_verhist_e2e():
    """第 30 轮全栈真运行态与真导出测试：Qt 组合整体居中与单子页模板导回无冲突重映射、Excel 宽表逆透视与拆单元格到多行真 .xlsx 反读、Word 表格派生占比列与版本修订记录表真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 组合整体居中到画布中心 + 单子页模块模板 JSON 导出与跨页无冲突 ID 导入重映射
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 30,
  config: {
    canvas: { width: 1000, height: 600 },
    vars: { unit_sel: "1#", unused_v: 0 },
    interactions: [
      { id: "ix_1", sourceId: "btn_1", signal: "click", slot: "refresh", targetId: "kpi_1", params: { unit: "{{vars.unit_sel}}" } },
    ],
    pages: [{
      name: "处置子页",
      widgets: [
        { id: "btn_1", type: "ctrl_button", title: "刷新", x: 10, y: 20, w: 100, h: 40, style: {} },
        { id: "kpi_1", type: "kpi", title: "出力", x: 130, y: 20, w: 180, h: 100, style: { bindVar: "unit_sel" } },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["btn_1", "kpi_1"]);
// 联合包围盒: x=[10..310] 宽300, y=[20..120] 高100 -> 居中应落在 x=[350..650], y=[250..350] => dx=+340, dy=+230
const cg = scr.centerSelectionGroupOnCanvas("both");
assert.equal(cg.ok, true);
assert.equal(cg.dx, 340);
assert.equal(cg.dy, 230);
const b1 = scr.widgets.find((w) => w.id === "btn_1");
const k1 = scr.widgets.find((w) => w.id === "kpi_1");
assert.equal(b1.x, 350); assert.equal(b1.y, 250);
assert.equal(k1.x, 470); assert.equal(k1.y, 250);
// 相对间距 120px 零改变
assert.equal(k1.x - b1.x, 120);

const tpl = scr.exportActivePageTemplate();
assert.equal(tpl.pageName, "处置子页");
assert.equal(tpl.widgets.length, 2);
assert.equal(tpl.interactions.length, 1);
assert.equal(tpl.vars.unit_sel, "1#");
assert.equal(tpl.vars.unused_v, undefined);

const imp = scr.importPageTemplate(JSON.stringify(tpl));
assert.equal(imp.ok, true);
assert.equal(imp.pageName, "处置子页 (2)");
assert.equal(scr.pages.length, 2);
assert.equal(imp.widgetCount, 2);
assert.equal(imp.ixCount, 1);
const newBtnId = imp.idMap["btn_1"];
const newKpiId = imp.idMap["kpi_1"];
assert.notEqual(newBtnId, "btn_1");
assert.notEqual(newKpiId, "kpi_1");
const clonedIx = scr.dashboard.config.interactions[1];
assert.equal(clonedIx.sourceId, newBtnId);
assert.equal(clonedIx.targetId, newKpiId);

// 2. Excel 宽表逆透视转标准长表 + 按分隔符拆单元格到多行
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 30,
  config: {
    sheets: [{
      name: "月度宽表",
      rows: 5,
      cols: 4,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "1月" }, "0,2": { value: "2月" },
        "1,0": { value: "东区变" }, "1,1": { value: 120 }, "1,2": { value: 150 },
        "2,0": { value: "西区变" }, "2,1": { value: 200 }, "2,2": { value: "" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 2, c2: 2 };
const unp = rpt._unpivotSelectionToNewSheet({ idCols: 1, attrName: "月份", valName: "电量", skipEmpty: true });
assert.equal(unp.ok, true);
assert.equal(unp.sheetName, "逆透视长表");
assert.equal(unp.outRows, 3); // 西区变2月为空已跳过
assert.equal(rpt.sheet.cells["0,1"].value, "月份");
assert.equal(rpt.sheet.cells["1,0"].value, "东区变");
assert.equal(rpt.sheet.cells["1,1"].value, "1月");
assert.strictEqual(rpt.sheet.cells["1,2"].value, 120);
assert.equal(rpt.sheet.cells["3,0"].value, "西区变");

// 切回测试按分隔符拆单元格到多行
rpt.report.config.sheets.push({
  name: "多值明细",
  rows: 4,
  cols: 3,
  cells: {
    "0,0": { value: "日期" }, "0,1": { value: "涉事设备" }, "0,2": { value: "班组" },
    "1,0": { value: "2026-05-01" }, "1,1": { value: "1#主变、2#主变、3#主变" }, "1,2": { value: "运维一班" },
    "2,0": { value: "2026-05-02" }, "2,1": { value: "母联开关" }, "2,2": { value: "运维二班" },
  },
});
rpt.activeSheetIdx = rpt.report.config.sheets.length - 1;
rpt.sel = { r1: 1, c1: 1, r2: 2, c2: 1 };
const sr = rpt._splitSelectionCellToRows("、");
assert.equal(sr.ok, true);
assert.equal(sr.addedRows, 2);
assert.equal(rpt.sheet.cells["1,1"].value, "1#主变");
assert.equal(rpt.sheet.cells["2,1"].value, "2#主变");
assert.equal(rpt.sheet.cells["2,0"].value, "2026-05-01"); // 继承同行日期
assert.equal(rpt.sheet.cells["3,1"].value, "3#主变");
assert.equal(rpt.sheet.cells["3,2"].value, "运维一班"); // 继承同行班组
assert.equal(rpt.sheet.cells["4,1"].value, "母联开关"); // 后续行顺延

// 3. Word 静态表格派生占比(%)列 + 插入规范文档版本修订记录表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "cov_h", type: "heading", level: 1, text: "封面标题" },
    { id: "cov_pb", type: "pagebreak" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 4,
        cols: 2,
        colWidths: [180, 180],
        cells: {
          "0,0": { display: "片区" }, "0,1": { display: "电量" },
          "1,0": { display: "东区" }, "1,1": { display: "250", value: "250" },
          "2,0": { display: "西区" }, "2,1": { display: "750", value: "750" },
          "3,0": { display: "合计" }, "3,1": { display: "1000", formula: "=SUM(ABOVE)" },
        },
      },
    },
  ],
};
const shc = doc._addStaticTableShareCol("t1", 1);
assert.equal(shc.ok, true);
assert.equal(shc.shareCol, 2);
assert.equal(shc.total, 1000);
const tg = doc.config.blocks.find((b) => b.id === "t1").staticGrid;
assert.equal(tg.cols, 3);
assert.equal(tg.cells["0,2"].display, "占比(%)");
assert.equal(tg.cells["1,2"].display, "25.0%");
assert.equal(tg.cells["2,2"].display, "75.0%");
assert.equal(tg.cells["3,2"].display, "100.0%");

const vh = doc._insertVersionHistoryTable();
assert.equal(vh.ok, true);
assert.equal(vh.insertIndex, 2); // 自动插在封面分页符之后
assert.equal(doc.config.blocks[2].text, "文档修订记录");
assert.equal(doc.config.blocks[3].staticGrid.cells["1,0"].display, "V1.0");

// 命令面板三端均收录第 30 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("center_grp_both") && scrIds.includes("page_tpl_io"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("unpivot_sheet") && shIds.includes("split_cell_rows"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_add_share_col") && docIds.includes("insert_ver_hist"));

console.log("ROUND30_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-30 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND30_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 逆透视长表真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "逆透视长表",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "站点"}, "0,1": {"value": "月份"}, "0,2": {"value": "电量"},
                "1,0": {"value": "东区变"}, "1,1": {"value": "1月"}, "1,2": {"value": 120},
                "2,0": {"value": "东区变"}, "2,1": {"value": "2月"}, "2,2": {"value": 150},
                "3,0": {"value": "西区变"}, "3,1": {"value": "1月"}, "3,2": {"value": 200},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    assert wb.sheetnames == ["逆透视长表"]
    assert wb["逆透视长表"]["C2"].value == 120 and wb["逆透视长表"]["C4"].value == 200

    # 5. Word 占比(%)列与文档修订记录表真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "vh_h", "type": "heading", "level": 2, "text": "文档修订记录"},
            {
                "id": "vh_t", "type": "table", "title": "文档版本修订记录表",
                "staticGrid": {
                    "rows": 2, "cols": 3,
                    "cells": {
                        "0,0": {"display": "版本号"}, "0,1": {"display": "修订内容摘要"}, "0,2": {"display": "占比(%)"},
                        "1,0": {"display": "V1.0"}, "1,1": {"display": "初始正式版本发布"}, "1,2": {"display": "25.0%"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round30_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "文档修订记录" in xml_s and "V1.0" in xml_s and "25.0%" in xml_s


def test_round31_qt_syncbind_mermaid_sheet_pivot_iferror_and_doc_cref_spacing_e2e():
    """第 31 轮全栈真运行态与真导出测试：Qt 数据绑定同步与 Mermaid 架构拓扑图、Excel 二维交叉透视表与批量 IFERROR 包裹真 .xlsx 反读、Word 交叉引用越界体检与全局行距预设真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 母版数据绑定同步（保留目标 yField）+ 全大屏 Mermaid 架构拓扑生成
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 31,
  config: {
    canvas: { width: 1280, height: 720 },
    vars: { active_station: "东区变" },
    interactions: [
      { id: "ix1", sourceId: "btn_go", signal: "click", slot: "switch_page", targetId: "__page__", params: { pageIndex: 1 } },
      { id: "ix2", sourceId: "c1", signal: "click", slot: "set_var", targetId: "", params: { varName: "active_station", value: "西区变" } },
    ],
    pages: [
      {
        name: "总控页",
        widgets: [
          { id: "c1", type: "line", title: "有功趋势", dataset: "ds_grid", xField: "ts", yField: "mw", seriesField: "station", refreshSec: 30, style: { bindVar: "active_station" } },
          { id: "c2", type: "bar", title: "无功对比", dataset: "ds_old", xField: "old_x", yField: "mvar", style: {} },
          { id: "btn_go", type: "ctrl_button", title: "查看详情", style: {} },
        ],
      },
      {
        name: "详情页",
        widgets: [{ id: "d1", type: "table", title: "明细表", style: {} }],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "c1";
scr.multiSelected = new Set(["c1", "c2"]);
const sb = scr.syncDataBindingFromPrimary();
assert.equal(sb.ok, true);
assert.equal(sb.updatedCount, 1);
const c2 = scr.widgets.find((w) => w.id === "c2");
assert.equal(c2.dataset, "ds_grid");
assert.equal(c2.xField, "ts");
assert.equal(c2.seriesField, "station");
assert.equal(c2.refreshSec, 30);
assert.equal(c2.yField, "mvar"); // 目标独有指标列受保护不覆盖

const mm = scr.buildScreenArchitectureMermaid();
assert.equal(mm.pageCount, 2);
assert.equal(mm.widgetCount, 4);
assert.equal(mm.varCount, 1);
assert.ok(mm.edgeCount >= 3);
assert.ok(mm.code.startsWith("flowchart LR"));
assert.ok(mm.code.includes("PG_0") && mm.code.includes("PG_1") && mm.code.includes("V_active_station"));
assert.ok(mm.code.includes("switch_page") && mm.code.includes("bindVar"));

// 2. Excel 长表透视生成二维交叉汇总表 + 选区公式批量包裹 IFERROR
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 31,
  config: {
    sheets: [{
      name: "长表流水",
      rows: 8,
      cols: 5,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "月份" }, "0,2": { value: "电量" }, "0,3": { value: "比率公式" },
        "1,0": { value: "东区" }, "1,1": { value: "1月" }, "1,2": { value: 100 }, "1,3": { value: "=C2/0" },
        "2,0": { value: "东区" }, "2,1": { value: "1月" }, "2,2": { value: 50 },  "2,3": { value: "=IFERROR(C3/10, 0)" },
        "3,0": { value: "东区" }, "3,1": { value: "2月" }, "3,2": { value: 200 }, "3,3": { value: "=C4/2" },
        "4,0": { value: "西区" }, "4,1": { value: "1月" }, "4,2": { value: 80 },
        "5,0": { value: "西区" }, "5,1": { value: "2月" }, "5,2": { value: 120 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// 批量包裹 IFERROR（跳过已包裹过的第 2 行）
rpt.sel = { r1: 1, c1: 3, r2: 3, c2: 3 };
const wi = rpt._wrapSelectionFormulasWithIferror(0);
assert.equal(wi.ok, true);
assert.equal(wi.wrappedCount, 2);
assert.equal(rpt.sheet.cells["1,3"].value, "=IFERROR(C2/0, 0)");
assert.equal(rpt.sheet.cells["2,3"].value, "=IFERROR(C3/10, 0)"); // 不重复包裹
assert.equal(rpt.sheet.cells["3,3"].value, "=IFERROR(C4/2, 0)");

// 生成二维交叉透视表（东区 1月=150, 2月=200; 西区 1月=80, 2月=120）
rpt.sel = { r1: 0, c1: 0, r2: 5, c2: 2 };
const pv = rpt._pivotSelectionToNewSheet({ rowOffset: 0, colOffset: 1, valOffset: 2, agg: "sum" });
assert.equal(pv.ok, true);
assert.equal(pv.sheetName, "透视汇总");
assert.equal(pv.rowCount, 2);
assert.equal(pv.colCount, 2);
assert.strictEqual(rpt.sheet.cells["1,1"].value, 150);
assert.strictEqual(rpt.sheet.cells["1,2"].value, 200);
assert.equal(rpt.sheet.cells["1,3"].value, "=SUM(B2:C2)");
assert.equal(rpt.sheet.cells["3,1"].value, "=SUM(B2:B3)");

// 3. Word 图/表交叉引用越界体检 + 全文正文行距与段间距标准预设
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "b_cov_1", type: "paragraph", text: "封面占位" },
    { id: "p1", type: "paragraph", text: "详细负荷指标见表1，波动曲线如图1所示，异常越界参见表4及如图3。" },
    { id: "p2", type: "paragraph", text: "第二段结论。" },
    { id: "t1", type: "table", staticGrid: { rows: 1, cols: 1, cells: { "0,0": { display: "A" } } } },
    { id: "ch1", type: "chart", title: "曲线" },
  ],
};
const au = doc._auditDocumentCrossRefs();
assert.equal(au.tableCount, 1);
assert.equal(au.figureCount, 1);
assert.equal(au.totalRefs, 4);
assert.equal(au.brokenCount, 2);
assert.deepEqual(au.broken.map((x) => x.match), ["参见表4", "如图3"]);

const sp = doc._applyGlobalLineSpacingPreset("standard");
assert.equal(sp.ok, true);
assert.equal(sp.updatedCount, 2); // 跳过 b_cov_1 封面段
assert.equal(doc.config.blocks[0].lineHeight, undefined);
assert.equal(doc.config.blocks[1].lineHeight, 1.5);
assert.equal(doc.config.blocks[1].spaceAfter, 6);
assert.equal(doc.config.blocks[2].lineHeight, 1.5);

// 命令面板三端均收录第 31 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("sync_data_binding") && scrIds.includes("export_mermaid"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("pivot_sheet") && shIds.includes("wrap_iferror"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("audit_cross_refs") && docIds.includes("global_line_spacing"));

console.log("ROUND31_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-31 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND31_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：IFERROR 除零兜底 + 透视汇总表求和真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "透视汇总",
            "rows": 4, "cols": 4,
            "cells": {
                "0,0": {"value": "站点\\月份"}, "0,1": {"value": "1月"}, "0,2": {"value": "2月"}, "0,3": {"value": "行总计"},
                "1,0": {"value": "东区"}, "1,1": {"value": 150}, "1,2": {"value": 200}, "1,3": {"value": "=SUM(B2:C2)"},
                "2,0": {"value": "西区"}, "2,1": {"value": 80},  "2,2": {"value": 120}, "2,3": {"value": "=IFERROR(100/0, 0)"},
            },
        }]
    }, {})
    assert float(r_out["sheets"][0]["cells"]["1,3"]["display"]) == 350.0
    assert float(r_out["sheets"][0]["cells"]["2,3"]["display"]) == 0.0
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    assert wb["透视汇总"]["D2"].value == 350
    assert wb["透视汇总"]["D3"].value == 0

    # 5. Word 套用 1.5 倍行距与段后 6pt 真 .docx 反读 <w:spacing>
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "标准报告1.5倍行距测试段落。", "lineHeight": 1.5, "spaceBefore": 0, "spaceAfter": 6},
        ],
    }, {})
    docx_bytes = export_document_to_docx("round31_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "标准报告1.5倍行距测试段落。" in xml_s and 'w:line="360"' in xml_s and 'w:after="90"' in xml_s


def test_round32_qt_urlprefix_chrome_sheet_dates_diff_and_doc_font_repeathdr_e2e():
    """第 32 轮全栈真运行态与真导出测试：Qt 批量换 URL 前缀与卡片皮肤预设、Excel 杂乱日期标准化与两列差异比对真 .xlsx 反读、Word 全局字体预设与批量跨页重复表头真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 跨子页批量替换 URL 前缀 + 卡片外观皮肤令牌统一
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 32,
  config: {
    canvas: { width: 1280, height: 720, bgImage: "http://127.0.0.1:8080/media/bg.png" },
    pages: [
      {
        name: "主屏",
        widgets: [
          { id: "img1", type: "image", title: "站图", url: "http://127.0.0.1:8080/media/station.jpg", style: {} },
          { id: "k1", type: "kpi", title: "指标卡", style: { borderRadius: 2 } },
        ],
      },
      {
        name: "视频页",
        widgets: [
          { id: "v1", type: "video", title: "巡检流", style: { streamUrl: "http://127.0.0.1:8080/media/live.m3u8" } },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
const ru = scr.batchReplaceMediaUrlPrefix("http://127.0.0.1:8080/media/", "https://prod.corp.local/assets/");
assert.equal(ru.ok, true);
assert.equal(ru.replacedCount, 3);
assert.equal(scr.dashboard.config.canvas.bgImage, "https://prod.corp.local/assets/bg.png");
assert.equal(scr.pages[0].widgets[0].url, "https://prod.corp.local/assets/station.jpg");
assert.equal(scr.pages[1].widgets[0].style.streamUrl, "https://prod.corp.local/assets/live.m3u8");

scr.multiSelected = new Set(["img1", "k1"]);
const cc = scr.applyCardChromePreset("soft_shadow", "selected");
assert.equal(cc.ok, true);
assert.equal(cc.updatedCount, 2);
assert.equal(scr.widgets.find((w) => w.id === "k1").style.borderRadius, 12);
assert.ok(scr.widgets.find((w) => w.id === "k1").style.boxShadow.includes("rgba"));

// 2. Excel 杂乱日期标准化 + 两列集合差异三色比对
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 32,
  config: {
    sheets: [{
      name: "对账",
      rows: 6,
      cols: 4,
      cells: {
        "0,0": { value: "日期" },     "0,1": { value: "系统台账" }, "0,2": { value: "现场巡检" },
        "1,0": { value: "2026/1/5" }, "1,1": { value: "1#主变" },   "1,2": { value: "2#主变" },
        "2,0": { value: "2026.02.9" },"2,1": { value: "2#主变" },   "2,2": { value: "3#主变" },
        "3,0": { value: "20260315" }, "3,1": { value: "4#主变" },   "3,2": { value: "1#主变" },
        "4,0": { value: "2026年4月1日" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const nd = rpt._normalizeSelectionDates("iso");
assert.equal(nd.ok, true);
assert.equal(nd.normalizedCount, 4);
assert.equal(rpt.sheet.cells["0,0"].value, "日期"); // 表头不改
assert.equal(rpt.sheet.cells["1,0"].value, "2026-01-05");
assert.equal(rpt.sheet.cells["2,0"].value, "2026-02-09");
assert.equal(rpt.sheet.cells["3,0"].value, "2026-03-15");
assert.equal(rpt.sheet.cells["4,0"].value, "2026-04-01");
assert.equal(rpt.sheet.cells["1,0"].style.format, "text");

// 比对第 1 列与第 2 列（1#、2# 共有；4# 左独有；3# 右独有）
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const df = rpt._compareTwoColumnsInSelection();
assert.equal(df.ok, true);
assert.equal(df.leftOnly, 1);
assert.equal(df.rightOnly, 1);
assert.equal(df.common, 2);
assert.equal(rpt.sheet.cells["3,1"].style.bg, "#FEE2E2"); // 4#主变 左独有 红
assert.equal(rpt.sheet.cells["2,2"].style.bg, "#FEF3C7"); // 3#主变 右独有 黄
assert.equal(rpt.sheet.cells["1,1"].style.bg, "#DCFCE7"); // 1#主变 共有 绿

// 3. Word 全局公文字体预设 + 全文静态表格批量开启跨页重复表头
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "b_cov_t", type: "paragraph", text: "封面单位" },
    { id: "p1", type: "paragraph", text: "正文一。" },
    { id: "t1", type: "table", staticGrid: { rows: 3, cols: 2, repeatHeader: false, cells: { "0,0": { display: "项" }, "0,1": { display: "值" }, "1,0": { display: "A" }, "1,1": { display: "1" }, "2,0": { display: "B" }, "2,1": { display: "2" } } } },
    { id: "t2", type: "table", staticGrid: { rows: 2, cols: 2, repeatHeader: false, cells: { "0,0": { display: "列1" }, "0,1": { display: "列2" }, "1,0": { display: "X" }, "1,1": { display: "Y" } } } },
  ],
};
const gf = doc._applyGlobalFontPreset("gov_fangsong");
assert.equal(gf.ok, true);
assert.equal(gf.updatedCount, 1);
assert.equal(doc.config.blocks[0].fontFamily, undefined); // 封面跳过
assert.equal(doc.config.blocks[1].fontFamily, "仿宋");
assert.equal(doc.config.blocks[1].fontSize, 16);

const rh = doc._batchEnableRepeatHeaderTables();
assert.equal(rh.ok, true);
assert.equal(rh.updatedTables, 2);
assert.equal(doc.config.blocks[2].staticGrid.repeatHeader, true);
assert.equal(doc.config.blocks[3].staticGrid.repeatHeader, true);
assert.equal(doc.config.blocks[2].staticGrid.cells["0,0"].style.bold, true);

// 命令面板三端均收录第 32 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("replace_url_prefix") && scrIds.includes("card_chrome"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("norm_sel_dates") && shIds.includes("compare_two_cols"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("global_font_preset") && docIds.includes("batch_repeat_hdr"));

console.log("ROUND32_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-32 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND32_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 标准化日期与两列差异底色真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "对账",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "日期"}, "0,1": {"value": "系统"}, "0,2": {"value": "现场"},
                "1,0": {"value": "2026-01-05", "style": {"format": "text"}}, "1,1": {"value": "4#主变", "style": {"bg": "#FEE2E2", "color": "#B91C1C"}}, "1,2": {"value": "3#主变", "style": {"bg": "#FEF3C7", "color": "#B45309"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["A2"].value == "2026-01-05" and ws["A2"].number_format == "@"
    assert ws["B2"].fill.start_color.rgb.endswith("FEE2E2")
    assert ws["C2"].fill.start_color.rgb.endswith("FEF3C7")

    # 5. Word 公文仿宋字体与 repeatHeader 表格真 .docx 反读 <w:tblHeader/>
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "公文仿宋正文段落。", "fontFamily": "仿宋", "fontSize": 16},
            {
                "id": "t1", "type": "table", "title": "跨页长表",
                "staticGrid": {
                    "rows": 2, "cols": 2, "repeatHeader": True,
                    "cells": {
                        "0,0": {"display": "项目", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "0,1": {"display": "数值", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "1,0": {"display": "东区"}, "1,1": {"display": "100"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round32_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "仿宋" in xml_s and "w:tblHeader" in xml_s


def test_round33_qt_statusbar_sortslots_sheet_abc_selrepl_and_doc_refs_duppunct_e2e():
    """第 33 轮全栈真运行态与真导出测试：Qt 底部状态栏与槽位自然序重排、Excel ABC 帕累托分级与选区替换真 .xlsx 反读、Word 参考文献标准模块与重复标点净化真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 底部 QStatusBar 状态栏自动生成 + 多选槽位按自然数字序重排
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 33,
  config: {
    canvas: { width: 1280, height: 720 },
    vars: { shift_name: "白班", grid_hz: 50.0 },
    pages: [{
      name: "主控台",
      widgets: [
        { id: "u10", type: "kpi", title: "10#机组", x: 20,  y: 40, w: 180, h: 90, style: {} },
        { id: "u2",  type: "kpi", title: "2#机组",  x: 220, y: 40, w: 180, h: 90, style: {} },
        { id: "u1",  type: "kpi", title: "1#机组",  x: 420, y: 40, w: 180, h: 90, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["u10", "u2", "u1"]);
const ss = scr.sortSelectionSlotsByTitle(true);
assert.equal(ss.ok, true);
// 自然数字序：1# -> 2# -> 10#，分别落入原有三个槽位 x=20, 220, 420
assert.deepEqual(ss.orderedIds, ["u1", "u2", "u10"]);
assert.equal(scr.widgets.find((w) => w.id === "u1").x, 20);
assert.equal(scr.widgets.find((w) => w.id === "u2").x, 220);
assert.equal(scr.widgets.find((w) => w.id === "u10").x, 420);

const sb = scr.generateStatusBar();
assert.equal(sb.ok, true);
assert.equal(sb.createdIds.length, 4);
assert.equal(sb.barY, 720 - 36);
const summaryW = scr.widgets.find((w) => w.type === "text" && sb.createdIds.includes(w.id));
assert.ok(summaryW.text.includes("主控台") && summaryW.text.includes("{{vars.shift_name}}"));

// 2. Excel ABC 帕累托分类列 + 仅限当前选区查找替换
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 33,
  config: {
    sheets: [{
      name: "负荷帕累托",
      rows: 6,
      cols: 5,
      cells: {
        "0,0": { value: "负荷" }, "0,1": { value: "状态" }, "0,2": { value: "区外保护" },
        "1,0": { value: 700 },    "1,1": { value: "待查" }, "1,2": { value: "待查" },
        "2,0": { value: 200 },    "2,1": { value: "待查" }, "2,2": { value: "=SUM(A2:A5)" },
        "3,0": { value: 70 },     "3,1": { value: "正常" },
        "4,0": { value: 30 },     "4,1": { value: "待查" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
// ABC 分析第 0 列（700 -> A类 70%, 200 -> A类 90%, 70 -> B类 97%, 30 -> C类 100%）
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const abc = rpt._addAbcParetoColumns();
assert.equal(abc.ok, true);
assert.equal(abc.count, 4);
assert.equal(rpt.sheet.cells["1,2"].value, "A类");
assert.equal(rpt.sheet.cells["2,2"].value, "A类");
assert.equal(rpt.sheet.cells["3,2"].value, "B类");
assert.equal(rpt.sheet.cells["4,2"].value, "C类");

// 仅在 D2:D5 选区内替换「待查 -> 已复核」，不误伤区外 E 列
rpt.sheet.cells["1,3"] = { value: "待查" };
rpt.sheet.cells["2,3"] = { value: "待查" };
rpt.sheet.cells["3,3"] = { value: "正常" };
rpt.sheet.cells["4,3"] = { value: "待查" };
rpt.sheet.cells["1,4"] = { value: "待查" };
rpt.sel = { r1: 1, c1: 3, r2: 4, c2: 3 };
const rp = rpt._replaceInSelection("待查", "已复核");
assert.equal(rp.ok, true);
assert.equal(rp.replacedCells, 3);
assert.equal(rpt.sheet.cells["1,3"].value, "已复核");
assert.equal(rpt.sheet.cells["1,4"].value, "待查"); // 选区外受保护未改

// 3. Word 文末插入引用标准模块 + 全文净化重复/错用标点（保护小数点、省略号、URL、#{...}）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    {
      id: "p1",
      type: "paragraph",
      text: "一季度运行平稳，，指标为12.5MW，详情如下,见文档...访问 https://a.b/c.html 与 #{ds.val}，结论正常。。",
    },
    {
      id: "p2",
      type: "paragraph",
      text: "调度已复核.",
    },
  ],
};
const dp = doc._cleanDuplicatePunctuation();
assert.equal(dp.changedBlocks, 2);
assert.equal(dp.fixedCount, 4);
assert.equal(
  doc.config.blocks[0].text,
  "一季度运行平稳，指标为12.5MW，详情如下，见文档...访问 https://a.b/c.html 与 #{ds.val}，结论正常。"
);
assert.equal(doc.config.blocks[1].text, "调度已复核。");

const ref = doc._insertReferencesSection("power_std");
assert.equal(ref.ok, true);
assert.equal(ref.insertedBlocks, 4);
assert.equal(doc.config.blocks[2].text, "引用标准与规范文件");
assert.ok(doc.config.blocks[3].text.startsWith("[1] GB/T"));

// 命令面板三端均收录第 33 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_status_bar") && scrIds.includes("sort_slots_title"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("abc_pareto") && shIds.includes("sel_replace"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("insert_refs_sec") && docIds.includes("clean_dup_punct"));

console.log("ROUND33_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-33 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND33_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel ABC 帕累托累计占比与三色分级真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "帕累托",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "负荷"}, "0,1": {"value": "累计占比"}, "0,2": {"value": "ABC分类"},
                "1,0": {"value": 700}, "1,1": {"value": 0.7, "style": {"format": "percent_ratio"}}, "1,2": {"value": "A类", "style": {"bg": "#DBEAFE", "color": "#1E40AF", "bold": True}},
                "2,0": {"value": 30},  "2,1": {"value": 1.0, "style": {"format": "percent_ratio"}}, "2,2": {"value": "C类", "style": {"bg": "#F1F5F9", "color": "#475569"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["C2"].value == "A类" and ws["C2"].fill.start_color.rgb.endswith("DBEAFE")
    assert ws["C3"].value == "C类" and ws["C3"].fill.start_color.rgb.endswith("F1F5F9")

    # 5. Word 引用标准与净化段落真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "调度已复核。"},
            {"id": "rh", "type": "heading", "level": 2, "text": "引用标准与规范文件"},
            {"id": "r1", "type": "paragraph", "text": "[1] GB/T 14285—2023 继电保护和安全自动装置技术规程[S]."},
        ],
    }, {})
    docx_bytes = export_document_to_docx("round33_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "引用标准与规范文件" in xml_s and "GB/T 14285" in xml_s and "调度已复核。" in xml_s


def test_round34_qt_dock_hygiene_sheet_mergeadj_statsblk_and_doc_execsum_revtbl_e2e():
    """第 34 轮全栈真运行态与真导出测试：Qt 组合贴边与跨页命名去重、Excel 纵向合并相邻相同值与四行动态统计块真 .xlsx 反读、Word 执行摘要 callout 与表格明细反转真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 组合整体贴靠画布边缘（保持组内相对间距）+ 跨子页重复 objectName 去重与补空白标题
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 34,
  config: {
    canvas: { width: 1200, height: 700 },
    pages: [
      {
        name: "主屏",
        widgets: [
          { id: "a1", type: "kpi", title: "卡A", objectName: "kpi_main", x: 100, y: 200, w: 180, h: 80, style: {} },
          { id: "a2", type: "ctrl_button", title: "", objectName: "kpi_main", x: 300, y: 220, w: 120, h: 40, style: {} },
        ],
      },
      {
        name: "次屏",
        widgets: [
          { id: "b1", type: "kpi", title: "次卡", objectName: "kpi_main", x: 20, y: 20, w: 180, h: 80, style: {} },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["a1", "a2"]);
const dt = scr.dockSelectionGroupToEdge("top", 16);
assert.equal(dt.ok, true);
const a1 = scr.widgets.find((w) => w.id === "a1");
const a2 = scr.widgets.find((w) => w.id === "a2");
assert.equal(a1.y, 16);
assert.equal(a2.y, 36); // 相对 y 差 20px 零变动

const db = scr.dockSelectionGroupToEdge("bottom", 20);
assert.equal(db.ok, true);
// 包围盒高 80，贴底边 700 - 20 - 80 = 600
assert.equal(a1.y, 600);
assert.equal(a2.y, 620);

const fh = scr.fixScreenNamingHygiene();
assert.equal(fh.ok, true);
assert.equal(fh.dedupedObjNames, 2);
assert.equal(fh.filledTitles, 1);
const allObjs = [a1.objectName, a2.objectName, scr.pages[1].widgets[0].objectName];
assert.equal(new Set(allObjs).size, 3);
assert.ok(a2.title.length > 0);

// 2. Excel 纵向合并相邻相同值单元格 + 底部追加 4 行统计公式块 (SUM/AVERAGE/MAX/MIN)
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 34,
  config: {
    sheets: [{
      name: "台账",
      rows: 10,
      cols: 4,
      merges: [],
      cells: {
        "0,0": { value: "片区" }, "0,1": { value: "站点" }, "0,2": { value: "电量" },
        "1,0": { value: "华东" }, "1,1": { value: "站1" },  "1,2": { value: 100 },
        "2,0": { value: "华东" }, "2,1": { value: "站2" },  "2,2": { value: 200 },
        "3,0": { value: "华东" }, "3,1": { value: "站3" },  "3,2": { value: 300 },
        "4,0": { value: "华南" }, "4,1": { value: "站4" },  "4,2": { value: 400 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 0, r2: 4, c2: 0 };
const ma = rpt._mergeAdjacentIdenticalInSelection();
assert.equal(ma.ok, true);
assert.equal(ma.mergedGroups, 1);
assert.deepEqual(rpt.sheet.merges[0], { r1: 1, c1: 0, r2: 3, c2: 0 });
assert.equal(rpt.sheet.cells["1,0"].value, "华东");
assert.equal(rpt.sheet.cells["2,0"].value, "");

// 框选整张数据表并在底部追加 4 行统计块
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 2 };
const sb = rpt._appendSummaryStatsBlock();
assert.equal(sb.ok, true);
assert.equal(sb.numericCols, 1);
assert.equal(rpt.sheet.cells["5,0"].value, "合计");
assert.equal(rpt.sheet.cells["5,2"].value, "=SUM(C2:C5)");
assert.equal(rpt.sheet.cells["6,0"].value, "均值");
assert.equal(rpt.sheet.cells["6,2"].value, "=AVERAGE(C2:C5)");
assert.equal(rpt.sheet.cells["7,2"].value, "=MAX(C2:C5)");
assert.equal(rpt.sheet.cells["8,2"].value, "=MIN(C2:C5)");

// 3. Word 执行摘要 callout 自动生成 + 静态表格明细行上下反转（保留首行表头与表尾合计行）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、运行总览" },
    { id: "h2", type: "heading", level: 1, text: "二、负荷分析" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 5,
        cols: 2,
        cells: {
          "0,0": { display: "月份" }, "0,1": { display: "电量" },
          "1,0": { display: "3月" },  "1,1": { display: "300" },
          "2,0": { display: "2月" },  "2,1": { display: "200" },
          "3,0": { display: "1月" },  "3,1": { display: "100" },
          "4,0": { display: "合计" }, "4,1": { display: "600", formula: "=SUM(ABOVE)" },
        },
      },
    },
  ],
};
const rv = doc._reverseStaticTableRows("t1");
assert.equal(rv.ok, true);
assert.equal(rv.reversedRows, 3);
assert.equal(rv.keptTailTotal, true);
const tg = doc.config.blocks[2].staticGrid;
assert.equal(tg.cells["0,0"].display, "月份");
assert.equal(tg.cells["1,0"].display, "1月");
assert.equal(tg.cells["3,0"].display, "3月");
assert.equal(tg.cells["4,0"].display, "合计");

const es = doc._insertExecutiveSummaryCallout();
assert.equal(es.ok, true);
assert.equal(es.insertIndex, 0);
assert.equal(doc.config.blocks[0].type, "callout");
assert.ok(doc.config.blocks[0].text.includes("执行摘要") && doc.config.blocks[0].text.includes("一、运行总览"));

// 命令面板三端均收录第 34 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("dock_grp_top") && scrIds.includes("fix_naming"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("merge_adj_same") && shIds.includes("append_stats_block"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("insert_exec_summary") && docIds.includes("tbl_reverse_rows"));

console.log("ROUND34_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-34 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND34_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 纵向合并单元格 + 4 行动态统计公式真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "台账",
            "rows": 9, "cols": 3,
            "merges": [{"r1": 1, "c1": 0, "r2": 3, "c2": 0}],
            "cells": {
                "0,0": {"value": "片区"}, "0,1": {"value": "站点"}, "0,2": {"value": "电量"},
                "1,0": {"value": "华东"}, "1,1": {"value": "站1"},  "1,2": {"value": 100},
                "2,0": {"value": ""},     "2,1": {"value": "站2"},  "2,2": {"value": 200},
                "3,0": {"value": ""},     "3,1": {"value": "站3"},  "3,2": {"value": 300},
                "4,0": {"value": "华南"}, "4,1": {"value": "站4"},  "4,2": {"value": 400},
                "5,0": {"value": "合计"}, "5,2": {"value": "=SUM(C2:C5)"},
                "6,0": {"value": "均值"}, "6,2": {"value": "=AVERAGE(C2:C5)"},
                "7,0": {"value": "最大"}, "7,2": {"value": "=MAX(C2:C5)"},
                "8,0": {"value": "最小"}, "8,2": {"value": "=MIN(C2:C5)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert any(str(rng) == "A2:A4" for rng in ws.merged_cells.ranges)
    assert ws["C6"].value == 1000 and ws["C7"].value == 250 and ws["C8"].value == 400 and ws["C9"].value == 100

    # 5. Word 执行摘要 callout 真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "c1", "type": "callout", "text": "【执行摘要】本报告共包含 2 个章节。"},
        ],
    }, {})
    docx_bytes = export_document_to_docx("round34_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "执行摘要" in xml_s and 'w:fill="EFF6FF"' in xml_s


def test_round35_qt_mirror_showall_sheet_round_case_and_doc_imgresize_quotes_e2e():
    """第 35 轮全栈真运行态与真导出测试：Qt 画布中轴镜像克隆与全显隐藏组件、Excel 精确舍入消尾差与大小写转换真 .xlsx 反读、Word 统一图片宽度与中文弯引号真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 沿画布水平中轴镜像克隆 + 一键恢复显示全部常规隐藏组件（跳过弹窗）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 35,
  config: {
    canvas: { width: 1200, height: 700 },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "left_1", type: "kpi", title: "左翼指标", objectName: "kpi_left", x: 40, y: 80, w: 260, h: 120, style: {} },
        { id: "hid_1", type: "kpi", title: "隐藏卡", visible: false, x: 40, y: 220, w: 200, h: 90, style: {} },
        { id: "dlg_1", type: "ctrl_dialog", title: "弹窗", visible: false, x: 300, y: 150, w: 400, h: 300, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "left_1";
scr.multiSelected = new Set(["left_1"]);
const mc = scr.mirrorCloneSelectionAcrossCanvas("h");
assert.equal(mc.ok, true);
assert.equal(mc.createdCount, 1);
const mirW = scr.widgets.find((w) => w.id === mc.ids[0]);
// x' = 1200 - 40 - 260 = 900
assert.equal(mirW.x, 900);
assert.equal(mirW.y, 80);
assert.equal(mirW.objectName, "kpi_left_mir");

const sh = scr.showAllHiddenWidgets(false);
assert.equal(sh.ok, true);
assert.equal(sh.restoredCount, 1);
assert.equal(scr.widgets.find((w) => w.id === "hid_1").visible, true);
assert.equal(scr.widgets.find((w) => w.id === "dlg_1").visible, false); // 弹窗保持隐藏不遮挡

// 2. Excel 精确舍入消尾差 + 英文/编码大小写与下划线风格转换
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 35,
  config: {
    sheets: [{
      name: "结算",
      rows: 5,
      cols: 3,
      cells: {
        "0,0": { value: "电量" },       "0,1": { value: "编码" },
        "1,0": { value: 123.456789 },  "1,1": { value: "eq-01 mw" },
        "2,0": { value: 10.004 },      "2,1": { value: "PowerStation" },
        "3,0": { value: "=SUM(A2:A3)" }, "3,1": { value: "=UPPER(B2)" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const br = rpt._batchRoundSelection(2, "round");
assert.equal(br.ok, true);
assert.equal(br.updatedCount, 2);
assert.strictEqual(rpt.sheet.cells["1,0"].value, 123.46);
assert.strictEqual(rpt.sheet.cells["2,0"].value, 10);
assert.equal(rpt.sheet.cells["3,0"].value, "=SUM(A2:A3)"); // 公式未篡改

rpt.sel = { r1: 1, c1: 1, r2: 3, c2: 1 };
const cc1 = rpt._changeSelectionCase("snake");
assert.equal(cc1.ok, true);
assert.equal(rpt.sheet.cells["1,1"].value, "eq_01_mw");
assert.equal(rpt.sheet.cells["2,1"].value, "power_station");
assert.equal(rpt.sheet.cells["3,1"].value, "=UPPER(B2)"); // 公式保护

const cc2 = rpt._changeSelectionCase("upper");
assert.equal(cc2.ok, true);
assert.equal(rpt.sheet.cells["1,1"].value, "EQ_01_MW");

// 3. Word 全文图片统一宽度居中 + 中文直引号转弯引号（保护代码块与 #{...}）
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: '本次执行"春季检修"计划，标记为\'重点项目\'，表达式：#{ds["key"]}。' },
    { id: "cd1", type: "code", lang: "python", text: 'x = "keep_code_quotes"' },
    { id: "im1", type: "image", width: 220, align: "left", caption: "图1" },
    { id: "im2", type: "image", width: 610, align: "right", caption: "图2" },
  ],
};
const sq = doc._normalizeSmartQuotes();
assert.equal(sq.changedBlocks, 1);
assert.equal(sq.convertedPairs, 2);
assert.equal(doc.config.blocks[0].text, '本次执行“春季检修”计划，标记为‘重点项目’，表达式：#{ds["key"]}。');
assert.equal(doc.config.blocks[1].text, 'x = "keep_code_quotes"'); // 代码块严格保护

const ri = doc._batchResizeAllImages(460, "center");
assert.equal(ri.ok, true);
assert.equal(ri.updatedImages, 2);
assert.equal(doc.config.blocks[2].width, 460);
assert.equal(doc.config.blocks[2].align, "center");
assert.equal(doc.config.blocks[3].width, 460);
assert.equal(doc.config.blocks[3].align, "center");

// 命令面板三端均收录第 35 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("mirror_clone_h") && scrIds.includes("show_all_hidden"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("batch_round_sel") && shIds.includes("change_case_sel"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("batch_resize_imgs") && docIds.includes("norm_smart_quotes"));

console.log("ROUND35_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-35 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND35_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 消尾差后数值与大写编码真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "结算",
            "rows": 4, "cols": 2,
            "cells": {
                "0,0": {"value": "电量"}, "0,1": {"value": "编码"},
                "1,0": {"value": 123.46}, "1,1": {"value": "EQ_01_MW"},
                "2,0": {"value": 10},     "2,1": {"value": "POWER_STATION"},
                "3,0": {"value": "=SUM(A2:A3)"}, "3,1": {"value": "合计"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["A4"].value) - 133.46) < 1e-6
    assert ws["B2"].value == "EQ_01_MW"

    # 5. Word 中文弯引号真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "本次执行“春季检修”计划，标记为‘重点项目’。"},
        ],
    }, {})
    docx_bytes = export_document_to_docx("round35_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "“春季检修”" in xml_s and "‘重点项目’" in xml_s


def test_round36_qt_unify_refresh_sheet_negabs_gaps_and_doc_unlink_rankcol_e2e():
    """第 36 轮全栈真运行态与真导出测试：Qt 统一最大/最小/平均尺寸与批量调整刷新周期、Excel 正负取反/绝对值与编号/日期断点检测真 .xlsx 反读、Word 解除超链接与表格排名列真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 统一多选尺寸（最大/最小/均值）+ 跨全大屏批量设置数据源刷新周期
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr._patchWidgetGeomDom = () => {};
scr.dashboard = {
  id: 36,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [
      {
        name: "主屏",
        widgets: [
          { id: "w1", type: "kpi", dataset: "ds1", refreshSec: 5, x: 10, y: 10, w: 200, h: 100, style: {} },
          { id: "w2", type: "bar", dataConfig: { datasetCode: "ds2", refreshSec: 10 }, x: 240, y: 10, w: 300, h: 160, style: {} },
          { id: "w3", type: "text", title: "纯文本无数据源", x: 10, y: 200, w: 120, h: 40, style: {} },
        ],
      },
      {
        name: "次屏",
        widgets: [
          { id: "w4", type: "line", dataset: "ds3", refreshSec: 5, x: 20, y: 20, w: 400, h: 200, style: {} },
        ],
      },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected = new Set(["w1", "w2"]);
const uAvg = scr.unifySelectionSize("avg", "both");
assert.equal(uAvg.ok, true);
assert.equal(uAvg.targetW, 250);
assert.equal(uAvg.targetH, 130);
assert.equal(scr.widgets.find((w) => w.id === "w1").w, 250);
assert.equal(scr.widgets.find((w) => w.id === "w2").h, 130);

const br = scr.batchSetRefreshInterval(60, "all");
assert.equal(br.ok, true);
assert.equal(br.updatedCount, 3); // w1, w2, w4（跳过纯文本 w3）
assert.equal(scr.pages[0].widgets[0].refreshSec, 60);
assert.equal(scr.pages[0].widgets[1].dataConfig.refreshSec, 60);
assert.equal(scr.pages[0].widgets[2].refreshSec, undefined);
assert.equal(scr.pages[1].widgets[0].refreshSec, 60);

// 2. Excel 正负取反 / 绝对值 + 整数编号与连续日期断点检测标亮
const rpt = new sheetMod.SheetDesigner({});
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 36,
  config: {
    sheets: [{
      name: "审计",
      rows: 7,
      cols: 4,
      cells: {
        "0,0": { value: "潮流" }, "0,1": { value: "单据号" }, "0,2": { value: "日期" },
        "1,0": { value: 120 },    "1,1": { value: 1 },        "1,2": { value: "2026-01-01" },
        "2,0": { value: -45 },    "2,1": { value: 2 },        "2,2": { value: "2026-01-02" },
        "3,0": { value: "=SUM(A2:A3)" }, "3,1": { value: 4 }, "3,2": { value: "2026-01-05" },
        "4,1": { value: 7 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 1, c1: 0, r2: 3, c2: 0 };
const ng = rpt._negateOrAbsSelection("negate");
assert.equal(ng.ok, true);
assert.strictEqual(rpt.sheet.cells["1,0"].value, -120);
assert.strictEqual(rpt.sheet.cells["2,0"].value, 45);
assert.equal(rpt.sheet.cells["3,0"].value, "=SUM(A2:A3)"); // 公式保护

const ab = rpt._negateOrAbsSelection("abs");
assert.equal(ab.ok, true);
assert.strictEqual(rpt.sheet.cells["1,0"].value, 120);
assert.strictEqual(rpt.sheet.cells["2,0"].value, 45);

// 整数单据号断点检测（缺 3 与 5~6）
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 };
const gi = rpt._detectSequenceGaps();
assert.equal(gi.ok, true);
assert.equal(gi.kind, "integer");
assert.equal(gi.gapCount, 2);
assert.deepEqual(gi.missing, ["3", "5~6"]);
assert.equal(rpt.sheet.cells["3,1"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["4,1"].style.bg, "#FEF3C7");

// 连续日期断点检测（缺 2026-01-03~2026-01-04）
rpt.sel = { r1: 0, c1: 2, r2: 3, c2: 2 };
const gd = rpt._detectSequenceGaps();
assert.equal(gd.ok, true);
assert.equal(gd.kind, "date");
assert.deepEqual(gd.missing, ["2026-01-03~2026-01-04"]);

// 3. Word 解除全文超链接 + 静态表格数值列右侧派生竞争排名列 (1, 2, 2, 4)
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    {
      id: "p1",
      type: "paragraph",
      text: "详见能源局公告",
      html: '详见<a href="https://example.com" target="_blank">能源局公告</a>与<a href="https://b.com">附件</a>',
      link: "https://example.com",
    },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 6,
        cols: 2,
        colWidths: [180, 180],
        cells: {
          "0,0": { display: "机组" }, "0,1": { display: "得分" },
          "1,0": { display: "1#" },   "1,1": { display: "88", value: "88" },
          "2,0": { display: "2#" },   "2,1": { display: "96", value: "96" },
          "3,0": { display: "3#" },   "3,1": { display: "88", value: "88" },
          "4,0": { display: "4#", html: '<a href="https://x.com">4#</a>' }, "4,1": { display: "75", value: "75" },
          "5,0": { display: "合计" }, "5,1": { display: "347", formula: "=SUM(ABOVE)" },
        },
      },
    },
  ],
};
const ul = doc._unlinkAllHyperlinks();
assert.equal(ul.ok, true);
assert.equal(ul.removedLinks, 4); // 2 anchors in p1 + p1.link + 1 anchor in table
assert.equal(doc.config.blocks[0].html, "详见能源局公告与附件");
assert.equal(doc.config.blocks[0].link, undefined);
assert.equal(doc.config.blocks[1].staticGrid.cells["4,0"].html, "4#");

const rk = doc._addStaticTableRankCol("t1", 1);
assert.equal(rk.ok, true);
assert.equal(rk.rankCol, 2);
const tg = doc.config.blocks[1].staticGrid;
assert.equal(tg.cells["0,2"].display, "排名");
assert.equal(tg.cells["2,2"].display, "1"); // 96分第1
assert.equal(tg.cells["1,2"].display, "2"); // 88分并列第2
assert.equal(tg.cells["3,2"].display, "2"); // 88分并列第2
assert.equal(tg.cells["4,2"].display, "4"); // 75分第4（标准竞争排名）
assert.equal(tg.cells["5,2"].display, "");  // 合计行留空
assert.equal(tg.cells["2,2"].style.bg, "#FEF9C3"); // Top 3 淡金底纹

// 命令面板三端均收录第 36 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("unify_size") && scrIds.includes("batch_refresh"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("negate_sel") && shIds.includes("abs_sel") && shIds.includes("detect_seq_gaps"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("unlink_hyperlinks") && docIds.includes("tbl_add_rank_col"));

console.log("ROUND36_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-36 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND36_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 断点标亮与取反数值真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "断点核查",
            "rows": 3, "cols": 2,
            "cells": {
                "0,0": {"value": "潮流"}, "0,1": {"value": "单据号"},
                "1,0": {"value": -120}, "1,1": {"value": 1},
                "2,0": {"value": 45},   "2,1": {"value": 4, "style": {"bg": "#FEF3C7", "color": "#B45309", "bold": True}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["A2"].value == -120 and ws["B3"].fill.start_color.rgb.endswith("FEF3C7")

    # 5. Word 排名列（Top 3 淡金底纹）真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "考核排名表",
            "staticGrid": {
                "rows": 3, "cols": 3,
                "cells": {
                    "0,0": {"display": "机组"}, "0,1": {"display": "得分"}, "0,2": {"display": "排名"},
                    "1,0": {"display": "2#"}, "1,1": {"display": "96"}, "1,2": {"display": "1", "style": {"bg": "#FEF9C3", "color": "#92400E", "bold": True}},
                    "2,0": {"display": "4#"}, "2,1": {"display": "75"}, "2,2": {"display": "4"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round36_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "排名" in xml_s and 'w:fill="FEF9C3"' in xml_s


def test_audit_fix_round17_36_e2e_closure():
    """第 17~36 轮全链路深度穿透审查 5 处断层闭环修复回归测试"""
    import io
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({
    style: {},
    dataset: {},
    className: "",
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {},
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const docMod = await import(pathToFileURL(process.argv[1]).href);
const screenMod = await import(pathToFileURL(process.argv[2]).href);
const rtMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 卡片外观皮肤令牌 DOM 真实生效（设计态 + 运行态 renderScreenWithContainers）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 99,
  config: {
    canvas: {
      width: 1280,
      height: 720,
      bgImageUrl: "http://127.0.0.1:8080/old/bg.png",
      aiReferenceImageUrl: "http://127.0.0.1:8080/old/ref.png",
    },
    vars: { mode: "自动" },
    pages: [{
      name: "主屏",
      widgets: [
        { id: "k1", type: "kpi", title: "指标", x: 20, y: 20, w: 200, h: 100, dataConfig: { url: "http://127.0.0.1:8080/old/img.png" }, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "k1";
scr.multiSelected = new Set(["k1"]);
scr.applyCardChromePreset("dark_glass", "selected");
const k1 = scr.widgets.find((w) => w.id === "k1");
const fakeEl = { style: {} };
scr._applyCardChromeToEl(fakeEl, k1);
assert.equal(fakeEl.style.borderRadius, "10px");
assert.equal(fakeEl.style.borderWidth, "1px");
assert.equal(fakeEl.style.borderStyle, "solid");
assert.ok(fakeEl.style.background.includes("rgba(15,23,42"));
assert.ok(fakeEl.style.boxShadow.includes("rgba(0,0,0"));

// 运行态 renderScreenWithContainers 同步应用卡片外观令牌
let mountedNode = null;
const fakeCanvas = { innerHTML: "", appendChild(n) { mountedNode = n; }, querySelectorAll: () => [] };
rtMod.renderScreenWithContainers(fakeCanvas, [k1], () => ({
  style: {},
  dataset: {},
  classList: { add() {}, remove() {}, toggle() {} },
  querySelector: () => null,
  querySelectorAll: () => [],
}));
assert.equal(mountedNode.style.borderRadius, "10px");
assert.ok(mountedNode.style.background.includes("rgba(15,23,42"));

// 2. Qt generateStatusBar 使用真实组件 ctrl_led 与 shape.style.shapeType/bg/borderColor
const sb = scr.generateStatusBar();
assert.equal(sb.ok, true);
const ledW = scr.widgets.find((w) => sb.createdIds.includes(w.id) && w.type === "ctrl_led");
const bgW = scr.widgets.find((w) => sb.createdIds.includes(w.id) && w.type === "shape");
assert.ok(ledW, "状态灯必须使用真实组件类型 ctrl_led");
assert.equal(bgW.style.shapeType, "rect");
assert.equal(bgW.style.bg, "#F8FAFC");
assert.equal(bgW.style.borderColor, "#E2E8F0");

// 3. Qt batchReplaceMediaUrlPrefix 覆盖画布 bgImageUrl、aiReferenceImageUrl 及 w.dataConfig.url
const ru = scr.batchReplaceMediaUrlPrefix("http://127.0.0.1:8080/old/", "https://prod.local/new/");
assert.equal(ru.ok, true);
assert.equal(ru.replacedCount, 3);
assert.equal(scr.dashboard.config.canvas.bgImageUrl, "https://prod.local/new/bg.png");
assert.equal(scr.dashboard.config.canvas.aiReferenceImageUrl, "https://prod.local/new/ref.png");
assert.equal(k1.dataConfig.url, "https://prod.local/new/img.png");

// 4. Word 5 处新表格方法 colWidths 全部严格产出标准字典 {"0": px, ...}
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p1", type: "paragraph", text: "审阅段", comments: [{ author: "张工", text: "核对单位" }] },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 3,
        cols: 2,
        colWidths: { "0": 160, "1": 200 },
        cells: {
          "0,0": { display: "项" }, "0,1": { display: "值" },
          "1,0": { display: "A" },  "1,1": { display: "100", value: "100" },
          "2,0": { display: "B" },  "2,1": { display: "300", value: "300" },
        },
      },
    },
  ],
};
doc._insertStaticTableIndexCol("t1");
doc._addStaticTableShareCol("t1", 2);
doc._addStaticTableRankCol("t1", 2);
const cw1 = doc.config.blocks[1].staticGrid.colWidths;
assert.equal(Array.isArray(cw1), false);
assert.equal(typeof cw1, "object");
assert.equal(Object.keys(cw1).length, 5);

const cmtRes = doc._insertCommentsSummaryTable();
const cmtTbl = doc.config.blocks.find((b) => b.id === cmtRes.blockId);
assert.equal(Array.isArray(cmtTbl.staticGrid.colWidths), false);
assert.equal(cmtTbl.staticGrid.colWidths["0"], 48);

const vhRes = doc._insertVersionHistoryTable();
const vhTbl = doc.config.blocks.find((b) => b.id === vhRes.tableId);
assert.equal(Array.isArray(vhTbl.staticGrid.colWidths), false);
assert.equal(vhTbl.staticGrid.colWidths["0"], 68);

console.log("AUDIT_CLOSURE_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "screen_runtime.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Audit closure node test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "AUDIT_CLOSURE_NODE_PASS" in res.stdout

    # 5. Word 含公式静态表兼容 list/dict colWidths 保留不丢 + autoCaption 在 .docx 与 .html 真导出输出「表 1 · 」「表 2 · 」
    doc_cfg = {
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {
                "id": "t1",
                "type": "table",
                "title": "机组出力明细",
                "autoCaption": True,
                "staticGrid": {
                    "rows": 3,
                    "cols": 2,
                    "colWidths": [80, 260],  # 兼容旧数组形态，且含公式走 document_engine render_report 分支
                    "cells": {
                        "0,0": {"display": "机组"}, "0,1": {"display": "出力"},
                        "1,0": {"display": "1#"},   "1,1": {"display": "120"},
                        "2,0": {"display": "合计"}, "2,1": {"display": "=SUM(ABOVE)", "formula": "=SUM(ABOVE)"},
                    },
                },
            },
            {
                "id": "t2",
                "type": "table",
                "title": "损耗汇总",
                "autoCaption": True,
                "staticGrid": {
                    "rows": 2,
                    "cols": 2,
                    "colWidths": {"0": 100, "1": 240},
                    "cells": {
                        "0,0": {"display": "类别"}, "0,1": {"display": "数值"},
                        "1,0": {"display": "线损"}, "1,1": {"display": "15"},
                    },
                },
            },
        ],
    }
    rendered = render_document(doc_cfg, {})
    assert rendered["blocks"][0]["reportGrid"]["colWidths"].get("0") == 80.0
    assert rendered["blocks"][0]["reportGrid"]["colWidths"].get("1") == 260.0
    assert float(rendered["blocks"][0]["reportGrid"]["cells"]["2,1"]["display"]) == 120.0

    docx_bytes = export_document_to_docx("audit_closure_doc", rendered)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 机组出力明细" in xml_s
    assert "表 2 · 损耗汇总" in xml_s

    html_s = export_document_to_html(rendered, title="audit_closure_doc").decode("utf-8")
    assert "表 1 · 机组出力明细" in html_s
    assert "表 2 · 损耗汇总" in html_s

    # 6. 三端命令面板全量方法引用完整性静态守护（杜绝任何悬空方法名回归）
    import re
    for fname, fn_name in [
        ("designer_screen.js", "getScreenActionCatalog"),
        ("designer_sheet.js", "getSheetActionCatalog"),
        ("designer_doc.js", "getDocActionCatalog"),
    ]:
        src_txt = (ROOT / "frontend" / "js" / fname).read_text(encoding="utf-8")
        s_idx = src_txt.index(f"{fn_name}()")
        e_idx = src_txt.index("  ];", s_idx)
        cat_blk = src_txt[s_idx:e_idx]
        called = sorted(set(re.findall(r"this\.([A-Za-z0-9_]+)\s*\(", cat_blk)))
        assert len(called) >= 40, f"{fname} 命令面板条目异常偏少: {len(called)}"
        missing = [
            m for m in called
            if not re.search(rf"^\s*(?:async\s+)?{re.escape(m)}\s*\(", src_txt, re.M)
        ]
        assert not missing, f"{fname} 命令面板存在未定义方法引用: {missing}"

    # 7. 全局 CSS 必须完整定义弹窗表单 .input-sm 主题样式，且三端所有弹窗 DOM #id 绑定零错配
    app_css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    assert ".input-sm" in app_css and ".input-sm:focus" in app_css
    for fname in ("designer_screen.js", "designer_sheet.js", "designer_doc.js"):
        src_txt = (ROOT / "frontend" / "js" / fname).read_text(encoding="utf-8")
        parts = re.split(r"(?=\n  (?:async )?[_a-zA-Z0-9]+\([^)]*\)\s*\{)", src_txt)
        for part in parts:
            if "modal-backdrop open" not in part:
                continue
            def_ids = set(re.findall(r'id="([A-Za-z0-9_-]+)"', part))
            qry_ids = set(re.findall(r'querySelector\("#([A-Za-z0-9_-]+)"\)', part))
            miss_ids = sorted(qry_ids - def_ids)
            assert not miss_ids, f"{fname} 弹窗存在未定义 DOM ID 引用: {miss_ids}"


def test_round37_qt_chartopts_helpdlg_sheet_fixedw_baseidx_and_doc_swapcols_longsent_e2e():
    """第 37 轮全栈真运行态与真导出测试：Qt 图表视觉批量统一与帮助弹窗联动、Excel 固定宽度分列保前导零与定基指数真 .xlsx 反读、Word 静态表两列互换与超长句审校真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [] }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 批量统一图表视觉选项 + 一键生成 F1 帮助弹窗与 open_dialog 联动按钮
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 37,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [],
    pages: [{
      name: "运行总览",
      widgets: [
        { id: "c1", type: "line", title: "负荷曲线", style: {} },
        { id: "c2", type: "bar", title: "电量柱图", style: {} },
        { id: "b1", type: "ctrl_button", title: "紧急切机", style: { bindVar: "trip_flag" } },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const co = scr.batchSetChartVisualOptions({ renderer: "echarts", smooth: false, showValues: true, showLegend: true }, "page");
assert.equal(co.ok, true);
assert.equal(co.updatedCount, 2); // 跳过 ctrl_button
const c1 = scr.widgets.find((w) => w.id === "c1");
assert.equal(c1.style.renderer, "echarts");
assert.equal(c1.style.smooth, false);
assert.equal(c1.style.showValues, true);
assert.equal(c1.style.showLegend, true);

const hd = scr.generateHelpOverlayDialog();
assert.equal(hd.ok, true);
const dlg = scr.widgets.find((w) => w.id === hd.dialogId);
const hBtn = scr.widgets.find((w) => w.id === hd.buttonId);
const hTxt = scr.widgets.find((w) => w.parentId === hd.dialogId);
assert.equal(dlg.type, "ctrl_dialog");
assert.equal(dlg.visible, false);
assert.equal(hBtn.type, "ctrl_button");
assert.ok(hTxt.text.includes("紧急切机") && hTxt.text.includes("trip_flag"));
const ix = scr.dashboard.config.interactions.find((x) => x.sourceId === hd.buttonId && x.targetId === hd.dialogId);
assert.ok(ix && ix.slot === "open_dialog");

// 2. Excel 固定字符宽度分列（保留前导零）+ 定基指数 (基期=100) 动态公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 37,
  config: {
    sheets: [{
      name: "编码与趋势",
      rows: 5,
      cols: 6,
      cells: {
        "0,0": { value: "流水编码" },     "0,4": { value: "发电量" },
        "1,0": { value: "20260105HD001" }, "1,4": { value: 200 },
        "2,0": { value: "20260106HN009" }, "2,4": { value: 250 },
        "3,0": { value: "20260107HB012" }, "3,4": { value: 300 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const fw = rpt._splitColumnByFixedWidth("8,2,3");
assert.equal(fw.ok, true);
assert.equal(fw.splitRows, 3);
assert.equal(fw.outCols, 3);
assert.equal(rpt.sheet.cells["1,1"].value, "20260105");
assert.equal(rpt.sheet.cells["1,2"].value, "HD");
assert.equal(rpt.sheet.cells["1,3"].value, "001");
assert.equal(rpt.sheet.cells["1,3"].style.format, "text");

// 对第 4 列发电量生成定基指数列（基期 E2=200）
rpt.sel = { r1: 0, c1: 4, r2: 3, c2: 4 };
const bi = rpt._addBaseIndexColumn();
assert.equal(bi.ok, true);
assert.equal(bi.dstCol, 5);
assert.equal(rpt.sheet.cells["0,5"].value, "定基指数(基期=100)");
assert.equal(rpt.sheet.cells["1,5"].value, "=IFERROR(ROUND(E2/$E$2*100, 1), 0)");
assert.equal(rpt.sheet.cells["2,5"].value, "=IFERROR(ROUND(E3/$E$2*100, 1), 0)");

// 3. Word 静态表格任意两列互换（同步互换字典 colWidths）+ 超长句可读性审校
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.config = {
  page: {},
  blocks: [
    { id: "p_short", type: "paragraph", text: "一季度运行平稳，各项指标正常。" },
    { id: "p_long", type: "paragraph", text: "针对今年夏季高温大负荷期间局部变电站主变负载率偏高且无功补偿容量裕度不足的复合运行风险我们联合省调与地调开展了多轮方式校核与紧急切负荷预案演练以保障主网绝对安全。" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 3,
        cols: 3,
        colWidths: { "0": 80, "1": 140, "2": 220 },
        cells: {
          "0,0": { display: "序号" }, "0,1": { display: "电量" }, "0,2": { display: "站点名称" },
          "1,0": { display: "1" },    "1,1": { display: "120" },  "1,2": { display: "东区变" },
          "2,0": { display: "2" },    "2,1": { display: "260" },  "2,2": { display: "西区变" },
        },
      },
    },
  ],
};
const sw = doc._swapStaticTableCols("t1", 1, 2);
assert.equal(sw.ok, true);
const tg = doc.config.blocks[2].staticGrid;
assert.equal(tg.cells["0,1"].display, "站点名称");
assert.equal(tg.cells["0,2"].display, "电量");
assert.equal(tg.cells["1,1"].display, "东区变");
assert.equal(tg.cells["1,2"].display, "120");
assert.equal(tg.colWidths["1"], 220);
assert.equal(tg.colWidths["2"], 140);

const ls = doc._auditLongSentences(60);
assert.equal(ls.count, 1);
assert.equal(ls.items[0].blockId, "p_long");
assert.ok(ls.items[0].length > 60);

// 命令面板三端均收录第 37 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_chart_opts") && scrIds.includes("gen_help_dlg"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("split_fixed_width") && shIds.includes("base_index_col"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_swap_cols") && docIds.includes("audit_long_sent"));

console.log("ROUND37_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-37 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND37_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 固定宽度保前导零 + 定基指数动态公式求值真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "定基与分段",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "序号段"}, "0,1": {"value": "发电量"}, "0,2": {"value": "定基指数"},
                "1,0": {"value": "001", "style": {"format": "text"}}, "1,1": {"value": 200}, "1,2": {"value": "=IFERROR(ROUND(B2/$B$2*100, 1), 0)"},
                "2,0": {"value": "009", "style": {"format": "text"}}, "2,1": {"value": 250}, "2,2": {"value": "=IFERROR(ROUND(B3/$B$2*100, 1), 0)"},
                "3,0": {"value": "012", "style": {"format": "text"}}, "3,1": {"value": 300}, "3,2": {"value": "=IFERROR(ROUND(B4/$B$2*100, 1), 0)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["A2"].value == "001" and ws["A2"].number_format == "@"
    assert float(ws["C2"].value) == 100.0 and float(ws["C3"].value) == 125.0 and float(ws["C4"].value) == 150.0

    # 5. Word 两列互换后真 .docx 反读列顺序与列宽
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "互换列测试", "autoCaption": True,
            "staticGrid": {
                "rows": 2, "cols": 3,
                "colWidths": {"0": 80, "1": 220, "2": 140},
                "cells": {
                    "0,0": {"display": "序号"}, "0,1": {"display": "站点名称"}, "0,2": {"display": "电量"},
                    "1,0": {"display": "1"},    "1,1": {"display": "东区变"},   "1,2": {"display": "120"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round37_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 互换列测试" in xml_s and xml_s.index("站点名称") < xml_s.index("电量")


def test_round38_qt_masterdetail_csv_sheet_delkw_achieve_and_doc_fillempty_outline_e2e():
    """第 38 轮全栈真运行态与真导出测试：Qt 主从级联联动与资产台账 CSV、Excel 按关键字删行与达成率预警公式列真 .xlsx 反读、Word 表格空值填占位符与 Markdown 大纲提纲真 .docx 反读"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 一键生成主从级联联动 + 导出全大屏组件资产台账 CSV
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 38,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [],
    pages: [{
      name: "主控台",
      widgets: [
        { id: "sel_area", type: "ctrl_select", title: "片区筛选", objectName: "selArea", x: 20, y: 20, w: 180, h: 36, style: { bindVar: "area" } },
        { id: "ch_load", type: "line", title: "负荷趋势", objectName: "chLoad", dataset: "ds_load", xField: "ts", yField: "mw", refreshSec: 30, x: 20, y: 80, w: 400, h: 240, style: {} },
        { id: "tbl_det", type: "table", title: "明细台账", objectName: "tblDet", dataset: "ds_load", x: 440, y: 80, w: 400, h: 240, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "sel_area";
scr.multiSelected = new Set(["sel_area", "ch_load", "tbl_det"]);
const md = scr.autoWireMasterDetail();
assert.equal(md.ok, true);
assert.equal(md.addedCount, 2);
assert.equal(md.signal, "onChange");
assert.equal(scr.dashboard.config.interactions.length, 2);
// 重复调用自动去重
const md2 = scr.autoWireMasterDetail();
assert.equal(md2.ok, false);

const inv = scr.buildWidgetsInventoryCsv();
assert.equal(inv.rowCount, 3);
assert.ok(inv.csv.startsWith("\uFEFF"));
assert.ok(inv.csv.includes("主控台") && inv.csv.includes("ds_load") && inv.csv.includes("selArea"));

// 2. Excel 按关键字批量删行 + 「计划+实际」两列派生达成率预警公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 38,
  config: {
    sheets: [{
      name: "考核",
      rows: 6,
      cols: 5,
      cells: {
        "0,0": { value: "状态" },   "0,1": { value: "计划" }, "0,2": { value: "实际" },
        "1,0": { value: "有效" },   "1,1": { value: 100 },    "1,2": { value: 112 },
        "2,0": { value: "已作废" }, "2,1": { value: 50 },     "2,2": { value: 0 },
        "3,0": { value: "有效" },   "3,1": { value: 200 },    "3,2": { value: 140 },
        "4,0": { value: "已作废" }, "4,1": { value: 10 },     "4,2": { value: 0 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 2 };
const dr = rpt._deleteRowsByKeyword("已作废");
assert.equal(dr.ok, true);
assert.equal(dr.deletedRows, 2);
assert.equal(rpt.sheet.cells["1,1"].value, 100);
assert.equal(rpt.sheet.cells["2,1"].value, 200);
assert.equal(rpt.sheet.cells["3,1"], undefined);

// 选中剩余有效 2 行的计划+实际（B1:C3）派生达成率列
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 2 };
const ar = rpt._addAchievementRateColumn();
assert.equal(ar.ok, true);
assert.equal(ar.dstCol, 3);
assert.equal(rpt.sheet.cells["0,3"].value, "达成率");
assert.equal(rpt.sheet.cells["1,3"].value, "=IFERROR(C2/B2, 0)");
assert.equal(rpt.sheet.cells["1,3"].style.bg, "#DCFCE7"); // 112% 达标绿
assert.equal(rpt.sheet.cells["2,3"].style.bg, "#FEE2E2"); // 70% 滞后红
assert.equal(rpt.sheet.cells["1,3"].style.format, "percent_ratio");

// 3. Word 静态表空白格填「—」（跳过合并从格与表头）+ 导出 Markdown 文档大纲提纲
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.docMeta = { name: "电力运行月报" };
doc.config = {
  page: {},
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、运行总览" },
    { id: "h2", type: "heading", level: 2, text: "1.1 负荷特征" },
    { id: "p1", type: "paragraph", text: "正文一段。" },
    {
      id: "t1",
      type: "table",
      staticGrid: {
        rows: 3,
        cols: 3,
        merges: [{ r1: 2, c1: 1, r2: 2, c2: 2 }],
        cells: {
          "0,0": { display: "站点" }, "0,1": { display: "有功" }, "0,2": { display: "备注" },
          "1,0": { display: "东区" }, "1,1": { display: "120" },  "1,2": { display: "" },
          "2,0": { display: "西区" }, "2,1": { display: "" },     "2,2": { display: "" }, // 2,2 是合并从格必须跳过
        },
      },
    },
  ],
};
const fe = doc._fillEmptyStaticTableCells("t1", "—");
assert.equal(fe.ok, true);
assert.equal(fe.filledCount, 2); // 1,2 与 2,1；2,2 合并从格跳过
const tg = doc.config.blocks[3].staticGrid;
assert.equal(tg.cells["1,2"].display, "—");
assert.equal(tg.cells["2,1"].display, "—");
assert.equal(tg.cells["2,2"].display, "");

const om = doc._buildDocumentOutlineMarkdown();
assert.equal(om.headingCount, 2);
assert.equal(om.tblCount, 1);
assert.ok(om.markdown.includes("- 一、运行总览") && om.markdown.includes("  - 1.1 负荷特征"));

// 命令面板三端均收录第 38 轮新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("wire_master_detail") && scrIds.includes("export_widgets_csv"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("del_rows_by_kw") && shIds.includes("achieve_rate_col"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_fill_empty") && docIds.includes("export_outline_md"));

console.log("ROUND38_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-38 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND38_NODE_PASS" in res.stdout

    # 4. 后端真导出验证：Excel 达成率公式动态求值与红绿预警真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "考核",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "计划"}, "0,1": {"value": "实际"}, "0,2": {"value": "达成率"},
                "1,0": {"value": 100}, "1,1": {"value": 112}, "1,2": {"value": "=IFERROR(B2/A2, 0)", "style": {"format": "percent_ratio", "bg": "#DCFCE7", "color": "#15803D"}},
                "2,0": {"value": 200}, "2,1": {"value": 140}, "2,2": {"value": "=IFERROR(B3/A3, 0)", "style": {"format": "percent_ratio", "bg": "#FEE2E2", "color": "#B91C1C"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 1.12) < 1e-6 and ws["C2"].fill.start_color.rgb.endswith("DCFCE7")
    assert abs(float(ws["C3"].value) - 0.70) < 1e-6 and ws["C3"].fill.start_color.rgb.endswith("FEE2E2")

    # 5. Word 空白格填充「—」后真 .docx 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t1", "type": "table", "title": "规范占位表", "autoCaption": True,
            "staticGrid": {
                "rows": 2, "cols": 2,
                "cells": {
                    "0,0": {"display": "站点"}, "0,1": {"display": "备注"},
                    "1,0": {"display": "东区"}, "1,1": {"display": "—", "style": {"align": "center"}},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round38_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 规范占位表" in xml_s and "—" in xml_s


def test_round39_qt_alerts_snap_sheet_compare_forecast_and_doc_loft_kpi_e2e():
    """第 39 轮：验证 Qt 批量告警阈值下发与一键网格吸附规整、Excel 双列对比(Δ/%)与线性趋势外推预测、Word 图表目录与 KPI 看板表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 批量同步/下发告警阈值规则 + 一键网格吸附规整
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 39,
  config: {
    canvas: { width: 1280, height: 720, gridSize: 10 },
    pages: [{
      name: "运行监视",
      widgets: [
        { id: "k1", type: "kpi", title: "1#机组功率", x: 13, y: 27, w: 204, h: 117, dataConfig: { valueField: "mw_1" }, alertRules: [] },
        { id: "k2", type: "kpi", title: "2#机组功率", x: 236, y: 24, w: 198, h: 123, dataConfig: { valueField: "mw_2" }, alertRules: [] },
        { id: "bg", type: "shape", title: "锁定底板", x: 7, y: 9, w: 1203, h: 689, locked: true },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "k1";
scr.multiSelected = new Set(["k1", "k2"]);

// 1a. 批量追加自定义阈值（字段留空自动继承各组件 valueField）
const ar1 = scr.batchApplyAlertRules({
  mode: "append",
  scope: "selection",
  rule: { field: "", op: "gt", value: 95, level: "crit", label: "满载告警" },
});
assert.equal(ar1.ok, true);
assert.equal(ar1.updatedCount, 2);
assert.equal(scr.widgets[0].alertRules[0].field, "mw_1");
assert.equal(scr.widgets[1].alertRules[0].field, "mw_2");
assert.equal(scr.widgets[0].alertRules[0].value, 95);

// 1b. 母版同步与清空
scr.widgets[0].alertRules.push({ field: "mw_1", op: "lt", value: 10, level: "warn", label: "低载预警" });
const arSync = scr.batchApplyAlertRules({ mode: "from_primary", scope: "page_same_type" });
assert.equal(arSync.ok, true);
assert.equal(arSync.updatedCount, 1);
assert.equal(scr.widgets[1].alertRules.length, 2);

const arClr = scr.batchApplyAlertRules({ mode: "clear", scope: "selection" });
assert.equal(arClr.ok, true);
assert.equal(scr.widgets[0].alertRules.length, 0);
assert.equal(scr.widgets[1].alertRules.length, 0);

// 1c. 一键网格吸附规整（跳过锁定底板）
const sg = scr.snapWidgetsToGrid({ gridSize: 10, scope: "page", includeSize: true });
assert.equal(sg.ok, true);
assert.equal(sg.snappedCount, 2);
assert.equal(sg.skippedLocked, 1);
assert.deepEqual([scr.widgets[0].x, scr.widgets[0].y, scr.widgets[0].w, scr.widgets[0].h], [10, 30, 200, 120]);
assert.deepEqual([scr.widgets[1].x, scr.widgets[1].y, scr.widgets[1].w, scr.widgets[1].h], [240, 20, 200, 120]);
assert.equal(scr.widgets[2].x, 7); // 锁定组件保持原坐标

// 2. Excel 两列对比派生「变动额(Δ) + 变动率(%)」+ 最小二乘线性趋势外推预测
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 39,
  config: {
    sheets: [{
      name: "月度对比",
      rows: 10, cols: 8,
      cells: {
        "0,0": { value: "月份" }, "0,1": { value: "上期" }, "0,2": { value: "本期" },
        "1,0": { value: "2026-01" }, "1,1": { value: 100 }, "1,2": { value: 125 },
        "2,0": { value: "2026-02" }, "2,1": { value: 200 }, "2,2": { value: 180 },
        "3,0": { value: "2026-03" }, "3,1": { value: 0 }, "3,2": { value: 50 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const pc = rpt._addPeriodCompareColumns({ baseCol: 1, currCol: 2, colorScheme: "green_up" });
assert.equal(pc.ok, true);
assert.equal(pc.formulaCount, 3);
assert.equal(rpt.sheet.cells["0,3"].value, "变动额(Δ)");
assert.equal(rpt.sheet.cells["0,4"].value, "变动率(%)");
assert.equal(rpt.sheet.cells["1,3"].value, "=C2-B2");
assert.equal(rpt.sheet.cells["1,4"].value, "=IFERROR((C2-B2)/ABS(B2), 0)");
assert.equal(rpt.sheet.cells["1,3"].style.color, "#15803D"); // +25 绿
assert.equal(rpt.sheet.cells["2,3"].style.color, "#B91C1C"); // -20 红

// 线性趋势外推预测（精确线性序列 100, 120, 140, 160 -> 180, 200, 220）
rpt.report.config.sheets.push({
  name: "趋势预测",
  rows: 8, cols: 4,
  cells: {
    "0,0": { value: "月份" }, "0,1": { value: "发电量" },
    "1,0": { value: "2026-01" }, "1,1": { value: 100 },
    "2,0": { value: "2026-02" }, "2,1": { value: 120 },
    "3,0": { value: "2026-03" }, "3,1": { value: 140 },
    "4,0": { value: "2026-04" }, "4,1": { value: 160 },
  },
});
rpt.activeSheetIdx = 1;
rpt.sel = { r1: 1, c1: 0, r2: 4, c2: 1 };
const fc = rpt._addLinearForecastRows({ periods: 3, decimals: 2 });
assert.equal(fc.ok, true);
assert.equal(fc.periods, 3);
assert.equal(fc.forecastCols, 1);
assert.equal(rpt.sheet.cells["5,0"].value, "2026-05");
assert.equal(rpt.sheet.cells["6,0"].value, "2026-06");
assert.equal(rpt.sheet.cells["7,0"].value, "2026-07");
assert.equal(rpt.sheet.cells["5,1"].value, 180);
assert.equal(rpt.sheet.cells["6,1"].value, 200);
assert.equal(rpt.sheet.cells["7,1"].value, 220);
assert.ok(String(rpt.sheet.cells["5,1"].comment || "").includes("R² = 1.000"));

// 3. Word 一键生成「图表目录」+ 一键插入「核心指标摘要看板表」
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、发电运行概况" },
    { id: "ch1", type: "chart", title: "日负荷曲线", chartType: "line" },
    { id: "h2", type: "heading", level: 1, text: "二、设备检修台账" },
    { id: "img1", type: "image", caption: "主变红外测温图" },
    { id: "t1", type: "table", title: "缺陷消缺汇总表", staticGrid: { rows: 2, cols: 2, colWidths: { "0": 120, "1": 120 }, cells: { "0,0": { display: "编号" }, "0,1": { display: "状态" }, "1,0": { display: "D01" }, "1,1": { display: "已闭环" } } } },
  ],
};
const loft = doc._insertListOfFiguresAndTables({ scope: "all", position: "top" });
assert.equal(loft.ok, true);
assert.equal(loft.count, 3);
const loftTbl = doc.config.blocks.find((b) => b.id === loft.tableId);
assert.equal(loftTbl.staticGrid.rows, 4);
assert.equal(loftTbl.staticGrid.cells["1,0"].display, "图 1");
assert.equal(loftTbl.staticGrid.cells["1,3"].display, "一、发电运行概况");
assert.equal(loftTbl.staticGrid.cells["2,0"].display, "图 2");
assert.equal(loftTbl.staticGrid.cells["3,0"].display, "表 1");
assert.equal(loftTbl.staticGrid.cells["3,3"].display, "二、设备检修台账");
// 防递归：再次生成时不把已有图表目录自身计入
const loft2 = doc._insertListOfFiguresAndTables({ scope: "tables", position: "top" });
assert.equal(loft2.ok, true);
assert.equal(loft2.count, 1);

const kpi = doc._insertKpiSummaryTable({ preset: "ops", cols: 4, theme: "teal" });
assert.equal(kpi.ok, true);
const kpiTbl = doc.config.blocks.find((b) => b.id === kpi.tableId);
assert.equal(kpiTbl.staticGrid.rows, 3);
assert.equal(kpiTbl.staticGrid.cols, 4);
assert.equal(Array.isArray(kpiTbl.staticGrid.colWidths), false); // 必须是标准字典
assert.equal(kpiTbl.staticGrid.cells["0,0"].display, "综合可用率");

// 4. 三端命令面板均收录第 39 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_alert_rules") && scrIds.includes("snap_grid"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("period_compare") && shIds.includes("linear_forecast"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("insert_fig_tbl_toc") && docIds.includes("insert_kpi_summary_tbl"));

console.log("ROUND39_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-39 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND39_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：Excel 双列对比公式精确求值（含分母 0 安全归零）+ 预测行批注真 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "对比预测",
            "rows": 5, "cols": 5,
            "cells": {
                "0,0": {"value": "月份"}, "0,1": {"value": "上期"}, "0,2": {"value": "本期"}, "0,3": {"value": "变动额(Δ)"}, "0,4": {"value": "变动率(%)"},
                "1,0": {"value": "2026-01"}, "1,1": {"value": 100}, "1,2": {"value": 125},
                "1,3": {"value": "=C2-B2", "style": {"format": "number2", "color": "#15803D", "bg": "#F0FDF4"}},
                "1,4": {"value": "=IFERROR((C2-B2)/ABS(B2), 0)", "style": {"format": "percent_ratio", "color": "#15803D", "bg": "#F0FDF4"}},
                "2,0": {"value": "2026-02"}, "2,1": {"value": 0}, "2,2": {"value": 50},
                "2,3": {"value": "=C3-B3", "style": {"format": "number2"}},
                "2,4": {"value": "=IFERROR((C3-B3)/ABS(B3), 0)", "style": {"format": "percent_ratio"}},
                "3,0": {"value": "2026-03"}, "3,1": {"value": 180, "comment": "线性趋势外推 (n=4): y = 20.00x + 80.00，R² = 1.000", "style": {"bg": "#F5F3FF", "color": "#5B21B6", "italic": True}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D2"].value) - 25.0) < 1e-6
    assert abs(float(ws["E2"].value) - 0.25) < 1e-6
    assert abs(float(ws["D3"].value) - 50.0) < 1e-6
    assert abs(float(ws["E3"].value) - 0.0) < 1e-6  # 分母为 0 由 IFERROR 安全兜底为 0
    assert ws["B4"].comment is not None and "R² = 1.000" in ws["B4"].comment.text

    # 6. Word 图表目录 + KPI 摘要看板表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "h_loft", "type": "heading", "level": 2, "text": "图表目录"},
            {
                "id": "t_loft", "type": "table", "title": "图表目录", "autoCaption": False, "repeatHeader": True,
                "staticGrid": {
                    "rows": 2, "cols": 4,
                    "colWidths": {"0": 78, "1": 68, "2": 284, "3": 190},
                    "cells": {
                        "0,0": {"display": "编号", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "0,1": {"display": "类型", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "0,2": {"display": "对象名称", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "0,3": {"display": "所属章节", "style": {"bold": True, "bg": "#EFF6FF"}},
                        "1,0": {"display": "图 1", "style": {"bold": True}},
                        "1,1": {"display": "图表"},
                        "1,2": {"display": "日负荷曲线"},
                        "1,3": {"display": "一、发电运行概况"},
                    },
                },
            },
            {
                "id": "t_kpi", "type": "table", "title": "核心指标摘要", "autoCaption": False,
                "staticGrid": {
                    "rows": 3, "cols": 3,
                    "colWidths": {"0": 206, "1": 206, "2": 206},
                    "cells": {
                        "0,0": {"display": "综合可用率", "style": {"bold": True, "bg": "#F0FDFA"}},
                        "0,1": {"display": "累计供能", "style": {"bold": True, "bg": "#F0FDFA"}},
                        "0,2": {"display": "平均负荷率", "style": {"bold": True, "bg": "#F0FDFA"}},
                        "1,0": {"display": "99.82%", "style": {"bold": True, "color": "#0F766E", "fontSize": 16}},
                        "1,1": {"display": "1,284.6 MWh", "style": {"bold": True, "color": "#0F766E", "fontSize": 16}},
                        "1,2": {"display": "76.5%", "style": {"bold": True, "color": "#0F766E", "fontSize": 16}},
                        "2,0": {"display": "同比 +0.18 pt"},
                        "2,1": {"display": "环比 +6.4%"},
                        "2,2": {"display": "高效区间"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round39_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "图表目录" in xml_s and "日负荷曲线" in xml_s and "99.82%" in xml_s
    html_s = export_document_to_html(d_out, title="round39_doc").decode("utf-8")
    assert "图表目录" in html_s and "综合可用率" in html_s and "99.82%" in html_s


def test_round40_qt_similar_groupbox_sheet_posneg_lookup_and_doc_prune_mask_e2e():
    """第 40 轮：验证 Qt 相似选择与 QGroupBox 封装、Excel 正负双列公式与跨表关联填充、Word 表格清空白行列与敏感脱敏端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 一键选择相似组件 + 封装多选为 QGroupBox 分组面板
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 40,
  config: {
    canvas: { width: 1280, height: 720, gridSize: 10 },
    interactions: [{ sourceId: "k1", targetId: "ch1" }],
    pages: [{
      name: "运行总览",
      widgets: [
        { id: "k1", type: "kpi", title: "1#功率", dataset: "ds_gen", x: 60, y: 80, w: 200, h: 100, alertRules: [{ op: "gt", value: 90 }] },
        { id: "k2", type: "kpi", title: "2#功率", dataset: "ds_gen", x: 280, y: 80, w: 200, h: 100, alertRules: [] },
        { id: "ch1", type: "line", title: "负荷曲线", dataset: "ds_gen", x: 60, y: 210, w: 420, h: 200 },
        { id: "ch2", type: "bar", title: "未绑定柱图", x: 520, y: 210, w: 300, h: 200 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "k1";
const simType = scr.selectSimilarWidgets("same_type");
assert.equal(simType.ok, true);
assert.equal(simType.count, 2);
assert.deepEqual(simType.ids.sort(), ["k1", "k2"]);

const simDs = scr.selectSimilarWidgets("same_dataset");
assert.equal(simDs.ok, true);
assert.equal(simDs.count, 3);

const simUnbound = scr.selectSimilarWidgets("unbound_data");
assert.equal(simUnbound.ok, true);
assert.deepEqual(simUnbound.ids, ["ch2"]);

const simAlerts = scr.selectSimilarWidgets("has_alerts");
assert.equal(simAlerts.ok, true);
assert.deepEqual(simAlerts.ids, ["k1"]);

// 封装 k1 + k2 为 QGroupBox
scr.selectedId = "k1";
scr.multiSelected = new Set(["k1", "k2"]);
const gb = scr.wrapSelectionAsGroupBox({ title: "机组指标分区", pad: 14, collapsible: true });
assert.equal(gb.ok, true);
assert.equal(gb.childCount, 2);
const box = scr.widgets.find((w) => w.id === gb.groupBoxId);
assert.equal(box.type, "ctrl_group_box");
assert.equal(box.title, "机组指标分区");
assert.equal(box.x, 46); // 60 - 14
assert.equal(box.y, 46); // 80 - 34
const k1After = scr.widgets.find((w) => w.id === "k1");
const k2After = scr.widgets.find((w) => w.id === "k2");
assert.equal(k1After.parentId, gb.groupBoxId);
assert.equal(k2After.parentId, gb.groupBoxId);
assert.equal(k1After.x, 14);
assert.equal(k2After.x, 234);

// 2. Excel 正负数值拆分为双列公式 + 跨工作表关联匹配填充
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 40,
  config: {
    sheets: [
      {
        name: "流水明细",
        rows: 8, cols: 6,
        cells: {
          "0,0": { value: "站点编号" }, "0,1": { value: "净功率" },
          "1,0": { value: "ST01" },     "1,1": { value: 120.5 },
          "2,0": { value: "ST02" },     "2,1": { value: -45.2 },
          "3,0": { value: "ST99" },     "3,1": { value: 0 },
        },
      },
      {
        name: "站点字典",
        rows: 5, cols: 3,
        cells: {
          "0,0": { value: "编码" }, "0,1": { value: "站点名称" },
          "1,0": { value: "ST01" }, "1,1": { value: "东区一号变" },
          "2,0": { value: "ST02" }, "2,1": { value: "西区二号站" },
        },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const pn = rpt._splitPosNegColumns({ posHeader: "上网电量", negHeader: "下网电量" });
assert.equal(pn.ok, true);
assert.equal(pn.formulaCount, 3);
assert.equal(rpt.sheet.cells["0,2"].value, "上网电量");
assert.equal(rpt.sheet.cells["0,3"].value, "下网电量");
assert.equal(rpt.sheet.cells["1,2"].value, "=IF(B2>0, B2, 0)");
assert.equal(rpt.sheet.cells["2,3"].value, "=IF(B3<0, ABS(B3), 0)");

// 跨表关联填充站点名称（静态精确值模式）
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 3 };
const lk = rpt._crossSheetLookupFill({
  localKeyCol: 0, srcSheetIdx: 1, srcKeyCol: 0, srcValCol: 1, fallback: "未匹配", mode: "value",
});
assert.equal(lk.ok, true);
assert.equal(lk.matchedCount, 2);
assert.equal(lk.missedCount, 1);
assert.equal(rpt.sheet.cells["0,4"].value, "站点名称");
assert.equal(rpt.sheet.cells["1,4"].value, "东区一号变");
assert.equal(rpt.sheet.cells["2,4"].value, "西区二号站");
assert.equal(rpt.sheet.cells["3,4"].value, "未匹配");
assert.equal(rpt.sheet.cells["3,4"].style.bg, "#FEF9C3");

// 3. Word 静态表格清理纯空白行/列 + 全文与表格敏感信息一键脱敏
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p1", type: "paragraph", text: "值班联系人 13812345678，身份证 110101199001011234，邮箱 ops_admin@grid.cn，主机 10.20.30.40，绑定 #{user_phone_13812345678}" },
    {
      id: "t1", type: "table", title: "值班联系表",
      staticGrid: {
        rows: 4, cols: 4,
        colWidths: { "0": 100, "1": 80, "2": 180, "3": 80 },
        cells: {
          "0,0": { display: "姓名" }, "0,1": { display: "" }, "0,2": { display: "电话" }, "0,3": { display: "" },
          "1,0": { display: "张工" }, "1,1": { display: "" }, "1,2": { display: "13987654321" }, "1,3": { display: "" },
          "2,0": { display: "" },     "2,1": { display: "" }, "2,2": { display: "" }, "2,3": { display: "" },
          "3,0": { display: "李工" }, "3,1": { display: "" }, "3,2": { display: "li@corp.org" }, "3,3": { display: "" },
        },
      },
    },
  ],
};
doc.selectedId = "t1";
const pr = doc._pruneEmptyStaticTableRowsCols("active", "both");
assert.equal(pr.ok, true);
assert.equal(pr.removedRows, 1);
assert.equal(pr.removedCols, 2);
const sgAfter = doc.config.blocks[1].staticGrid;
assert.equal(sgAfter.rows, 3);
assert.equal(sgAfter.cols, 2);
assert.equal(Array.isArray(sgAfter.colWidths), false);
assert.equal(sgAfter.colWidths["0"], 100);
assert.equal(sgAfter.colWidths["1"], 180);
assert.equal(sgAfter.cells["2,0"].display, "李工");
assert.equal(sgAfter.cells["2,1"].display, "li@corp.org");

const mk = doc._maskDocumentSensitiveInfo({ phone: true, idcard: true, email: true, ip: true });
assert.equal(mk.ok, true);
assert.equal(mk.maskedCount, 6); // p1 4 处 + t1 2 处，保护 #{user_phone_13812345678}
assert.ok(doc.config.blocks[0].text.includes("138****5678"));
assert.ok(doc.config.blocks[0].text.includes("1101**********1234"));
assert.ok(doc.config.blocks[0].text.includes("o***@grid.cn"));
assert.ok(doc.config.blocks[0].text.includes("10.***.***.40"));
assert.ok(doc.config.blocks[0].text.includes("#{user_phone_13812345678}")); // 动态表达式完好
assert.equal(sgAfter.cells["1,1"].display, "139****4321");
assert.equal(sgAfter.cells["2,1"].display, "l***@corp.org");

// 4. 三端命令面板均收录第 40 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("select_similar") && scrIds.includes("wrap_group_box"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("split_pos_neg") && shIds.includes("cross_sheet_lookup"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_prune_empty") && docIds.includes("mask_doc_sensitive"));

console.log("ROUND40_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-40 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND40_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：Excel 正负分列 =IF / =IF(...ABS) 精确求值与 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "潮流分列",
            "rows": 3, "cols": 4,
            "cells": {
                "0,0": {"value": "站点"}, "0,1": {"value": "净功率"}, "0,2": {"value": "上网电量"}, "0,3": {"value": "下网电量"},
                "1,0": {"value": "东区"}, "1,1": {"value": 120.5},
                "1,2": {"value": "=IF(B2>0, B2, 0)", "style": {"format": "number2"}},
                "1,3": {"value": "=IF(B2<0, ABS(B2), 0)", "style": {"format": "number2"}},
                "2,0": {"value": "西区"}, "2,1": {"value": -45.2},
                "2,2": {"value": "=IF(B3>0, B3, 0)", "style": {"format": "number2"}},
                "2,3": {"value": "=IF(B3<0, ABS(B3), 0)", "style": {"format": "number2"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 120.5) < 1e-6 and abs(float(ws["D2"].value) - 0.0) < 1e-6
    assert abs(float(ws["C3"].value) - 0.0) < 1e-6 and abs(float(ws["D3"].value) - 45.2) < 1e-6

    # 6. Word 清理空行列与敏感脱敏后 .docx / .html 双线真导出验证
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "联系人 138****5678 / o***@grid.cn"},
            {
                "id": "t1", "type": "table", "title": "值班脱敏表", "autoCaption": True,
                "staticGrid": {
                    "rows": 2, "cols": 2, "colWidths": {"0": 120, "1": 200},
                    "cells": {
                        "0,0": {"display": "姓名"}, "0,1": {"display": "联系方式"},
                        "1,0": {"display": "张工"}, "1,1": {"display": "139****4321"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round40_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "138****5678" in xml_s and "139****4321" in xml_s and "表 1 · 值班脱敏表" in xml_s
    html_s = export_document_to_html(d_out, title="round40_doc").decode("utf-8")
    assert "138****5678" in html_s and "139****4321" in html_s


def test_round41_qt_unwrap_resetbtn_sheet_progbar_balance_and_doc_list_actionplan_e2e():
    """第 41 轮：验证 Qt 解包容器与重置筛选按钮、Excel 进度条列与勾稽平衡公式、Word 段落列表批转换与行动计划跟踪表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 一键解包容器释放子组件 + 一键生成「↺ 重置筛选」复位按钮
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 41,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [],
    pages: [{
      name: "调度看板",
      widgets: [
        { id: "grp1", type: "ctrl_group_box", title: "筛选组", x: 100, y: 50, w: 400, h: 120 },
        { id: "f1", type: "ctrl_select", title: "区域", parentId: "grp1", x: 20, y: 40, w: 160, h: 34, style: { bindVar: "area", defaultValue: "ALL" } },
        { id: "f2", type: "ctrl_input", title: "关键字", parentId: "grp1", x: 200, y: 40, w: 160, h: 34, style: { bindVar: "kw" } },
        { id: "ch1", type: "line", title: "负荷趋势", x: 40, y: 200, w: 500, h: 240 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "grp1";
const uw = scr.unwrapSelectedContainer();
assert.equal(uw.ok, true);
assert.equal(uw.releasedCount, 2);
assert.equal(scr.widgets.find((w) => w.id === "grp1"), undefined);
const f1After = scr.widgets.find((w) => w.id === "f1");
assert.equal(f1After.parentId, undefined);
assert.equal(f1After.x, 120); // 100 + 20
assert.equal(f1After.y, 90);  // 50 + 40

const rb = scr.generateResetFiltersButton();
assert.equal(rb.ok, true);
assert.equal(rb.varCount, 2);
assert.equal(rb.refreshCount, 1);
const btn = scr.widgets.find((w) => w.id === rb.buttonId);
assert.equal(btn.type, "ctrl_button");
const ixList = scr.dashboard.config.interactions;
assert.ok(ixList.some((x) => x.sourceId === rb.buttonId && x.slot === "reset_vars"));
assert.ok(ixList.some((x) => x.sourceId === rb.buttonId && x.slot === "set_var" && x.params?.varName === "area" && x.params?.value === "ALL"));
assert.ok(ixList.some((x) => x.sourceId === rb.buttonId && x.slot === "refresh_widget" && x.targetId === "ch1"));

// 2. Excel 可视化进度条列 + 勾稽平衡核查公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 41,
  config: {
    sheets: [{
      name: "考核对账",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "项目" }, "0,1": { value: "完成分" },
        "1,0": { value: "风电" }, "1,1": { value: 90 },
        "2,0": { value: "光伏" }, "2,1": { value: 50 },
        "3,0": { value: "储能" }, "3,1": { value: 20 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const pb = rpt._addProgressBarColumn({ scaleMode: "fixed_100", barWidth: 10, header: "完成条" });
assert.equal(pb.ok, true);
assert.equal(pb.count, 3);
assert.equal(rpt.sheet.cells["1,2"].value, "█████████░ 90.0%");
assert.equal(rpt.sheet.cells["1,2"].style.color, "#15803D");
assert.equal(rpt.sheet.cells["2,2"].value, "█████░░░░░ 50.0%");
assert.equal(rpt.sheet.cells["2,2"].style.color, "#1D4ED8");
assert.equal(rpt.sheet.cells["3,2"].value, "██░░░░░░░░ 20.0%");
assert.equal(rpt.sheet.cells["3,2"].style.color, "#B91C1C");

// 多列明细汇总勾稽核查
rpt.report.config.sheets.push({
  name: "勾稽试算",
  rows: 6, cols: 6,
  cells: {
    "0,0": { value: "一月" }, "0,1": { value: "二月" }, "0,2": { value: "合计" },
    "1,0": { value: 40 },     "1,1": { value: 60 },     "1,2": { value: 100 },
    "2,0": { value: 30 },     "2,1": { value: 50 },     "2,2": { value: 95 },
  },
});
rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 0, r2: 2, c2: 2 };
const bc = rpt._addBalanceCheckColumn({ mode: "sum_to_last", tolerance: 0.01 });
assert.equal(bc.ok, true);
assert.equal(bc.balancedCount, 1);
assert.equal(bc.unbalancedCount, 1);
assert.equal(rpt.sheet.cells["1,3"].value, '=IF(ABS(SUM(A2:B2)-C2)<0.01, "✓ 平衡", SUM(A2:B2)-C2)');
assert.equal(rpt.sheet.cells["1,3"].style.color, "#15803D");
assert.equal(rpt.sheet.cells["2,3"].style.color, "#B91C1C");

// 3. Word 段落原生列表批转换 + 行动计划闭环跟踪表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、本周重点事项" },
    { id: "p1", type: "paragraph", text: "1. 完成主变油色谱在线监测校核", style: {} },
    { id: "p2", type: "paragraph", text: "- 核查保护屏压板运行状态", style: {} },
    { id: "h2", type: "heading", level: 1, text: "二、下周安排" },
    { id: "p3", type: "paragraph", text: "开展迎峰度夏反事故演习", style: {} },
  ],
};
doc.selectedId = "p1";
const bl = doc._batchConvertListStyle({ scope: "section", listType: "ol", stripPrefix: true });
assert.equal(bl.ok, true);
assert.equal(bl.updatedCount, 2);
assert.equal(doc.config.blocks[1].style.listType, "ol");
assert.equal(doc.config.blocks[1].style.olReset, true);
assert.equal(doc.config.blocks[1].text, "完成主变油色谱在线监测校核");
assert.equal(doc.config.blocks[2].text, "核查保护屏压板运行状态");
assert.equal(doc.config.blocks[4].style.listType, undefined); // 第二章节不受影响

const ap = doc._insertActionPlanTable({ preset: "defect", rows: 4 });
assert.equal(ap.ok, true);
const apTbl = doc.config.blocks.find((b) => b.id === ap.tableId);
assert.equal(apTbl.staticGrid.rows, 5);
assert.equal(apTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(apTbl.staticGrid.colWidths), false);
assert.equal(apTbl.repeatHeader, true);
assert.equal(apTbl.autoCaption, true);

// 4. 三端命令面板均收录第 41 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("unwrap_container") && scrIds.includes("gen_reset_filters_btn"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("progress_bar_col") && shIds.includes("balance_check_col"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("batch_list_style") && docIds.includes("insert_action_plan_tbl"));

console.log("ROUND41_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-41 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND41_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：勾稽平衡公式精准求值 + 进度条文本原样导读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "勾稽与进度",
            "rows": 3, "cols": 5,
            "cells": {
                "0,0": {"value": "一月"}, "0,1": {"value": "二月"}, "0,2": {"value": "合计"}, "0,3": {"value": "勾稽核查"}, "0,4": {"value": "进度"},
                "1,0": {"value": 40}, "1,1": {"value": 60}, "1,2": {"value": 100},
                "1,3": {"value": '=IF(ABS(SUM(A2:B2)-C2)<0.01, "✓ 平衡", SUM(A2:B2)-C2)'},
                "1,4": {"value": "█████████░ 90.0%", "style": {"format": "text"}},
                "2,0": {"value": 30}, "2,1": {"value": 50}, "2,2": {"value": 95},
                "2,3": {"value": '=IF(ABS(SUM(A3:B3)-C3)<0.01, "✓ 平衡", SUM(A3:B3)-C3)'},
                "2,4": {"value": "█████░░░░░ 50.0%", "style": {"format": "text"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["D2"].value == "✓ 平衡"
    assert abs(float(ws["D3"].value) - (-15.0)) < 1e-6
    assert ws["E2"].value == "█████████░ 90.0%"

    # 6. Word 原生 listType="ol" 与行动计划跟踪表 .docx / .html 双线真导出验证
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "完成主变油色谱校核", "style": {"listType": "ol", "olReset": True}},
            {"id": "p2", "type": "paragraph", "text": "核查保护屏压板状态", "style": {"listType": "ol"}},
            {
                "id": "t_ap", "type": "table", "title": "缺陷整改闭环跟踪表", "autoCaption": True, "repeatHeader": True,
                "staticGrid": {
                    "rows": 2, "cols": 6,
                    "colWidths": {"0": 48, "1": 236, "2": 76, "3": 92, "4": 68, "5": 88},
                    "cells": {
                        "0,0": {"display": "序号"}, "0,1": {"display": "事项与措施"}, "0,2": {"display": "责任人"},
                        "0,3": {"display": "截止日期"}, "0,4": {"display": "优先级"}, "0,5": {"display": "当前状态"},
                        "1,0": {"display": "1"}, "1,1": {"display": "冷却风扇排查"}, "1,2": {"display": "运维班组"},
                        "1,3": {"display": "2026-12-31"}, "1,4": {"display": "高"}, "1,5": {"display": "进行中"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round41_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "完成主变油色谱校核" in xml_s and "表 1 · 缺陷整改闭环跟踪表" in xml_s and "冷却风扇排查" in xml_s
    html_s = export_document_to_html(d_out, title="round41_doc").decode("utf-8")
    assert "完成主变油色谱校核" in html_s and "缺陷整改闭环跟踪表" in html_s


def test_round42_qt_pageorg_unit_sheet_pairwise_hist_and_doc_extremes_minutes_e2e():
    """第 42 轮：验证 Qt 多子页整理器与单位小数批设、Excel 四则核算列与直方图分箱新表、Word 极值高亮与会议纪要端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 多子页排序与整理器 + 数值单位与小数位一键统一
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderPageTabs = () => {};
scr.dashboard = {
  id: 42,
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [{ id: "ix1", sourceId: "btn1", signal: "onClick", slot: "switch_page", params: { pageIndex: 2, pageName: "告警" } }],
    pages: [
      { name: "总览", widgets: [{ id: "k1", type: "kpi", title: "1#功率", style: {} }, { id: "k2", type: "kpi", title: "2#功率", style: {} }] },
      { name: "发电", widgets: [{ id: "k3", type: "kpi", title: "3#功率", style: {} }] },
      { name: "告警", widgets: [] },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.activePageIdx = 0;

// 交换页序：告警 -> 01 告警，总览 -> 02 总览，发电 -> 03 发电
const po = scr.applyPageOrganizer([
  { oldIdx: 2, name: "01 告警" },
  { oldIdx: 0, name: "02 总览" },
  { oldIdx: 1, name: "03 发电" },
]);
assert.equal(po.ok, true);
assert.equal(po.pageCount, 3);
assert.equal(po.activePageIdx, 1); // 原 0 页迁移到索引 1
assert.equal(po.fixedInteractions, 1);
assert.equal(scr.dashboard.config.interactions[0].params.pageIndex, 0);
assert.equal(scr.dashboard.config.interactions[0].params.pageName, "01 告警");

// 全大屏同类 KPI 统一单位 MW、小数 2 位、前缀 +
scr.selectedId = "k1";
const uf = scr.batchSetNumericUnitFormat({ scope: "all_same_type", unit: "MW", decimals: 2, prefix: "+" });
assert.equal(uf.ok, true);
assert.equal(uf.updatedCount, 3);
assert.equal(scr.pages[1].widgets[0].style.unit, "MW");
assert.equal(scr.pages[1].widgets[0].style.decimals, 2);
assert.equal(scr.pages[2].widgets[0].style.unit, "MW");
assert.equal(scr.pages[2].widgets[0].style.prefix, "+");

// 2. Excel 两列四则核算列 + 频率分布直方图分箱新表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 42,
  config: {
    sheets: [{
      name: "结算明细",
      rows: 10, cols: 6,
      cells: {
        "0,0": { value: "物资" }, "0,1": { value: "单价" }, "0,2": { value: "数量" },
        "1,0": { value: "电缆" }, "1,1": { value: 50 },     "1,2": { value: 12 },
        "2,0": { value: "开关" }, "2,1": { value: 120 },    "2,2": { value: 5 },
        "3,0": { value: "母排" }, "3,1": { value: 80 },     "3,2": { value: 10 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const pw = rpt._addPairwiseCalcColumn({ leftCol: 1, rightCol: 2, op: "mul", format: "currency", header: "总金额", appendTotal: true });
assert.equal(pw.ok, true);
assert.equal(pw.formulaCount, 3);
assert.equal(pw.totalRow, 4);
assert.equal(rpt.sheet.cells["0,3"].value, "总金额");
assert.equal(rpt.sheet.cells["1,3"].value, "=B2*C2");
assert.equal(rpt.sheet.cells["4,3"].value, "=SUM(D2:D4)");
assert.equal(rpt.sheet.cells["4,3"].style.borderBottom, "double");

// 生成直方图分箱统计新表
rpt.report.config.sheets.push({
  name: "观测样本",
  rows: 12, cols: 3,
  cells: {
    "0,0": { value: "负荷" },
    "1,0": { value: 10 }, "2,0": { value: 15 }, "3,0": { value: 22 }, "4,0": { value: 35 },
    "5,0": { value: 48 }, "6,0": { value: 52 }, "7,0": { value: 65 }, "8,0": { value: 78 },
    "9,0": { value: 85 }, "10,0": { value: 100 },
  },
});
rpt.activeSheetIdx = 1;
rpt.sel = { r1: 1, c1: 0, r2: 10, c2: 0 };
const hg = rpt._buildHistogramBinsSheet({ binCount: 5, decimals: 1 });
assert.equal(hg.ok, true);
assert.equal(hg.sampleCount, 10);
assert.equal(hg.binCount, 5);
assert.equal(rpt.sheet.name, "直方图分布");
assert.equal(rpt.sheet.cells["6,1"].value, "=SUM(B2:B6)");
const totalFreq = hg.bins.reduce((a, b) => a + b.count, 0);
assert.equal(totalFreq, 10);

// 3. Word 静态表格极值/负值异常高亮 + 标准会议纪要模块
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [{
    id: "t1", type: "table", title: "站所偏差表",
    staticGrid: {
      rows: 5, cols: 3,
      colWidths: { "0": 80, "1": 120, "2": 120 },
      cells: {
        "0,0": { display: "序号" }, "0,1": { display: "出力" }, "0,2": { display: "偏差" },
        "1,0": { display: "1" },    "1,1": { display: "120" },  "1,2": { display: "15" },
        "2,0": { display: "2" },    "2,1": { display: "80" },   "2,2": { display: "-12" },
        "3,0": { display: "3" },    "3,1": { display: "95" },   "3,2": { display: "5" },
        "4,0": { display: "合计" }, "4,1": { display: "295" },  "4,2": { display: "8" },
      },
    },
  }],
};
doc.selectedId = "t1";
const ext = doc._highlightStaticTableExtremes({ scope: "active", mode: "extremes" });
assert.equal(ext.ok, true);
const sg = doc.config.blocks[0].staticGrid;
assert.equal(sg.cells["1,1"].style.bg, "#DCFCE7"); // 120 最大值绿
assert.equal(sg.cells["2,1"].style.bg, "#FFEDD5"); // 80 最小值橙
assert.equal(sg.cells["2,2"].style.bg, "#FEE2E2"); // -12 负值红
assert.equal(sg.cells["4,1"].style?.bg, undefined); // 合计行保护不参与极值
// 一键清除高亮
const clr = doc._highlightStaticTableExtremes({ scope: "active", mode: "clear" });
assert.equal(clr.ok, true);
assert.equal(sg.cells["1,1"].style.bg, undefined);

const mm = doc._insertMeetingMinutesTemplate({ preset: "dispatch" });
assert.equal(mm.ok, true);
const mmTbl = doc.config.blocks.find((b) => b.id === mm.tableId);
assert.equal(mmTbl.staticGrid.rows, 3);
assert.equal(mmTbl.staticGrid.cols, 4);
assert.equal(Array.isArray(mmTbl.staticGrid.colWidths), false);
assert.ok(doc.config.blocks.some((b) => b.type === "paragraph" && b.style?.listType === "ol"));

// 4. 三端命令面板均收录第 42 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("page_organizer") && scrIds.includes("batch_unit_format"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("pairwise_calc_col") && shIds.includes("histogram_bins"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_highlight_extremes") && docIds.includes("insert_meeting_minutes"));

console.log("ROUND42_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-42 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND42_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：Excel 乘积/防除零商值与 SUM 合计公式精确求值 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "核算",
            "rows": 4, "cols": 5,
            "cells": {
                "0,0": {"value": "单价"}, "0,1": {"value": "数量"}, "0,2": {"value": "金额"}, "0,3": {"value": "均价"},
                "1,0": {"value": 50}, "1,1": {"value": 12}, "1,2": {"value": "=A2*B2"}, "1,3": {"value": "=IFERROR(C2/B2, 0)"},
                "2,0": {"value": 120}, "2,1": {"value": 0}, "2,2": {"value": "=A3*B3"}, "2,3": {"value": "=IFERROR(C3/B3, 0)"},
                "3,0": {"value": "合计"}, "3,2": {"value": "=SUM(C2:C3)", "style": {"bold": True, "borderBottom": "double"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 600.0) < 1e-6
    assert abs(float(ws["D2"].value) - 50.0) < 1e-6
    assert abs(float(ws["D3"].value) - 0.0) < 1e-6
    assert abs(float(ws["C4"].value) - 600.0) < 1e-6

    # 6. Word 极值高亮与会议纪要双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "h1", "type": "heading", "level": 2, "text": "运行调度例会纪要"},
            {
                "id": "t_mm", "type": "table", "title": "运行调度例会纪要信息表", "autoCaption": False,
                "staticGrid": {
                    "rows": 2, "cols": 4, "colWidths": {"0": 92, "1": 218, "2": 92, "3": 218},
                    "cells": {
                        "0,0": {"display": "会议名称"}, "0,1": {"display": "周度电力运行调度会"}, "0,2": {"display": "会议地点"}, "0,3": {"display": "调度中心"},
                        "1,0": {"display": "峰值指标"}, "1,1": {"display": "120", "style": {"bg": "#DCFCE7", "bold": True}}, "1,2": {"display": "偏差"}, "1,3": {"display": "-12", "style": {"bg": "#FEE2E2", "bold": True}},
                    },
                },
            },
            {"id": "p1", "type": "paragraph", "text": "部署下周计划检修停电窗口。", "style": {"listType": "ol", "olReset": True}},
        ],
    }, {})
    docx_bytes = export_document_to_docx("round42_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "运行调度例会纪要" in xml_s and "周度电力运行调度会" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round42_doc").decode("utf-8")
    assert "运行调度例会纪要" in html_s and "部署下周计划检修停电窗口" in html_s


def test_round43_qt_header_snippet_sheet_corr_prorata_and_doc_numfmt_swot_e2e():
    """第 43 轮：验证 Qt 顶部主标题栏与组件片段导回、Excel 相关性矩阵与目标总额分摊、Word 千分位规范化与 SWOT 矩阵端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 顶部主标题栏 + 组件片段 JSON 导出/导入（含容器子项与内部联动重映射）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 43,
  name: "能源综合调度大屏",
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [{ id: "ix_orig", sourceId: "btnA", signal: "onClick", slot: "refresh_widget", targetId: "chA", params: {} }],
    pages: [{
      name: "主控",
      widgets: [
        { id: "grpA", type: "ctrl_group_box", title: "卡组", objectName: "grpCard", x: 100, y: 100, w: 320, h: 140 },
        { id: "btnA", type: "ctrl_button", title: "刷新", objectName: "btnRef", parentId: "grpA", x: 16, y: 40, w: 90, h: 32 },
        { id: "chA", type: "line", title: "曲线", objectName: "chLoad", x: 460, y: 100, w: 300, h: 180 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const hb = scr.generateHeaderBanner({ title: "电网实时监控中心", subtitle: "全网调度", stylePreset: "dark_cmd", height: 64 });
assert.equal(hb.ok, true);
assert.equal(hb.createdIds.length, 4); // shape + title + subtitle + clock
assert.ok(scr.widgets.some((w) => w.type === "clock" && w.groupId === hb.groupId));

// 选中 grpA + chA 导出片段并重新导入（应自动带出子项 btnA 并重映射 ID 与交互）
scr.selectedId = "grpA";
scr.multiSelected = new Set(["grpA", "chA"]);
const exp = scr.exportSelectionSnippetJson();
assert.equal(exp.ok, true);
assert.equal(exp.widgetCount, 3);
assert.equal(exp.interactionCount, 1);

const imp = scr.importSelectionSnippetJson(exp.json, { offsetX: 80, offsetY: 260 });
assert.equal(imp.ok, true);
assert.equal(imp.importedCount, 3);
assert.equal(imp.interactionCount, 1);
const newBtn = scr.widgets.find((w) => imp.importedIds.includes(w.id) && w.type === "ctrl_button");
const newGrp = scr.widgets.find((w) => imp.importedIds.includes(w.id) && w.type === "ctrl_group_box");
const newCh = scr.widgets.find((w) => imp.importedIds.includes(w.id) && w.type === "line");
assert.equal(newBtn.parentId, newGrp.id);
assert.equal(newBtn.objectName, "btnRef_2");
assert.ok(scr.dashboard.config.interactions.some((ix) => ix.sourceId === newBtn.id && ix.targetId === newCh.id));

// 2. Excel 皮尔逊相关性矩阵 + 目标总额按权重分摊公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 43,
  config: {
    sheets: [{
      name: "多指标观测",
      rows: 8, cols: 5,
      cells: {
        "0,0": { value: "风速" }, "0,1": { value: "出力" }, "0,2": { value: "弃风" },
        "1,0": { value: 2 },      "1,1": { value: 20 },     "1,2": { value: 100 },
        "2,0": { value: 4 },      "2,1": { value: 40 },     "2,2": { value: 80 },
        "3,0": { value: 6 },      "3,1": { value: 60 },     "3,2": { value: 60 },
        "4,0": { value: 8 },      "4,1": { value: 80 },     "4,2": { value: 40 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 2 };
const cm = rpt._buildCorrelationMatrixSheet();
assert.equal(cm.ok, true);
assert.equal(cm.colCount, 3);
assert.equal(rpt.sheet.name, "相关性矩阵");
assert.equal(cm.matrix[0][1], 1);   // 风速与出力完全正相关 +1
assert.equal(cm.matrix[0][2], -1);  // 风速与弃风完全负相关 -1
assert.equal(rpt.sheet.cells["1,2"].style.bg, "#BBF7D0");
assert.equal(rpt.sheet.cells["1,3"].style.bg, "#FECACA");

// 切回表 0 执行目标总额 1000 按风速权重分摊
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const pa = rpt._addProrataAllocationColumn({ targetTotal: 1000, decimals: 2, header: "预算分摊" });
assert.equal(pa.ok, true);
assert.equal(pa.formulaCount, 4);
assert.equal(pa.totalRow, 5);
assert.equal(rpt.sheet.cells["1,1"].value, "=ROUND(1000*A2/SUM($A$2:$A$5), 2)");
assert.equal(rpt.sheet.cells["5,1"].value, "=SUM(B2:B5)");

// 3. Word 大额数字千分位规范化（保护年份、长码、动态表达式）+ SWOT 四象限矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p1", type: "paragraph", text: "2026年累计发电 1284500.5 千瓦时，手机 13812345678，编码 001234，表达式 #{val_99999}" },
    {
      id: "t1", type: "table", title: "财务表",
      staticGrid: {
        rows: 2, cols: 2, colWidths: { "0": 120, "1": 160 },
        cells: {
          "0,0": { display: "年份" }, "0,1": { display: "营收" },
          "1,0": { display: "2026年" }, "1,1": { display: "4820500" },
        },
      },
    },
  ],
};
const fn = doc._formatDocumentNumbers("add_commas", "all");
assert.equal(fn.ok, true);
assert.ok(doc.config.blocks[0].text.includes("2026年"));
assert.ok(doc.config.blocks[0].text.includes("1,284,500.5"));
assert.ok(doc.config.blocks[0].text.includes("13812345678"));
assert.ok(doc.config.blocks[0].text.includes("001234"));
assert.ok(doc.config.blocks[0].text.includes("#{val_99999}"));
assert.equal(doc.config.blocks[1].staticGrid.cells["1,1"].display, "4,820,500");

// 剥离千分位还原
const fn2 = doc._formatDocumentNumbers("strip_commas", "all");
assert.equal(fn2.ok, true);
assert.ok(doc.config.blocks[0].text.includes("1284500.5"));
assert.equal(doc.config.blocks[1].staticGrid.cells["1,1"].display, "4820500");

const sw = doc._insertSwotMatrixTable({ preset: "swot" });
assert.equal(sw.ok, true);
const swTbl = doc.config.blocks.find((b) => b.id === sw.tableId);
assert.equal(swTbl.staticGrid.rows, 4);
assert.equal(swTbl.staticGrid.cols, 2);
assert.equal(Array.isArray(swTbl.staticGrid.colWidths), false);
assert.equal(swTbl.staticGrid.cells["0,0"].display, "优势 (Strengths)");

// 4. 三端命令面板均收录第 43 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_header_banner") && scrIds.includes("snippet_io"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("correlation_matrix") && shIds.includes("prorata_alloc"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("format_doc_numbers") && docIds.includes("insert_swot_matrix"));

console.log("ROUND43_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-43 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND43_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：总额分摊公式精确求值与合计校验 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "预算分摊",
            "rows": 5, "cols": 3,
            "cells": {
                "0,0": {"value": "权重"}, "0,1": {"value": "分摊金额"},
                "1,0": {"value": 2}, "1,1": {"value": "=ROUND(1000*A2/SUM($A$2:$A$4), 2)"},
                "2,0": {"value": 3}, "2,1": {"value": "=ROUND(1000*A3/SUM($A$2:$A$4), 2)"},
                "3,0": {"value": 5}, "3,1": {"value": "=ROUND(1000*A4/SUM($A$2:$A$4), 2)"},
                "4,0": {"value": "分摊合计"}, "4,1": {"value": "=SUM(B2:B4)", "style": {"bold": True, "borderBottom": "double"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B2"].value) - 200.0) < 1e-6
    assert abs(float(ws["B3"].value) - 300.0) < 1e-6
    assert abs(float(ws["B4"].value) - 500.0) < 1e-6
    assert abs(float(ws["B5"].value) - 1000.0) < 1e-6

    # 6. Word 千分位数字与 SWOT 四象限矩阵双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "2026年累计发电 1,284,500.5 千瓦时"},
            {
                "id": "t_swot", "type": "table", "title": "SWOT 综合态势四象限分析", "autoCaption": False,
                "staticGrid": {
                    "rows": 2, "cols": 2, "colWidths": {"0": 310, "1": 310},
                    "cells": {
                        "0,0": {"display": "优势 (Strengths)", "style": {"bold": True, "bg": "#DCFCE7"}},
                        "0,1": {"display": "劣势 (Weaknesses)", "style": {"bold": True, "bg": "#FFEDD5"}},
                        "1,0": {"display": "核心技术自主可控"},
                        "1,1": {"display": "高峰弹性待增强"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round43_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "1,284,500.5" in xml_s and "优势 (Strengths)" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round43_doc").decode("utf-8")
    assert "1,284,500.5" in html_s and "优势 (Strengths)" in html_s


def test_round44_qt_sidenav_vars_sheet_weighted_dates_and_doc_todos_compare_e2e():
    """第 44 轮：验证 Qt 左侧竖向侧边导航栏与内存变量工况导回、Excel 加权得分公式与日期维度展开、Word 未完稿占位体检与多方案比选表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 左侧竖向侧边导航栏（同步全页并各页高亮自身）+ 内存变量工况预设 JSON 导出/导入
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 44,
  config: {
    canvas: { width: 1280, height: 720 },
    vars: { mode: "normal", threshold: 80 },
    varSchema: [{ key: "mode", label: "工况" }],
    interactions: [],
    pages: [
      { name: "总览", widgets: [] },
      { name: "告警", widgets: [] },
    ],
  },
};
scr._normalizePagesAndWidgets();
const sn = scr.generateSideNavBar({ width: 160, theme: "dark", topOffset: 60, syncAllPages: true });
assert.equal(sn.ok, true);
assert.equal(sn.pagesTouched, 2);
assert.equal(sn.createdCount, 6); // 每页 1 底座 + 2 按钮 = 3 × 2
assert.equal(scr.pages[0].widgets.filter((w) => w.type === "ctrl_button")[0].style.variant, "primary");
assert.equal(scr.pages[1].widgets.filter((w) => w.type === "ctrl_button")[1].style.variant, "primary");
assert.equal(scr.dashboard.config.interactions.filter((x) => x.slot === "switch_page").length, 4);

const vpExp = scr.exportVarsSnapshotJson();
assert.equal(vpExp.ok, true);
assert.equal(vpExp.varCount, 2);
const vpMerge = scr.importVarsSnapshotJson(JSON.stringify({ vars: { threshold: 95, peakFlag: true } }), "merge");
assert.equal(vpMerge.ok, true);
assert.equal(scr.dashboard.config.vars.mode, "normal");
assert.equal(scr.dashboard.config.vars.threshold, 95);
assert.equal(scr.dashboard.config.vars.peakFlag, true);
const vpRep = scr.importVarsSnapshotJson(JSON.stringify({ vars: { mode: "emergency" } }), "replace");
assert.equal(vpRep.ok, true);
assert.deepEqual(Object.keys(scr.dashboard.config.vars), ["mode"]);

// 2. Excel 加权综合得分公式列 + 日期列展开年/季/月/星期维度
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 44,
  config: {
    sheets: [{
      name: "考核评标",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "方案" }, "0,1": { value: "安全" }, "0,2": { value: "效率" }, "0,3": { value: "成本" },
        "1,0": { value: "甲" },   "1,1": { value: 90 },     "1,2": { value: 95 },     "1,3": { value: 80 },
        "2,0": { value: "乙" },   "2,1": { value: 50 },     "2,2": { value: 55 },     "2,3": { value: 60 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 3 };
const wsRes = rpt._addWeightedScoreColumn({ weights: [30, 40, 30], decimals: 2, header: "综合分" });
assert.equal(wsRes.ok, true);
assert.equal(wsRes.formulaCount, 2);
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(B2*0.3+C2*0.4+D2*0.3, 2)");
assert.equal(rpt.sheet.cells["1,4"].style.bg, "#DCFCE7"); // 89 >= 85 绿
assert.equal(rpt.sheet.cells["2,4"].style.bg, "#FEE2E2"); // 55 < 60 红

// 日期列展开 4 维度
rpt.report.config.sheets.push({
  name: "运行日期",
  rows: 6, cols: 8,
  cells: {
    "0,0": { value: "日期" },
    "1,0": { value: "2026-08-15" },
    "2,0": { value: "2026年1月5日" },
    "3,0": { value: "20261228" },
  },
});
rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const dd = rpt._expandDateDimensions({ year: true, quarter: true, month: true, weekday: true });
assert.equal(dd.ok, true);
assert.equal(dd.expandedCols, 4);
assert.equal(dd.rowCount, 3);
assert.equal(rpt.sheet.cells["1,1"].value, 2026);
assert.equal(rpt.sheet.cells["1,2"].value, "Q3");
assert.equal(rpt.sheet.cells["1,3"].value, "08");
assert.equal(rpt.sheet.cells["1,4"].value, "周六");
assert.equal(rpt.sheet.cells["2,2"].value, "Q1");
assert.equal(rpt.sheet.cells["2,3"].value, "01");
assert.equal(rpt.sheet.cells["3,2"].value, "Q4");

// 3. Word 未完稿占位符体检 + 多方案比选矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、总体结论" },
    { id: "p1", type: "paragraph", text: "本期投资回报周期为 TBD，详见下表 TODO 补齐。" },
    {
      id: "t1", type: "table", title: "信息表",
      staticGrid: {
        rows: 2, cols: 2, colWidths: { "0": 120, "1": 160 },
        cells: {
          "0,0": { display: "审核人" }, "0,1": { display: "日期" },
          "1,0": { display: "（请填写）" }, "1,1": { display: "待确认" },
        },
      },
    },
  ],
};
const td = doc._auditDocumentTodos(["暂定"]);
assert.equal(td.ok, true);
assert.equal(td.totalHits, 4); // TBD + TODO + 请填写 + 待确认
assert.equal(td.itemCount, 3); // p1 + 2 cells
assert.equal(td.hits[0].section, "一、总体结论");

const oc = doc._insertOptionComparisonTable({ preset: "tech" });
assert.equal(oc.ok, true);
const ocTbl = doc.config.blocks.find((b) => b.id === oc.tableId);
assert.equal(ocTbl.staticGrid.rows, 5);
assert.equal(ocTbl.staticGrid.cols, 4);
assert.equal(Array.isArray(ocTbl.staticGrid.colWidths), false);
assert.equal(ocTbl.staticGrid.cells["0,1"].style.bg, "#DCFCE7"); // 推荐方案列绿底

// 4. 三端命令面板均收录第 44 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_side_nav") && scrIds.includes("vars_preset_io"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("weighted_score_col") && shIds.includes("expand_date_dims"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("audit_doc_todos") && docIds.includes("insert_option_compare"));

console.log("ROUND44_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-44 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND44_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：加权得分公式精确求值 + 月份保前导零 "08" .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "评标与维度",
            "rows": 3, "cols": 6,
            "cells": {
                "0,0": {"value": "安全"}, "0,1": {"value": "效率"}, "0,2": {"value": "成本"}, "0,3": {"value": "综合分"}, "0,4": {"value": "月份"},
                "1,0": {"value": 90}, "1,1": {"value": 95}, "1,2": {"value": 80},
                "1,3": {"value": "=ROUND(A2*0.3+B2*0.4+C2*0.3, 2)", "style": {"format": "number2", "bg": "#DCFCE7"}},
                "1,4": {"value": "08", "style": {"format": "text"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D2"].value) - 89.0) < 1e-6
    assert str(ws["E2"].value) == "08" and ws["E2"].number_format == "@"

    # 6. Word 多方案比选表双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_cmp", "type": "table", "title": "技术路线方案综合比选表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 4, "colWidths": {"0": 110, "1": 185, "2": 185, "3": 140},
                "cells": {
                    "0,0": {"display": "评估维度"}, "0,1": {"display": "方案 A（推荐）", "style": {"bold": True, "bg": "#DCFCE7"}},
                    "0,2": {"display": "方案 B（备选）"}, "0,3": {"display": "比选结论"},
                    "1,0": {"display": "扩展性"}, "1,1": {"display": "模块化分层解耦"}, "1,2": {"display": "单体紧耦合"}, "1,3": {"display": "方案 A 优"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round44_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 技术路线方案综合比选表" in xml_s and "方案 A（推荐）" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round44_doc").decode("utf-8")
    assert "技术路线方案综合比选表" in html_s and "模块化分层解耦" in html_s


def test_round45_qt_palette_oob_sheet_cagr_errs_and_doc_bm_glossary_e2e():
    """第 45 轮：验证 Qt 图表系列色板统一与越界拉回自愈、Excel CAGR 复合增速与错误排查、Word 自动章节书签与指标口径表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 图表系列色板一键统一 + 越界与畸形尺寸组件拉回安全区
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 45,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "主控",
      widgets: [
        { id: "c1", type: "line", title: "负荷", x: -40, y: 10, w: 300, h: 200, style: {} },
        { id: "c2", type: "bar", title: "电量", x: 1100, y: 600, w: 300, h: 200, style: {} },
        { id: "t_tiny", type: "text", title: "过小文本", x: 100, y: 100, w: 10, h: 10, style: {} },
        { id: "hdr", type: "shape", title: "合法全宽顶栏", x: 0, y: 0, w: 1280, h: 60, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const pal = scr.batchSetChartPalette({ scope: "all_charts", preset: "okabe_ito" });
assert.equal(pal.ok, true);
assert.equal(pal.updatedCount, 2);
assert.equal(scr.widgets[0].style.palette[0], "#0072B2");
assert.equal(scr.widgets[1].style.palette[1], "#E69F00");

const palRst = scr.batchSetChartPalette({ scope: "all_charts", preset: "reset" });
assert.equal(palRst.ok, true);
assert.equal(scr.widgets[0].style.palette, undefined);

const oob = scr.fixOutOfBoundsWidgets("all_pages", 8);
assert.equal(oob.ok, true);
assert.equal(oob.fixedCount, 3); // c1(负x), c2(右下越界), t_tiny(过小)；hdr 合法全宽不动
assert.equal(scr.widgets[0].x, 8);
assert.equal(scr.widgets[1].x, 1280 - 8 - 300);
assert.equal(scr.widgets[1].y, 720 - 8 - 200);
assert.equal(scr.widgets[2].w, 32);
assert.equal(scr.widgets[2].h, 24);
assert.equal(scr.widgets[3].x, 0);

// 2. Excel 复合增速 CAGR 双列公式 + 公式错误与除零风险排查
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 45,
  config: {
    sheets: [{
      name: "五年装机",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "能源" }, "0,1": { value: "2021" }, "0,2": { value: "2026" },
        "1,0": { value: "风电" }, "1,1": { value: 100 },    "1,2": { value: 161.051 },
        "2,0": { value: "火电" }, "2,1": { value: 200 },    "2,2": { value: 180 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 2 };
const cg = rpt._addCagrGrowthColumns({ startCol: 1, endCol: 2, periods: 5 });
assert.equal(cg.ok, true);
assert.equal(cg.formulaCount, 2);
assert.equal(rpt.sheet.cells["0,3"].value, "区间累计增幅");
assert.equal(rpt.sheet.cells["0,4"].value, "5期CAGR");
assert.equal(rpt.sheet.cells["1,4"].value, "=IFERROR(POWER(C2/B2, 1/5)-1, 0)");
assert.equal(rpt.sheet.cells["1,4"].style.color, "#15803D");
assert.equal(rpt.sheet.cells["2,4"].style.color, "#B91C1C");

// 注入典型公式问题做错误排查测试
rpt.sheet.cells["4,0"] = { value: "#DIV/0!" };
rpt.sheet.cells["4,1"] = { value: "=SUM(B2:B3" };
rpt.sheet.cells["4,2"] = { value: "=C2/B2" };
const errAudit = rpt._auditSheetErrors("workbook");
assert.equal(errAudit.ok, true);
assert.equal(errAudit.errorCount, 2); // #DIV/0! + 括号不匹配
assert.equal(errAudit.warnCount, 1);  // =C2/B2 除零风险

// 3. Word 自动章节锚点书签 + 核心指标口径说明表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、运行总览" },
    { id: "h2", type: "heading", level: 2, text: "1.1 负荷特征", bookmark: "custom_keep" },
    { id: "h3", type: "heading", level: 3, text: "指标明细" },
    { id: "h4", type: "heading", level: 4, text: "四级子项不自动加" },
  ],
};
const abm = doc._autoBookmarkAllHeadings(3, false);
assert.equal(abm.ok, true);
assert.equal(abm.addedCount, 2); // h1 与 h3；h2 保留已有 custom_keep，h4 超过 maxLevel=3
assert.equal(doc.config.blocks[0].bookmark, "sec_1_一_运行总览");
assert.equal(doc.config.blocks[1].bookmark, "custom_keep");
assert.equal(doc.config.blocks[2].bookmark, "sec_3_指标明细");
assert.equal(doc.config.blocks[3].bookmark, undefined);

const mg = doc._insertMetricGlossaryTable({ preset: "energy" });
assert.equal(mg.ok, true);
const mgTbl = doc.config.blocks.find((b) => b.id === mg.tableId);
assert.equal(mgTbl.staticGrid.rows, 5);
assert.equal(mgTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(mgTbl.staticGrid.colWidths), false);
assert.equal(mgTbl.autoCaption, true);
assert.equal(mgTbl.repeatHeader, true);

// 4. 三端命令面板均收录第 45 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_chart_palette") && scrIds.includes("fix_out_of_bounds"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("cagr_growth_cols") && shIds.includes("sheet_error_audit"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("auto_bookmark_headings") && docIds.includes("insert_metric_glossary"));

console.log("ROUND45_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-45 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND45_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：Excel CAGR POWER 公式精准求值 10% 并反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "CAGR",
            "rows": 3, "cols": 5,
            "cells": {
                "0,0": {"value": "2021"}, "0,1": {"value": "2026"}, "0,2": {"value": "累计增幅"}, "0,3": {"value": "5期CAGR"},
                "1,0": {"value": 100}, "1,1": {"value": 161.051},
                "1,2": {"value": "=IFERROR((B2-A2)/ABS(A2), 0)", "style": {"format": "percent_ratio"}},
                "1,3": {"value": "=IFERROR(POWER(B2/A2, 1/5)-1, 0)", "style": {"format": "percent_ratio"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 0.61051) < 1e-5
    assert abs(float(ws["D2"].value) - 0.10) < 1e-5

    # 6. Word 核心指标口径说明表双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_mg", "type": "table", "title": "能源电力核心指标口径说明表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 112, "1": 58, "2": 174, "3": 100, "4": 176},
                "cells": {
                    "0,0": {"display": "指标名称"}, "0,1": {"display": "单位"}, "0,2": {"display": "计算公式"}, "0,3": {"display": "数据来源"}, "0,4": {"display": "统计口径说明"},
                    "1,0": {"display": "设备等效可用率"}, "1,1": {"display": "%"}, "1,2": {"display": "可用小时数 / 日历小时数 × 100%"}, "1,3": {"display": "SCADA / EMS"}, "1,4": {"display": "剔除电网限电影响"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round45_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 能源电力核心指标口径说明表" in xml_s and "设备等效可用率" in xml_s
    html_s = export_document_to_html(d_out, title="round45_doc").decode("utf-8")
    assert "能源电力核心指标口径说明表" in html_s and "SCADA / EMS" in html_s


def test_round46_qt_alignkey_kpistrip_sheet_quad_len_and_doc_clrcmt_chklist_e2e():
    """第 46 轮：验证 Qt 关键对象对齐与 KPI 横条生成、Excel 四象限打标与 =LEN 校验、Word 批注清理与核查清单端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 关键对象精准对齐 + 一键生成顶部等宽 KPI 指标卡横条
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 46,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "主控",
      widgets: [
        { id: "w_key", type: "kpi", title: "锚点卡", x: 150, y: 220, w: 220, h: 110 },
        { id: "w_b", type: "kpi", title: "从卡B", x: 400, y: 360, w: 180, h: 90 },
        { id: "w_c", type: "kpi", title: "从卡C", x: 650, y: 480, w: 160, h: 80 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "w_key";
scr.multiSelected = new Set(["w_key", "w_b", "w_c"]);
const al = scr.alignSelectionToKeyObject("left");
assert.equal(al.ok, true);
assert.equal(al.alignedCount, 2);
assert.equal(scr.widgets[0].x, 150); // 锚点不动
assert.equal(scr.widgets[1].x, 150);
assert.equal(scr.widgets[2].x, 150);
const aw = scr.alignSelectionToKeyObject("same_w");
assert.equal(aw.ok, true);
assert.equal(scr.widgets[1].w, 220);
assert.equal(scr.widgets[2].w, 220);

const ks = scr.generateKpiStrip({ preset: "energy", count: 4, topY: 72, height: 96, gap: 12 });
assert.equal(ks.ok, true);
assert.equal(ks.createdIds.length, 4);
const stripCards = scr.widgets.filter((w) => ks.createdIds.includes(w.id));
assert.equal(stripCards[0].x, 16);
assert.equal(stripCards[0].y, 72);
assert.equal(stripCards[0].style.unit, "MW");
assert.equal(stripCards[3].x + stripCards[3].w, 1280 - 16); // 右边精准齐平安全边距

// 2. Excel 四象限打标 + 文本字符长度 (=LEN) 超长风险校验
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 46,
  config: {
    sheets: [{
      name: "资产组合",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "项目名称" }, "0,1": { value: "规模" }, "0,2": { value: "增速" },
        "1,0": { value: "光伏一期" }, "1,1": { value: 200 },    "1,2": { value: 30 },
        "2,0": { value: "风电二期超长名称测试字符串" }, "2,1": { value: 180 }, "2,2": { value: 5 },
        "3,0": { value: "储能三期" }, "3,1": { value: 40 },     "3,2": { value: 28 },
        "4,0": { value: "旧站" },     "4,1": { value: 20 },     "4,2": { value: 2 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 2 };
const qc = rpt._addQuadrantClassifyColumn({ xCol: 1, yCol: 2, splitBy: "median", labelPreset: "bcg" });
assert.equal(qc.ok, true);
assert.equal(qc.count, 4);
assert.equal(rpt.sheet.cells["1,3"].value, "明星 (高X高Y)");
assert.equal(rpt.sheet.cells["2,3"].value, "金牛 (高X低Y)");
assert.equal(rpt.sheet.cells["3,3"].value, "问题 (低X高Y)");
assert.equal(rpt.sheet.cells["4,3"].value, "瘦狗 (低X低Y)");

// 对第 0 列项目名称做 8 字符上限校验
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 3 };
const tl = rpt._addTextLengthAuditColumn({ maxLen: 8 });
assert.equal(tl.ok, true);
assert.equal(tl.totalRows, 4);
assert.equal(tl.overCount, 1);
assert.equal(rpt.sheet.cells["2,4"].value, "=LEN(A3)");
assert.equal(rpt.sheet.cells["2,4"].style.bg, "#FEE2E2");
assert.ok(String(rpt.sheet.cells["2,4"].comment || "").includes("超出上限 8"));

// 3. Word 批注清理（先清已关闭，再清空全部）+ 验收核查清单表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  comments: [{ author: "审校", text: "全文已核", resolved: true }],
  blocks: [
    {
      id: "p1", type: "paragraph", text: "测试段落",
      comments: [
        { author: "甲", text: "已修改关闭", resolved: true },
        { author: "乙", text: "待进一步核实", resolved: false },
      ],
    },
  ],
};
const cc1 = doc._clearAllDocumentComments("resolved");
assert.equal(cc1.ok, true);
assert.equal(cc1.removedCount, 2);
assert.equal(cc1.remainingCount, 1);
assert.equal(doc.config.blocks[0].comments.length, 1);
assert.equal(doc.config.comments.length, 0);

const cc2 = doc._clearAllDocumentComments("all");
assert.equal(cc2.ok, true);
assert.equal(cc2.removedCount, 1);
assert.equal(doc.config.blocks[0].comments.length, 0);

const ck = doc._insertChecklistTable({ preset: "delivery" });
assert.equal(ck.ok, true);
const ckTbl = doc.config.blocks.find((b) => b.id === ck.tableId);
assert.equal(ckTbl.staticGrid.rows, 5);
assert.equal(ckTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(ckTbl.staticGrid.colWidths), false);
assert.equal(ckTbl.staticGrid.cells["1,0"].display, "☐");

// 4. 三端命令面板均收录第 46 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("align_key_object") && scrIds.includes("gen_kpi_strip"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("quadrant_classify") && shIds.includes("text_len_audit"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("clear_doc_comments") && docIds.includes("insert_checklist_tbl"));

console.log("ROUND46_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-46 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND46_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：=LEN 公式精确求值 + 超长批注反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "长度核查",
            "rows": 3, "cols": 3,
            "cells": {
                "0,0": {"value": "名称"}, "0,1": {"value": "字符数"},
                "1,0": {"value": "风电二期超长名称测试"},
                "1,1": {"value": "=LEN(A2)", "comment": "超出上限 8 字符", "style": {"format": "number0", "bg": "#FEE2E2"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert int(float(ws["B2"].value)) == 10
    assert ws["B2"].comment is not None and "超出上限 8" in ws["B2"].comment.text

    # 6. Word 验收核查清单双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_ck", "type": "table", "title": "正式报告终稿交付核查清单", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 46, "1": 152, "2": 244, "3": 88, "4": 90},
                "cells": {
                    "0,0": {"display": "核对"}, "0,1": {"display": "核查项"}, "0,2": {"display": "验收标准"}, "0,3": {"display": "结论"}, "0,4": {"display": "责任人"},
                    "1,0": {"display": "☐"}, "1,1": {"display": "未完稿占位符清零"}, "1,2": {"display": "全文无 TODO/TBD 残留"}, "1,3": {"display": "待核查"}, "1,4": {"display": "编制人"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round46_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 正式报告终稿交付核查清单" in xml_s and "☐" in xml_s and "未完稿占位符清零" in xml_s
    html_s = export_document_to_html(d_out, title="round46_doc").decode("utf-8")
    assert "正式报告终稿交付核查清单" in html_s and "☐" in html_s


def test_round47_qt_filterbar_themepage_sheet_aging_tagfreq_and_doc_conf_align_e2e():
    """第 47 轮：验证 Qt 筛选条件栏与主题变体副页克隆、Excel 工期账龄分档与多标签频次统计、Word 保密声明框与静态表格智能对齐端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 顶部筛选条件栏 + 克隆为深色/浅色主题副页
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderPageTabs = () => {};
scr.dashboard = {
  id: 47,
  config: {
    canvas: { width: 1280, height: 720 },
    vars: {},
    interactions: [],
    pages: [{
      name: "综合总览",
      widgets: [
        { id: "ch_main", type: "line", title: "负荷曲线", objectName: "chLoad", x: 20, y: 140, w: 600, h: 300, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const fb = scr.generateFilterBar({ preset: "ops", topY: 70, theme: "dark" });
assert.equal(fb.ok, true);
assert.equal(fb.createdIds.length, 6);
assert.equal(scr.dashboard.config.vars.timeRange, "今日");
assert.equal(scr.dashboard.config.vars.area, "全网");
assert.equal(fb.wireCount, 3); // 1 reset_vars + 2 refresh_widget

// 克隆为浅色打印汇报版副页
const cp = scr.clonePageWithThemeVariant("light", "综合总览 · 打印版");
assert.equal(cp.ok, true);
assert.equal(cp.pageIdx, 1);
assert.equal(cp.widgetCount, 7);
assert.equal(cp.interactionCount, 3);
assert.equal(scr.pages[1].bgColor, "#F1F5F9");
const clonedChart = scr.pages[1].widgets.find((w) => w.type === "line");
assert.equal(clonedChart.style.cardBg, "#FFFFFF");
assert.equal(clonedChart.objectName, "chLoad_lt");

// 2. Excel 日期差工期/账龄分档 + 多标签拆分频次统计新表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 47,
  config: {
    sheets: [{
      name: "应收账款",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "客户" }, "0,1": { value: "开票日" },     "0,2": { value: "故障标签" },
        "1,0": { value: "甲" },   "1,1": { value: "2026-12-10" }, "1,2": { value: "过热, 异响, 漏油" },
        "2,0": { value: "乙" },   "2,1": { value: "2026-11-01" }, "2,2": { value: "过热；漏油" },
        "3,0": { value: "丙" },   "3,1": { value: "2026-08-01" }, "3,2": { value: "过热、振动" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const ag = rpt._addDateDiffAgingColumns({ mode: "vs_ref", startCol: 1, refDate: "2026-12-28", includeAging: true });
assert.equal(ag.ok, true);
assert.equal(ag.rowCount, 3);
assert.equal(ag.over90Count, 1);
assert.equal(rpt.sheet.cells["1,2"].value, 18); // 注意：选中 c1=1,c2=1，写入列 2/3，我们先对 c2=2 做标签测试或移到新表
assert.equal(rpt.sheet.cells["1,3"].value, "0~30天");
assert.equal(rpt.sheet.cells["2,3"].value, "31~60天");
assert.equal(rpt.sheet.cells["3,3"].value, "90天以上");
assert.equal(rpt.sheet.cells["3,3"].style.bg, "#FEE2E2");

// 在独立表验证多标签拆分频次统计
rpt.report.config.sheets.push({
  name: "缺陷标签表",
  rows: 6, cols: 3,
  cells: {
    "0,0": { value: "缺陷标签" },
    "1,0": { value: "过热, 异响, 漏油" },
    "2,0": { value: "过热；漏油" },
    "3,0": { value: "过热、振动" },
  },
});
rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const tf = rpt._buildTagFrequencySheet({ sepMode: "auto", skipHeader: true });
assert.equal(tf.ok, true);
assert.equal(tf.tagCount, 4);
assert.equal(tf.recordCount, 3);
assert.equal(tf.topTag, "过热");
assert.equal(tf.topCount, 3);
assert.equal(rpt.sheet.name, "标签频次统计");
assert.equal(rpt.sheet.cells["1,1"].value, "过热");
assert.equal(rpt.sheet.cells["1,2"].value, 3);
assert.equal(rpt.sheet.cells["1,3"].value, 1);

// 3. Word 保密等级声明框 + 静态表格智能对齐规整
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "pb0", type: "pagebreak" },
    {
      id: "t1", type: "table", title: "经营明细表",
      staticGrid: {
        rows: 3, cols: 4, colWidths: { "0": 60, "1": 200, "2": 120, "3": 120 },
        cells: {
          "0,0": { display: "序号" }, "0,1": { display: "项目说明" }, "0,2": { display: "金额" },      "0,3": { display: "达成率" },
          "1,0": { display: "1" },    "1,1": { display: "东区技改项目" }, "1,2": { display: "1,280.50" }, "1,3": { display: "98.5%" },
          "2,0": { display: "2" },    "2,1": { display: "西区储能工程" }, "2,2": { display: "¥640.00" },  "2,3": { display: "102.0%" },
        },
      },
    },
  ],
};
const cf = doc._insertConfidentialityNotice({ level: "secret", owner: "战略运营部", position: "after_cover" });
assert.equal(cf.ok, true);
assert.equal(cf.insertIndex, 1); // 紧接封面分页符之后
const confBlk = doc.config.blocks[1];
assert.equal(confBlk.type, "callout");
assert.ok(confBlk.text.includes("商业秘密") && confBlk.text.includes("战略运营部"));

const aln = doc._normalizeStaticTableAlignment("all");
assert.equal(aln.ok, true);
const sg = doc.config.blocks[2].staticGrid;
assert.equal(sg.cells["0,1"].style.align, "center"); // 表头居中
assert.equal(sg.cells["1,0"].style.align, "center"); // 序号居中
assert.equal(sg.cells["1,1"].style.align, "left");   // 文本说明左齐
assert.equal(sg.cells["1,2"].style.align, "right");  // 金额右齐
assert.equal(sg.cells["1,3"].style.align, "right");  // 百分比右齐

// 4. 三端命令面板均收录第 47 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_filter_bar") && scrIds.includes("clone_theme_page"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("date_diff_aging") && shIds.includes("tag_freq_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("insert_confidentiality") && docIds.includes("norm_tbl_align"));

console.log("ROUND47_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-47 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND47_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：标签频次统计表 SUM 公式与百分占比反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "标签频次统计",
            "rows": 4, "cols": 4,
            "cells": {
                "0,0": {"value": "排名"}, "0,1": {"value": "标签"}, "0,2": {"value": "频次"}, "0,3": {"value": "占比"},
                "1,0": {"value": 1}, "1,1": {"value": "过热"}, "1,2": {"value": 3}, "1,3": {"value": 1.0, "style": {"format": "percent_ratio"}},
                "2,0": {"value": 2}, "2,1": {"value": "漏油"}, "2,2": {"value": 2}, "2,3": {"value": 0.6667, "style": {"format": "percent_ratio"}},
                "3,0": {"value": "汇总"}, "3,2": {"value": "=SUM(C2:C3)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert int(float(ws["C4"].value)) == 5
    assert ws["B2"].value == "过热"

    # 6. Word 保密声明框 + 智能对齐静态表双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "c1", "type": "callout", "text": "【商业秘密（CONFIDENTIAL）】归口部门：战略运营部"},
            {
                "id": "t1", "type": "table", "title": "经营明细表", "autoCaption": True,
                "staticGrid": {
                    "rows": 2, "cols": 3, "colWidths": {"0": 60, "1": 220, "2": 140},
                    "cells": {
                        "0,0": {"display": "序号", "style": {"align": "center"}},
                        "0,1": {"display": "项目", "style": {"align": "center"}},
                        "0,2": {"display": "金额", "style": {"align": "center"}},
                        "1,0": {"display": "1", "style": {"align": "center"}},
                        "1,1": {"display": "东区技改项目", "style": {"align": "left"}},
                        "1,2": {"display": "1,280.50", "style": {"align": "right"}},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round47_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "商业秘密（CONFIDENTIAL）" in xml_s and "1,280.50" in xml_s and "表 1 · 经营明细表" in xml_s
    html_s = export_document_to_html(d_out, title="round47_doc").decode("utf-8")
    assert "商业秘密（CONFIDENTIAL）" in html_s and "text-align:right" in html_s.replace(" ", "")


def test_round48_qt_audit_skel_sheet_meandev_split_and_doc_leadbold_timeline_e2e():
    """第 48 轮：验证 Qt 上线前交付体检与经典骨架蓝图、Excel 较均值偏离公式与阈值拆表、Word 段首导语加粗与里程碑甘特表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 上线前交付健康体检 + 经典指挥大屏整页骨架生成
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 48,
  name: "全网监控驾驶舱",
  config: {
    canvas: { width: 1280, height: 720 },
    interactions: [{ sourceId: "btn_ok", signal: "onClick", slot: "reset_vars" }],
    pages: [{
      name: "主页",
      widgets: [
        { id: "btn_ok", type: "ctrl_button", title: "正常按钮" },
        { id: "btn_dead", type: "ctrl_button", title: "未接线按钮" },
        { id: "ch_empty", type: "line", title: "TODO 曲线" },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const aud = scr.auditScreenPlaceholders();
assert.equal(aud.ok, true);
assert.equal(aud.deadButtons, 1);
assert.equal(aud.unboundData, 1);
assert.equal(aud.placeholders, 1);

const sk = scr.generateDashboardSkeleton({ layout: "executive", theme: "dark", clearCurrent: true });
assert.equal(sk.ok, true);
assert.equal(sk.createdCount, 10); // 3 顶栏 + 4 KPI + 2 中图 + 1 底表
assert.equal(scr.widgets.length, 10);
assert.equal(scr.widgets.filter((w) => w.type === "kpi").length, 4);

// 2. Excel 较均值偏差/偏离度公式列 + 按阈值拆分达标/待整改两表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 48,
  config: {
    sheets: [{
      name: "机组指标",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "机组" }, "0,1": { value: "得分" },
        "1,0": { value: "1#机" }, "1,1": { value: 100 },
        "2,0": { value: "2#机" }, "2,1": { value: 60 },
        "3,0": { value: "3#机" }, "3,1": { value: 80 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const md = rpt._addMeanDeviationColumns({ highIsGood: true });
assert.equal(md.ok, true);
assert.equal(md.formulaCount, 3);
assert.equal(md.mean, 80);
assert.equal(rpt.sheet.cells["1,2"].value, "=B2-AVERAGE($B$2:$B$4)");
assert.equal(rpt.sheet.cells["1,3"].value, "=IFERROR((B2-AVERAGE($B$2:$B$4))/ABS(AVERAGE($B$2:$B$4)), 0)");
assert.equal(rpt.sheet.cells["1,2"].style.color, "#15803D"); // 100 > 80 绿
assert.equal(rpt.sheet.cells["2,2"].style.color, "#B91C1C"); // 60 < 80 红

const sp = rpt._splitSheetByThreshold({ col: 1, op: "gte", threshold: 80, passName: "达标机组", failName: "待提升机组" });
assert.equal(sp.ok, true);
assert.equal(sp.passCount, 2); // 100, 80
assert.equal(sp.failCount, 1); // 60
assert.equal(rpt.report.config.sheets.length, 3);
assert.equal(rpt.report.config.sheets[1].name, "达标机组");
assert.equal(rpt.report.config.sheets[2].name, "待提升机组");

// 3. Word 段首要点冒号导语加粗 + 项目里程碑甘特进度表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p1", type: "paragraph", text: "核心结论：本期全网运行平稳，无越限停运事件。" },
    { id: "p2", type: "paragraph", text: "参考链接 https://example.com 不应误加粗。" },
    { id: "p3", type: "paragraph", text: "14:00 召开专题调度会。" },
  ],
};
const bl = doc._boldParagraphLeadIns({ mode: "apply", maxLeadLen: 18 });
assert.equal(bl.ok, true);
assert.equal(bl.updatedCount, 1); // 仅 p1；跳过 URL 与时间 14:00
assert.equal(doc.config.blocks[0].html, "<strong>核心结论：</strong>本期全网运行平稳，无越限停运事件。");
assert.equal(doc.config.blocks[1].html, undefined);
const blClr = doc._boldParagraphLeadIns({ mode: "clear" });
assert.equal(blClr.ok, true);
assert.equal(doc.config.blocks[0].html, "核心结论：本期全网运行平稳，无越限停运事件。");

const mt = doc._insertMilestoneTimelineTable({ preset: "m6" });
assert.equal(mt.ok, true);
assert.equal(mt.stageCount, 6);
const mtTbl = doc.config.blocks.find((b) => b.id === mt.tableId);
assert.equal(mtTbl.staticGrid.rows, 7);
assert.equal(mtTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(mtTbl.staticGrid.colWidths), false);
assert.ok(mtTbl.staticGrid.cells["1,3"].display.includes("▓▓▓▓▓▓▓▓▓▓ 100%"));

// 4. 三端命令面板均收录第 48 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("audit_placeholders") && scrIds.includes("gen_dashboard_skeleton"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("mean_deviation_cols") && shIds.includes("split_by_threshold"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("bold_lead_ins") && docIds.includes("insert_milestone_timeline"));

console.log("ROUND48_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-48 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND48_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：较均值偏差与偏离度公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "均值对标",
            "rows": 4, "cols": 4,
            "cells": {
                "0,0": {"value": "得分"}, "0,1": {"value": "较均值偏差"}, "0,2": {"value": "偏离度"},
                "1,0": {"value": 100}, "1,1": {"value": "=A2-AVERAGE($A$2:$A$3)"}, "1,2": {"value": "=IFERROR((A2-AVERAGE($A$2:$A$3))/ABS(AVERAGE($A$2:$A$3)), 0)", "style": {"format": "percent_ratio"}},
                "2,0": {"value": 60},  "2,1": {"value": "=A3-AVERAGE($A$2:$A$3)"}, "2,2": {"value": "=IFERROR((A3-AVERAGE($A$2:$A$3))/ABS(AVERAGE($A$2:$A$3)), 0)", "style": {"format": "percent_ratio"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B2"].value) - 20.0) < 1e-6
    assert abs(float(ws["C2"].value) - 0.25) < 1e-6
    assert abs(float(ws["B3"].value) - (-20.0)) < 1e-6

    # 6. Word 段首导语 <strong> 加粗 + 里程碑甘特表双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "核心结论：运行平稳。", "html": "<strong>核心结论：</strong>运行平稳。"},
            {
                "id": "t_ml", "type": "table", "title": "年度项目里程碑进度路线图", "autoCaption": True, "repeatHeader": True,
                "staticGrid": {
                    "rows": 2, "cols": 5, "colWidths": {"0": 176, "1": 100, "2": 82, "3": 176, "4": 86},
                    "cells": {
                        "0,0": {"display": "阶段里程碑"}, "0,1": {"display": "计划周期"}, "0,2": {"display": "牵头人"}, "0,3": {"display": "进度横道图"}, "0,4": {"display": "状态"},
                        "1,0": {"display": "阶段一 · 需求定型"}, "1,1": {"display": "Q1"}, "1,2": {"display": "架构师"}, "1,3": {"display": "▓▓▓▓▓▓▓▓▓▓ 100%"}, "1,4": {"display": "已完成"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round48_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "<w:b" in xml_s and "核心结论：" in xml_s and "表 1 · 年度项目里程碑进度路线图" in xml_s and "▓▓▓▓▓▓▓▓▓▓ 100%" in xml_s
    html_s = export_document_to_html(d_out, title="round48_doc").decode("utf-8")
    assert "<strong>核心结论：</strong>" in html_s and "年度项目里程碑进度路线图" in html_s


def test_round49_qt_timing_legend_sheet_topn_unit_and_doc_splitpara_risk_e2e():
    """第 49 轮：验证 Qt 轮播刷新总控与状态图例条、Excel Top-N 合并其他与单位量级换算同步表头、Word 超长段拆分与风险评估矩阵端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 轮播刷新总控策略 + 标准状态图例条（真实 ctrl_led）
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 49,
  config: {
    canvas: { width: 1280, height: 720, carouselSec: 0, refreshSec: 0 },
    pages: [
      { name: "页1", widgets: [{ id: "c1", type: "line", title: "负荷", refreshSec: 5, dataConfig: { refreshSec: 5 } }] },
      { name: "页2", widgets: [{ id: "k1", type: "kpi", title: "出力", refreshSec: 5, dataConfig: { refreshSec: 5 } }] },
    ],
  },
};
scr._normalizePagesAndWidgets();
const tp = scr.configureScreenTimingPolicy({ carouselSec: 15, refreshSec: 30, syncWidgets: "override" });
assert.equal(tp.ok, true);
assert.equal(tp.totalLoopSec, 30);
assert.equal(tp.updatedWidgets, 2);
assert.equal(scr.dashboard.config.canvas.carouselSec, 15);
assert.equal(scr.pages[0].widgets[0].refreshSec, 30);
assert.equal(scr.pages[1].widgets[0].dataConfig.refreshSec, 30);

const lg = scr.generateStatusLegendStrip({ preset: "device", orientation: "horizontal", position: "top_right" });
assert.equal(lg.ok, true);
assert.equal(lg.count, 4);
assert.equal(lg.createdIds.length, 5); // 1 shape + 4 ctrl_led
assert.equal(scr.widgets.filter((w) => w.type === "ctrl_led" && w.groupId === lg.groupId).length, 4);

// 2. Excel Top-N 合并「其他」精简新表 + 单位换算同步更新表头
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 49,
  config: {
    sheets: [{
      name: "收入明细",
      rows: 10, cols: 6,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "营收(元)" },
        "1,0": { value: "A站" },  "1,1": { value: 500000 },
        "2,0": { value: "B站" },  "2,1": { value: 300000 },
        "3,0": { value: "C站" },  "3,1": { value: 120000 },
        "4,0": { value: "D站" },  "4,1": { value: 50000 },
        "5,0": { value: "E站" },  "5,1": { value: 30000 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 5, c2: 1 };
const uc = rpt._convertUnitWithHeader({ preset: "yuan_to_wy", mode: "formula", decimals: 2 });
assert.equal(uc.ok, true);
assert.equal(uc.count, 5);
assert.equal(uc.header, "营收(万元)");
assert.equal(rpt.sheet.cells["0,2"].value, "营收(万元)");
assert.equal(rpt.sheet.cells["1,2"].value, "=ROUND(B2/10000, 2)");

// 生成 Top 3 + 其他（含 2 项）精简新表
rpt.sel = { r1: 0, c1: 0, r2: 5, c2: 1 };
const tn = rpt._buildTopNWithOthersSheet({ labelCol: 0, valCol: 1, topN: 3 });
assert.equal(tn.ok, true);
assert.equal(tn.keptCount, 3);
assert.equal(tn.othersCount, 2);
assert.equal(tn.othersSum, 80000);
assert.equal(rpt.sheet.name, "Top3精简汇总");
assert.equal(rpt.sheet.cells["4,1"].value, "其他（含 2 项）");
assert.equal(rpt.sheet.cells["4,2"].value, 80000);
assert.equal(rpt.sheet.cells["5,2"].value, "=SUM(C2:C5)");

// 3. Word 超长正文按自然句末智能拆分多段 + 风险评估矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    {
      id: "p_wall", type: "paragraph",
      text: "第一句描述全网运行总体平稳。第二句说明高峰时段负荷裕度充足！第三句总结新能源消纳率创历史新高。第四句部署下阶段检修消缺重点。第五句提出迎峰度冬保供工作要求。",
      style: { firstLineIndent: 2 },
    },
  ],
};
doc.selectedId = "p_wall";
const sp = doc._splitLongParagraphs({ scope: "active", sentencesPerPara: 2 });
assert.equal(sp.ok, true);
assert.equal(sp.splitSourceCount, 1);
assert.equal(sp.addedBlocks, 2); // 5 句按每 2 句拆成 3 段（2+2+1）
assert.equal(doc.config.blocks.length, 3);
assert.equal(doc.config.blocks[0].text, "第一句描述全网运行总体平稳。第二句说明高峰时段负荷裕度充足！");
assert.equal(doc.config.blocks[2].style.firstLineIndent, 2); // 完整继承原样式

const rm = doc._insertRiskMatrixTable({ preset: "power" });
assert.equal(rm.ok, true);
const rmTbl = doc.config.blocks.find((b) => b.id === rm.tableId);
assert.equal(rmTbl.staticGrid.rows, 5);
assert.equal(rmTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(rmTbl.staticGrid.colWidths), false);
assert.equal(rmTbl.staticGrid.cells["1,4"].display, "极高");
assert.equal(rmTbl.staticGrid.cells["1,4"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 49 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("timing_policy") && scrIds.includes("gen_status_legend"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("top_n_others") && shIds.includes("unit_convert_hdr"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("split_long_para") && docIds.includes("insert_risk_matrix"));

console.log("ROUND49_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-49 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND49_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：元→万元 =ROUND(A2/10000, 2) 精确求值 + TopN 合计 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "单位换算",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "营收(元)"}, "0,1": {"value": "营收(万元)"},
                "1,0": {"value": 500000}, "1,1": {"value": "=ROUND(A2/10000, 2)"},
                "2,0": {"value": 123456}, "2,1": {"value": "=ROUND(A3/10000, 2)"},
                "3,0": {"value": "合计"},   "3,1": {"value": "=SUM(B2:B3)"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B2"].value) - 50.0) < 1e-6
    assert abs(float(ws["B3"].value) - 12.35) < 1e-6
    assert abs(float(ws["B4"].value) - 62.35) < 1e-6

    # 6. Word 风险评估矩阵双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_rm", "type": "table", "title": "电力运行安全风险评估与管控矩阵", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 54, "1": 166, "2": 58, "3": 58, "4": 68, "5": 216},
                "cells": {
                    "0,0": {"display": "编号"}, "0,1": {"display": "风险事件"}, "0,2": {"display": "概率"}, "0,3": {"display": "影响"}, "0,4": {"display": "风险等级"}, "0,5": {"display": "管控措施"},
                    "1,0": {"display": "R-01"}, "1,1": {"display": "主变重载油温越限"}, "1,2": {"display": "高"}, "1,3": {"display": "严重"}, "1,4": {"display": "极高", "style": {"bg": "#FEE2E2", "bold": True}}, "1,5": {"display": "提前投入辅助风冷"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round49_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 电力运行安全风险评估与管控矩阵" in xml_s and "主变重载油温越限" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round49_doc").decode("utf-8")
    assert "电力运行安全风险评估与管控矩阵" in html_s and "提前投入辅助风冷" in html_s


def test_round50_qt_guides_font_sheet_compdup_dq_and_doc_meta_dash_e2e():
    """第 50 轮：验证 Qt 选区生成参考线与字体族统一、Excel 联合主键查重与数据质量评分表、Word 文档控制元数据表与出版级破折号/省略号规范端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 从选中边界生成参考线 + 全大屏字体族统一规范
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderGuides = () => {};
scr.dashboard = {
  id: 50,
  config: {
    canvas: { width: 1280, height: 720 },
    guides: { v: [], h: [] },
    pages: [{
      name: "主控",
      widgets: [
        { id: "w1", type: "kpi", title: "卡1", x: 100, y: 80, w: 200, h: 100, style: {} },
        { id: "w2", type: "line", title: "图1", x: 320, y: 80, w: 400, h: 240, style: {} },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "w1";
scr.multiSelected = new Set(["w1", "w2"]);
const gd = scr.addGuidesFromSelection("both");
assert.equal(gd.ok, true);
assert.equal(gd.addedV, 3); // 100, 410(中), 720
assert.equal(gd.addedH, 3); // 80, 200(中), 320
assert.deepEqual(scr.dashboard.config.guides.v, [100, 410, 720]);
assert.deepEqual(scr.dashboard.config.guides.h, [80, 200, 320]);

const ff = scr.batchSetFontFamily({ scope: "all_pages", preset: "mono" });
assert.equal(ff.ok, true);
assert.equal(ff.updatedCount, 2);
assert.ok(scr.widgets[0].style.fontFamily.includes("JetBrains Mono"));
const ffRst = scr.batchSetFontFamily({ scope: "all_pages", preset: "reset" });
assert.equal(ffRst.ok, true);
assert.equal(scr.widgets[0].style.fontFamily, undefined);

// 2. Excel 联合主键查重标亮 + 数据质量体检评分表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 50,
  config: {
    sheets: [{
      name: "对账明细",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "站点" }, "0,1": { value: "日期" },       "0,2": { value: "电量" },
        "1,0": { value: "东区" }, "1,1": { value: "2026-12-01" }, "1,2": { value: 120 },
        "2,0": { value: "东区" }, "2,1": { value: "2026-12-01" }, "2,2": { value: 120 },
        "3,0": { value: "西区" }, "3,1": { value: "2026-12-02" }, "3,2": { value: "" },
        "4,0": { value: "南区" }, "4,1": { value: "2026-12-03" }, "4,2": { value: 95 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 1 }; // 以「站点 + 日期」为联合主键
const cd = rpt._highlightCompositeDuplicates({ skipHeader: true, appendCountCol: true });
assert.equal(cd.ok, true);
assert.equal(cd.duplicateGroups, 1);
assert.equal(cd.duplicateRows, 2);
assert.equal(rpt.sheet.cells["1,0"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["2,0"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["1,2"].value, "重复 (1/2)");
assert.equal(rpt.sheet.cells["2,2"].value, "重复 (2/2)");
assert.equal(rpt.sheet.cells["3,2"].value, "唯一");

// 在独立干净表测试数据质量评分表
rpt.report.config.sheets.push({
  name: "原始台账",
  rows: 6, cols: 4,
  cells: {
    "0,0": { value: "编号" }, "0,1": { value: "日期" },       "0,2": { value: "电量" },
    "1,0": { value: "A1" },   "1,1": { value: "2026-12-01" }, "1,2": { value: 100 },
    "2,0": { value: "A2" },   "2,1": { value: "2026-12-02" }, "2,2": { value: "" },
    "3,0": { value: "A3" },   "3,1": { value: "2026-12-03" }, "3,2": { value: 200 },
    "4,0": { value: "A3" },   "4,1": { value: "2026-12-04" }, "4,2": { value: 300 },
  },
});
rpt.activeSheetIdx = 1;
const dq = rpt._buildDataQualitySheet();
assert.equal(dq.ok, true);
assert.equal(dq.colCount, 3);
assert.equal(dq.rowCount, 4);
assert.equal(dq.needCleanCount, 1); // 电量列空值率 25% > 15% -> 需清洗
assert.equal(rpt.sheet.name, "数据质量评分表");
assert.equal(dq.profiles[0].domType, "文本");
assert.equal(dq.profiles[1].domType, "日期");
assert.equal(dq.profiles[2].domType, "数值");
assert.equal(dq.profiles[2].grade, "需清洗");

// 3. Word 文档控制元数据扉页表 + 出版级破折号与省略号规范化
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "pb0", type: "pagebreak" },
    { id: "p1", type: "paragraph", text: "核心结论---系统稳定运行...详情见 https://a.cn/test--1 与 #{var_...} 以及 。。。" },
  ],
};
const dm = doc._insertDocMetadataTable({ docCode: "DOC-2026-050", classification: "商业秘密", position: "after_cover" });
assert.equal(dm.ok, true);
assert.equal(dm.insertIndex, 1);
const dmTbl = doc.config.blocks.find((b) => b.id === dm.tableId);
assert.equal(dmTbl.staticGrid.rows, 4);
assert.equal(dmTbl.staticGrid.cols, 4);
assert.equal(Array.isArray(dmTbl.staticGrid.colWidths), false);
assert.equal(dmTbl.staticGrid.cells["0,1"].display, "DOC-2026-050");

const de = doc._normalizeEditorialDashesEllipsis();
assert.equal(de.ok, true);
const p1After = doc.config.blocks.find((b) => b.id === "p1").text;
assert.ok(p1After.includes("核心结论——系统稳定运行……"));
assert.ok(p1After.includes("https://a.cn/test--1")); // URL 完好保护
assert.ok(p1After.includes("#{var_...}"));           // 表达式完好保护
assert.ok(p1After.endsWith("以及 ……"));

// 4. 三端命令面板均收录第 50 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("guides_from_sel") && scrIds.includes("batch_font_family"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("composite_dup_audit") && shIds.includes("data_quality_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("insert_doc_metadata") && docIds.includes("norm_dashes_ellipsis"));

console.log("ROUND50_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-50 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND50_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：数据质量评分表百分比与评级底纹 .xlsx 反读
    r_out = render_report({
        "sheets": [{
            "name": "数据质量评分表",
            "rows": 3, "cols": 5,
            "cells": {
                "0,0": {"value": "字段"}, "0,1": {"value": "空值率"}, "0,2": {"value": "评级"},
                "1,0": {"value": "电量"}, "1,1": {"value": 0.25, "style": {"format": "percent_ratio"}}, "1,2": {"value": "需清洗", "style": {"bg": "#FEE2E2", "color": "#B91C1C"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B2"].value) - 0.25) < 1e-6 and ws["C2"].value == "需清洗"

    # 6. Word 文档控制元数据表 + 出版破折号省略号双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "核心结论——系统稳定运行……"},
            {
                "id": "t_dm", "type": "table", "title": "文档控制元数据表", "autoCaption": False,
                "staticGrid": {
                    "rows": 2, "cols": 4, "colWidths": {"0": 90, "1": 220, "2": 90, "3": 220},
                    "cells": {
                        "0,0": {"display": "文件编号"}, "0,1": {"display": "DOC-2026-050"}, "0,2": {"display": "版本号"}, "0,3": {"display": "V1.0"},
                        "1,0": {"display": "保密等级"}, "1,1": {"display": "商业秘密"}, "1,2": {"display": "编制单位"}, "1,3": {"display": "技术与运行管理部"},
                    },
                },
            },
        ],
    }, {})
    docx_bytes = export_document_to_docx("round50_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "DOC-2026-050" in xml_s and "核心结论——系统稳定运行……" in xml_s
    html_s = export_document_to_html(d_out, title="round50_doc").decode("utf-8")
    assert "DOC-2026-050" in html_s and "核心结论——系统稳定运行……" in html_s


def test_round51_qt_wm_reflow_sheet_tiered_org_and_doc_kwsum_testsumm_e2e():
    """第 51 轮：验证 Qt 防泄密水印配置与容器子项重排、Excel 三档阶梯累进计费与多工作表整理器、Word 关键词要点摘录表与测试验收结论表端到端及导出"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 防泄密水印配置 + 容器内子组件 2 列宫格重排与自适应高度
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.dashboard = {
  id: 51,
  config: {
    canvas: { width: 1280, height: 720 },
    pages: [{
      name: "主页",
      widgets: [
        { id: "grp1", type: "ctrl_group_box", title: "监测组", x: 40, y: 40, w: 420, h: 300 },
        { id: "c1", type: "kpi", title: "卡1", parentId: "grp1", x: 5, y: 50, w: 120, h: 80 },
        { id: "c2", type: "kpi", title: "卡2", parentId: "grp1", x: 250, y: 55, w: 120, h: 80 },
        { id: "c3", type: "kpi", title: "卡3", parentId: "grp1", x: 18, y: 170, w: 120, h: 80 },
        { id: "c4", type: "kpi", title: "卡4", parentId: "grp1", x: 210, y: 180, w: 120, h: 80 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const wm = scr.configureScreenWatermark({ text: "商业秘密 · 严禁外传", opacity: 0.18, angle: -30 });
assert.equal(wm.ok, true);
assert.equal(scr.dashboard.config.canvas.watermarkText, "商业秘密 · 严禁外传");
assert.equal(scr.dashboard.config.canvas.watermarkOpacity, 0.18);
assert.equal(scr.dashboard.config.canvas.watermarkAngle, -30);

scr.selectedId = "grp1";
const rf = scr.reflowContainerChildren({ layout: "grid2", gap: 10, pad: 12, autoFitHeight: true });
assert.equal(rf.ok, true);
assert.equal(rf.reflowedCount, 4);
const kids = scr.widgets.filter((w) => w.parentId === "grp1");
assert.equal(kids[0].x, 12);
assert.equal(kids[0].y, 46); // 34 header + 12 pad
assert.equal(kids[1].y, 46);
assert.equal(kids[2].y, 136); // 46 + 80 + 10
assert.equal(scr.widgets[0].h, 228); // 136 + 80 + 12

// 2. Excel 三档阶梯累进计费公式列 + 多工作表排序与重命名整理器
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 51,
  config: {
    sheets: [
      {
        name: "用电明细",
        rows: 8, cols: 6,
        cells: {
          "0,0": { value: "户号" }, "0,1": { value: "用电量" },
          "1,0": { value: "H01" },  "1,1": { value: 150 },
          "2,0": { value: "H02" },  "2,1": { value: 300 },
          "3,0": { value: "H03" },  "3,1": { value: 500 },
        },
      },
      { name: "汇总总览", rows: 5, cols: 4, cells: {} },
      { name: "历史归档", rows: 5, cols: 4, cells: {} },
    ],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const tc = rpt._addTieredCalcColumn({ t1: 200, t2: 400, r1: 0.5, r2: 0.6, r3: 0.8, header: "阶梯电费", appendTotal: true });
assert.equal(tc.ok, true);
assert.equal(tc.formulaCount, 3);
assert.equal(tc.totalRow, 4);
assert.equal(rpt.sheet.cells["1,2"].value, "=ROUND(IF(B2<=200, B2*0.5, IF(B2<=400, 100+(B2-200)*0.6, 220+(B2-400)*0.8)), 2)");
assert.equal(rpt.sheet.cells["4,2"].value, "=SUM(C2:C4)");

// 整理工作表顺序：将「汇总总览」移至首位并编号
const org = rpt._applySheetOrganizer([
  { oldIdx: 1, name: "01 汇总总览" },
  { oldIdx: 0, name: "02 用电明细" },
  { oldIdx: 2, name: "03 历史归档" },
]);
assert.equal(org.ok, true);
assert.equal(org.activeSheetIdx, 1); // 原活动表 0 已迁移至索引 1
assert.equal(rpt.report.config.sheets[0].name, "01 汇总总览");
assert.equal(rpt.report.config.sheets[1].name, "02 用电明细");

// 3. Word 按关键词提取专题要点摘录汇总表 + 测试验证与验收结论表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、运行分析" },
    { id: "p1", type: "paragraph", text: "迎峰度夏期间局部线路存在重载风险，需提前制定整改方案。" },
    { id: "p2", type: "paragraph", text: "常规巡检总体平稳正常。" },
    { id: "h2", type: "heading", level: 1, text: "二、设备消缺" },
    { id: "p3", type: "paragraph", text: "主变冷却系统告警已全部闭环整改完毕。" },
  ],
};
const ks = doc._extractKeywordSummarySection({ keywords: "风险, 整改, 告警", title: "风险与整改摘录表", position: "bottom" });
assert.equal(ks.ok, true);
assert.equal(ks.count, 2); // p1 与 p3
const ksTbl = doc.config.blocks.find((b) => b.id === ks.tableId);
assert.equal(ksTbl.staticGrid.rows, 3);
assert.equal(ksTbl.staticGrid.cells["1,1"].display, "一、运行分析");
assert.equal(ksTbl.staticGrid.cells["2,1"].display, "二、设备消缺");

const tsRes = doc._insertTestSummaryTable({ preset: "perf" });
assert.equal(tsRes.ok, true);
const tsTbl = doc.config.blocks.find((b) => b.id === tsRes.tableId);
assert.equal(tsTbl.staticGrid.rows, 5);
assert.equal(tsTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(tsTbl.staticGrid.colWidths), false);
assert.equal(tsTbl.staticGrid.cells["1,4"].display, "通过");

// 4. 三端命令面板均收录第 51 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("watermark_cfg") && scrIds.includes("reflow_container"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("tiered_calc_col") && shIds.includes("sheet_organizer"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("extract_kw_summary") && docIds.includes("insert_test_summary_tbl"));

console.log("ROUND51_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-51 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND51_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：三档阶梯累进嵌套 IF 公式 + SUM 合计精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "阶梯电费",
            "rows": 5, "cols": 3,
            "cells": {
                "0,0": {"value": "用电量"}, "0,1": {"value": "阶梯电费"},
                "1,0": {"value": 150}, "1,1": {"value": "=ROUND(IF(A2<=200, A2*0.5, IF(A2<=400, 100+(A2-200)*0.6, 220+(A2-400)*0.8)), 2)"},
                "2,0": {"value": 300}, "2,1": {"value": "=ROUND(IF(A3<=200, A3*0.5, IF(A3<=400, 100+(A3-200)*0.6, 220+(A3-400)*0.8)), 2)"},
                "3,0": {"value": 500}, "3,1": {"value": "=ROUND(IF(A4<=200, A4*0.5, IF(A4<=400, 100+(A4-200)*0.6, 220+(A4-400)*0.8)), 2)"},
                "4,0": {"value": "合计"}, "4,1": {"value": "=SUM(B2:B4)", "style": {"bold": True, "borderBottom": "double"}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B2"].value) - 75.0) < 1e-6
    assert abs(float(ws["B3"].value) - 160.0) < 1e-6
    assert abs(float(ws["B4"].value) - 300.0) < 1e-6
    assert abs(float(ws["B5"].value) - 535.0) < 1e-6

    # 6. Word 专题要点摘录表 + 测试验收结论表双线真导出 (.docx + .html) 反读
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_ts", "type": "table", "title": "系统性能压测指标验收结论表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 168, "1": 112, "2": 112, "3": 118, "4": 110},
                "cells": {
                    "0,0": {"display": "性能指标"}, "0,1": {"display": "验收基线"}, "0,2": {"display": "实测结果"}, "0,3": {"display": "余量评估"}, "0,4": {"display": "验收结论"},
                    "1,0": {"display": "P99 响应时间"}, "1,1": {"display": "≤ 200 ms"}, "1,2": {"display": "68 ms"}, "1,3": {"display": "优于基线 66%"}, "1,4": {"display": "通过", "style": {"bg": "#DCFCE7", "bold": True}},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round51_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 系统性能压测指标验收结论表" in xml_s and "68 ms" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round51_doc").decode("utf-8")
    assert "系统性能压测指标验收结论表" in html_s and "优于基线 66%" in html_s


def test_round52_qt_ztab_rescale_sheet_append_clamp_and_doc_chapter_budget_e2e():
    """第 52 轮：Qt 图层/焦点序整理与多分辨率等比缩放 + Excel 多工作表纵向合并与上下限缩尾公式 + Word 整章调序与预算分解表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    # 校验预览端也透传了 focusOrder -> tabIndex
    preview_src = (ROOT / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    assert "w.focusOrder" in preview_src and "el.tabIndex" in preview_src

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 图层 Z-Order 智能分层 + 交互控件 Tab 焦点序编排 (含 DOM tabindex 透传) + 多分辨率 2x 等比缩放迁移
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.fitZoom = () => {};
scr.dashboard = {
  id: 52,
  config: {
    canvas: { width: 1920, height: 1080 },
    guides: { v: [100, 960], h: [80, 540] },
    pages: [{
      name: "调度总览",
      widgets: [
        { id: "btn2", type: "ctrl_button", title: "导出", x: 300, y: 120, w: 100, h: 36, zIndex: 5, style: { fontSize: 14, borderRadius: 6 } },
        { id: "bg1", type: "shape", title: "底框", x: 20, y: 20, w: 800, h: 500, zIndex: 50 },
        { id: "grp1", type: "ctrl_group_box", title: "筛选组", x: 40, y: 80, w: 420, h: 120, zIndex: 40 },
        { id: "inp1", type: "ctrl_input", title: "站点", x: 60, y: 118, w: 180, h: 36, zIndex: 12 },
        { id: "ch1", type: "line", title: "负荷曲线", x: 40, y: 240, w: 600, h: 300, zIndex: 25, style: { titleSize: 16 } },
        { id: "dlg1", type: "ctrl_dialog", title: "告警弹窗", x: 500, y: 200, w: 400, h: 260, zIndex: 2 },
        { id: "btn1", type: "ctrl_button", title: "查询", x: 60, y: 40, w: 100, h: 36, zIndex: 3 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();

const zRes = scr.applyZTabOrder({ mode: "zorder", strategy: "smart" });
assert.equal(zRes.ok, true);
assert.equal(zRes.updated, 7);
const wById = (id) => scr.widgets.find((x) => x.id === id);
assert.ok(wById("bg1").zIndex < wById("grp1").zIndex);
assert.ok(wById("grp1").zIndex < wById("ch1").zIndex);
assert.ok(wById("ch1").zIndex < wById("btn1").zIndex);
assert.ok(wById("btn2").zIndex < wById("dlg1").zIndex);

const fRes = scr.applyZTabOrder({ mode: "focus", strategy: "visual" });
assert.equal(fRes.ok, true);
assert.equal(fRes.updated, 3); // btn1 (y=40) -> inp1 (y=118, x=60) -> btn2 (y=120, x=300)
assert.deepEqual(fRes.orderIds, ["btn1", "inp1", "btn2"]);
assert.equal(wById("btn1").focusOrder, 1);
assert.equal(wById("inp1").focusOrder, 2);
assert.equal(wById("btn2").focusOrder, 3);

// 校验 _applyCardChromeToEl 将 focusOrder 真实透传到 el.tabIndex
const fakeEl = { style: {}, dataset: {}, hasAttribute: () => false, removeAttribute() {} };
scr._applyCardChromeToEl(fakeEl, wById("inp1"));
assert.equal(fakeEl.tabIndex, 2);
assert.equal(fakeEl.dataset.focusOrder, "2");

// 等比缩放 1920x1080 -> 3840x2160 (2x)
const rs = scr.rescaleCanvasLayout({ targetW: 3840, targetH: 2160, scope: "all_pages", scaleFont: true, scaleGuides: true, scaleRadius: true });
assert.equal(rs.ok, true);
assert.equal(rs.scaledWidgets, 7);
assert.equal(scr.dashboard.config.canvas.width, 3840);
assert.equal(scr.dashboard.config.canvas.height, 2160);
assert.equal(wById("btn2").x, 600);
assert.equal(wById("btn2").y, 240);
assert.equal(wById("btn2").w, 200);
assert.equal(wById("btn2").h, 72);
assert.equal(wById("btn2").style.fontSize, 28);
assert.equal(wById("btn2").style.borderRadius, 12);
assert.deepEqual(scr.dashboard.config.guides.v, [200, 1920]);
assert.deepEqual(scr.dashboard.config.guides.h, [160, 1080]);

// 2. Excel 多工作表纵向追加合并汇总 + 选区数值上下限封顶封底/分位数缩尾公式列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 52,
  config: {
    sheets: [
      {
        name: "华东分表",
        rows: 8, cols: 6,
        cells: {
          "0,0": { value: "站点" }, "0,1": { value: "发电量" },
          "1,0": { value: "S01" },  "1,1": { value: -15 },
          "2,0": { value: "S02" },  "2,1": { value: 42.5 },
          "3,0": { value: "" },     "3,1": { value: "" }, // 空行应跳过
        },
      },
      {
        name: "华北分表",
        rows: 8, cols: 6,
        cells: {
          // 刻意交换列序并多出一列「备注」验证 by_header 智能对齐
          "0,0": { value: "发电量" }, "0,1": { value: "站点" }, "0,2": { value: "备注" },
          "1,0": { value: 138 },      "1,1": { value: "N01" },  "1,2": { value: "满发" },
          "2,0": { value: 80 },       "2,1": { value: "N02" },  "2,2": { value: "正常" },
        },
      },
    ],
  },
};
rpt.activeSheetIdx = 0;

const ap = rpt._appendSheetsUnion({ sheetIndices: [0, 1], alignMode: "by_header", addSourceCol: true, skipEmptyRows: true, targetName: "全网合并汇总" });
assert.equal(ap.ok, true);
assert.equal(ap.sheetName, "全网合并汇总");
assert.equal(ap.rowCount, 4);
assert.equal(ap.colCount, 4); // 来源工作表 | 站点 | 发电量 | 备注
assert.equal(rpt.sheet.name, "全网合并汇总");
assert.equal(rpt.sheet.cells["0,0"].value, "来源工作表");
assert.equal(rpt.sheet.cells["0,1"].value, "站点");
assert.equal(rpt.sheet.cells["0,2"].value, "发电量");
assert.equal(rpt.sheet.cells["0,3"].value, "备注");
assert.equal(rpt.sheet.cells["3,0"].value, "华北分表");
assert.equal(rpt.sheet.cells["3,1"].value, "N01");
assert.equal(rpt.sheet.cells["3,2"].value, 138);
assert.equal(rpt.sheet.cells["3,3"].value, "满发");

// 对合并表「发电量」列 (col=2, rows 0..4) 生成固定 [0, 100] 封顶封底公式列
rpt.sel = { r1: 0, c1: 2, r2: 4, c2: 2 };
const cl = rpt._addClampWinsorizeColumn({ mode: "fixed", minVal: 0, maxVal: 100, header: "封顶封底值", decimals: 2, highlightClamped: true, appendAvg: true });
assert.equal(cl.ok, true);
assert.equal(cl.formulaCount, 4);
assert.equal(cl.clampedCount, 2); // -15 与 138 被截断
assert.equal(cl.avgRow, 5);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(IF(C2<0, 0, IF(C2>100, 100, C2)), 2)");
assert.equal(rpt.sheet.cells["1,3"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["2,3"].style.bg, undefined);
assert.equal(rpt.sheet.cells["5,3"].value, "=ROUND(AVERAGE(D2:D5), 2)");

// 3. Word 大纲章节整节调序 + 项目预算/成本分解与占比核算表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "pre1", type: "paragraph", text: "文档前言摘要" },
    { id: "h1", type: "heading", level: 1, text: "第1章 背景综述" },
    { id: "p1", type: "paragraph", text: "背景正文" },
    { id: "h2", type: "heading", level: 1, text: "第2章 技术方案" },
    { id: "p2", type: "paragraph", text: "方案正文" },
    { id: "p2b", type: "paragraph", text: "方案补充" },
    { id: "h3", type: "heading", level: 1, text: "第3章 投资概算" },
    { id: "p3", type: "paragraph", text: "概算正文" },
  ],
};
// 将第3章移到最前，顺序变为 [2, 0, 1] 并重编为「第N章」
const co = doc._applyChapterOrganizer({ level: 1, order: [2, 0, 1], renumber: "cn" });
assert.equal(co.ok, true);
assert.equal(co.chapterCount, 3);
assert.deepEqual(doc.config.blocks.map((b) => b.id), ["pre1", "h3", "p3", "h1", "p1", "h2", "p2", "p2b"]);
assert.equal(doc.config.blocks[1].text, "第1章 投资概算");
assert.equal(doc.config.blocks[3].text, "第2章 背景综述");
assert.equal(doc.config.blocks[5].text, "第3章 技术方案");

// 插入新能源工程预算分解表
const bg = doc._insertBudgetBreakdownTable({ preset: "energy", unit: "万元" });
assert.equal(bg.ok, true);
assert.equal(bg.itemCount, 5);
assert.equal(bg.grandTotal, 580); // 4*48 + 2*135 + 42 + 56 + 20 = 192 + 270 + 118 = 580
const bgTbl = doc.config.blocks.find((b) => b.id === bg.tableId);
assert.equal(bgTbl.staticGrid.rows, 7);
assert.equal(bgTbl.staticGrid.cols, 7);
assert.equal(Array.isArray(bgTbl.staticGrid.colWidths), false);
assert.equal(bgTbl.staticGrid.cells["6,5"].display, "580.00");
assert.equal(bgTbl.staticGrid.cells["6,6"].display, "100.0%");

// 4. 三端命令面板均收录第 52 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("z_tab_organizer") && scrIds.includes("rescale_canvas_layout"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("append_sheets_union") && shIds.includes("clamp_winsorize_col"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("chapter_organizer") && docIds.includes("insert_budget_table"));

console.log("ROUND52_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-52 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND52_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：上下限封顶封底嵌套 IF 公式 + AVERAGE 均值精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "缩尾修正",
            "rows": 6, "cols": 3,
            "cells": {
                "0,0": {"value": "站点"}, "0,1": {"value": "原始值"}, "0,2": {"value": "封顶封底值"},
                "1,0": {"value": "S01"}, "1,1": {"value": -15},  "1,2": {"value": "=ROUND(IF(B2<0, 0, IF(B2>100, 100, B2)), 2)"},
                "2,0": {"value": "S02"}, "2,1": {"value": 42.5}, "2,2": {"value": "=ROUND(IF(B3<0, 0, IF(B3>100, 100, B3)), 2)"},
                "3,0": {"value": "N01"}, "3,1": {"value": 138},  "3,2": {"value": "=ROUND(IF(B4<0, 0, IF(B4>100, 100, B4)), 2)"},
                "4,0": {"value": "N02"}, "4,1": {"value": 80},   "4,2": {"value": "=ROUND(IF(B5<0, 0, IF(B5>100, 100, B5)), 2)"},
                "5,1": {"value": "修正均值"}, "5,2": {"value": "=ROUND(AVERAGE(C2:C5), 2)", "style": {"bold": True}},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 0.0) < 1e-6
    assert abs(float(ws["C3"].value) - 42.5) < 1e-6
    assert abs(float(ws["C4"].value) - 100.0) < 1e-6
    assert abs(float(ws["C5"].value) - 80.0) < 1e-6
    assert abs(float(ws["C6"].value) - 55.63) < 1e-6

    # 6. Word 项目预算分解表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_bdg", "type": "table", "title": "新能源场站工程设备投资概算表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 3, "cols": 7, "colWidths": {"0": 46, "1": 146, "2": 168, "3": 52, "4": 86, "5": 92, "6": 68},
                "cells": {
                    "0,0": {"display": "序号"}, "0,1": {"display": "费用科目"}, "0,2": {"display": "规格与说明"}, "0,3": {"display": "数量"}, "0,4": {"display": "单价(万元)"}, "0,5": {"display": "小计(万元)"}, "0,6": {"display": "占比(%)"},
                    "1,0": {"display": "1"}, "1,1": {"display": "一次主设备采购"}, "1,2": {"display": "变流器/箱变"}, "1,3": {"display": "4"}, "1,4": {"display": "48.00"}, "1,5": {"display": "192.00"}, "1,6": {"display": "100.0%"},
                    "2,0": {"display": "合计"}, "2,1": {"display": "项目总投资合计"}, "2,2": {"display": "共 1 项科目"}, "2,3": {"display": "—"}, "2,4": {"display": "—"}, "2,5": {"display": "192.00"}, "2,6": {"display": "100.0%"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round52_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站工程设备投资概算表" in xml_s and "192.00" in xml_s and "100.0%" in xml_s
    html_s = export_document_to_html(d_out, title="round52_doc").decode("utf-8")
    assert "新能源场站工程设备投资概算表" in html_s and "项目总投资合计" in html_s


def test_round53_qt_lock_alarm_sheet_valid_amort_and_doc_term_ifc_e2e():
    """第 53 轮：Qt 锁隐批量治理与告警播报横幅 + Excel 合规性审计与分期摊还/折旧计划表 + Word 术语一致性校对与接口协议规范表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 组件锁定与可见性批量治理 + 一键生成告警播报横幅 (含变量与消警联动)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 53,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [{
      name: "集控大屏",
      widgets: [
        { id: "bg1", type: "shape", title: "背景板", x: 0, y: 0, w: 1920, h: 1080, locked: false, visible: true },
        { id: "ch1", type: "line", title: "出力曲线", x: 40, y: 120, w: 600, h: 320, locked: false, visible: true },
        { id: "btn1", type: "ctrl_button", title: "查询", x: 700, y: 120, w: 96, h: 32, locked: false, visible: true },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const lv1 = scr.batchSetLockVisibility({ target: "deco_bg", action: "lock" });
assert.equal(lv1.ok, true);
assert.equal(lv1.affected, 1);
assert.equal(scr.widgets.find((w) => w.id === "bg1").locked, true);
assert.equal(scr.widgets.find((w) => w.id === "ch1").locked, false);

const lv2 = scr.batchSetLockVisibility({ target: "controls", action: "hide" });
assert.equal(lv2.ok, true);
assert.equal(scr.widgets.find((w) => w.id === "btn1").visible, false);
scr.batchSetLockVisibility({ target: "all_page", action: "show" });
assert.equal(scr.widgets.find((w) => w.id === "btn1").visible, true);

const alm = scr.generateAlarmTickerBar({ level: "critical", position: "top_below", message: "2#主变越限告警", withAckBtn: true });
assert.equal(alm.ok, true);
assert.equal(alm.widgetIds.length, 4);
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "alarm_status"));
const ackBtn = scr.widgets.find((w) => w.type === "ctrl_button" && w.groupId === alm.groupId);
assert.ok(ackBtn && ackBtn.events[0].action === "set_var" && ackBtn.events[0].varName === "alarm_status");

// 2. Excel 数据合规性审计 + 等额本金/直线折旧动态公式计划表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 53,
  config: {
    sheets: [{
      name: "设备台账",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "状态" },
        "1,0": { value: "正常" },
        "2,0": { value: "故障中" },
        "3,0": { value: "预警" },
        "4,0": { value: "" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const va = rpt._auditColumnValidation({ ruleType: "enum", allowedValues: "正常,预警,告警,离线", skipHeader: true, appendStatusCol: true });
assert.equal(va.ok, true);
assert.equal(va.checkedCount, 4);
assert.equal(va.invalidCount, 2); // 故障中 + 空值
assert.equal(rpt.sheet.cells["2,0"].style.bg, "#FEE2E2");
assert.equal(rpt.sheet.cells["1,1"].value, "合规");
assert.ok(String(rpt.sheet.cells["2,1"].value).includes("非法枚举"));

const am = rpt._buildAmortizationScheduleSheet({ mode: "equal_principal", principal: 30000, ratePct: 12, periods: 3, sheetName: "等额本金3期" });
assert.equal(am.ok, true);
assert.equal(am.periods, 3);
assert.equal(am.totalRow, 4);
assert.equal(rpt.sheet.name, "等额本金3期");
assert.equal(rpt.sheet.cells["1,1"].value, 30000);
assert.equal(rpt.sheet.cells["2,1"].value, "=F2");
assert.equal(rpt.sheet.cells["3,4"].value, "=B4");
assert.equal(rpt.sheet.cells["4,2"].value, "=ROUND(SUM(C2:C4), 2)");

const dp = rpt._buildAmortizationScheduleSheet({ mode: "straight_depr", principal: 10000, ratePct: 10, periods: 4, sheetName: "直线折旧4期" });
assert.equal(dp.ok, true);
assert.equal(rpt.sheet.cells["1,2"].value, 2250);
assert.equal(rpt.sheet.cells["4,2"].value, "=ROUND(B5-1000, 2)");

// 3. Word 全文术语一致性校对 (含表格与富文本 HTML) + SCADA 接口测点规范表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p1", type: "paragraph", text: "用户登陆系统后可查看帐号信息，其它光伏电站数据同步更新。", html: "<strong>用户登陆</strong>系统后可查看帐号信息，其它光伏电站数据同步更新。" },
    {
      id: "t1", type: "table", title: "测试表",
      staticGrid: {
        rows: 2, cols: 2, colWidths: { "0": 120, "1": 180 },
        cells: {
          "0,0": { display: "项目" }, "0,1": { display: "说明" },
          "1,0": { display: "截止目前" }, "1,1": { display: "光伏电站运行稳定" },
        },
      },
    },
  ],
};
const tc = doc._unifyDocumentTerminology({ pack: "official", customRules: "光伏电站 => 光伏场站", includeTables: true });
assert.equal(tc.ok, true);
assert.equal(tc.touchedBlocks, 2);
assert.ok(tc.totalReplacements >= 6);
assert.equal(doc.config.blocks[0].text, "用户登录系统后可查看账号信息，其他光伏场站数据同步更新。");
assert.equal(doc.config.blocks[0].html, "<strong>用户登录</strong>系统后可查看账号信息，其他光伏场站数据同步更新。");
assert.equal(doc.config.blocks[1].staticGrid.cells["1,0"].display, "截至目前");
assert.equal(doc.config.blocks[1].staticGrid.cells["1,1"].display, "光伏场站运行稳定");

const ifc = doc._insertInterfaceSpecTable({ preset: "scada_io" });
assert.equal(ifc.ok, true);
assert.equal(ifc.rowCount, 4);
const ifcTbl = doc.config.blocks.find((b) => b.id === ifc.tableId);
assert.equal(ifcTbl.staticGrid.rows, 5);
assert.equal(ifcTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(ifcTbl.staticGrid.colWidths), false);
assert.equal(ifcTbl.staticGrid.cells["1,2"].display, "遥测");
assert.equal(ifcTbl.staticGrid.cells["1,2"].style.bg, "#DBEAFE");

// 4. 三端命令面板均收录第 53 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_lock_vis") && scrIds.includes("gen_alarm_ticker"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("validate_col_audit") && shIds.includes("build_amort_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("term_consistency") && docIds.includes("insert_interface_table"));

console.log("ROUND53_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-53 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND53_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：3 期等额本金逐期联动公式精确求值并收敛归零 (.xlsx 反读)
    r_out = render_report({
        "sheets": [{
            "name": "等额本金3期",
            "rows": 5, "cols": 6,
            "cells": {
                "0,0": {"value": "期数"}, "0,1": {"value": "期初余额"}, "0,2": {"value": "本期还款"}, "0,3": {"value": "本期利息"}, "0,4": {"value": "归还本金"}, "0,5": {"value": "期末余额"},
                "1,0": {"value": "第 1 期"}, "1,1": {"value": 30000}, "1,2": {"value": "=ROUND(D2+E2, 2)"}, "1,3": {"value": "=ROUND(B2*0.01, 2)"}, "1,4": {"value": 10000}, "1,5": {"value": "=ROUND(B2-E2, 2)"},
                "2,0": {"value": "第 2 期"}, "2,1": {"value": "=F2"}, "2,2": {"value": "=ROUND(D3+E3, 2)"}, "2,3": {"value": "=ROUND(B3*0.01, 2)"}, "2,4": {"value": 10000}, "2,5": {"value": "=ROUND(B3-E3, 2)"},
                "3,0": {"value": "第 3 期"}, "3,1": {"value": "=F3"}, "3,2": {"value": "=ROUND(D4+E4, 2)"}, "3,3": {"value": "=ROUND(B4*0.01, 2)"}, "3,4": {"value": "=B4"}, "3,5": {"value": "=ROUND(B4-E4, 2)"},
                "4,0": {"value": "合计"}, "4,1": {"value": "—"}, "4,2": {"value": "=ROUND(SUM(C2:C4), 2)"}, "4,3": {"value": "=ROUND(SUM(D2:D4), 2)"}, "4,4": {"value": "=ROUND(SUM(E2:E4), 2)"}, "4,5": {"value": "=F4"},
            },
        }]
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 10300.0) < 1e-6
    assert abs(float(ws["C3"].value) - 10200.0) < 1e-6
    assert abs(float(ws["C4"].value) - 10100.0) < 1e-6
    assert abs(float(ws["F4"].value) - 0.0) < 1e-6
    assert abs(float(ws["C5"].value) - 30600.0) < 1e-6
    assert abs(float(ws["D5"].value) - 600.0) < 1e-6
    assert abs(float(ws["E5"].value) - 30000.0) < 1e-6

    # 6. Word SCADA 接口测点规范表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_ifc", "type": "table", "title": "SCADA 工业通信测点与规约清单表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 58, "1": 134, "2": 58, "3": 152, "4": 106, "5": 82},
                "cells": {
                    "0,0": {"display": "点号"}, "0,1": {"display": "测点名称"}, "0,2": {"display": "类型"}, "0,3": {"display": "通信规约 / 地址"}, "0,4": {"display": "量纲 / 范围"}, "0,5": {"display": "采样周期"},
                    "1,0": {"display": "YC-101"}, "1,1": {"display": "并网点有功功率"}, "1,2": {"display": "遥测", "style": {"bg": "#DBEAFE", "bold": True}}, "1,3": {"display": "IEC-104 / IOA 16385"}, "1,4": {"display": "MW (0~200)"}, "1,5": {"display": "1 s"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round53_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · SCADA 工业通信测点与规约清单表" in xml_s and "IEC-104 / IOA 16385" in xml_s and "DBEAFE" in xml_s
    html_s = export_document_to_html(d_out, title="round53_doc").decode("utf-8")
    assert "SCADA 工业通信测点与规约清单表" in html_s and "并网点有功功率" in html_s


def test_round54_qt_rename_timerange_sheet_rollenv_autofit_and_doc_dedup_rca_e2e():
    """第 54 轮：Qt 批量重命名与时间窗口切换条 + Excel 滑动窗口波动带与列宽打印规整 + Word 重复段落去重与 RCA 复盘表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 组件批量重命名 (清理副本后缀 + 按阅读流顺序编号) + 时间窗口快捷切换条
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 54,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [{
      name: "运行监控",
      widgets: [
        { id: "k2", type: "kpi", title: "功率 副本 (1)", x: 320, y: 100, w: 200, h: 90 },
        { id: "k1", type: "kpi", title: "电压 副本", x: 40, y: 100, w: 200, h: 90 },
        { id: "k3", type: "kpi", title: "电流 Copy 2", x: 40, y: 240, w: 200, h: 90 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const rClean = scr.batchRenameWidgets({ scope: "all_page", mode: "clean_copy" });
assert.equal(rClean.ok, true);
assert.equal(rClean.renamed, 3);
assert.equal(scr.widgets.find((w) => w.id === "k1").title, "电压");
assert.equal(scr.widgets.find((w) => w.id === "k2").title, "功率");
assert.equal(scr.widgets.find((w) => w.id === "k3").title, "电流");

const rSeq = scr.batchRenameWidgets({ scope: "all_page", mode: "seq", baseName: "测点卡", startNum: 1, padLen: 2 });
assert.equal(rSeq.ok, true);
assert.equal(scr.widgets.find((w) => w.id === "k1").title, "测点卡_01"); // (40,100)
assert.equal(scr.widgets.find((w) => w.id === "k2").title, "测点卡_02"); // (320,100)
assert.equal(scr.widgets.find((w) => w.id === "k3").title, "测点卡_03"); // (40,240)

const tr = scr.generateTimeRangeBar({ preset: "biz", theme: "dark", dock: "top_right", varName: "time_range" });
assert.equal(tr.ok, true);
assert.equal(tr.count, 5);
assert.equal(tr.widgetIds.length, 6); // 1 底条 + 5 按钮
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "time_range" && v.defaultValue === "today"));
const trBtns = scr.widgets.filter((w) => w.groupId === tr.groupId && w.type === "ctrl_button");
assert.equal(trBtns.length, 5);
assert.equal(trBtns[2].events[0].action, "set_var");
assert.equal(trBtns[2].events[0].value, "month");

// 2. Excel 滑动窗口波动带 (Rolling Max / Min / 振幅) + 列宽行高自适应与打印一页宽规整
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 54,
  config: {
    sheets: [{
      name: "负荷波动分析",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "日期序号" }, "0,1": { value: "日最大负荷(MW)" },
        "1,0": { value: "D1" }, "1,1": { value: 10 },
        "2,0": { value: "D2" }, "2,1": { value: 25 },
        "3,0": { value: "D3" }, "3,1": { value: 18 },
        "4,0": { value: "D4" }, "4,1": { value: 32 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 };
const re = rpt._addRollingEnvelopeColumns({ window: 3, decimals: 2 });
assert.equal(re.ok, true);
assert.equal(re.formulaCount, 2);
assert.equal(rpt.sheet.cells["1,2"].value, "—");
assert.equal(rpt.sheet.cells["3,2"].value, "=ROUND(MAX(B2:B4), 2)");
assert.equal(rpt.sheet.cells["3,3"].value, "=ROUND(MIN(B2:B4), 2)");
assert.equal(rpt.sheet.cells["3,4"].value, "=ROUND(C4-D4, 2)");
assert.equal(rpt.sheet.cells["4,2"].value, "=ROUND(MAX(B3:B5), 2)");

const af = rpt._applyAutoFitAndPrintLayout({ scope: "current", orientation: "landscape", paperSize: "A4", headerRowH: 32, dataRowH: 25, fitToWidth: true, repeatHeader: true, freezeHeader: true });
assert.equal(af.ok, true);
assert.equal(af.sheetsUpdated, 1);
assert.ok(rpt.sheet.colWidths["1"] >= 100);
assert.equal(rpt.sheet.rowHeights["0"], 32);
assert.equal(rpt.sheet.rowHeights["1"], 25);
assert.equal(rpt.sheet.repeatHeaderRows, 1);
assert.equal(rpt.sheet.freeze.row, 1);
assert.equal(rpt.sheet.printConfig.fitToWidth, true);
assert.equal(rpt.report.config.printConfig.orientation, "landscape");

// 3. Word 全文重复段落核查标亮与去重清理 (保护含书签段) + 故障复盘 RCA 表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、复盘综述" },
    { id: "p1", type: "paragraph", text: "本季度设备总体运行平稳，未发生重大安全事故。" },
    { id: "p2", type: "paragraph", text: "本季度设备总体运行平稳 未发生重大安全事故" }, // 标点/空格差异重复
    { id: "p3", type: "paragraph", text: "本季度设备总体运行平稳，未发生重大安全事故。", bookmark: "bm_keep" }, // 含书签应受保护
    { id: "p4", type: "paragraph", text: "下阶段重点推进预测性维护体系建设。" },
  ],
};
const dh = doc._deduplicateParagraphs({ matchMode: "normalized", action: "highlight" });
assert.equal(dh.ok, true);
assert.equal(dh.duplicateCount, 1); // p2 命中，p3 因有书签被保护
assert.equal(doc.config.blocks.find((b) => b.id === "p2").style.bg, "#FEF3C7");

const dd = doc._deduplicateParagraphs({ matchMode: "normalized", action: "delete" });
assert.equal(dd.ok, true);
assert.equal(dd.duplicateCount, 1);
assert.deepEqual(doc.config.blocks.map((b) => b.id), ["h1", "p1", "p3", "p4"]);

const rca = doc._insertRcaPostmortemTable({ preset: "it_incident" });
assert.equal(rca.ok, true);
assert.equal(rca.rowCount, 4);
const rcaTbl = doc.config.blocks.find((b) => b.id === rca.tableId);
assert.equal(rcaTbl.staticGrid.rows, 5);
assert.equal(rcaTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(rcaTbl.staticGrid.colWidths), false);
assert.equal(rcaTbl.staticGrid.cells["1,2"].display, "高危");
assert.equal(rcaTbl.staticGrid.cells["1,2"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 54 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_rename_widgets") && scrIds.includes("gen_time_range_bar"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("rolling_envelope_cols") && shIds.includes("autofit_print_layout"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("dedup_paragraphs") && docIds.includes("insert_rca_table"));

console.log("ROUND54_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-54 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND54_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：3期滑动波动带 MAX/MIN/振幅 精确求值 + AutoFit 列宽与一页宽打印配置原生落盘 .xlsx
    r_out = render_report({
        "printConfig": {"orientation": "landscape", "paperSize": "A4", "fitToWidth": True},
        "sheets": [{
            "name": "负荷波动",
            "rows": 5, "cols": 5,
            "colWidths": {"0": 90, "1": 156, "2": 100, "3": 100, "4": 100},
            "rowHeights": {"0": 32, "1": 25, "2": 25, "3": 25, "4": 25},
            "repeatHeaderRows": 1,
            "freeze": {"row": 1, "col": 0},
            "printConfig": {"orientation": "landscape", "paperSize": "A4", "fitToWidth": True},
            "cells": {
                "0,0": {"value": "日期"}, "0,1": {"value": "负荷"}, "0,2": {"value": "3期最高"}, "0,3": {"value": "3期最低"}, "0,4": {"value": "3期振幅"},
                "1,0": {"value": "D1"}, "1,1": {"value": 10}, "1,2": {"value": "—"}, "1,3": {"value": "—"}, "1,4": {"value": "—"},
                "2,0": {"value": "D2"}, "2,1": {"value": 25}, "2,2": {"value": "—"}, "2,3": {"value": "—"}, "2,4": {"value": "—"},
                "3,0": {"value": "D3"}, "3,1": {"value": 18}, "3,2": {"value": "=ROUND(MAX(B2:B4), 2)"}, "3,3": {"value": "=ROUND(MIN(B2:B4), 2)"}, "3,4": {"value": "=ROUND(C4-D4, 2)"},
                "4,0": {"value": "D4"}, "4,1": {"value": 32}, "4,2": {"value": "=ROUND(MAX(B3:B5), 2)"}, "4,3": {"value": "=ROUND(MIN(B3:B5), 2)"}, "4,4": {"value": "=ROUND(C5-D5, 2)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C4"].value) - 25.0) < 1e-6
    assert abs(float(ws["D4"].value) - 10.0) < 1e-6
    assert abs(float(ws["E4"].value) - 15.0) < 1e-6
    assert abs(float(ws["C5"].value) - 32.0) < 1e-6
    assert abs(float(ws["D5"].value) - 18.0) < 1e-6
    assert abs(float(ws["E5"].value) - 14.0) < 1e-6
    assert ws.sheet_properties.pageSetUpPr.fitToPage is True
    assert ws.page_setup.fitToWidth == 1
    assert "$1:$1" in str(ws.print_title_rows)
    assert ws.column_dimensions["B"].width is not None and ws.column_dimensions["B"].width > 12

    # 6. Word 故障复盘 RCA 表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_rca", "type": "table", "title": "信息系统线上故障复盘与改进措施表 (Postmortem)", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 106, "1": 248, "2": 62, "3": 92, "4": 96},
                "cells": {
                    "0,0": {"display": "复盘模块"}, "0,1": {"display": "事实陈述 / 根因剖析"}, "0,2": {"display": "等级"}, "0,3": {"display": "责任团队"}, "0,4": {"display": "完成节点"},
                    "1,0": {"display": "故障摘要与 MTTR"}, "1,1": {"display": "报表导出服务响应超时，MTTR = 18 分钟"}, "1,2": {"display": "高危", "style": {"bg": "#FEE2E2", "bold": True}}, "1,3": {"display": "平台 SRE"}, "1,4": {"display": "已恢复"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round54_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 信息系统线上故障复盘与改进措施表 (Postmortem)" in xml_s and "MTTR = 18 分钟" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round54_doc").decode("utf-8")
    assert "信息系统线上故障复盘与改进措施表" in html_s and "平台 SRE" in html_s


def test_round55_qt_cleanup_ctrlpanel_sheet_ema_chunk_and_doc_chapstats_ecn_e2e():
    """第 55 轮：Qt 冗余资源清理与设备启停面板 + Excel 指数平滑 EMA 与长表分页拆分 + Word 章节篇幅体检与变更评估表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 大屏冗余与孤立资源大扫除 + 工业组态设备启停/模式切换操作面板
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 55,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [
      { name: "used_v", type: "string", defaultValue: "ok" },
      { name: "orphan_v", type: "string", defaultValue: "" },
    ],
    pages: [{
      name: "主控页",
      widgets: [
        { id: "empty_box", type: "ctrl_group_box", title: "空容器", x: 10, y: 10, w: 200, h: 120 },
        { id: "hid_w", type: "text", title: "隐藏废弃", x: 20, y: 20, w: 100, h: 30, visible: false },
        { id: "ok_w", type: "ctrl_button", title: "有效按钮", groupId: "lonely_grp", x: 50, y: 50, w: 90, h: 32, events: [{ on: "click", action: "set_var", varName: "used_v", value: "1" }] },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const scan = scr.scanScreenUnused("all_pages");
assert.equal(scan.emptyContainers, 1);
assert.equal(scan.hiddenWidgets, 1);
assert.equal(scan.orphanGroups, 1);
assert.equal(scan.unusedVars, 1);

const cln = scr.cleanupScreenUnused({ scope: "all_pages", removeEmptyContainers: true, removeHidden: true, cleanOrphanGroups: true, removeUnusedVars: true });
assert.equal(cln.ok, true);
assert.equal(cln.removedTotal, 4);
assert.equal(scr.widgets.length, 1);
assert.equal(scr.widgets[0].id, "ok_w");
assert.equal(scr.widgets[0].groupId, undefined);
assert.deepEqual(scr.dashboard.config.vars.map((v) => v.name), ["used_v"]);

const cp = scr.generateControlActionPanel({ deviceName: "2# 储能变流器", varPrefix: "pcs2", theme: "dark" });
assert.equal(cp.ok, true);
assert.equal(cp.widgetIds.length, 7); // 1 容器 + 6 控件
assert.deepEqual(cp.varNames, ["pcs2_mode", "pcs2_enable", "pcs2_cmd"]);
const kids = scr.widgets.filter((w) => w.parentId === cp.groupId);
assert.equal(kids.length, 6);
const startBtn = kids.find((w) => w.title.includes("启动"));
assert.ok(startBtn && startBtn.events[0].varName === "pcs2_cmd" && startBtn.events[0].value === "start");

// 2. Excel 指数平滑 EMA (α=0.5) 与误差 MAE + 长表按固定行数分页拆分为多张子表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 55,
  config: {
    sheets: [{
      name: "负荷台账",
      rows: 10, cols: 6,
      colWidths: { "0": 80, "1": 110 },
      cells: {
        "0,0": { value: "期次" }, "0,1": { value: "实测负荷" },
        "1,0": { value: "T1" }, "1,1": { value: 100 },
        "2,0": { value: "T2" }, "2,1": { value: 120 },
        "3,0": { value: "T3" }, "3,1": { value: 110 },
        "4,0": { value: "T4" }, "4,1": { value: 130 },
        "5,0": { value: "T5" }, "5,1": { value: 125 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 }; // 前 4 期测 EMA
const em = rpt._addEmaSmoothColumn({ alpha: 0.5, decimals: 2, withErrorCol: true });
assert.equal(em.ok, true);
assert.equal(em.formulaCount, 4);
assert.equal(rpt.sheet.cells["1,2"].value, "=B2");
assert.equal(rpt.sheet.cells["2,2"].value, "=ROUND(0.5*B3+0.5*C2, 2)");
assert.equal(rpt.sheet.cells["2,3"].value, "=ROUND(ABS(B3-C3), 2)");
assert.equal(rpt.sheet.cells["5,3"].value, "=ROUND(AVERAGE(D2:D5), 2)");

// 另建一张干净 5 行明细表测试按每页 2 行拆成 3 张分页子表
rpt.report.config.sheets.push({
  name: "设备明细",
  rows: 8, cols: 4,
  colWidths: { "0": 88, "1": 130 },
  cells: {
    "0,0": { value: "编号", style: { bold: true } }, "0,1": { value: "名称" },
    "1,0": { value: "D01" }, "1,1": { value: "逆变器1" },
    "2,0": { value: "D02" }, "2,1": { value: "逆变器2" },
    "3,0": { value: "D03" }, "3,1": { value: "逆变器3" },
    "4,0": { value: "D04" }, "4,1": { value: "逆变器4" },
    "5,0": { value: "D05" }, "5,1": { value: "逆变器5" },
  },
});
rpt.activeSheetIdx = 1;
const ck = rpt._chunkSheetIntoPages({ rowsPerPage: 2, hasHeader: true, namePrefix: "设备明细_第" });
assert.equal(ck.ok, true);
assert.equal(ck.pageCount, 3);
assert.deepEqual(ck.sheetNames, ["设备明细_第1页", "设备明细_第2页", "设备明细_第3页"]);
const p3 = rpt.report.config.sheets.find((s) => s.name === "设备明细_第3页");
assert.equal(p3.cells["0,0"].value, "编号");
assert.equal(p3.cells["1,0"].value, "D05");
assert.equal(p3.cells["2,0"], undefined);
assert.equal(p3.repeatHeaderRows, 1);

// 3. Word 章节篇幅结构统计与平衡体检表 + 工程/需求变更评估记录表 (ECN/CR)
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "第一章 总论" },
    { id: "p1", type: "paragraph", text: "一".repeat(120) },
    { id: "h2", type: "heading", level: 1, text: "第二章 方案设计" },
    { id: "p2", type: "paragraph", text: "二".repeat(60) },
    { id: "h3", type: "heading", level: 1, text: "第三章 附录" },
    { id: "p3", type: "paragraph", text: "极短" },
  ],
};
const cs = doc._insertChapterStatsTable({ level: 1 });
assert.equal(cs.ok, true);
assert.equal(cs.chapterCount, 3);
const csTbl = doc.config.blocks.find((b) => b.id === cs.tableId);
assert.equal(csTbl.staticGrid.rows, 5); // 表头 + 3章 + 合计
assert.equal(csTbl.staticGrid.cols, 8);
assert.equal(csTbl.staticGrid.cells["1,7"].display, "偏重"); // 125 / 199 > 45%
assert.equal(csTbl.staticGrid.cells["3,7"].display, "偏短"); // 7 / 199 < 5%
assert.equal(csTbl.staticGrid.cells["4,6"].display, "100.0%");

const cr = doc._insertChangeRequestTable({ preset: "eng_ecn" });
assert.equal(cr.ok, true);
assert.equal(cr.rowCount, 3);
const crTbl = doc.config.blocks.find((b) => b.id === cr.tableId);
assert.equal(crTbl.staticGrid.rows, 4);
assert.equal(crTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(crTbl.staticGrid.colWidths), false);
assert.equal(crTbl.staticGrid.cells["1,5"].display, "已批准");
assert.equal(crTbl.staticGrid.cells["1,5"].style.bg, "#DCFCE7");

// 4. 三端命令面板均收录第 55 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("cleanup_screen_unused") && scrIds.includes("gen_control_panel"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("ema_smooth_col") && shIds.includes("chunk_sheet_pages"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("chapter_stats_report") && docIds.includes("insert_change_req_tbl"));

console.log("ROUND55_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-55 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND55_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：指数平滑 EMA (α=0.5) 递推公式与末行 MAE 精确求值 (.xlsx 反读)
    r_out = render_report({
        "sheets": [{
            "name": "指数平滑",
            "rows": 6, "cols": 4,
            "cells": {
                "0,0": {"value": "期次"}, "0,1": {"value": "实测"}, "0,2": {"value": "指数平滑"}, "0,3": {"value": "绝对误差"},
                "1,0": {"value": "T1"}, "1,1": {"value": 100}, "1,2": {"value": "=B2"}, "1,3": {"value": "=ROUND(ABS(B2-C2), 2)"},
                "2,0": {"value": "T2"}, "2,1": {"value": 120}, "2,2": {"value": "=ROUND(0.5*B3+0.5*C2, 2)"}, "2,3": {"value": "=ROUND(ABS(B3-C3), 2)"},
                "3,0": {"value": "T3"}, "3,1": {"value": 110}, "3,2": {"value": "=ROUND(0.5*B4+0.5*C3, 2)"}, "3,3": {"value": "=ROUND(ABS(B4-C4), 2)"},
                "4,0": {"value": "T4"}, "4,1": {"value": 130}, "4,2": {"value": "=ROUND(0.5*B5+0.5*C4, 2)"}, "4,3": {"value": "=ROUND(ABS(B5-C5), 2)"},
                "5,2": {"value": "平均误差 MAE"}, "5,3": {"value": "=ROUND(AVERAGE(D2:D5), 2)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 100.0) < 1e-6
    assert abs(float(ws["C3"].value) - 110.0) < 1e-6
    assert abs(float(ws["C4"].value) - 110.0) < 1e-6
    assert abs(float(ws["C5"].value) - 120.0) < 1e-6
    assert abs(float(ws["D3"].value) - 10.0) < 1e-6
    assert abs(float(ws["D6"].value) - 5.0) < 1e-6

    # 6. Word 工程变更通知评估表 (ECN) 双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_ecn", "type": "table", "title": "工程设计与设备变更通知评估表 (ECN)", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 68, "1": 124, "2": 156, "3": 116, "4": 68, "5": 74},
                "cells": {
                    "0,0": {"display": "ECN编号"}, "0,1": {"display": "变更对象"}, "0,2": {"display": "技术变更内容"}, "0,3": {"display": "造价/工期影响"}, "0,4": {"display": "提出单位"}, "0,5": {"display": "审批结论"},
                    "1,0": {"display": "ECN-101"}, "1,1": {"display": "2# 箱变电缆终端"}, "1,2": {"display": "由冷缩式升级为防潮全屏蔽终端"}, "1,3": {"display": "+3.2 万元 / 不影响关键路径"}, "1,4": {"display": "设计院"}, "1,5": {"display": "已批准", "style": {"bg": "#DCFCE7", "bold": True}},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round55_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 工程设计与设备变更通知评估表 (ECN)" in xml_s and "ECN-101" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round55_doc").decode("utf-8")
    assert "工程设计与设备变更通知评估表" in html_s and "防潮全屏蔽终端" in html_s


def test_round56_qt_guides_pager_sheet_rag_fmttbl_and_doc_sortpara_insp_e2e():
    """第 56 轮：Qt 参考线管理与翻页器控件条 + Excel 红绿灯状态分级公式与套用表格格式 + Word 连续段落排序与运维巡检表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 画布构图参考线管理器 (三分法/自定义/清空) + 分页数据翻页器控件条
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 56,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [{ name: "台账大屏", widgets: [] }],
  },
};
scr._normalizePagesAndWidgets();
const g1 = scr.applyGuidesManager({ action: "preset", preset: "thirds" });
assert.equal(g1.ok, true);
assert.deepEqual(scr.dashboard.config.guides.v, [640, 1280]);
assert.deepEqual(scr.dashboard.config.guides.h, [360, 720]);
const g2 = scr.applyGuidesManager({ action: "clear" });
assert.equal(g2.ok, true);
assert.deepEqual(scr.dashboard.config.guides, { v: [], h: [] });

const pgBar = scr.generatePaginationBar({ mode: "full", theme: "dark", dock: "bottom_right", pageVar: "page_no", sizeVar: "page_size" });
assert.equal(pgBar.ok, true);
assert.equal(pgBar.widgetIds.length, 7); // 底条 + 条数下拉 + 首页/上页/页码/下页/末页
assert.deepEqual(pgBar.varNames, ["page_no", "page_size"]);
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "page_no" && v.defaultValue === 1));
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "page_size" && v.defaultValue === "20"));

// 2. Excel 红绿灯状态分级 (RAG) 嵌套 IF 公式列 + 套用表格格式 (Format as Table)
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 56,
  config: {
    sheets: [{
      name: "绩效评估",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "场站" }, "0,1": { value: "健康分" },
        "1,0": { value: "A站" },  "1,1": { value: 95 },
        "2,0": { value: "B站" },  "2,1": { value: 78 },
        "3,0": { value: "C站" },  "3,1": { value: 52 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 1 };
const rg = rpt._addRagStatusFormulaColumn({ direction: "higher_better", hi: 90, lo: 70, labelPreset: "eval", header: "状态判定" });
assert.equal(rg.ok, true);
assert.equal(rg.formulaCount, 3);
assert.deepEqual(rg.counts, { green: 1, amber: 1, red: 1 });
assert.equal(rpt.sheet.cells["1,2"].value, '=IF(B2>=90, "优秀", IF(B2>=70, "预警", "告警"))');
assert.equal(rpt.sheet.cells["1,2"].style.bg, "#DCFCE7");
assert.equal(rpt.sheet.cells["2,2"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["3,2"].style.bg, "#FEE2E2");

rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 1 };
const ft = rpt._formatSheetAsStyledTable({ theme: "emerald", hasHeader: true, hasTotalRow: true, autoAlignNumbers: true });
assert.equal(ft.ok, true);
assert.equal(ft.styledCells, 8);
assert.equal(rpt.sheet.cells["0,0"].style.bg, "#14532D");
assert.equal(rpt.sheet.cells["1,1"].style.align, "right");
assert.equal(rpt.sheet.cells["2,0"].style.bg, "#F0FDF4");
assert.equal(rpt.sheet.cells["3,0"].style.borderBottom, "double");

// 3. Word 连续正文段落智能排序 + 运维巡检点检标准表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、待办清单" },
    { id: "p1", type: "paragraph", text: "30MW 储能单元并网试验" },
    { id: "p2", type: "paragraph", text: "5MW 光伏阵列清洗" },
    { id: "p3", type: "paragraph", text: "12MW 主变检修" },
    { id: "h2", type: "heading", level: 1, text: "二、后续计划" },
  ],
};
doc.selectedId = "p2";
const sp = doc._sortChapterParagraphs({ mode: "num_asc" });
assert.equal(sp.ok, true);
assert.equal(sp.sortedCount, 3);
assert.deepEqual(doc.config.blocks.map((b) => b.id), ["h1", "p2", "p3", "p1", "h2"]);

const ins = doc._insertInspectionLogTable({ preset: "energy_daily" });
assert.equal(ins.ok, true);
assert.equal(ins.rowCount, 4);
const insTbl = doc.config.blocks.find((b) => b.id === ins.tableId);
assert.equal(insTbl.staticGrid.rows, 5);
assert.equal(insTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(insTbl.staticGrid.colWidths), false);
assert.equal(insTbl.staticGrid.cells["3,4"].display, "预警");
assert.equal(insTbl.staticGrid.cells["4,4"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 56 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("manage_guides") && scrIds.includes("gen_pagination_bar"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("rag_status_col") && shIds.includes("format_sheet_table"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("sort_doc_paragraphs") && docIds.includes("insert_inspection_tbl"));

console.log("ROUND56_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-56 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND56_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：RAG 嵌套 IF 状态文本公式 + 生态墨绿套用表格格式真 .xlsx 求值与底色反读
    r_out = render_report({
        "sheets": [{
            "name": "状态分级",
            "rows": 4, "cols": 3,
            "cells": {
                "0,0": {"value": "场站", "style": {"bold": True, "bg": "#14532D", "color": "#FFFFFF"}},
                "0,1": {"value": "健康分", "style": {"bold": True, "bg": "#14532D", "color": "#FFFFFF"}},
                "0,2": {"value": "状态判定", "style": {"bold": True, "bg": "#14532D", "color": "#FFFFFF"}},
                "1,0": {"value": "A站"}, "1,1": {"value": 95}, "1,2": {"value": '=IF(B2>=90, "优秀", IF(B2>=70, "预警", "告警"))', "style": {"bg": "#DCFCE7", "bold": True}},
                "2,0": {"value": "B站"}, "2,1": {"value": 78}, "2,2": {"value": '=IF(B3>=90, "优秀", IF(B3>=70, "预警", "告警"))', "style": {"bg": "#FEF3C7", "bold": True}},
                "3,0": {"value": "C站"}, "3,1": {"value": 52}, "3,2": {"value": '=IF(B4>=90, "优秀", IF(B4>=70, "预警", "告警"))', "style": {"bg": "#FEE2E2", "bold": True}},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws["C2"].value == "优秀"
    assert ws["C3"].value == "预警"
    assert ws["C4"].value == "告警"
    assert str(ws["A1"].fill.start_color.rgb or "").endswith("14532D")
    assert str(ws["C2"].fill.start_color.rgb or "").endswith("DCFCE7")

    # 6. Word 运维巡检点检标准表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_ins", "type": "table", "title": "新能源场站设备日巡检点检记录表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 3, "cols": 6, "colWidths": {"0": 38, "1": 134, "2": 138, "3": 98, "4": 58, "5": 136},
                "cells": {
                    "0,0": {"display": "序"}, "0,1": {"display": "巡检设备与部位"}, "0,2": {"display": "标准运行要求"}, "0,3": {"display": "现场实测值"}, "0,4": {"display": "判定"}, "0,5": {"display": "异常处理说明"},
                    "1,0": {"display": "1"}, "1,1": {"display": "1# 主变压器油温/油位"}, "1,2": {"display": "油温 ≤ 75℃"}, "1,3": {"display": "61.4℃ / 正常"}, "1,4": {"display": "正常", "style": {"bg": "#DCFCE7", "bold": True}}, "1,5": {"display": "—"},
                    "2,0": {"display": "2"}, "2,1": {"display": "35kV 开关柜局部放电"}, "2,2": {"display": "TEV ≤ 20 dBmV"}, "2,3": {"display": "22 dBmV"}, "2,4": {"display": "预警", "style": {"bg": "#FEF3C7", "bold": True}}, "2,5": {"display": "列入跟踪复检"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round56_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站设备日巡检点检记录表" in xml_s and "61.4℃" in xml_s and "FEF3C7" in xml_s
    html_s = export_document_to_html(d_out, title="round56_doc").decode("utf-8")
    assert "新能源场站设备日巡检点检记录表" in html_s and "列入跟踪复检" in html_s


def test_round57_qt_backdrop_setpoint_sheet_workday_rowpct_and_doc_hf_raci_e2e():
    """第 57 轮：Qt 画布渐变底板与定值调节卡 + Excel 工作日属性与行内100%占比矩阵 + Word 三栏页眉页脚与 RACI 矩阵端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    prev_src = (ROOT / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    assert "safeBgGrad" in prev_src and "c.bgGradient" in prev_src

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 画布渐变底板配置 + 工业组态定值参数调节卡片
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 57,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [{ name: "仿真控制页", widgets: [] }],
  },
};
scr._normalizePagesAndWidgets();
const bd = scr.configureCanvasBackdrop({ preset: "cmd_blue", gridSize: 16, showGrid: true });
assert.equal(bd.ok, true);
assert.equal(scr.dashboard.config.canvas.bgColor, "#0B1220");
assert.ok(scr.dashboard.config.canvas.bgGradient.includes("linear-gradient"));
assert.equal(scr.dashboard.config.canvas.gridSize, 16);

const sp = scr.generateSetpointControlCard({ paramLabel: "无功目标值", varName: "setpoint_q", unit: "Mvar", defaultVal: 40, ecoVal: 20, maxVal: 60 });
assert.equal(sp.ok, true);
assert.equal(sp.widgetIds.length, 6); // 1 容器 + 输入框 + 下发按钮 + 3 快捷预设按钮
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "setpoint_q" && v.defaultValue === 40));
const spKids = scr.widgets.filter((w) => w.parentId === sp.groupId);
assert.equal(spKids.length, 5);
const maxBtn = spKids.find((w) => w.title.includes("满载"));
assert.ok(maxBtn && maxBtn.events[0].varName === "setpoint_q" && maxBtn.events[0].value === 60);

// 2. Excel 日期工作日/周末属性标注 + 多列数值行内 100% 构成占比矩阵新表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 57,
  config: {
    sheets: [{
      name: "运行日期",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "日期" },
        "1,0": { value: "2026-07-03" }, // 周五
        "2,0": { value: "2026-07-04" }, // 周六
        "3,0": { value: "2026-07-05" }, // 周日
      },
    }, {
      name: "能源构成",
      rows: 6, cols: 6,
      cells: {
        "0,0": { value: "场站" }, "0,1": { value: "光伏" }, "0,2": { value: "风电" },
        "1,0": { value: "A站" },  "1,1": { value: 30 },     "1,2": { value: 70 },
        "2,0": { value: "B站" },  "2,1": { value: 60 },     "2,2": { value: 40 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 3, c2: 0 };
const wd = rpt._addWorkdayFlagColumn({ withWeekday: true, highlightWeekend: true, appendSummary: true, header: "日类型" });
assert.equal(wd.ok, true);
assert.equal(wd.workdays, 1);
assert.equal(wd.weekends, 2);
assert.equal(rpt.sheet.cells["1,1"].value, "工作日 (周五)");
assert.equal(rpt.sheet.cells["2,1"].value, "周末 (周六)");
assert.equal(rpt.sheet.cells["2,1"].style.bg, "#FEF3C7");
assert.equal(rpt.sheet.cells["4,1"].value, "工作日 1 天 / 周末 2 天");

rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 0, r2: 2, c2: 2 };
const rm = rpt._buildRowShareMatrixSheet({ decimals: 1, sheetName: "能源构成占比" });
assert.equal(rm.ok, true);
assert.equal(rm.sheetName, "能源构成占比");
assert.equal(rm.sumCol, 3);
assert.equal(rm.pctStartCol, 4);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(SUM(B2:C2), 2)");
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(IF(D2=0, 0, B2/D2*100), 1)");
assert.equal(rpt.sheet.cells["3,4"].value, "=ROUND(IF(D4=0, 0, B4/D4*100), 1)");

// 3. Word 三栏页眉页脚规范预设 + 项目 RACI 职责分工矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.docMeta = { title: "储能电站可研报告" };
doc.config = { page: { size: "A4", orientation: "portrait" }, blocks: [] };

const hf = doc._applyHeaderFooterPreset({ preset: "confidential" });
assert.equal(hf.ok, true);
assert.equal(doc.config.page.headerLeft, "【商业秘密 · 严禁外传】");
assert.equal(doc.config.page.headerCenter, "储能电站可研报告");
assert.equal(doc.config.page.footerRight, "受控文档");
assert.equal(doc.config.page.headerBorder, true);

const ra = doc._insertRaciStakeholdersTable({ preset: "epc" });
assert.equal(ra.ok, true);
assert.equal(ra.rowCount, 4);
const raTbl = doc.config.blocks.find((b) => b.id === ra.tableId);
assert.equal(raTbl.staticGrid.rows, 5);
assert.equal(raTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(raTbl.staticGrid.colWidths), false);
assert.equal(raTbl.staticGrid.cells["1,1"].display, "A");
assert.equal(raTbl.staticGrid.cells["1,1"].style.bg, "#FEE2E2");
assert.equal(raTbl.staticGrid.cells["1,2"].display, "R");
assert.equal(raTbl.staticGrid.cells["1,2"].style.bg, "#DBEAFE");

// 4. 三端命令面板均收录第 57 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("canvas_backdrop_cfg") && scrIds.includes("gen_setpoint_card"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("date_workday_col") && shIds.includes("row_pct_matrix_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("header_footer_preset") && docIds.includes("insert_raci_table"));

console.log("ROUND57_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-57 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND57_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：行内 100% 构成占比矩阵公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "能源构成占比",
            "rows": 4, "cols": 6,
            "cells": {
                "0,0": {"value": "场站"}, "0,1": {"value": "光伏"}, "0,2": {"value": "风电"}, "0,3": {"value": "行合计"}, "0,4": {"value": "光伏占比(%)"}, "0,5": {"value": "风电占比(%)"},
                "1,0": {"value": "A站"}, "1,1": {"value": 30}, "1,2": {"value": 70}, "1,3": {"value": "=ROUND(SUM(B2:C2), 2)"}, "1,4": {"value": "=ROUND(IF(D2=0, 0, B2/D2*100), 1)"}, "1,5": {"value": "=ROUND(IF(D2=0, 0, C2/D2*100), 1)"},
                "2,0": {"value": "B站"}, "2,1": {"value": 60}, "2,2": {"value": 40}, "2,3": {"value": "=ROUND(SUM(B3:C3), 2)"}, "2,4": {"value": "=ROUND(IF(D3=0, 0, B3/D3*100), 1)"}, "2,5": {"value": "=ROUND(IF(D3=0, 0, C3/D3*100), 1)"},
                "3,0": {"value": "总计"}, "3,1": {"value": "=ROUND(SUM(B2:B3), 2)"}, "3,2": {"value": "=ROUND(SUM(C2:C3), 2)"}, "3,3": {"value": "=ROUND(SUM(D2:D3), 2)"}, "3,4": {"value": "=ROUND(IF(D4=0, 0, B4/D4*100), 1)"}, "3,5": {"value": "=ROUND(IF(D4=0, 0, C4/D4*100), 1)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D2"].value) - 100.0) < 1e-6
    assert abs(float(ws["E2"].value) - 30.0) < 1e-6
    assert abs(float(ws["F2"].value) - 70.0) < 1e-6
    assert abs(float(ws["E3"].value) - 60.0) < 1e-6
    assert abs(float(ws["E4"].value) - 45.0) < 1e-6
    assert abs(float(ws["F4"].value) - 55.0) < 1e-6

    # 6. Word 三栏页眉页脚 + RACI 职责分工矩阵表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {
            "size": "A4", "orientation": "portrait",
            "headerLeft": "【商业秘密 · 严禁外传】", "headerCenter": "储能电站可研报告", "headerRight": "密级：内部机密",
            "footerLeft": "未经授权禁止复制分发", "footerCenter": "第 {page} 页 / 共 {pages} 页", "footerRight": "受控文档",
            "headerBorder": True, "footerBorder": True,
        },
        "blocks": [{
            "id": "t_raci", "type": "table", "title": "新能源工程 EPC 实施 RACI 职责矩阵表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 182, "1": 82, "2": 82, "3": 82, "4": 82, "5": 82},
                "cells": {
                    "0,0": {"display": "关键里程碑任务"}, "0,1": {"display": "总包经理"}, "0,2": {"display": "设计院"}, "0,3": {"display": "施工单位"}, "0,4": {"display": "安全监理"}, "0,5": {"display": "业主方"},
                    "1,0": {"display": "施工图会审与设备选型"}, "1,1": {"display": "A", "style": {"bg": "#FEE2E2", "bold": True}}, "1,2": {"display": "R", "style": {"bg": "#DBEAFE", "bold": True}}, "1,3": {"display": "C"}, "1,4": {"display": "C"}, "1,5": {"display": "A"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round57_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        names = zf.namelist()
        xml_s = zf.read("word/document.xml").decode("utf-8")
        hdr_xml = "".join(zf.read(n).decode("utf-8") for n in names if n.startswith("word/header"))
        ftr_xml = "".join(zf.read(n).decode("utf-8") for n in names if n.startswith("word/footer"))
    assert "表 1 · 新能源工程 EPC 实施 RACI 职责矩阵表" in xml_s and "DBEAFE" in xml_s and "FEE2E2" in xml_s
    assert "商业秘密 · 严禁外传" in hdr_xml and "受控文档" in ftr_xml
    html_s = export_document_to_html(d_out, title="round57_doc").decode("utf-8")
    assert "新能源工程 EPC 实施 RACI 职责矩阵表" in html_s and "商业秘密 · 严禁外传" in html_s


def test_round58_qt_progress_wiring_sheet_splitgrp_ytd_and_doc_pagesetup_train_e2e():
    """第 58 轮：Qt 进度条矩阵卡与交互依赖拓扑导出 + Excel 按分组拆表与 YTD 累计占比公式 + Word 国标页边距设置与培训计划表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 目标达标进度条矩阵卡 + 交互事件与数据依赖拓扑清单 (MD/CSV)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 58,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [{
      name: "调度总览",
      widgets: [
        { id: "b1", type: "ctrl_button", title: "切月度", x: 20, y: 20, w: 80, h: 30, events: [{ on: "click", action: "set_var", varName: "period", value: "month" }] },
        { id: "s1", type: "ctrl_select", title: "选区域", x: 120, y: 20, w: 120, h: 30, props: { bindVar: "region" } },
        { id: "c1", type: "bar", title: "发电对比", x: 20, y: 80, w: 400, h: 240, dataConfig: { datasetCode: "ds_gen" } },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const pr = scr.generateProgressMatrixCard({ preset: "energy", theme: "dark" });
assert.equal(pr.ok, true);
assert.equal(pr.itemCount, 4);
assert.equal(pr.widgetIds.length, 17); // 1 容器 + 4*4 子项
const prKids = scr.widgets.filter((w) => w.parentId === pr.groupId);
assert.equal(prKids.length, 16);

const wr = scr.buildInteractionWiringReport();
assert.equal(wr.ok, true);
assert.equal(wr.count, 3);
assert.ok(wr.markdown.includes("变量:period=month") && wr.markdown.includes("数据集:ds_gen"));
assert.ok(wr.csv.includes("two_way_var") && wr.csv.includes("变量:region"));

// 2. Excel 按分组列拆分为多张专属子表 + YTD 年累与累计进度双列公式
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 58,
  config: {
    sheets: [{
      name: "区域台账",
      rows: 8, cols: 6,
      colWidths: { "0": 90, "1": 110, "2": 100 },
      cells: {
        "0,0": { value: "区域", style: { bold: true } }, "0,1": { value: "场站" }, "0,2": { value: "月发电量" },
        "1,0": { value: "华东" }, "1,1": { value: "E1" }, "1,2": { value: 100 },
        "2,0": { value: "华北" }, "2,1": { value: "N1" }, "2,2": { value: 150 },
        "3,0": { value: "华东" }, "3,1": { value: "E2" }, "3,2": { value: 250 },
        "4,0": { value: "华北" }, "4,1": { value: "N2" }, "4,2": { value: 500 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 2, r2: 4, c2: 2 };
const ytd = rpt._addYtdCumShareColumns({ basis: "total", decimals: 2, pctDecimals: 1 });
assert.equal(ytd.ok, true);
assert.equal(ytd.formulaCount, 4);
assert.equal(rpt.sheet.cells["1,3"].value, "=C2");
assert.equal(rpt.sheet.cells["2,3"].value, "=ROUND(D2+C3, 2)");
assert.equal(rpt.sheet.cells["4,4"].value, "=ROUND(IF(SUM(C2:C5)=0, 0, D5/SUM(C2:C5)*100), 1)");

rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 0 };
const sg = rpt._splitSheetByGroupColumn({ groupCol: 0, hasHeader: true, maxGroups: 10 });
assert.equal(sg.ok, true);
assert.equal(sg.groupCount, 2);
assert.deepEqual(sg.sheetNames, ["华东", "华北"]);
const eastSh = rpt.report.config.sheets.find((s) => s.name === "华东");
assert.equal(eastSh.cells["0,0"].value, "区域");
assert.equal(eastSh.cells["1,1"].value, "E1");
assert.equal(eastSh.cells["2,1"].value, "E2");
assert.equal(eastSh.repeatHeaderRows, 1);

// 3. Word 国标页边距 GB/T 9704 页面设置预设 + 培训计划与知识转移表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = { page: { size: "A4", orientation: "portrait" }, blocks: [] };

const ps = doc._applyPageSetupPreset({ preset: "gb_official" });
assert.equal(ps.ok, true);
assert.equal(doc.config.page.marginTopMm, 37);
assert.equal(doc.config.page.marginBottomMm, 35);
assert.equal(doc.config.page.marginLeftMm, 28);
assert.equal(doc.config.page.marginRightMm, 26);

const trn = doc._insertTrainingPlanTable({ preset: "energy_om" });
assert.equal(trn.ok, true);
assert.equal(trn.rowCount, 3);
const trnTbl = doc.config.blocks.find((b) => b.id === trn.tableId);
assert.equal(trnTbl.staticGrid.rows, 4);
assert.equal(trnTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(trnTbl.staticGrid.colWidths), false);
assert.equal(trnTbl.staticGrid.cells["1,2"].display, "实操");
assert.equal(trnTbl.staticGrid.cells["1,2"].style.bg, "#DCFCE7");

// 4. 三端命令面板均收录第 58 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_progress_card") && scrIds.includes("export_wiring_spec"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("split_by_group_col") && shIds.includes("ytd_cum_share_cols"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("page_setup_preset") && docIds.includes("insert_training_tbl"));

console.log("ROUND58_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-58 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND58_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：YTD 年累值递推公式与累计占比精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "年累进度",
            "rows": 5, "cols": 4,
            "cells": {
                "0,0": {"value": "季度"}, "0,1": {"value": "当期值"}, "0,2": {"value": "年累值"}, "0,3": {"value": "累计占比(%)"},
                "1,0": {"value": "Q1"}, "1,1": {"value": 100}, "1,2": {"value": "=B2"}, "1,3": {"value": "=ROUND(IF(SUM(B2:B5)=0, 0, C2/SUM(B2:B5)*100), 1)"},
                "2,0": {"value": "Q2"}, "2,1": {"value": 150}, "2,2": {"value": "=ROUND(C2+B3, 2)"}, "2,3": {"value": "=ROUND(IF(SUM(B2:B5)=0, 0, C3/SUM(B2:B5)*100), 1)"},
                "3,0": {"value": "Q3"}, "3,1": {"value": 250}, "3,2": {"value": "=ROUND(C3+B4, 2)"}, "3,3": {"value": "=ROUND(IF(SUM(B2:B5)=0, 0, C4/SUM(B2:B5)*100), 1)"},
                "4,0": {"value": "Q4"}, "4,1": {"value": 500}, "4,2": {"value": "=ROUND(C4+B5, 2)"}, "4,3": {"value": "=ROUND(IF(SUM(B2:B5)=0, 0, C5/SUM(B2:B5)*100), 1)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["C2"].value) - 100.0) < 1e-6
    assert abs(float(ws["C3"].value) - 250.0) < 1e-6
    assert abs(float(ws["C4"].value) - 500.0) < 1e-6
    assert abs(float(ws["C5"].value) - 1000.0) < 1e-6
    assert abs(float(ws["D2"].value) - 10.0) < 1e-6
    assert abs(float(ws["D3"].value) - 25.0) < 1e-6
    assert abs(float(ws["D4"].value) - 50.0) < 1e-6
    assert abs(float(ws["D5"].value) - 100.0) < 1e-6

    # 6. Word 国标页边距 GB/T 9704 + 培训计划表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait", "marginTopMm": 37, "marginBottomMm": 35, "marginLeftMm": 28, "marginRightMm": 26},
        "blocks": [{
            "id": "t_trn", "type": "table", "title": "新能源场站运检与安全专项培训计划表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 146, "1": 94, "2": 62, "3": 54, "4": 122, "5": 126},
                "cells": {
                    "0,0": {"display": "专项课题"}, "0,1": {"display": "参训班组"}, "0,2": {"display": "方式"}, "0,3": {"display": "课时"}, "0,4": {"display": "考核方式"}, "0,5": {"display": "实训产出"},
                    "1,0": {"display": "逆变器/PCS 故障码定位"}, "1,1": {"display": "一次检修班"}, "1,2": {"display": "实操", "style": {"bg": "#DCFCE7", "bold": True}}, "1,3": {"display": "4 h"}, "1,4": {"display": "现场模拟故障 15 分钟内闭环"}, "1,5": {"display": "常见故障处置速查卡"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round58_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站运检与安全专项培训计划表" in xml_s and "DCFCE7" in xml_s and "pgMar" in xml_s
    html_s = export_document_to_html(d_out, title="round58_doc").decode("utf-8")
    assert "新能源场站运检与安全专项培训计划表" in html_s and "常见故障处置速查卡" in html_s


def test_round59_qt_ledgrid_stepper_sheet_budvar_lock_and_doc_wm_spares_e2e():
    """第 59 轮：Qt 状态灯矩阵与流程步骤条 + Excel 预算偏差三联公式与填报保护策略 + Word 原生水印与备件清单表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 设备状态灯矩阵面板 (3x3) + 多阶段流程步骤条 (5 阶段)
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 59,
  config: {
    canvas: { width: 1920, height: 1080 },
    pages: [{ name: "设备集控", widgets: [] }],
  },
};
scr._normalizePagesAndWidgets();
const lm = scr.generateLedStatusMatrix({ prefix: "逆变器", grid: "3x3", theme: "dark" });
assert.equal(lm.ok, true);
assert.equal(lm.ledCount, 9);
assert.equal(lm.widgetIds.length, 10); // 1 容器 + 9 灯
const leds = scr.widgets.filter((w) => w.parentId === lm.groupId && w.type === "ctrl_led");
assert.equal(leds.length, 9);
assert.equal(leds[8].props.pulse, true);
assert.equal(leds[7].props.color, "#F59E0B");

const stp = scr.generateProcessStepperBar({ preset: "delivery", activeStep: 3, theme: "dark" });
assert.equal(stp.ok, true);
assert.equal(stp.stepCount, 5);
assert.equal(stp.widgetIds.length, 15); // 1 容器 + 4 连线 + 5 节点 + 5 标题
const stpKids = scr.widgets.filter((w) => w.parentId === stp.groupId);
assert.equal(stpKids.find((w) => w.title === "阶段节点-1").text, "✓");
assert.equal(stpKids.find((w) => w.title === "阶段节点-3").style.cardBg, "#3B82F6");

// 2. Excel 预算 vs 实际偏差/执行率/超支三联公式列 + 工作表保护策略 (锁公式与表头)
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 59,
  config: {
    sheets: [{
      name: "费用管控",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "科目" }, "0,1": { value: "预算" }, "0,2": { value: "实际" },
        "1,0": { value: "运维" }, "1,1": { value: 100 },    "1,2": { value: 112 },
        "2,0": { value: "备件" }, "2,1": { value: 200 },    "2,2": { value: 180 },
        "3,0": { value: "巡检" }, "3,1": { value: 100 },    "3,2": { value: 102 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const bv = rpt._addBudgetVarianceColumns({ mode: "cost", tolerancePct: 5, appendTotal: true });
assert.equal(bv.ok, true);
assert.equal(bv.formulaCount, 3);
assert.equal(bv.totalRow, 4);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(C2-B2, 2)");
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(IF(B2=0, 0, C2/B2*100), 1)");
assert.equal(rpt.sheet.cells["1,5"].value, '=IF(C2>B2*1.05, "超支", IF(C2<B2*0.95, "节余", "受控"))');
assert.equal(rpt.sheet.cells["1,5"].style.bg, "#FEE2E2");
assert.equal(rpt.sheet.cells["2,5"].style.bg, "#DCFCE7");

const lk = rpt._applySheetLockPolicy({ policy: "lock_formulas_hdr", tintEditable: true });
assert.equal(lk.ok, true);
assert.equal(rpt.sheet.protected, true);
assert.equal(rpt.sheet.cells["0,1"].style.locked, true);
assert.equal(rpt.sheet.cells["1,3"].style.locked, true); // 公式锁定
assert.equal(rpt.sheet.cells["1,2"].style.unlocked, true); // 实际填报格开放
assert.equal(rpt.sheet.cells["1,2"].style.bg, "#EFF6FF");

// 3. Word 原生防泄密水印配置 + 设备备品备件清单表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = { page: { size: "A4", orientation: "portrait" }, blocks: [] };

const wm = doc._applyDocumentWatermark({ text: "内部资料 · 严禁外传" });
assert.equal(wm.ok, true);
assert.equal(doc.config.page.watermarkText, "内部资料 · 严禁外传");

const sp = doc._insertSparePartsTable({ preset: "energy_elec" });
assert.equal(sp.ok, true);
assert.equal(sp.rowCount, 4);
const spTbl = doc.config.blocks.find((b) => b.id === sp.tableId);
assert.equal(spTbl.staticGrid.rows, 5);
assert.equal(spTbl.staticGrid.cols, 7);
assert.equal(Array.isArray(spTbl.staticGrid.colWidths), false);
assert.equal(spTbl.staticGrid.cells["1,5"].display, "关键");
assert.equal(spTbl.staticGrid.cells["1,5"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 59 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_led_matrix") && scrIds.includes("gen_process_stepper"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("budget_variance_cols") && shIds.includes("sheet_lock_policy"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("doc_watermark_cfg") && docIds.includes("insert_spares_tbl"));

console.log("ROUND59_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-59 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND59_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：预算偏差三联公式求值 + 原生工作表保护 ws.protection.sheet 与单元格 locked/unlocked 落盘 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "费用管控",
            "rows": 5, "cols": 6,
            "protected": True,
            "cells": {
                "0,0": {"value": "科目", "style": {"locked": True}}, "0,1": {"value": "预算", "style": {"locked": True}}, "0,2": {"value": "实际", "style": {"locked": True}}, "0,3": {"value": "偏差额", "style": {"locked": True}}, "0,4": {"value": "执行率", "style": {"locked": True}}, "0,5": {"value": "判定", "style": {"locked": True}},
                "1,0": {"value": "运维", "style": {"unlocked": True}}, "1,1": {"value": 100, "style": {"unlocked": True}}, "1,2": {"value": 112, "style": {"unlocked": True}}, "1,3": {"value": "=ROUND(C2-B2, 2)", "style": {"locked": True}}, "1,4": {"value": "=ROUND(IF(B2=0, 0, C2/B2*100), 1)", "style": {"locked": True}}, "1,5": {"value": '=IF(C2>B2*1.05, "超支", IF(C2<B2*0.95, "节余", "受控"))', "style": {"locked": True}},
                "2,0": {"value": "备件", "style": {"unlocked": True}}, "2,1": {"value": 200, "style": {"unlocked": True}}, "2,2": {"value": 180, "style": {"unlocked": True}}, "2,3": {"value": "=ROUND(C3-B3, 2)", "style": {"locked": True}}, "2,4": {"value": "=ROUND(IF(B3=0, 0, C3/B3*100), 1)", "style": {"locked": True}}, "2,5": {"value": '=IF(C3>B3*1.05, "超支", IF(C3<B3*0.95, "节余", "受控"))', "style": {"locked": True}},
                "3,0": {"value": "巡检", "style": {"unlocked": True}}, "3,1": {"value": 100, "style": {"unlocked": True}}, "3,2": {"value": 102, "style": {"unlocked": True}}, "3,3": {"value": "=ROUND(C4-B4, 2)", "style": {"locked": True}}, "3,4": {"value": "=ROUND(IF(B4=0, 0, C4/B4*100), 1)", "style": {"locked": True}}, "3,5": {"value": '=IF(C4>B4*1.05, "超支", IF(C4<B4*0.95, "节余", "受控"))', "style": {"locked": True}},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D2"].value) - 12.0) < 1e-6
    assert abs(float(ws["E2"].value) - 112.0) < 1e-6
    assert ws["F2"].value == "超支"
    assert ws["F3"].value == "节余"
    assert ws["F4"].value == "受控"
    assert ws.protection.sheet is True
    assert ws["D2"].protection.locked is True
    assert ws["C2"].protection.locked is False

    # 6. Word 原生斜向 VML 水印 + 备件清单表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait", "watermarkText": "内部资料 · 严禁外传"},
        "blocks": [{
            "id": "t_spr", "type": "table", "title": "新能源场站电气备品备件清单表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 7, "colWidths": {"0": 58, "1": 124, "2": 134, "3": 46, "4": 68, "5": 62, "6": 106},
                "cells": {
                    "0,0": {"display": "编号"}, "0,1": {"display": "备件名称"}, "0,2": {"display": "规格型号"}, "0,3": {"display": "单位"}, "0,4": {"display": "建议库容"}, "0,5": {"display": "优先级"}, "0,6": {"display": "存放位置"},
                    "1,0": {"display": "SP-01"}, "1,1": {"display": "IGBT 功率模块"}, "1,2": {"display": "1700V / 600A"}, "1,3": {"display": "只"}, "1,4": {"display": "4"}, "1,5": {"display": "关键", "style": {"bg": "#FEE2E2", "bold": True}}, "1,6": {"display": "1# 备件库 A01"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round59_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        names = zf.namelist()
        xml_s = zf.read("word/document.xml").decode("utf-8")
        hdr_xml = "".join(zf.read(n).decode("utf-8") for n in names if n.startswith("word/header"))
    assert "PowerPlusWaterMarkObject" in hdr_xml and "内部资料 · 严禁外传" in hdr_xml
    assert "表 1 · 新能源场站电气备品备件清单表" in xml_s and "IGBT 功率模块" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round59_doc").decode("utf-8")
    assert "内部资料 · 严禁外传" in html_s and "新能源场站电气备品备件清单表" in html_s


def test_round60_qt_fitsafe_actbar_sheet_qtyprice_trim_and_doc_headaudit_sla_e2e():
    """第 60 轮：Qt 安全区等比适配与快捷操作栏 + Excel 数量×单价加权均价与空界紧凑清理 + Word 标题层级断层修复与 SLA 矩阵表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 组件群安全区等比适配居中 (含容器子组件同步缩放) + 快捷操作工具栏
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 60,
  config: {
    canvas: { width: 1000, height: 600 },
    pages: [{
      name: "主页",
      widgets: [
        { id: "box1", type: "ctrl_group_box", title: "左卡", x: 10, y: 10, w: 200, h: 100 },
        { id: "kid1", type: "kpi", title: "子卡", parentId: "box1", x: 10, y: 20, w: 80, h: 40 },
        { id: "ch1", type: "bar", title: "右图", x: 230, y: 10, w: 230, h: 100 }, // 联合包围盒 450 x 100
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
// pad40 安全区: 920 x 520, scale = min(920/450, 520/100) = 2.044444
const ft = scr.fitSelectionToSafeArea({ scope: "all_page", padPreset: "pad40", scaleMode: "fit" });
assert.equal(ft.ok, true);
assert.equal(ft.movedCount, 2);
assert.ok(ft.scale > 2.0);
const box1 = scr.widgets.find((w) => w.id === "box1");
const kid1 = scr.widgets.find((w) => w.id === "kid1");
assert.equal(box1.x, 40);
assert.ok(box1.w > 400);
assert.ok(kid1.w > 160);

const tb = scr.generateActionToolbarStrip({ theme: "dark", dock: "top_right" });
assert.equal(tb.ok, true);
assert.equal(tb.widgetIds.length, 4); // 底条 + 刷新/重置/首页
const tbBtns = scr.widgets.filter((w) => w.groupId === tb.groupId && w.type === "ctrl_button");
assert.deepEqual(tbBtns.map((b) => b.events[0].action), ["refresh_widget", "reset_vars", "switch_page"]);

// 2. Excel 数量×单价金额含税额与加权平均单价 + 纯空白行列与尾部边界紧凑清理
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 60,
  config: {
    sheets: [{
      name: "采购结算",
      rows: 80, cols: 20,
      cells: {
        "0,0": { value: "品名" }, "0,1": { value: "数量" }, "0,2": { value: "单价" },
        "1,0": { value: "组件A" }, "1,1": { value: 10 }, "1,2": { value: 20 },
        "2,0": { value: "组件B" }, "2,1": { value: 30 }, "2,2": { value: 40 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 2 };
const qp = rpt._addQtyPriceAmountColumn({ taxPct: 13, appendTotal: true });
assert.equal(qp.ok, true);
assert.equal(qp.formulaCount, 2);
assert.equal(qp.totalRow, 3);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(B2*C2, 2)");
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(D2*1.13, 2)");
assert.equal(rpt.sheet.cells["3,2"].value, "=ROUND(IF(B4=0, 0, D4/B4), 2)");

// 另测试稀疏表去空行/空列与紧缩画布边界
rpt.report.config.sheets.push({
  name: "稀疏草稿",
  rows: 90, cols: 25,
  cells: {
    "0,0": { value: "甲" }, "0,2": { value: "乙" }, // 第 1 列纯空
    // 第 1 行纯空
    "2,0": { value: "A1" }, "2,2": { value: "B1" },
  },
});
rpt.activeSheetIdx = 1;
const trm = rpt._trimSheetBlanksAndBounds({ removeBlankRows: true, removeBlankCols: true, shrinkBounds: true });
assert.equal(trm.ok, true);
assert.equal(trm.removedRows, 1);
assert.equal(trm.removedCols, 1);
assert.equal(rpt.sheet.cells["0,1"].value, "乙");
assert.equal(rpt.sheet.cells["1,1"].value, "B1");
assert.ok(rpt.sheet.rows <= 20 && rpt.sheet.cols <= 10);

// 3. Word 标题层级断层体检与一键平滑修复 + SLA 服务等级矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h0", type: "heading", level: 2, text: "   " }, // 空白标题
    { id: "h1", type: "heading", level: 2, text: "第一章 总述" }, // 首章非 H1 -> H1
    { id: "h2", type: "heading", level: 4, text: "跳级小节" }, // H1 -> H4 跳级 -> H2
    { id: "h3", type: "heading", level: 5, text: "子项" }, // H2 -> H5 跳级 -> H3
  ],
};
const hd = doc._auditAndFixHeadingHierarchy({ removeEmpty: true });
assert.equal(hd.ok, true);
assert.equal(hd.removedEmpty, 1);
assert.equal(hd.fixedCount, 3);
assert.deepEqual(doc.config.blocks.map((b) => [b.id, b.level]), [["h1", 1], ["h2", 2], ["h3", 3]]);

const sla = doc._insertSlaMatrixTable({ preset: "energy_om" });
assert.equal(sla.ok, true);
assert.equal(sla.rowCount, 4);
const slaTbl = doc.config.blocks.find((b) => b.id === sla.tableId);
assert.equal(slaTbl.staticGrid.rows, 5);
assert.equal(slaTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(slaTbl.staticGrid.colWidths), false);
assert.equal(slaTbl.staticGrid.cells["1,0"].display, "P1");
assert.equal(slaTbl.staticGrid.cells["1,0"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 60 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("fit_canvas_safe_area") && scrIds.includes("gen_action_toolbar"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("qty_price_amount_col") && shIds.includes("trim_sheet_blanks"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("audit_heading_tree") && docIds.includes("insert_sla_table"));

console.log("ROUND60_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-60 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND60_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：数量×单价不含税/含税金额及加权平均单价公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "采购结算",
            "rows": 4, "cols": 5,
            "cells": {
                "0,0": {"value": "品名"}, "0,1": {"value": "数量"}, "0,2": {"value": "单价"}, "0,3": {"value": "不含税金额"}, "0,4": {"value": "含税金额(13%)"},
                "1,0": {"value": "组件A"}, "1,1": {"value": 10}, "1,2": {"value": 20}, "1,3": {"value": "=ROUND(B2*C2, 2)"}, "1,4": {"value": "=ROUND(D2*1.13, 2)"},
                "2,0": {"value": "组件B"}, "2,1": {"value": 30}, "2,2": {"value": 40}, "2,3": {"value": "=ROUND(B3*C3, 2)"}, "2,4": {"value": "=ROUND(D3*1.13, 2)"},
                "3,0": {"value": "合计"}, "3,1": {"value": "=ROUND(SUM(B2:B3), 2)"}, "3,2": {"value": "=ROUND(IF(B4=0, 0, D4/B4), 2)"}, "3,3": {"value": "=ROUND(SUM(D2:D3), 2)"}, "3,4": {"value": "=ROUND(SUM(E2:E3), 2)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D2"].value) - 200.0) < 1e-6
    assert abs(float(ws["E2"].value) - 226.0) < 1e-6
    assert abs(float(ws["D3"].value) - 1200.0) < 1e-6
    assert abs(float(ws["B4"].value) - 40.0) < 1e-6
    assert abs(float(ws["C4"].value) - 35.0) < 1e-6  # 加权平均单价 = 1400 / 40 = 35
    assert abs(float(ws["D4"].value) - 1400.0) < 1e-6
    assert abs(float(ws["E4"].value) - 1582.0) < 1e-6

    # 6. Word SLA 响应承诺表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_sla", "type": "table", "title": "新能源场站托管运维 SLA 响应承诺表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 52, "1": 182, "2": 76, "3": 86, "4": 92, "5": 106},
                "cells": {
                    "0,0": {"display": "级别"}, "0,1": {"display": "场站故障场景"}, "0,2": {"display": "电话响应"}, "0,3": {"display": "现场到场"}, "0,4": {"display": "恢复并网"}, "0,5": {"display": "考核指标"},
                    "1,0": {"display": "P1", "style": {"bg": "#FEE2E2", "bold": True}}, "1,1": {"display": "全站失电或主变跳闸"}, "1,2": {"display": "≤ 5 分钟"}, "1,3": {"display": "≤ 30 分钟"}, "1,4": {"display": "≤ 4 小时"}, "1,5": {"display": "设备可利用率 ≥99.2%"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round60_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站托管运维 SLA 响应承诺表" in xml_s and "≤ 5 分钟" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round60_doc").decode("utf-8")
    assert "新能源场站托管运维 SLA 响应承诺表" in html_s and "设备可利用率 ≥99.2%" in html_s


def test_round61_qt_syncchrome_alarmcnt_sheet_sens_quintile_and_doc_links_archbom_e2e():
    """第 61 轮：Qt 多页公共母版增量同步与四级告警计数条 + Excel 双变量敏感性矩阵与五分位分层公式 + Word 外链清点与软硬件部署表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 多子页公共母版增量同步 (首次新增 + 二次原地更新不重复) + 四级告警计数横条
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.renderPageTabs = () => {};
scr.dashboard = {
  id: 61,
  config: {
    canvas: { width: 1920, height: 1080 },
    vars: [],
    pages: [
      { name: "总览页", widgets: [{ id: "hdr1", type: "text", title: "公共顶栏", x: 0, y: 0, w: 1920, h: 60, text: "能源集控中心 V1" }] },
      { name: "储能页", widgets: [{ id: "ch2", type: "line", title: "SOC曲线", x: 40, y: 100, w: 600, h: 300 }] },
    ],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "hdr1";
const sy1 = scr.syncSelectedChromeToAllPages({ mode: "overwrite" });
assert.equal(sy1.ok, true);
assert.equal(sy1.addedCount, 1);
assert.equal(scr.pages[1].widgets.length, 2);

// 修改主页母版后再次增量同步：应原地更新而非重复新增
scr.pages[0].widgets[0].text = "能源集控中心 V2";
scr.pages[0].widgets[0].h = 68;
const sy2 = scr.syncSelectedChromeToAllPages({ mode: "overwrite" });
assert.equal(sy2.ok, true);
assert.equal(sy2.updatedCount, 1);
assert.equal(sy2.addedCount, 0);
assert.equal(scr.pages[1].widgets.length, 2);
assert.equal(scr.pages[1].widgets[1].text, "能源集控中心 V2");
assert.equal(scr.pages[1].widgets[1].h, 68);

const ac = scr.generateAlarmCounterStrip({ theme: "dark", varName: "alarm_level" });
assert.equal(ac.ok, true);
assert.equal(ac.widgetIds.length, 8); // 4 按钮卡 + 4 指示灯
assert.ok(scr.dashboard.config.vars.some((v) => v.name === "alarm_level" && v.defaultValue === "all"));

// 2. Excel 双变量盈亏敏感性矩阵表 + 五分位分层与中位对标双列公式
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 61,
  config: {
    sheets: [{
      name: "绩效分",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "场站" }, "0,1": { value: "评分" },
        "1,0": { value: "S1" }, "1,1": { value: 10 },
        "2,0": { value: "S2" }, "2,1": { value: 30 },
        "3,0": { value: "S3" }, "3,1": { value: 50 },
        "4,0": { value: "S4" }, "4,1": { value: 70 },
        "5,0": { value: "S5" }, "5,1": { value: 90 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 5, c2: 1 };
const pq = rpt._addPercentileQuintileColumn({ labelStyle: "zh" });
assert.equal(pq.ok, true);
assert.equal(pq.formulaCount, 5);
assert.equal(pq.quantiles.p50, 50);
assert.equal(rpt.sheet.cells["5,2"].value, "=ROUND(B6/50*100, 1)");
assert.ok(String(rpt.sheet.cells["5,3"].value).includes('"Top20%"'));
assert.equal(rpt.sheet.cells["5,3"].style.bg, "#DCFCE7");
assert.equal(rpt.sheet.cells["1,3"].style.bg, "#FEE2E2");

const sm = rpt._buildSensitivityMatrixSheet({ basePrice: 100, unitCost: 60, baseQty: 500, fixedCost: 15000, stepPct: 10, sheetName: "盈亏敏感性" });
assert.equal(sm.ok, true);
assert.equal(sm.baseProfit, 5000);
assert.ok(sm.lossCells > 0 && sm.profitCells > 0);
assert.equal(rpt.sheet.name, "盈亏敏感性");
assert.equal(rpt.sheet.cells["7,3"].value, "=ROUND((A8-D1)*D5-H1, 2)");
assert.equal(rpt.sheet.cells["7,3"].style.bg, "#DBEAFE"); // 基准格高亮

// 3. Word 全文外链/邮箱/电话清点提取表 + 信创软硬件部署架构表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "一、参考与联络" },
    { id: "p1", type: "paragraph", text: "平台地址 https://ems.example.com/v2，技术支持 ops@example.com，值班电话 13800138000。" },
    {
      id: "t1", type: "table", title: "附表",
      staticGrid: {
        rows: 1, cols: 2, colWidths: { "0": 150, "1": 220 },
        cells: { "0,0": { display: "备选电话 010-88886666" }, "0,1": { display: "重复邮箱 ops@example.com" } },
      },
    },
  ],
};
const lc = doc._extractLinksAndContactsTable({ title: "参考链接与联系方式清单表" });
assert.equal(lc.ok, true);
assert.equal(lc.count, 4); // 1 URL + 1 邮箱(计2次) + 2 电话
const emailItem = lc.items.find((x) => x.kind === "邮箱");
assert.equal(emailItem.count, 2);
const lcTbl = doc.config.blocks.find((b) => b.id === lc.tableId);
assert.equal(lcTbl.staticGrid.rows, 5);

const ab = doc._insertArchHardwareBomTable({ preset: "xinchuang" });
assert.equal(ab.ok, true);
assert.equal(ab.rowCount, 3);
const abTbl = doc.config.blocks.find((b) => b.id === ab.tableId);
assert.equal(abTbl.staticGrid.rows, 4);
assert.equal(abTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(abTbl.staticGrid.colWidths), false);
assert.equal(abTbl.staticGrid.cells["1,3"].display, "双活集群");
assert.equal(abTbl.staticGrid.cells["1,3"].style.bg, "#DCFCE7");

// 4. 三端命令面板均收录第 61 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("sync_shared_chrome") && scrIds.includes("gen_alarm_counters"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("build_sensitivity_sheet") && shIds.includes("percentile_quintile_col"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("extract_links_contacts") && docIds.includes("insert_arch_bom_tbl"));

console.log("ROUND61_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-61 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND61_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：双变量敏感性矩阵 + 五分位嵌套 IF 公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "敏感性与分位",
            "rows": 11, "cols": 8,
            "cells": {
                "0,0": {"value": "基准单价"}, "0,1": {"value": 100}, "0,2": {"value": "单位成本"}, "0,3": {"value": 60}, "0,4": {"value": "基准销量"}, "0,5": {"value": 500}, "0,6": {"value": "固定成本"}, "0,7": {"value": 15000},
                "4,1": {"value": "=ROUND(F1*0.8, 2)"}, "4,3": {"value": "=ROUND(F1*1, 2)"}, "4,5": {"value": "=ROUND(F1*1.2, 2)"},
                "5,0": {"value": "=ROUND(B1*0.8, 2)"}, "5,1": {"value": "=ROUND((A6-D1)*B5-H1, 2)"},
                "7,0": {"value": "=ROUND(B1*1, 2)"}, "7,3": {"value": "=ROUND((A8-D1)*D5-H1, 2)"},
                "9,0": {"value": "=ROUND(B1*1.2, 2)"}, "9,5": {"value": "=ROUND((A10-D1)*F5-H1, 2)"},
                "10,0": {"value": 90}, "10,1": {"value": "=ROUND(A11/50*100, 1)"}, "10,2": {"value": '=IF(A11>=74, "Top20%", IF(A11>=58, "次优", IF(A11>=42, "中位", IF(A11>=26, "待提升", "末20%"))))'},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["B6"].value) - (-7000.0)) < 1e-6  # (80-60)*400 - 15000 = -7000
    assert abs(float(ws["D8"].value) - 5000.0) < 1e-6     # (100-60)*500 - 15000 = 5000
    assert abs(float(ws["F10"].value) - 21000.0) < 1e-6   # (120-60)*600 - 15000 = 21000
    assert abs(float(ws["B11"].value) - 180.0) < 1e-6
    assert ws["C11"].value == "Top20%"

    # 6. Word 信创软硬件部署配置表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_abom", "type": "table", "title": "信创国产化软硬件适配资源清单表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 112, "1": 146, "2": 48, "3": 76, "4": 124, "5": 98},
                "cells": {
                    "0,0": {"display": "组件层级"}, "0,1": {"display": "国产化选型规格"}, "0,2": {"display": "数量"}, "0,3": {"display": "架构形态"}, "0,4": {"display": "适配版本 / 生态"}, "0,5": {"display": "验证状态"},
                    "1,0": {"display": "国产服务器整机"}, "1,1": {"display": "鲲鹏 920 / 海光 64C 128G"}, "1,2": {"display": "2"}, "1,3": {"display": "双活集群", "style": {"bg": "#DCFCE7", "bold": True}}, "1,4": {"display": "银河麒麟 V10 SP3"}, "1,5": {"display": "已通过互认证"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round61_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 信创国产化软硬件适配资源清单表" in xml_s and "鲲鹏 920" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round61_doc").decode("utf-8")
    assert "信创国产化软硬件适配资源清单表" in html_s and "银河麒麟 V10 SP3" in html_s


def test_round62_qt_stretch_dualkpi_sheet_npv_grpconcat_and_doc_clearhl_seccomp_e2e():
    """第 62 轮：Qt 单向拉伸齐边与双指标对比卡 + Excel 现金流 NPV 测算与分组文本聚合 + Word 清理临时高亮与安全合规表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 单向拉伸齐平对齐 (固定左沿拉齐右沿) + 主副双指标对比卡片
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 62,
  config: {
    canvas: { width: 1920, height: 1080 },
    pages: [{
      name: "主页",
      widgets: [
        { id: "w1", type: "bar", title: "左图", x: 100, y: 100, w: 220, h: 120 }, // 右沿 320
        { id: "w2", type: "line", title: "下图", x: 140, y: 260, w: 360, h: 120 }, // 右沿 500
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.multiSelected.add("w1");
scr.multiSelected.add("w2");
scr.selectedId = "w1";
const st = scr.stretchSelectionToEdge({ edge: "right", anchor: "extreme" });
assert.equal(st.ok, true);
assert.equal(st.refVal, 500);
assert.equal(scr.widgets[0].x, 100); // 左沿不动
assert.equal(scr.widgets[0].w, 400); // 100 + 400 = 500 齐平右沿

const dk = scr.generateDualMetricCard({ preset: "storage_eff", theme: "dark" });
assert.equal(dk.ok, true);
assert.equal(dk.widgetIds.length, 7); // 1 容器 + 6 子组件
assert.equal(scr.widgets.filter((w) => w.parentId === dk.groupId).length, 6);

// 2. Excel 分组文本聚合拼接 (Group Concat) + 现金流折现 NPV 测算表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.renderSheetTabs = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 62,
  config: {
    sheets: [{
      name: "区域场站",
      rows: 8, cols: 4,
      cells: {
        "0,0": { value: "区域" }, "0,1": { value: "场站" },
        "1,0": { value: "华东" }, "1,1": { value: "S01" },
        "2,0": { value: "华东" }, "2,1": { value: "S02" },
        "3,0": { value: "华东" }, "3,1": { value: "S01" }, // 重复应去重
        "4,0": { value: "华北" }, "4,1": { value: "N01" },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 1 };
const gc = rpt._buildGroupConcatSheet({ sep: "、", dedup: true, withCount: true, sheetName: "区域站清单" });
assert.equal(gc.ok, true);
assert.equal(gc.groupCount, 2);
assert.equal(gc.totalItems, 3);
assert.equal(rpt.sheet.cells["1,1"].value, "S01、S02");
assert.equal(rpt.sheet.cells["1,2"].value, 2);

const npv = rpt._buildCashflowNpvSheet({ initInvest: 1000, annualCf: 600, growthPct: 0, discountPct: 10, years: 2, sheetName: "NPV测算" });
assert.equal(npv.ok, true);
assert.equal(npv.years, 2);
assert.equal(rpt.sheet.name, "NPV测算");
assert.equal(rpt.sheet.cells["4,3"].value, "=ROUND(1/POWER(1+D1, B5), 4)");
assert.equal(rpt.sheet.cells["6,4"].value, "=ROUND(SUM(E4:E6), 2)");

// 3. Word 终稿清理临时荧光高亮与底纹 (保护 callout 与表格表头) + 电力监控安全合规表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p1", type: "paragraph", text: "核心结论待复核", html: '<mark style="background:#fef08a">核心结论</mark>待复核', style: { bg: "#FEF3C7" } },
    { id: "c1", type: "callout", text: "重要提示框", style: { bg: "#EFF6FF" } },
    {
      id: "t1", type: "table", title: "测试表",
      staticGrid: {
        rows: 2, cols: 2, colWidths: { "0": 120, "1": 120 },
        cells: {
          "0,0": { display: "表头", style: { bg: "#1E3A5F" } }, "0,1": { display: "值", style: { bg: "#FEF3C7" } }, // 表头行应受保护
          "1,0": { display: "行1", style: { bg: "#FEF3C7" } }, "1,1": { display: "100", style: { bg: "#FFFFFF" } },
        },
      },
    },
  ],
};
const ch = doc._clearAllDocumentHighlights({ includeTables: true });
assert.equal(ch.ok, true);
assert.equal(ch.clearedBlocks, 1);
assert.equal(ch.clearedCells, 1);
assert.equal(doc.config.blocks[0].style.bg, undefined);
assert.equal(doc.config.blocks[0].html, "核心结论待复核");
assert.equal(doc.config.blocks[1].style.bg, "#EFF6FF"); // callout 未被误清
assert.equal(doc.config.blocks[2].staticGrid.cells["0,1"].style.bg, "#FEF3C7"); // 表头受保护
assert.equal(doc.config.blocks[2].staticGrid.cells["1,0"].style.bg, "#FFFFFF");

const sc = doc._insertSecurityComplianceTable({ preset: "power_sec" });
assert.equal(sc.ok, true);
assert.equal(sc.rowCount, 4);
const scTbl = doc.config.blocks.find((b) => b.id === sc.tableId);
assert.equal(scTbl.staticGrid.rows, 5);
assert.equal(scTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(scTbl.staticGrid.colWidths), false);
assert.equal(scTbl.staticGrid.cells["1,3"].display, "符合");
assert.equal(scTbl.staticGrid.cells["1,3"].style.bg, "#DCFCE7");

// 4. 三端命令面板均收录第 62 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("stretch_match_edge") && scrIds.includes("gen_dual_kpi_card"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("build_cashflow_npv_sheet") && shIds.includes("group_concat_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("clear_doc_highlights") && docIds.includes("insert_sec_comp_tbl"));

console.log("ROUND62_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-62 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND62_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：现金流折现因子 1/POWER(1+r,t) + PV + NPV + ROI 精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "NPV测算",
            "rows": 7, "cols": 7,
            "cells": {
                "0,0": {"value": "初期投资"}, "0,1": {"value": 1000}, "0,2": {"value": "折现率"}, "0,3": {"value": 0.1},
                "3,1": {"value": 0}, "3,2": {"value": "=-B1"}, "3,3": {"value": 1}, "3,4": {"value": "=ROUND(C4*D4, 2)"}, "3,5": {"value": "=C4"}, "3,6": {"value": "=E4"},
                "4,1": {"value": 1}, "4,2": {"value": 660}, "4,3": {"value": "=ROUND(1/POWER(1+D1, B5), 4)"}, "4,4": {"value": "=ROUND(C5*D5, 2)"}, "4,5": {"value": "=ROUND(F4+C5, 2)"}, "4,6": {"value": "=ROUND(G4+E5, 2)"},
                "5,1": {"value": 2}, "5,2": {"value": 605}, "5,3": {"value": "=ROUND(1/POWER(1+D1, B6), 4)"}, "5,4": {"value": "=ROUND(C6*D6, 2)"}, "5,5": {"value": "=ROUND(F5+C6, 2)"}, "5,6": {"value": "=ROUND(G5+E6, 2)"},
                "6,2": {"value": "=ROUND(SUM(C4:C6), 2)"}, "6,3": {"value": "=ROUND(IF(B1=0, 0, SUM(C4:C6)/B1*100), 1)"}, "6,4": {"value": "=ROUND(SUM(E4:E6), 2)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["D5"].value) - 0.9091) < 1e-4
    assert abs(float(ws["D6"].value) - 0.8264) < 1e-4
    assert abs(float(ws["C7"].value) - 265.0) < 1e-6
    assert abs(float(ws["D7"].value) - 26.5) < 1e-6
    assert abs(float(ws["E7"].value) - 99.98) < 0.05

    # 6. Word 电力监控安全防护合规评估表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_sec", "type": "table", "title": "电力监控系统安全防护合规评估表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 102, "1": 164, "2": 164, "3": 68, "4": 106},
                "cells": {
                    "0,0": {"display": "防护原则"}, "0,1": {"display": "十六字方针要求"}, "0,2": {"display": "场站实施情况"}, "0,3": {"display": "判定"}, "0,4": {"display": "整改节点"},
                    "1,0": {"display": "安全分区"}, "1,1": {"display": "生产控制大区与管理信息大区隔离"}, "1,2": {"display": "I/II 区与 III/IV 区边界清晰"}, "1,3": {"display": "符合", "style": {"bg": "#DCFCE7", "bold": True}}, "1,4": {"display": "—"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round62_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 电力监控系统安全防护合规评估表" in xml_s and "安全分区" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round62_doc").decode("utf-8")
    assert "电力监控系统安全防护合规评估表" in html_s and "边界清晰" in html_s


def test_round63_qt_batchpages_tabpanel_sheet_datespan_rowwin_and_doc_tbltot_comm_e2e():
    """第 63 轮：Qt 多子页批量建页与三页签看板容器 + Excel 双日期逾期与行极值归属列 + Word 静态表自动汇总行与沟通计划表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 批量创建多子页 (自动继承顶栏母版) + 原生 QTabWidget 三页签多维看板容器
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.renderPageTabs = () => {};
scr.dashboard = {
  id: 63,
  config: {
    canvas: { width: 1920, height: 1080 },
    pages: [{
      name: "总览页",
      widgets: [
        { id: "top_hdr", type: "text", title: "指挥标题栏", x: 0, y: 10, w: 1920, h: 52, text: "能源集控中心" },
        { id: "mid_ch", type: "line", title: "中部曲线", x: 40, y: 200, w: 600, h: 300 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();
const bp = scr.batchCreateSubPages({ names: "光伏监测, 风电监测, 储能调度", inheritMode: "shared_chrome" });
assert.equal(bp.ok, true);
assert.equal(bp.createdCount, 3);
assert.equal(bp.totalPages, 4);
assert.equal(scr.pages[1].name, "光伏监测");
assert.equal(scr.pages[1].widgets.length, 1); // 仅继承顶栏母版，未拷贝中部曲线
assert.notEqual(scr.pages[1].widgets[0].id, "top_hdr");

const tp = scr.generateTabbedDashboardPanel({ preset: "energy_ops", theme: "dark" });
assert.equal(tp.ok, true);
assert.equal(tp.tabCount, 3);
assert.equal(tp.widgetIds.length, 4); // 1 ctrl_tab_container + 3 页签子组件
const tabBox = scr.widgets.find((w) => w.id === tp.tabContainerId);
assert.equal(tabBox.type, "ctrl_tab_container");
assert.equal(tabBox.style.tabs.length, 3);
assert.equal(tabBox.style.activeTab, "tab_1");
const tabKids = scr.widgets.filter((w) => w.parentId === tp.tabContainerId);
assert.deepEqual(tabKids.map((k) => k.parentTab), ["tab_1", "tab_2", "tab_3"]);

// 2. Excel 双日期履约逾期与准时率分析列 + 多列矩阵行极值 (MAX/MIN) 与冠军列名归属
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 63,
  config: {
    sheets: [{
      name: "工单履约",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "工单" }, "0,1": { value: "计划日" }, "0,2": { value: "实际日" },
        "1,0": { value: "W1" }, "1,1": { value: "2026-07-10" }, "1,2": { value: "2026-07-08" }, // 提前 2
        "2,0": { value: "W2" }, "2,1": { value: "2026-07-10" }, "2,2": { value: "2026-07-10" }, // 准时 0
        "3,0": { value: "W3" }, "3,1": { value: "2026-07-10" }, "3,2": { value: "2026-07-13" }, // 逾期 3
      },
    }, {
      name: "方案打分",
      rows: 6, cols: 8,
      cells: {
        "0,0": { value: "指标" }, "0,1": { value: "方案A" }, "0,2": { value: "方案B" }, "0,3": { value: "方案C" },
        "1,0": { value: "性能" }, "1,1": { value: 78 }, "1,2": { value: 94 }, "1,3": { value: 85 },
        "2,0": { value: "成本" }, "2,1": { value: 82 }, "2,2": { value: 75 }, "2,3": { value: 91 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 3, c2: 2 };
const ds = rpt._addDateSpanOverdueColumns({ mode: "overdue", appendSummary: true });
assert.equal(ds.ok, true);
assert.equal(ds.onTimeCount, 2);
assert.equal(ds.overdueCount, 1);
assert.equal(rpt.sheet.cells["1,3"].value, -2);
assert.equal(rpt.sheet.cells["3,4"].value, "逾期 3 天");
assert.equal(rpt.sheet.cells["3,4"].style.bg, "#FEE2E2");
assert.ok(String(rpt.sheet.cells["4,4"].value).includes("66.7%"));

rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 3 };
const rw = rpt._addRowMinMaxWinnerColumns({ decimals: 2, highlightMaxCell: true });
assert.equal(rw.ok, true);
assert.equal(rw.formulaCount, 2);
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(MAX(B2:D2), 2)");
assert.equal(rpt.sheet.cells["1,5"].value, "=ROUND(MIN(B2:D2), 2)");
assert.equal(rpt.sheet.cells["1,6"].value, "方案B");
assert.equal(rpt.sheet.cells["2,6"].value, "方案C");
assert.equal(rpt.sheet.cells["1,2"].style.bg, "#DCFCE7");

// 3. Word 静态表格表尾自动汇总行 (追加 + 原地刷新) + 干系人沟通计划表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [{
    id: "t_stat", type: "table", title: "季度发电汇总",
    staticGrid: {
      rows: 3, cols: 3, colWidths: { "0": 120, "1": 120, "2": 120 },
      cells: {
        "0,0": { display: "场站" }, "0,1": { display: "发电量" }, "0,2": { display: "占比" },
        "1,0": { display: "A站" },  "1,1": { display: "1,200.5" }, "1,2": { display: "40.0%" },
        "2,0": { display: "B站" },  "2,1": { display: "1,800.5" }, "2,2": { display: "60.0%" },
      },
    },
  }],
};
doc.selectedId = "t_stat";
const tt1 = doc._appendStaticTableTotalRow({ mode: "sum", label: "合计" });
assert.equal(tt1.ok, true);
assert.equal(tt1.replaced, false);
assert.equal(doc.config.blocks[0].staticGrid.rows, 4);
assert.equal(doc.config.blocks[0].staticGrid.cells["3,1"].display, "3,001.0");
assert.equal(doc.config.blocks[0].staticGrid.cells["3,2"].display, "100.0%");

// 改动数据后再次刷新：应原地更新第 3 行而非新增第 4 行
doc.config.blocks[0].staticGrid.cells["1,1"].display = "2,200.5";
const tt2 = doc._appendStaticTableTotalRow({ mode: "sum", label: "合计" });
assert.equal(tt2.ok, true);
assert.equal(tt2.replaced, true);
assert.equal(doc.config.blocks[0].staticGrid.rows, 4);
assert.equal(doc.config.blocks[0].staticGrid.cells["3,1"].display, "4,001.0");

const cm = doc._insertCommPlanTable({ preset: "epc_coord" });
assert.equal(cm.ok, true);
assert.equal(cm.rowCount, 3);
const cmTbl = doc.config.blocks.find((b) => b.id === cm.tableId);
assert.equal(cmTbl.staticGrid.rows, 4);
assert.equal(cmTbl.staticGrid.cols, 6);
assert.equal(Array.isArray(cmTbl.staticGrid.colWidths), false);
assert.equal(cmTbl.staticGrid.cells["1,3"].display, "每日");
assert.equal(cmTbl.staticGrid.cells["1,3"].style.bg, "#DCFCE7");

// 4. 三端命令面板均收录第 63 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("batch_create_pages") && scrIds.includes("gen_tabbed_panel"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("date_span_overdue_col") && shIds.includes("row_minmax_winner_cols"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_append_total_row") && docIds.includes("insert_comm_plan_tbl"));

console.log("ROUND63_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-63 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND63_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：横向行极值 MAX / MIN 公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [{
            "name": "方案对比",
            "rows": 3, "cols": 6,
            "cells": {
                "0,0": {"value": "指标"}, "0,1": {"value": "方案A"}, "0,2": {"value": "方案B"}, "0,3": {"value": "方案C"}, "0,4": {"value": "行最高"}, "0,5": {"value": "行最低"},
                "1,0": {"value": "性能"}, "1,1": {"value": 78}, "1,2": {"value": 94}, "1,3": {"value": 85}, "1,4": {"value": "=ROUND(MAX(B2:D2), 2)"}, "1,5": {"value": "=ROUND(MIN(B2:D2), 2)"},
                "2,0": {"value": "成本"}, "2,1": {"value": 82}, "2,2": {"value": 75}, "2,3": {"value": 91}, "2,4": {"value": "=ROUND(MAX(B3:D3), 2)"}, "2,5": {"value": "=ROUND(MIN(B3:D3), 2)"},
            },
        }],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert abs(float(ws["E2"].value) - 94.0) < 1e-6
    assert abs(float(ws["F2"].value) - 78.0) < 1e-6
    assert abs(float(ws["E3"].value) - 91.0) < 1e-6
    assert abs(float(ws["F3"].value) - 75.0) < 1e-6

    # 6. Word 静态表表尾汇总行 + 沟通计划表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_comm", "type": "table", "title": "新能源 EPC 工程协同沟通与例会机制表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 124, "1": 112, "2": 72, "3": 68, "4": 74, "5": 146},
                "cells": {
                    "0,0": {"display": "例会 / 沟通项"}, "0,1": {"display": "参会单位"}, "0,2": {"display": "形式"}, "0,3": {"display": "频次"}, "0,4": {"display": "主持人"}, "0,5": {"display": "归档记录"},
                    "1,0": {"display": "现场安全早班会"}, "1,1": {"display": "施工班组 / 安全员"}, "1,2": {"display": "现场交底"}, "1,3": {"display": "每日", "style": {"bg": "#DCFCE7", "bold": True}}, "1,4": {"display": "安全主管"}, "1,5": {"display": "班前会签到与隐患排查记录"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round63_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源 EPC 工程协同沟通与例会机制表" in xml_s and "现场安全早班会" in xml_s and "DCFCE7" in xml_s
    html_s = export_document_to_html(d_out, title="round63_doc").decode("utf-8")
    assert "新能源 EPC 工程协同沟通与例会机制表" in html_s and "班前会签到与隐患排查记录" in html_s


def test_round64_qt_drilldlg_weather_sheet_wavg_drawdown_and_doc_sorttbl_assump_e2e():
    """第 64 轮：Qt 下钻弹窗信号-槽链路与气象动环卡 + Excel 组合加权均值与最大回撤公式 + Word 静态表按列排序与假设约束表端到端及导出验证"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 下钻详情弹窗 + onClick -> open_dialog 信号-槽链路 + 气象动环四格卡
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 64,
  config: {
    canvas: { width: 1920, height: 1080 },
    interactions: [],
    pages: [{
      name: "光伏集控",
      widgets: [{ id: "kpi_gen", type: "kpi", title: "日发电量", x: 40, y: 80, w: 220, h: 100 }],
    }],
  },
};
scr._normalizePagesAndWidgets();
scr.selectedId = "kpi_gen";
const dd = scr.generateDrilldownDialogForSelection({ title: "日发电量下钻", contentPreset: "chart_table" });
assert.equal(dd.ok, true);
assert.equal(dd.sourceId, "kpi_gen");
assert.equal(dd.widgetIds.length, 3); // 1 ctrl_dialog + 1 line + 1 table
const ix = scr.dashboard.config.interactions.find((x) => x.id === dd.interactionId);
assert.ok(ix && ix.sourceId === "kpi_gen" && ix.signal === "onClick" && ix.slot === "open_dialog" && ix.targetId === dd.dialogId);
assert.equal(scr.widgets.filter((w) => w.parentId === dd.dialogId).length, 2);

const ew = scr.generateEnvWeatherCard({ preset: "pv_weather", theme: "dark" });
assert.equal(ew.ok, true);
assert.equal(ew.metricCount, 4);
assert.equal(ew.widgetIds.length, 13); // 1 容器 + 4*3 卡片子组件

// 2. Excel 指标值×权重组合加权均值 + 历史最高峰值与最大回撤风险列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 64,
  config: {
    sheets: [{
      name: "组合加权",
      rows: 8, cols: 8,
      cells: {
        "0,0": { value: "场站" }, "0,1": { value: "利用小时" }, "0,2": { value: "装机MW" },
        "1,0": { value: "A站" },  "1,1": { value: 80 }, "1,2": { value: 100 },
        "2,0": { value: "B站" },  "2,1": { value: 100 }, "2,2": { value: 300 },
      },
    }, {
      name: "净值回撤",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "期次" }, "0,1": { value: "净值" },
        "1,0": { value: "T1" }, "1,1": { value: 100 },
        "2,0": { value: "T2" }, "2,1": { value: 120 },
        "3,0": { value: "T3" }, "3,1": { value: 96 },  // 回撤 -20% 触发预警
        "4,0": { value: "T4" }, "4,1": { value: 108 }, // 回撤 -10% 触发预警
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 1, r2: 2, c2: 2 };
const wa = rpt._addWeightedAverageBlock({ decimals: 2, appendTotal: true });
assert.equal(wa.ok, true);
assert.equal(wa.totalRow, 3);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(IF(SUM(C2:C3)=0, 0, C2/SUM(C2:C3)*100), 1)");
assert.equal(rpt.sheet.cells["1,4"].value, "=ROUND(B2*D2/100, 2)");
assert.equal(rpt.sheet.cells["3,4"].value, "=ROUND(SUM(E2:E3), 2)");

rpt.activeSheetIdx = 1;
rpt.sel = { r1: 0, c1: 1, r2: 4, c2: 1 };
const pk = rpt._addPeakDrawdownColumns({ warnPct: 10, decimals: 2, appendMaxDd: true });
assert.equal(pk.ok, true);
assert.equal(pk.warnHits, 2);
assert.equal(pk.maxDdRow, 5);
assert.equal(rpt.sheet.cells["1,2"].value, "=B2");
assert.equal(rpt.sheet.cells["2,2"].value, "=MAX(C2, B3)");
assert.equal(rpt.sheet.cells["3,3"].style.bg, "#FEE2E2");
assert.equal(rpt.sheet.cells["5,3"].value, "=ROUND(MIN(D2:D5), 2)");

// 3. Word 静态表格按指定列数值降序排序 (保护首行表头与末行合计) + 假设约束依赖表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc._renderOutline = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [{
    id: "t_rank", type: "table", title: "场站评分",
    staticGrid: {
      rows: 5, cols: 2, colWidths: { "0": 120, "1": 120 },
      cells: {
        "0,0": { display: "场站" }, "0,1": { display: "得分" },
        "1,0": { display: "甲站" }, "1,1": { display: "75" },
        "2,0": { display: "乙站", style: { bg: "#DCFCE7" } }, "2,1": { display: "96" },
        "3,0": { display: "丙站" }, "3,1": { display: "84" },
        "4,0": { display: "合计" }, "4,1": { display: "255" },
      },
    },
  }],
};
doc.selectedId = "t_rank";
const st = doc._sortStaticTableByColumn({ colIdx: 1, mode: "num_desc" });
assert.equal(st.ok, true);
assert.equal(st.preservedTotal, true);
assert.equal(st.sortedRows, 3);
const cMap = doc.config.blocks[0].staticGrid.cells;
assert.equal(cMap["1,0"].display, "乙站");
assert.equal(cMap["1,0"].style.bg, "#DCFCE7"); // 样式随行迁移
assert.equal(cMap["2,0"].display, "丙站");
assert.equal(cMap["3,0"].display, "甲站");
assert.equal(cMap["4,0"].display, "合计"); // 末行合计锁定不动

const asm = doc._insertAssumptionsConstraintsTable({ preset: "energy_grid" });
assert.equal(asm.ok, true);
assert.equal(asm.rowCount, 3);
const asmTbl = doc.config.blocks.find((b) => b.id === asm.tableId);
assert.equal(asmTbl.staticGrid.rows, 4);
assert.equal(asmTbl.staticGrid.cols, 5);
assert.equal(Array.isArray(asmTbl.staticGrid.colWidths), false);
assert.equal(asmTbl.staticGrid.cells["1,1"].display, "外部依赖");
assert.equal(asmTbl.staticGrid.cells["1,1"].style.bg, "#FEE2E2");

// 4. 三端命令面板均收录第 64 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_drilldown_dialog") && scrIds.includes("gen_env_weather_card"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("weighted_avg_col") && shIds.includes("drawdown_peak_cols"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_sort_by_col") && docIds.includes("insert_assumptions_tbl"));

console.log("ROUND64_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-64 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND64_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：组合加权均值 + 历史峰值/最大回撤递推公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "组合加权",
                "rows": 4, "cols": 5,
                "cells": {
                    "0,0": {"value": "站"}, "0,1": {"value": "值"}, "0,2": {"value": "权重"}, "0,3": {"value": "占比"}, "0,4": {"value": "贡献"},
                    "1,0": {"value": "A"}, "1,1": {"value": 80}, "1,2": {"value": 100}, "1,3": {"value": "=ROUND(IF(SUM(C2:C3)=0, 0, C2/SUM(C2:C3)*100), 1)"}, "1,4": {"value": "=ROUND(B2*D2/100, 2)"},
                    "2,0": {"value": "B"}, "2,1": {"value": 100}, "2,2": {"value": 300}, "2,3": {"value": "=ROUND(IF(SUM(C2:C3)=0, 0, C3/SUM(C2:C3)*100), 1)"}, "2,4": {"value": "=ROUND(B3*D3/100, 2)"},
                    "3,2": {"value": "=ROUND(SUM(C2:C3), 2)"}, "3,3": {"value": "=ROUND(SUM(D2:D3), 1)"}, "3,4": {"value": "=ROUND(SUM(E2:E3), 2)"},
                },
            },
            {
                "name": "最大回撤",
                "rows": 6, "cols": 4,
                "cells": {
                    "1,1": {"value": 100}, "1,2": {"value": "=B2"}, "1,3": {"value": "=ROUND(IF(C2=0, 0, (B2-C2)/C2*100), 2)"},
                    "2,1": {"value": 120}, "2,2": {"value": "=MAX(C2, B3)"}, "2,3": {"value": "=ROUND(IF(C3=0, 0, (B3-C3)/C3*100), 2)"},
                    "3,1": {"value": 96},  "3,2": {"value": "=MAX(C3, B4)"}, "3,3": {"value": "=ROUND(IF(C4=0, 0, (B4-C4)/C4*100), 2)"},
                    "4,1": {"value": 108}, "4,2": {"value": "=MAX(C4, B5)"}, "4,3": {"value": "=ROUND(IF(C5=0, 0, (B5-C5)/C5*100), 2)"},
                    "5,3": {"value": "=ROUND(MIN(D2:D5), 2)"},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws1 = wb["组合加权"]
    assert abs(float(ws1["D2"].value) - 25.0) < 1e-6
    assert abs(float(ws1["E4"].value) - 95.0) < 1e-6  # (80*100 + 100*300)/400 = 95
    ws2 = wb["最大回撤"]
    assert abs(float(ws2["C4"].value) - 120.0) < 1e-6
    assert abs(float(ws2["D4"].value) - (-20.0)) < 1e-6
    assert abs(float(ws2["D6"].value) - (-20.0)) < 1e-6

    # 6. Word 并网前置依赖与边界约束表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_asm", "type": "table", "title": "新能源场站并网前置依赖与边界约束清单表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 56, "1": 74, "2": 210, "3": 92, "4": 168},
                "cells": {
                    "0,0": {"display": "编号"}, "0,1": {"display": "类别"}, "0,2": {"display": "条件与约束描述"}, "0,3": {"display": "影响环节"}, "0,4": {"display": "风险缓释方案"},
                    "1,0": {"display": "EG-01"}, "1,1": {"display": "外部依赖", "style": {"bg": "#FEE2E2", "bold": True}}, "1,2": {"display": "调度光缆与纵向加密证书按期批复"}, "1,3": {"display": "涉网调试"}, "1,4": {"display": "提前 45 天提交并网资料"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round64_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站并网前置依赖与边界约束清单表" in xml_s and "EG-01" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round64_doc").decode("utf-8")
    assert "新能源场站并网前置依赖与边界约束清单表" in html_s and "提前 45 天提交并网资料" in html_s


def test_round65_qt_timer_proptbl_sheet_condsum_bollinger_and_doc_filtertbl_deliv_e2e():
    """第 65 轮：Qt QTimer调度/PropertyBrowser属性面板、Excel SUMIF条件汇总/布林带SPC、Word表行筛选/交付物移交清单 E2E + 真导出校验"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt QTimer 定时轮询 / 自动轮播控制器 + Qt PropertyBrowser 设备参数键值属性面板
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 65,
  config: {
    canvas: { width: 1920, height: 1080 },
    interactions: [],
    pages: [{
      name: "运行总览",
      widgets: [
        { id: "kpi_p", type: "kpi", title: "总有功", x: 40, y: 80, w: 220, h: 100 },
        { id: "line_p", type: "line", title: "功率趋势", x: 280, y: 80, w: 480, h: 240 },
      ],
    }, {
      name: "告警监控",
      widgets: [],
    }],
  },
};
scr._normalizePagesAndWidgets();
const t1 = scr.generateTimerScheduler({ mode: "refresh_all", intervalSec: 10, autoStart: true });
assert.equal(t1.ok, true);
assert.equal(t1.targetCount, 2);
assert.equal(t1.slot, "refresh_widget");
const ix1 = scr.dashboard.config.interactions.find((x) => x.id === t1.interactionId);
assert.ok(ix1 && ix1.signal === "onTick" && ix1.slot === "refresh_widget" && ix1.params.targets.length === 2);

const t2 = scr.generateTimerScheduler({ mode: "cycle_pages", intervalSec: 30, autoStart: false });
assert.equal(t2.ok, true);
assert.equal(t2.slot, "switch_screen_page");
const ix2 = scr.dashboard.config.interactions.find((x) => x.id === t2.interactionId);
assert.ok(ix2 && ix2.signal === "onTick" && ix2.slot === "switch_screen_page" && ix2.params.mode === "next");

const pi = scr.generatePropInspectorCard({ preset: "inverter_setpoints", theme: "dark" });
assert.equal(pi.ok, true);
assert.equal(pi.fieldCount, 6);
const propW = scr.widgets.find((w) => w.id === pi.widgetId);
assert.equal(propW.type, "ctrl_prop_table");
assert.equal(propW.style.fields.length, 6);
assert.ok(propW.style.fields.some((f) => f.type === "select") && propW.style.fields.some((f) => f.type === "switch"));

// 2. Excel SUMIF/COUNTIF 活公式条件汇总新表 + 移动均值与布林带 SPC 越界检测列
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 65,
  config: {
    sheets: [{
      name: "销售明细",
      rows: 8, cols: 6,
      cells: {
        "0,0": { value: "大区" }, "0,1": { value: "金额" },
        "1,0": { value: "华北" }, "1,1": { value: 120 },
        "2,0": { value: "华东" }, "2,1": { value: 200 },
        "3,0": { value: "华北" }, "3,1": { value: 180 },
        "4,0": { value: "华东" }, "4,1": { value: 100 },
      },
    }, {
      name: "负荷监控",
      rows: 10, cols: 8,
      cells: {
        "0,0": { value: "时段" }, "0,1": { value: "负荷MW" },
        "1,0": { value: "T1" }, "1,1": { value: 100 },
        "2,0": { value: "T2" }, "2,1": { value: 102 },
        "3,0": { value: "T3" }, "3,1": { value: 99 },
        "4,0": { value: "T4" }, "4,1": { value: 101 },
        "5,0": { value: "T5" }, "5,1": { value: 165 }, // 冲高越界
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 1 };
const cs = rpt._buildCondSummarySheet({ keyCol: 0, valCol: 1, decimals: 2 });
assert.equal(cs.ok, true);
assert.equal(cs.groupCount, 2);
assert.equal(rpt.sheet.name, "条件汇总_销售明细");
assert.ok(rpt.sheet.cells["1,1"].value.startsWith("=COUNTIF(销售明细!$A$2:$A$5,A2)"));
assert.ok(rpt.sheet.cells["1,2"].value.startsWith("=SUMIF(销售明细!$A$2:$A$5,A2,销售明细!$B$2:$B$5)"));

rpt.activeSheetIdx = 1;
rpt.sel = { r1: 1, c1: 1, r2: 5, c2: 1 };
const bb = rpt._addBollingerBandColumns({ windowSize: 5, kSigma: 1.5, decimals: 2 });
assert.equal(bb.ok, true);
assert.equal(bb.alertCount, 1);
assert.ok(rpt.sheet.cells["5,3"].value.includes("STDEV("));
assert.ok(rpt.sheet.cells["5,5"].value.includes("超上轨"));

// 3. Word 静态表格按条件快捷筛选精简行 + 交付物移交清单表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [{
    id: "tbl_f1",
    type: "table",
    staticGrid: {
      rows: 5, cols: 3, colWidths: { "0": 120, "1": 100, "2": 100 },
      cells: {
        "0,0": { display: "场站" }, "0,1": { display: "状态" }, "0,2": { display: "发电量" },
        "1,0": { display: "一号站" }, "1,1": { display: "并网运行" }, "1,2": { display: "520" },
        "2,0": { display: "二号站" }, "2,1": { display: "停机检修" }, "2,2": { display: "110" },
        "3,0": { display: "三号站" }, "3,1": { display: "并网运行" }, "3,2": { display: "640" },
        "4,0": { display: "合计" },   "4,1": { display: "—" },        "4,2": { display: "1270" },
      },
    },
  }],
};
doc.selectedId = "tbl_f1";
const dry = doc._filterStaticTableRows({ colIdx: 1, op: "contains", query: "并网", dryRun: true });
assert.equal(dry.ok, true);
assert.equal(dry.keptCount, 2);
assert.equal(dry.removedCount, 1);
assert.equal(dry.hasTotalRow, true);
assert.equal(doc.config.blocks[0].staticGrid.rows, 5); // dryRun 不改动原表

const flt = doc._filterStaticTableRows({ colIdx: 1, op: "contains", query: "并网", preserveTotal: true });
assert.equal(flt.ok, true);
assert.equal(flt.totalRowsAfter, 4); // 表头 + 2并网行 + 末行合计
assert.equal(doc.config.blocks[0].staticGrid.cells["3,0"].display, "合计");

const dh = doc._insertDeliverableHandoverTable({ preset: "grid_commissioning" });
assert.equal(dh.ok, true);
assert.equal(dh.rowCount, 5);
const dTbl = doc.config.blocks.find((b) => b.id === dh.tableId);
assert.ok(dTbl && dTbl.staticGrid && !Array.isArray(dTbl.staticGrid.colWidths));

// 4. 三端命令面板均收录第 65 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_timer_scheduler") && scrIds.includes("gen_prop_inspector_card"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("cond_summary_sheet") && shIds.includes("bollinger_band_cols"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_filter_rows") && docIds.includes("insert_deliverable_tbl"));

console.log("ROUND65_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-65 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND65_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：跨工作表 SUMIF/COUNTIF 活公式汇总表 + STDEV 布林带控轨精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "销售明细",
                "rows": 5, "cols": 2,
                "cells": {
                    "0,0": {"value": "大区"}, "0,1": {"value": "金额"},
                    "1,0": {"value": "华北"}, "1,1": {"value": 120},
                    "2,0": {"value": "华东"}, "2,1": {"value": 200},
                    "3,0": {"value": "华北"}, "3,1": {"value": 180},
                    "4,0": {"value": "华东"}, "4,1": {"value": 100},
                },
            },
            {
                "name": "条件汇总_销售明细",
                "rows": 4, "cols": 5,
                "cells": {
                    "0,0": {"value": "大区"}, "0,1": {"value": "记录条数"}, "0,2": {"value": "金额合计"}, "0,3": {"value": "组内均值"}, "0,4": {"value": "金额占比"},
                    "1,0": {"value": "华北"},
                    "1,1": {"value": "=COUNTIF(销售明细!$A$2:$A$5,A2)"},
                    "1,2": {"value": "=SUMIF(销售明细!$A$2:$A$5,A2,销售明细!$B$2:$B$5)"},
                    "1,3": {"value": "=IF(B2=0,0,ROUND(C2/B2,2))"},
                    "1,4": {"value": "=IF($C$4=0,0,ROUND(C2/$C$4,4))"},
                    "2,0": {"value": "华东"},
                    "2,1": {"value": "=COUNTIF(销售明细!$A$2:$A$5,A3)"},
                    "2,2": {"value": "=SUMIF(销售明细!$A$2:$A$5,A3,销售明细!$B$2:$B$5)"},
                    "2,3": {"value": "=IF(B3=0,0,ROUND(C3/B3,2))"},
                    "2,4": {"value": "=IF($C$4=0,0,ROUND(C3/$C$4,4))"},
                    "3,0": {"value": "合计"},
                    "3,1": {"value": "=SUM(B2:B3)"},
                    "3,2": {"value": "=SUM(C2:C3)"},
                    "3,3": {"value": "=IF(B4=0,0,ROUND(C4/B4,2))"},
                    "3,4": {"value": "=SUM(E2:E3)"},
                },
            },
            {
                "name": "布林带SPC",
                "rows": 6, "cols": 6,
                "cells": {
                    "0,1": {"value": "负荷"}, "0,2": {"value": "均值"}, "0,3": {"value": "上轨"}, "0,4": {"value": "下轨"}, "0,5": {"value": "判定"},
                    "1,1": {"value": 100}, "2,1": {"value": 102}, "3,1": {"value": 99}, "4,1": {"value": 101}, "5,1": {"value": 165},
                    "5,2": {"value": "=ROUND(AVERAGE(B2:B6),2)"},
                    "5,3": {"value": "=ROUND(C6+1.5*STDEV(B2:B6),2)"},
                    "5,4": {"value": "=ROUND(C6-1.5*STDEV(B2:B6),2)"},
                    "5,5": {"value": '=IF(B6>D6,"超上轨",IF(B6<E6,"破下轨","正常"))'},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws_sum = wb["条件汇总_销售明细"]
    assert int(float(ws_sum["B2"].value)) == 2
    assert abs(float(ws_sum["C2"].value) - 300.0) < 1e-6
    assert abs(float(ws_sum["D2"].value) - 150.0) < 1e-6
    assert abs(float(ws_sum["E2"].value) - 0.5) < 1e-6
    assert abs(float(ws_sum["C4"].value) - 600.0) < 1e-6
    ws_bb = wb["布林带SPC"]
    assert abs(float(ws_bb["C6"].value) - 113.4) < 1e-4
    assert float(ws_bb["D6"].value) < 165.0
    assert str(ws_bb["F6"].value) == "超上轨"

    # 6. Word 并网竣工资料移交清单表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_deliv", "type": "table", "title": "新能源场站并网竣工资料移交清单表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 52, "1": 195, "2": 96, "3": 76, "4": 76, "5": 95},
                "cells": {
                    "0,0": {"display": "序号"}, "0,1": {"display": "移交资料名称"}, "0,2": {"display": "介质形态"}, "0,3": {"display": "归档编号"}, "0,4": {"display": "移交份数"}, "0,5": {"display": "接收确认"},
                    "1,0": {"display": "1"}, "1,1": {"display": "继电保护定值单与整定计算书"}, "1,2": {"display": "签章纸质/PDF"}, "1,3": {"display": "GD-02"}, "1,4": {"display": "2 份"}, "1,5": {"display": "□ 已移交"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round65_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站并网竣工资料移交清单表" in xml_s and "GD-02" in xml_s and "继电保护定值单与整定计算书" in xml_s
    html_s = export_document_to_html(d_out, title="round65_doc").decode("utf-8")
    assert "新能源场站并网竣工资料移交清单表" in html_s and "签章纸质/PDF" in html_s


def test_round66_qt_cmdlog_rangeslider_sheet_sumifs_scorecard_and_doc_transpose_defect_e2e():
    """第 66 轮：Qt 指令回显台/双滑块区间筛选、Excel SUMIFS交叉表/SUMPRODUCT评标表、Word静态表转置/缺陷台账 E2E + 真导出校验"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 受控指令回显终端面板 + 双滑块区间滤波器
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 66,
  config: {
    canvas: { width: 1920, height: 1080 },
    variables: [],
    interactions: [],
    pages: [{
      name: "运控台",
      widgets: [{ id: "bar_load", type: "bar", title: "站内负荷", x: 620, y: 96, w: 480, h: 260 }],
    }],
  },
};
scr._normalizePagesAndWidgets();

const cc = scr.generateCmdConsolePanel({ preset: "dispatch_cmd", theme: "dark" });
assert.equal(cc.ok, true);
assert.equal(cc.widgetIds.length, 5); // 1 group_box + 3 buttons + 1 ctrl_log
assert.equal(cc.interactionIds.length, 3);
const logIxs = scr.dashboard.config.interactions.filter((x) => cc.interactionIds.includes(x.id));
assert.ok(logIxs.every((x) => x.signal === "onClick" && x.slot === "append_log" && x.targetId === cc.logId));

const rf = scr.generateRangeFilterCard({ preset: "power_kw", bindRefresh: true });
assert.equal(rf.ok, true);
const rfW = scr.widgets.find((w) => w.id === rf.widgetId);
assert.equal(rfW.type, "ctrl_range_slider");
assert.equal(rfW.style.varLow, "filter_power_min");
assert.equal(rfW.style.varHigh, "filter_power_max");
assert.ok(scr.dashboard.config.variables.some((v) => v.name === "filter_power_min"));
assert.ok(scr.dashboard.config.variables.some((v) => v.name === "filter_power_max"));
const rfIx = scr.dashboard.config.interactions.find((x) => x.id === rf.interactionId);
assert.ok(rfIx && rfIx.signal === "onChange" && rfIx.slot === "refresh_widget" && rfIx.params.targets.includes("bar_load"));

// 2. Excel SUMIFS/COUNTIFS 二维交叉矩阵表 + SUMPRODUCT/RANK 综合评标打分矩阵表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = {
  id: 66,
  config: {
    sheets: [{
      name: "区域订单",
      rows: 8, cols: 5,
      cells: {
        "0,0": { value: "大区" }, "0,1": { value: "季度" }, "0,2": { value: "金额" },
        "1,0": { value: "华北" }, "1,1": { value: "Q1" }, "1,2": { value: 120 },
        "2,0": { value: "华北" }, "2,1": { value: "Q2" }, "2,2": { value: 180 },
        "3,0": { value: "华东" }, "3,1": { value: "Q1" }, "3,2": { value: 210 },
        "4,0": { value: "华东" }, "4,1": { value: "Q2" }, "4,2": { value: 90 },
      },
    }],
  },
};
rpt.activeSheetIdx = 0;
rpt.sel = { r1: 0, c1: 0, r2: 4, c2: 2 };
const xt = rpt._buildCrosstabSumifsSheet({ rowCol: 0, colCol: 1, valCol: 2, agg: "sumifs", decimals: 2 });
assert.equal(xt.ok, true);
assert.equal(xt.rowDimCount, 2);
assert.equal(xt.colDimCount, 2);
assert.equal(rpt.sheet.name, "交叉矩阵_区域订单");
assert.ok(rpt.sheet.cells["1,1"].value.includes("SUMIFS(区域订单!$C$2:$C$5,区域订单!$A$2:$A$5,$A2,区域订单!$B$2:$B$5,B$1)"));
assert.equal(rpt.sheet.cells["3,3"].value, "=SUM(D2:D3)");

const sc = rpt._buildScorecardMatrixSheet({ preset: "vendor_bid" });
assert.equal(sc.ok, true);
assert.equal(sc.candidateCount, 4);
assert.ok(rpt.sheet.cells[`2,${sc.totalCol}`].value.includes("SUMPRODUCT($B$2:$F$2,B3:F3)"));
assert.ok(rpt.sheet.cells[`2,${sc.rankCol}`].value.includes("RANK("));

// 3. Word 静态表格按行拆分为两张独立表 + 验收缺陷闭环跟踪台账表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [{
    id: "tbl_s1",
    type: "table",
    caption: "季度发电台账",
    staticGrid: {
      rows: 5, cols: 2, colWidths: { "0": 180, "1": 180 },
      cells: {
        "0,0": { display: "季度" }, "0,1": { display: "发电量" },
        "1,0": { display: "Q1" },   "1,1": { display: "520" },
        "2,0": { display: "Q2" },   "2,1": { display: "640" },
        "3,0": { display: "Q3" },   "3,1": { display: "710" },
        "4,0": { display: "Q4" },   "4,1": { display: "580" },
      },
    },
  }],
};
doc.selectedId = "tbl_s1";
const sp = doc._splitStaticTableAtRow({ splitAtRow: 3, copyHeader: true });
assert.equal(sp.ok, true);
assert.equal(sp.topRows, 3);    // 表头 + Q1 + Q2
assert.equal(sp.bottomRows, 3); // 复刻表头 + Q3 + Q4
const topT = doc.config.blocks.find((b) => b.id === sp.topTableId);
const botT = doc.config.blocks.find((b) => b.id === sp.bottomTableId);
assert.equal(topT.staticGrid.cells["2,0"].display, "Q2");
assert.equal(botT.staticGrid.cells["0,0"].display, "季度");
assert.equal(botT.staticGrid.cells["1,0"].display, "Q3");
assert.ok(botT.caption.includes("续表") && !Array.isArray(botT.staticGrid.colWidths));

const dl = doc._insertDefectLogTable({ preset: "station_defects" });
assert.equal(dl.ok, true);
assert.equal(dl.rowCount, 3);
const dlTbl = doc.config.blocks.find((b) => b.id === dl.tableId);
assert.ok(dlTbl && dlTbl.staticGrid.cells["1,1"].style.bg === "#FEE2E2");

// 4. 三端命令面板均收录第 66 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_cmd_console_panel") && scrIds.includes("gen_range_filter_card"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("crosstab_sumifs_sheet") && shIds.includes("scorecard_matrix_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_split_by_row") && docIds.includes("insert_defect_log_tbl"));

console.log("ROUND66_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-66 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND66_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：跨工作表 SUMIFS 交叉矩阵 + SUMPRODUCT/RANK 评标表精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "区域订单",
                "rows": 5, "cols": 3,
                "cells": {
                    "0,0": {"value": "大区"}, "0,1": {"value": "季度"}, "0,2": {"value": "金额"},
                    "1,0": {"value": "华北"}, "1,1": {"value": "Q1"}, "1,2": {"value": 120},
                    "2,0": {"value": "华北"}, "2,1": {"value": "Q2"}, "2,2": {"value": 180},
                    "3,0": {"value": "华东"}, "3,1": {"value": "Q1"}, "3,2": {"value": 210},
                    "4,0": {"value": "华东"}, "4,1": {"value": "Q2"}, "4,2": {"value": 90},
                },
            },
            {
                "name": "交叉矩阵_区域订单",
                "rows": 4, "cols": 4,
                "cells": {
                    "0,0": {"value": "大区\\季度"}, "0,1": {"value": "Q1"}, "0,2": {"value": "Q2"}, "0,3": {"value": "行合计"},
                    "1,0": {"value": "华北"},
                    "1,1": {"value": "=ROUND(SUMIFS(区域订单!$C$2:$C$5,区域订单!$A$2:$A$5,$A2,区域订单!$B$2:$B$5,B$1),2)"},
                    "1,2": {"value": "=ROUND(SUMIFS(区域订单!$C$2:$C$5,区域订单!$A$2:$A$5,$A2,区域订单!$B$2:$B$5,C$1),2)"},
                    "1,3": {"value": "=SUM(B2:C2)"},
                    "2,0": {"value": "华东"},
                    "2,1": {"value": "=ROUND(SUMIFS(区域订单!$C$2:$C$5,区域订单!$A$2:$A$5,$A3,区域订单!$B$2:$B$5,B$1),2)"},
                    "2,2": {"value": "=ROUND(SUMIFS(区域订单!$C$2:$C$5,区域订单!$A$2:$A$5,$A3,区域订单!$B$2:$B$5,C$1),2)"},
                    "2,3": {"value": "=SUM(B3:C3)"},
                    "3,0": {"value": "列合计"},
                    "3,1": {"value": "=SUM(B2:B3)"},
                    "3,2": {"value": "=SUM(C2:C3)"},
                    "3,3": {"value": "=SUM(D2:D3)"},
                },
            },
            {
                "name": "评标打分",
                "rows": 4, "cols": 5,
                "cells": {
                    "0,0": {"value": "对象"}, "0,1": {"value": "技术"}, "0,2": {"value": "价格"}, "0,3": {"value": "综合分"}, "0,4": {"value": "排名"},
                    "1,0": {"value": "权重"}, "1,1": {"value": 0.6}, "1,2": {"value": 0.4}, "1,3": {"value": "=SUM(B2:C2)"}, "1,4": {"value": "—"},
                    "2,0": {"value": "甲商"}, "2,1": {"value": 90}, "2,2": {"value": 80},
                    "2,3": {"value": "=ROUND(SUMPRODUCT($B$2:$C$2,B3:C3),2)"},
                    "2,4": {"value": "=RANK(D3,$D$3:$D$4,0)"},
                    "3,0": {"value": "乙商"}, "3,1": {"value": 95}, "3,2": {"value": 85},
                    "3,3": {"value": "=ROUND(SUMPRODUCT($B$2:$C$2,B4:C4),2)"},
                    "3,4": {"value": "=RANK(D4,$D$3:$D$4,0)"},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws_xt = wb["交叉矩阵_区域订单"]
    assert abs(float(ws_xt["B2"].value) - 120.0) < 1e-6
    assert abs(float(ws_xt["C2"].value) - 180.0) < 1e-6
    assert abs(float(ws_xt["D2"].value) - 300.0) < 1e-6
    assert abs(float(ws_xt["B4"].value) - 330.0) < 1e-6
    assert abs(float(ws_xt["D4"].value) - 600.0) < 1e-6
    ws_sc = wb["评标打分"]
    assert abs(float(ws_sc["D2"].value) - 1.0) < 1e-6
    assert abs(float(ws_sc["D3"].value) - 86.0) < 1e-6  # 0.6*90 + 0.4*80 = 86
    assert abs(float(ws_sc["D4"].value) - 91.0) < 1e-6  # 0.6*95 + 0.4*85 = 91
    assert int(float(ws_sc["E4"].value)) == 1
    assert int(float(ws_sc["E3"].value)) == 2

    # 6. Word 场站设备消缺闭环台账表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_def", "type": "table", "title": "新能源场站设备消缺闭环跟踪台账表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 68, "1": 62, "2": 210, "3": 76, "4": 88, "5": 86},
                "cells": {
                    "0,0": {"display": "消缺单"}, "0,1": {"display": "缺陷等级"}, "0,2": {"display": "设备与缺陷内容"}, "0,3": {"display": "消缺班组"}, "0,4": {"display": "计划完成日"}, "0,5": {"display": "验收状态"},
                    "1,0": {"display": "QX-101"}, "1,1": {"display": "P0 危急", "style": {"bg": "#FEE2E2", "bold": True}}, "1,2": {"display": "3#箱变高压侧红外测温接头超温"}, "1,3": {"display": "电气一班"}, "1,4": {"display": "2026-12-29"}, "1,5": {"display": "消缺处理中"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round66_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "表 1 · 新能源场站设备消缺闭环跟踪台账表" in xml_s and "QX-101" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round66_doc").decode("utf-8")
    assert "新能源场站设备消缺闭环跟踪台账表" in html_s and "3#箱变高压侧红外测温接头超温" in html_s


def test_round67_qt_dialrack_calendar_sheet_oee_bep_and_doc_mergetbl_runbook_e2e():
    """第 67 轮：Qt QDial三联旋钮台/QCalendar月历面板、Excel OEE三因子/BEP盈亏平衡表、Word合并相邻静态表/发布Runbook E2E + 真导出校验"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt QDial 三通道工业旋钮台 + QCalendarWidget 月历联动面板
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 67,
  config: {
    canvas: { width: 1920, height: 1080 },
    variables: [],
    interactions: [],
    pages: [{
      name: "运行排班",
      widgets: [{ id: "tbl_duty", type: "table", title: "当日值班表", x: 420, y: 96, w: 500, h: 280 }],
    }],
  },
};
scr._normalizePagesAndWidgets();

const dr = scr.generateDialRackPanel({ preset: "inverter_ctrl", theme: "dark" });
assert.equal(dr.ok, true);
assert.equal(dr.widgetIds.length, 4); // 1 group_box + 3 ctrl_dial
assert.equal(dr.interactionIds.length, 3);
assert.equal(scr.widgets.filter((w) => w.type === "ctrl_dial" && w.parentId === dr.containerId).length, 3);
assert.ok(scr.dashboard.config.variables.some((v) => v.name === "dial_p_limit"));

const cal = scr.generateCalendarPanel({ preset: "duty_roster", bindRefresh: true });
assert.equal(cal.ok, true);
assert.equal(cal.varName, "duty_date");
assert.equal(cal.interactionIds.length, 2); // set_var + refresh_widget
const calW = scr.widgets.find((w) => w.id === cal.widgetId);
assert.equal(calW.type, "ctrl_calendar");
assert.ok(scr.dashboard.config.interactions.some((x) => x.sourceId === cal.widgetId && x.slot === "refresh_widget" && x.params.targets.includes("tbl_duty")));

// 2. Excel OEE 三因子核算表 + 盈亏平衡点 BEP 测算表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = { id: 67, config: { sheets: [{ name: "Sheet1", rows: 8, cols: 6, cells: {} }] } };
rpt.activeSheetIdx = 0;

const oee = rpt._buildOeeCalculatorSheet({ preset: "manufacturing" });
assert.equal(oee.ok, true);
assert.equal(oee.rowCount, 4);
assert.equal(rpt.sheet.cells["1,9"].value, "=ROUND(D2*G2*I2,4)");
assert.ok(rpt.sheet.cells["1,10"].value.includes("世界级"));

const bep = rpt._buildBreakevenSheet({ preset: "saas" });
assert.equal(bep.ok, true);
assert.equal(rpt.sheet.cells["7,1"].value, "=IF(B6<=0,0,ROUNDUP(B2/B6,0))");
assert.equal(rpt.sheet.cells["14,5"].value, '=IF(E15>0,"盈利",IF(E15=0,"保本","亏损"))');

// 3. Word 合并相邻同列数静态表（含自动去重表头）+ 发布上线应急回滚检查单
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    {
      id: "t_main", type: "table",
      staticGrid: {
        rows: 3, cols: 2, colWidths: { "0": 180, "1": 180 },
        cells: {
          "0,0": { display: "季度" }, "0,1": { display: "发电量" },
          "1,0": { display: "Q1" },   "1,1": { display: "520" },
          "2,0": { display: "Q2" },   "2,1": { display: "640" },
        },
      },
    },
    {
      id: "t_cont", type: "table",
      staticGrid: {
        rows: 3, cols: 2, colWidths: { "0": 180, "1": 180 },
        cells: {
          "0,0": { display: "季度" }, "0,1": { display: "发电量" },
          "1,0": { display: "Q3" },   "1,1": { display: "710" },
          "2,0": { display: "Q4" },   "2,1": { display: "580" },
        },
      },
    },
  ],
};
doc.selectedId = "t_main";
const mg = doc._mergeAdjacentStaticTables({ dropDupHeader: true });
assert.equal(mg.ok, true);
assert.equal(mg.droppedHeader, true);
assert.equal(mg.mergedRows, 2);
assert.equal(mg.totalRows, 5);
assert.equal(doc.config.blocks.length, 1);
assert.equal(doc.config.blocks[0].staticGrid.cells["4,0"].display, "Q4");

const rb = doc._insertReleaseRunbookTable({ preset: "app_release" });
assert.equal(rb.ok, true);
assert.equal(rb.rowCount, 4);
const rbTbl = doc.config.blocks.find((b) => b.id === rb.tableId);
assert.ok(rbTbl && rbTbl.staticGrid && !Array.isArray(rbTbl.staticGrid.colWidths));

// 4. 三端命令面板均收录第 67 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_dial_rack_panel") && scrIds.includes("gen_calendar_panel"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("build_oee_sheet") && shIds.includes("build_breakeven_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("tbl_merge_next") && docIds.includes("insert_release_runbook_tbl"));

console.log("ROUND67_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-67 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND67_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：OEE 三因子公式 + BEP 盈亏平衡点与阶梯试算公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "设备OEE",
                "rows": 3, "cols": 11,
                "cells": {
                    "0,0": {"value": "产线"}, "0,1": {"value": "计划"}, "0,2": {"value": "停机"}, "0,3": {"value": "时间率"},
                    "0,4": {"value": "理论"}, "0,5": {"value": "实际"}, "0,6": {"value": "性能率"}, "0,7": {"value": "合格"},
                    "0,8": {"value": "良品率"}, "0,9": {"value": "OEE"}, "0,10": {"value": "评级"},
                    "1,0": {"value": "产线A"}, "1,1": {"value": 480}, "1,2": {"value": 24},
                    "1,3": {"value": "=IF(B2=0,0,ROUND((B2-C2)/B2,4))"},
                    "1,4": {"value": 1000}, "1,5": {"value": 950},
                    "1,6": {"value": "=IF(E2=0,0,ROUND(F2/E2,4))"},
                    "1,7": {"value": 950},
                    "1,8": {"value": "=IF(F2=0,0,ROUND(H2/F2,4))"},
                    "1,9": {"value": "=ROUND(D2*G2*I2,4)"},
                    "1,10": {"value": '=IF(J2>=0.85,"世界级",IF(J2>=0.7,"良好","待改进"))'},
                },
            },
            {
                "name": "BEP测算",
                "rows": 16, "cols": 6,
                "cells": {
                    "1,1": {"value": 1200000},
                    "2,1": {"value": 12000},
                    "3,1": {"value": 2400},
                    "4,1": {"value": 180},
                    "5,1": {"value": "=ROUND(B3-B4,2)"},
                    "6,1": {"value": "=IF(B3=0,0,ROUND(B6/B3,4))"},
                    "7,1": {"value": "=IF(B6<=0,0,ROUNDUP(B2/B6,0))"},
                    "8,1": {"value": "=ROUND(B8*B3,2)"},
                    "10,1": {"value": "=IF(B5<=0,0,ROUND((B5-B8)/B5,4))"},
                    "11,1": {"value": "=ROUND(B5*B6-B2,2)"},
                    "14,1": {"value": "=ROUND($B$5*0.6,0)"},
                    "14,2": {"value": "=ROUND(B15*$B$3,2)"},
                    "14,3": {"value": "=ROUND($B$2+B15*$B$4,2)"},
                    "14,4": {"value": "=ROUND(C15-D15,2)"},
                    "14,5": {"value": '=IF(E15>0,"盈利",IF(E15=0,"保本","亏损"))'},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws_oee = wb["设备OEE"]
    assert abs(float(ws_oee["D2"].value) - 0.95) < 1e-6
    assert abs(float(ws_oee["G2"].value) - 0.95) < 1e-6
    assert abs(float(ws_oee["J2"].value) - 0.9025) < 1e-6
    assert str(ws_oee["K2"].value) == "世界级"
    ws_bep = wb["BEP测算"]
    assert abs(float(ws_bep["B6"].value) - 9600.0) < 1e-6
    assert int(float(ws_bep["B8"].value)) == 125       # 1200000 / 9600 = 125
    assert abs(float(ws_bep["B12"].value) - 528000.0) < 1e-6  # 180*9600 - 1200000 = 528000
    assert str(ws_bep["F15"].value) == "亏损"           # 0.6*180=108 < 125

    # 6. Word 系统发布上线与应急回滚检查单双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_rb", "type": "table", "title": "生产系统版本发布与应急回滚检查单 (Release Runbook)", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 6, "colWidths": {"0": 68, "1": 165, "2": 66, "3": 115, "4": 122, "5": 54},
                "cells": {
                    "0,0": {"display": "阶段"}, "0,1": {"display": "检查 / 执行步骤"}, "0,2": {"display": "时间窗"}, "0,3": {"display": "验收基准"}, "0,4": {"display": "异常回滚预案"}, "0,5": {"display": "签核"},
                    "1,0": {"display": "灰度窗", "style": {"bold": True}}, "1,1": {"display": "升级 1# 节点并校验 /api/health"}, "1,2": {"display": "T+0m"}, "1,3": {"display": "错误率=0%"}, "1,4": {"display": "切回旧镜像版本"}, "1,5": {"display": "□"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round67_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "Release Runbook" in xml_s and "灰度窗" in xml_s and "切回旧镜像版本" in xml_s
    html_s = export_document_to_html(d_out, title="round67_doc").decode("utf-8")
    assert "生产系统版本发布与应急回滚检查单" in html_s and "升级 1# 节点并校验 /api/health" in html_s


def test_round68_qt_splitbtn_daterange_sheet_dupont_eoq_and_doc_pairedpunct_shift_e2e():
    """第 68 轮：Qt 分裂下拉按钮/快捷时段筛选条、Excel 杜邦ROE/库存EOQ补货、Word成对标点体检/值班交接单 E2E + 真导出校验"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt 分裂下拉菜单操作组 + 快捷时段日期区间筛选条
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 68,
  config: {
    canvas: { width: 1920, height: 1080 },
    variables: [],
    interactions: [],
    pages: [{
      name: "运行监控",
      widgets: [
        { id: "log_main", type: "ctrl_log", title: "回显终端", x: 40, y: 300, w: 460, h: 200 },
        { id: "line_gen", type: "line", title: "发电曲线", x: 540, y: 120, w: 560, h: 300 },
      ],
    }],
  },
};
scr._normalizePagesAndWidgets();

const sb = scr.generateSplitActionGroup({ preset: "policy_dispatch", variant: "primary" });
assert.equal(sb.ok, true);
assert.equal(sb.menuCount, 3);
assert.equal(sb.interactionIds.length, 4); // onClick + onMenuSelect 各绑 set_var 与 ctrl_log append_log
const sbW = scr.widgets.find((w) => w.id === sb.widgetId);
assert.equal(sbW.type, "ctrl_split_button");
assert.equal(sbW.style.menuItems.length, 3);

const dr = scr.generateDateRangeFilter({ defaultPreset: "7d", bindRefresh: true });
assert.equal(dr.ok, true);
assert.equal(dr.interactionIds.length, 2); // batch_set_var + refresh_widget
const drW = scr.widgets.find((w) => w.id === dr.widgetId);
assert.equal(drW.type, "ctrl_date_range");
assert.ok(scr.dashboard.config.variables.some((v) => v.name === "date_start"));
assert.ok(scr.dashboard.config.variables.some((v) => v.name === "date_end"));
assert.ok(scr.dashboard.config.interactions.some((x) => x.sourceId === dr.widgetId && x.slot === "batch_set_var" && x.params.vars.date_start === "{{event.start}}"));

// 2. Excel 杜邦 ROE 三因子拆解表 + 库存 EOQ/ROP 补货测算表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = { id: 68, config: { sheets: [{ name: "Sheet1", rows: 8, cols: 6, cells: {} }] } };
rpt.activeSheetIdx = 0;

const dp = rpt._buildDupontAnalysisSheet({ preset: "energy_group" });
assert.equal(dp.ok, true);
assert.equal(rpt.sheet.cells["8,1"].value, "=ROUND(B6*B7*B8,4)");
assert.equal(rpt.sheet.cells["8,2"].value, "=ROUND(C6*C7*C8,4)");

const eoq = rpt._buildEoqInventorySheet({ preset: "energy_spares" });
assert.equal(eoq.ok, true);
assert.equal(eoq.rowCount, 4);
assert.equal(rpt.sheet.cells["1,7"].value, "=IF(D2<=0,0,ROUNDUP(SQRT(2*B2*C2/D2),0))");
assert.equal(rpt.sheet.cells["1,9"].value, "=ROUNDUP(B2/365*E2+F2,0)");

// 3. Word 成对标点闭合完整性校对体检 + 运维值班交接班记录表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "p_ok", type: "paragraph", text: "依据《新能源场站运行规范》（2026版）执行“安全第一”原则。" },
    { id: "p_err1", type: "paragraph", text: "本季度已完成（一期工程并网验收。" },
    { id: "p_err2", type: "paragraph", text: "参阅《调度规程）完成核对。" },
  ],
};
const au = doc._auditPairedPunctuation({ insertReport: true, highlightIssues: true });
assert.equal(au.ok, true);
assert.equal(au.issueCount, 2);
assert.ok(au.reportTableId);
assert.equal(doc.config.blocks.find((b) => b.id === "p_err1").style.bg, "#FEF3C7");
const rptTbl = doc.config.blocks.find((b) => b.id === au.reportTableId);
assert.ok(rptTbl && rptTbl.staticGrid.rows === 3 && !Array.isArray(rptTbl.staticGrid.colWidths));

const sh = doc._insertShiftHandoverTable({ preset: "energy_station" });
assert.equal(sh.ok, true);
assert.equal(sh.rowCount, 5); // 4 交接维度 + 1 末行双签栏
const shTbl = doc.config.blocks.find((b) => b.id === sh.tableId);
assert.ok(shTbl && shTbl.staticGrid.cells["5,0"].display.includes("交班人"));

// 4. 三端命令面板均收录第 68 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_split_action_group") && scrIds.includes("gen_date_range_filter"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("build_dupont_sheet") && shIds.includes("build_eoq_inventory_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("audit_paired_punct") && docIds.includes("insert_shift_handover_tbl"));

console.log("ROUND68_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-68 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND68_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：杜邦 ROE 三因子拆解 + SQRT/ROUNDUP EOQ/ROP 公式精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "杜邦ROE",
                "rows": 10, "cols": 4,
                "cells": {
                    "1,1": {"value": 50000}, "1,2": {"value": 60000},
                    "2,1": {"value": 7500},  "2,2": {"value": 9600},
                    "3,1": {"value": 100000},"3,2": {"value": 120000},
                    "4,1": {"value": 50000}, "4,2": {"value": 60000},
                    "5,1": {"value": "=IF(B2=0,0,ROUND(B3/B2,4))"},
                    "5,2": {"value": "=IF(C2=0,0,ROUND(C3/C2,4))"},
                    "6,1": {"value": "=IF(B4=0,0,ROUND(B2/B4,4))"},
                    "6,2": {"value": "=IF(C4=0,0,ROUND(C2/C4,4))"},
                    "7,1": {"value": "=IF(B5=0,0,ROUND(B4/B5,4))"},
                    "7,2": {"value": "=IF(C5=0,0,ROUND(C4/C5,4))"},
                    "8,1": {"value": "=ROUND(B6*B7*B8,4)"},
                    "8,2": {"value": "=ROUND(C6*C7*C8,4)"},
                    "8,3": {"value": "=ROUND(C9-B9,4)"},
                },
            },
            {
                "name": "EOQ库存",
                "rows": 3, "cols": 11,
                "cells": {
                    "1,0": {"value": "IGBT"}, "1,1": {"value": 365}, "1,2": {"value": 500}, "1,3": {"value": 10},
                    "1,4": {"value": 10}, "1,5": {"value": 5}, "1,6": {"value": 12},
                    "1,7": {"value": "=IF(D2<=0,0,ROUNDUP(SQRT(2*B2*C2/D2),0))"},
                    "1,8": {"value": "=IF(H2<=0,0,ROUND(B2/H2,1))"},
                    "1,9": {"value": "=ROUNDUP(B2/365*E2+F2,0)"},
                    "1,10": {"value": '=IF(G2<=J2,"立即补货","库存充足")'},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws_dp = wb["杜邦ROE"]
    assert abs(float(ws_dp["B6"].value) - 0.15) < 1e-6  # 7500/50000
    assert abs(float(ws_dp["B7"].value) - 0.50) < 1e-6  # 50000/100000
    assert abs(float(ws_dp["B8"].value) - 2.00) < 1e-6  # 100000/50000
    assert abs(float(ws_dp["B9"].value) - 0.15) < 1e-6  # 0.15*0.5*2 = 0.15
    assert abs(float(ws_dp["C9"].value) - 0.16) < 1e-6  # 0.16*0.5*2 = 0.16
    assert abs(float(ws_dp["D9"].value) - 0.01) < 1e-6
    ws_eoq = wb["EOQ库存"]
    assert int(float(ws_eoq["H2"].value)) == 192        # ceil(sqrt(2*365*500/10)) = ceil(191.05) = 192
    assert int(float(ws_eoq["J2"].value)) == 15         # ceil(365/365*10 + 5) = 15
    assert str(ws_eoq["K2"].value) == "立即补货"         # 12 <= 15

    # 6. Word 新能源场站值班交接班记录表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_sh", "type": "table", "title": "新能源场站 7×24 值班交接班记录表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 4, "colWidths": {"0": 100, "1": 210, "2": 200, "3": 80},
                "cells": {
                    "0,0": {"display": "交接维度"}, "0,1": {"display": "本班运行工况摘要"}, "0,2": {"display": "遗留告警 / 重点跟进"}, "0,3": {"display": "接班核验"},
                    "1,0": {"display": "电网与出力", "style": {"bold": True}}, "1,1": {"display": "当日发电量 14.8 万 kWh"}, "1,2": {"display": "关注次日预测曲线"}, "1,3": {"display": "□ 正常"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round68_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "新能源场站 7×24 值班交接班记录表" in xml_s and "当日发电量 14.8 万 kWh" in xml_s
    html_s = export_document_to_html(d_out, title="round68_doc").decode("utf-8")
    assert "新能源场站 7×24 值班交接班记录表" in html_s and "关注次日预测曲线" in html_s


def test_round69_qt_tree_lcd_sheet_tou_araging_and_doc_wordfreq_escalation_e2e():
    """第 69 轮：Qt QTreeView资产树/QLCD数码管阵、Excel 分时电费TOU/应收账龄坏账、Word词频TopN/升级响应矩阵 E2E + 真导出校验"""
    import io
    import subprocess
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);

// 1. Qt QTreeView 资产设备拓扑树 + QLCDNumber 七段数码管仪表阵
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 69,
  config: {
    canvas: { width: 1920, height: 1080 },
    variables: [],
    interactions: [],
    pages: [{
      name: "资产总览",
      widgets: [{ id: "kpi_out", type: "kpi", title: "站内出力", x: 320, y: 88, w: 220, h: 100 }],
    }],
  },
};
scr._normalizePagesAndWidgets();

const tr = scr.generateAssetTreePanel({ preset: "energy_assets", bindRefresh: true });
assert.equal(tr.ok, true);
assert.equal(tr.varName, "selected_asset_node");
assert.equal(tr.interactionIds.length, 2); // onNodeClick -> set_var + refresh_widget
const trW = scr.widgets.find((w) => w.id === tr.widgetId);
assert.equal(trW.type, "ctrl_tree");
assert.ok(Array.isArray(trW.style.nodes) && trW.style.nodes[0].children.length === 3);
assert.ok(scr.dashboard.config.interactions.some((x) => x.sourceId === tr.widgetId && x.signal === "onNodeClick" && x.slot === "refresh_widget" && x.params.targets.includes("kpi_out")));

const lcd = scr.generateLcdMeterStrip({ preset: "grid_elec", theme: "dark" });
assert.equal(lcd.ok, true);
assert.equal(lcd.meterCount, 4);
assert.equal(lcd.widgetIds.length, 5); // 1 group_box + 4 ctrl_lcd
assert.equal(scr.widgets.filter((w) => w.type === "ctrl_lcd" && w.parentId === lcd.containerId).length, 4);

// 2. Excel 峰谷平分时电费 TOU 结算表 + 应收账款账龄与坏账准备表
const rpt = new sheetMod.SheetDesigner({});
rpt.renderAll = () => {};
rpt.renderGrid = () => {};
rpt.syncSelectionUI = () => {};
rpt.report = { id: 69, config: { sheets: [{ name: "Sheet1", rows: 8, cols: 6, cells: {} }] } };
rpt.activeSheetIdx = 0;

const tou = rpt._buildTouTariffSheet({ preset: "industrial_tou" });
assert.equal(tou.ok, true);
assert.equal(rpt.sheet.cells["1,3"].value, "=ROUND(B2*C2,2)");
assert.equal(rpt.sheet.cells["5,2"].value, "=IF(B6=0,0,ROUND(D6/B6,4))");
assert.equal(rpt.sheet.cells["7,1"].value, "=ROUND(C2-C5,4)");

const ar = rpt._buildArAgingSheet({ preset: "b2b_project" });
assert.equal(ar.ok, true);
assert.equal(ar.customerCount, 4);
assert.equal(rpt.sheet.cells["2,6"].value, "=ROUND(SUMPRODUCT($B$2:$E$2,B3:E3),2)");
assert.equal(rpt.sheet.cells["2,7"].value, "=ROUND(F3-G3,2)");

// 3. Word 全文高频词 Top-N 词频统计表 + 重大故障升级响应矩阵表
const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc.config = {
  page: { size: "A4", orientation: "portrait" },
  blocks: [
    { id: "h1", type: "heading", level: 1, text: "SCADA 逆变器 并网 监控方案" },
    { id: "p1", type: "paragraph", text: "本方案围绕 SCADA 与逆变器并网运行，保障 SCADA 遥测和逆变器储能协同。" },
    { id: "p2", type: "paragraph", text: "基于 SCADA 实时采集与逆变器告警诊断，全面提升场站运行效能。" },
  ],
};
const wf = doc._insertDocWordFreqTable({ topN: 10, minLen: 2 });
assert.equal(wf.ok, true);
assert.ok(wf.terms.length >= 3);
assert.equal(wf.terms[0].term, "SCADA");
assert.equal(wf.terms[0].count, 4);
const wfTbl = doc.config.blocks.find((b) => b.id === wf.tableId);
assert.ok(wfTbl && wfTbl.staticGrid && !Array.isArray(wfTbl.staticGrid.colWidths));

const esc = doc._insertEscalationMatrixTable({ preset: "energy_emergency" });
assert.equal(esc.ok, true);
assert.equal(esc.rowCount, 4);
const escTbl = doc.config.blocks.find((b) => b.id === esc.tableId);
assert.ok(escTbl && escTbl.staticGrid.cells["4,0"].style.bg === "#FEE2E2");

// 4. 三端命令面板均收录第 69 轮 6 项新增命令
const scrIds = scr.getScreenActionCatalog().map((x) => x.id);
assert.ok(scrIds.includes("gen_asset_tree_panel") && scrIds.includes("gen_lcd_meter_strip"));
const shIds = rpt.getSheetActionCatalog().map((x) => x.id);
assert.ok(shIds.includes("build_tou_tariff_sheet") && shIds.includes("build_ar_aging_sheet"));
const docIds = doc.getDocActionCatalog().map((x) => x.id);
assert.ok(docIds.includes("doc_word_freq_tbl") && docIds.includes("insert_escalation_tbl"));

console.log("ROUND69_NODE_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node Round-69 test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND69_NODE_PASS" in res.stdout

    # 5. 后端真导出验证：TOU 分时电费结算 + AR Aging SUMPRODUCT 坏账准备精确求值反读 .xlsx
    r_out = render_report({
        "sheets": [
            {
                "name": "分时电费TOU",
                "rows": 8, "cols": 6,
                "cells": {
                    "1,1": {"value": 1000}, "1,2": {"value": 1.40}, "1,3": {"value": "=ROUND(B2*C2,2)"},
                    "2,1": {"value": 2000}, "2,2": {"value": 1.00}, "2,3": {"value": "=ROUND(B3*C3,2)"},
                    "3,1": {"value": 3000}, "3,2": {"value": 0.60}, "3,3": {"value": "=ROUND(B4*C4,2)"},
                    "4,1": {"value": 4000}, "4,2": {"value": 0.30}, "4,3": {"value": "=ROUND(B5*C5,2)"},
                    "5,1": {"value": "=SUM(B2:B5)"},
                    "5,2": {"value": "=IF(B6=0,0,ROUND(D6/B6,4))"},
                    "5,3": {"value": "=SUM(D2:D5)"},
                    "7,1": {"value": "=ROUND(C2-C5,4)"},
                },
            },
            {
                "name": "应收账龄",
                "rows": 5, "cols": 8,
                "cells": {
                    "1,1": {"value": 0.01}, "1,2": {"value": 0.05}, "1,3": {"value": 0.20}, "1,4": {"value": 0.50},
                    "2,0": {"value": "客户A"}, "2,1": {"value": 100000}, "2,2": {"value": 20000}, "2,3": {"value": 10000}, "2,4": {"value": 10000},
                    "2,5": {"value": "=SUM(B3:E3)"},
                    "2,6": {"value": "=ROUND(SUMPRODUCT($B$2:$E$2,B3:E3),2)"},
                    "2,7": {"value": "=ROUND(F3-G3,2)"},
                },
            },
        ],
    }, {})
    xlsx_bytes = export_report_to_xlsx(r_out)
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws_tou = wb["分时电费TOU"]
    assert abs(float(ws_tou["B6"].value) - 10000.0) < 1e-6
    assert abs(float(ws_tou["D6"].value) - 6400.0) < 1e-6   # 1400+2000+1800+1200=6400
    assert abs(float(ws_tou["C6"].value) - 0.64) < 1e-6     # 6400/10000=0.64
    assert abs(float(ws_tou["B8"].value) - 1.10) < 1e-6     # 1.40-0.30=1.10
    ws_ar = wb["应收账龄"]
    assert abs(float(ws_ar["F3"].value) - 140000.0) < 1e-6
    assert abs(float(ws_ar["G3"].value) - 9000.0) < 1e-6    # 1000+1000+2000+5000=9000
    assert abs(float(ws_ar["H3"].value) - 131000.0) < 1e-6

    # 6. Word 新能源场站应急升级路径表双线真导出 (.docx + .html) 反读校验
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [{
            "id": "t_esc", "type": "table", "title": "新能源场站重大异常升级与应急响应路径表", "autoCaption": True, "repeatHeader": True,
            "staticGrid": {
                "rows": 2, "cols": 5, "colWidths": {"0": 82, "1": 195, "2": 82, "3": 115, "4": 116},
                "cells": {
                    "0,0": {"display": "升级等级"}, "0,1": {"display": "触发工况"}, "0,2": {"display": "响应时限"}, "0,3": {"display": "指挥与执行角色"}, "0,4": {"display": "汇报对象"},
                    "1,0": {"display": "L4 集团响应", "style": {"bg": "#FEE2E2", "bold": True}}, "1,1": {"display": "人身安全或重大涉网事故"}, "1,2": {"display": "立即上报"}, "1,3": {"display": "集团应急指挥部"}, "1,4": {"display": "能源监管机构"},
                },
            },
        }],
    }, {})
    docx_bytes = export_document_to_docx("round69_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "新能源场站重大异常升级与应急响应路径表" in xml_s and "L4 集团响应" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="round69_doc").decode("utf-8")
    assert "新能源场站重大异常升级与应急响应路径表" in html_s and "集团应急指挥部" in html_s


def test_round69_audit_zero_dup_methods_qt_runtime_compat_word_bg_and_palette_integration():
    """穿透审计与整合回归守护：0重复类方法/0重复命令ID、Qt信号槽运行态兼容、Word底纹导出与清理闭环、三端命令中心分类与多词搜索"""
    import io
    import re
    import subprocess
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html

    # 1. 静态永久守护：五大核心前端模块严禁出现重复类方法覆盖
    skip_kw = {"if", "for", "while", "switch", "catch", "function", "else", "try"}
    for rel in [
        "frontend/js/designer_screen.js",
        "frontend/js/designer_sheet.js",
        "frontend/js/designer_doc.js",
        "frontend/js/screen_runtime.js",
        "frontend/js/charts.js",
    ]:
        txt = (ROOT / rel).read_text(encoding="utf-8")
        methods = [m for m in re.findall(r"^  (?:async\s+)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\([^)]*\)\s*\{", txt, re.M) if m not in skip_kw]
        dups = sorted(set(m for m in methods if methods.count(m) > 1))
        assert not dups, f"{rel} 存在重复类方法定义（静默覆盖风险）: {dups}"

    # 2. Node 穿透验证：Qt 日历/分裂按钮信号精确匹配 + screen_runtime 向后兼容旧别名 + 三端命令中心分类/多词/最近使用 + Word高亮闭环
    script = r"""
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  innerWidth: 1440,
  innerHeight: 900,
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelectorAll: () => [], click() {} }),
  body: { classList: { toggle() {}, contains: () => false }, appendChild() {} },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.CSS = { escape: (s) => String(s) };

const sheetMod = await import(pathToFileURL(process.argv[1]).href);
const docMod = await import(pathToFileURL(process.argv[2]).href);
const screenMod = await import(pathToFileURL(process.argv[3]).href);
const rtMod = await import(pathToFileURL(process.argv[4]).href);

// A. Qt ctrl_calendar(onDateClick) & ctrl_split_button(onClick + onMenuSelect) 信号对齐校验
const scr = new screenMod.ScreenDesigner({});
scr.renderAll = () => {};
scr.renderCanvas = () => {};
scr.renderInspector = () => {};
scr.renderLayers = () => {};
scr.dashboard = {
  id: 99,
  config: {
    canvas: { width: 1920, height: 1080 },
    variables: [],
    interactions: [],
    pages: [{ name: "主屏", widgets: [{ id: "log_1", type: "ctrl_log", title: "终端", x: 0, y: 0, w: 300, h: 160 }] }],
  },
};
scr._normalizePagesAndWidgets();
const cal = scr.generateCalendarPanel({ preset: "duty_roster", bindRefresh: true });
assert.ok(scr.dashboard.config.interactions.filter((x) => x.sourceId === cal.widgetId).every((x) => x.signal === "onDateClick"));

const sp = scr.generateSplitActionGroup({ preset: "policy_dispatch" });
const spIxs = scr.dashboard.config.interactions.filter((x) => x.sourceId === sp.widgetId);
assert.ok(spIxs.some((x) => x.signal === "onClick" && x.slot === "set_var"));
assert.ok(spIxs.some((x) => x.signal === "onMenuSelect" && x.slot === "set_var"));
assert.ok(spIxs.some((x) => x.signal === "onMenuSelect" && x.slot === "append_log" && x.targetId === "log_1"));

// B. screen_runtime.js 运行态旧别名向后兼容（signal:"click" + slot:"switch_page" & slot:"refresh" 均真实生效）
let switchedTo = -1;
let rerendered = [];
const rt = new rtMod.ScreenRuntime({
  dashboardId: 0,
  interactive: true,
  config: {
    pages: [
      { name: "P1", widgets: [{ id: "btn_old", type: "ctrl_button" }, { id: "kpi_old", type: "kpi" }] },
      { name: "P2", widgets: [] },
    ],
    interactions: [
      { id: "ix_old_pg", sourceId: "btn_old", signal: "click", slot: "switch_page", params: { pageIndex: 1 } },
      { id: "ix_old_rf", sourceId: "btn_old", signal: "click", slot: "refresh", targetId: "kpi_old", params: {} },
    ],
  },
  onSwitchScreenPage: (idx) => { switchedTo = idx; },
});
rt.rerenderWidget = (wid) => { rerendered.push(wid); };
await rt.emit("btn_old", "onClick", { value: "go" });
assert.equal(switchedTo, 1);
assert.ok(rerendered.includes("kpi_old"));

// C. 三端命令中心：0 重复 ID、分类胶囊筛选、多词空格 AND 联合搜索、最近使用排序
const scrCat = scr.getScreenActionCatalog();
assert.equal(new Set(scrCat.map((x) => x.id)).size, scrCat.length);
assert.ok(scr.filterScreenActionCatalog("旋钮 定值", "gen").some((x) => x.id === "gen_dial_rack_panel"));
assert.equal(scr.filterScreenActionCatalog("", "recent", ["gen_lcd_meter_strip", "gen_asset_tree_panel"])[0].id, "gen_lcd_meter_strip");

const rpt = new sheetMod.SheetDesigner({});
rpt.report = { id: 99, config: { sheets: [{ name: "S1", rows: 5, cols: 5, cells: {} }] } };
rpt.activeSheetIdx = 0;
const shCat = rpt.getSheetActionCatalog();
assert.equal(new Set(shCat.map((x) => x.id)).size, shCat.length);
assert.ok(rpt.filterSheetActionCatalog("杜邦 roe", "finance").some((x) => x.id === "build_dupont_sheet"));
assert.ok(rpt.filterSheetActionCatalog("sumif 汇总", "pivot").some((x) => x.id === "cond_summary_sheet"));

const doc = new docMod.DocDesigner({});
doc.renderStage = () => {};
doc.pushUndo = () => {};
doc._pushUndo = () => {};
doc.config = {
  page: {},
  blocks: [{ id: "p_bad", type: "paragraph", text: "这里缺少（右括号" }],
};
const docCat = doc.getDocActionCatalog();
assert.equal(new Set(docCat.map((x) => x.id)).size, docCat.length);
assert.ok(doc.filterDocActionCatalog("标点 体检", "audit").some((x) => x.id === "audit_paired_punct"));
assert.ok(doc.filterDocActionCatalog("交接班", "tpl").some((x) => x.id === "insert_shift_handover_tbl"));

// D. Word 标点体检标黄(paraBg+style.bg) -> _scanDocumentHighlights识别 -> _clearAllDocumentHighlights 彻底归零
const au = doc._auditPairedPunctuation({ insertReport: false, highlightIssues: true });
assert.equal(au.issueCount, 1);
assert.equal(doc.config.blocks[0].paraBg, "#FEF3C7");
assert.equal(doc._scanDocumentHighlights().paraHighlights, 1);
const clr = doc._clearAllDocumentHighlights({ includeTables: false });
assert.equal(clr.clearedBlocks, 1);
assert.equal(doc.config.blocks[0].paraBg, undefined);
assert.equal(doc.config.blocks[0].style?.bg, undefined);

console.log("ROUND69_AUDIT_INTEGRATION_PASS");
"""
    res = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            script,
            str(ROOT / "frontend" / "js" / "designer_sheet.js"),
            str(ROOT / "frontend" / "js" / "designer_doc.js"),
            str(ROOT / "frontend" / "js" / "designer_screen.js"),
            str(ROOT / "frontend" / "js" / "screen_runtime.js"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Audit integration node test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "ROUND69_AUDIT_INTEGRATION_PASS" in res.stdout

    # 3. 后端 Word 真导出校验：同时兼容 paraBg 与 style.bg，确保标黄段落真实导出至 .docx 与 .html
    d_out = render_document({
        "page": {"size": "A4", "orientation": "portrait"},
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "带 style.bg 高亮的段落", "style": {"bg": "#FEF3C7"}},
            {"id": "p2", "type": "paragraph", "text": "带 paraBg 高亮的段落", "paraBg": "#FEE2E2"},
        ],
    }, {})
    docx_bytes = export_document_to_docx("audit_bg_doc", d_out)
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        xml_s = zf.read("word/document.xml").decode("utf-8")
    assert "FEF3C7" in xml_s and "FEE2E2" in xml_s
    html_s = export_document_to_html(d_out, title="audit_bg_doc").decode("utf-8")
    assert "#FEF3C7" in html_s and "#FEE2E2" in html_s
































