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
