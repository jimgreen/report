"""v24.9 类 Qt 多页切换互调、同页多按钮多弹窗与确认/取消结果分支真运行态回归测试。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from fastapi.testclient import TestClient

from backend.main import app
from backend.services.web_site_service import render_published_site_html

ROOT = Path(__file__).resolve().parents[1]


def test_frontend_js_syntax_check() -> None:
    """验证本次改造的全部前端 ES 模块语法完全无误。"""
    targets = [
        "frontend/js/widget_library.js",
        "frontend/js/screen_runtime.js",
        "frontend/js/designer_screen.js",
        "frontend/js/preview_ui.js",
        "frontend/js/charts.js",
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


def test_screen_runtime_multipage_dialogs_and_confirm_branch_live_node() -> None:
    """在 Node.js 中真运行 ScreenRuntime 与 createScreenSharedState，端到端校验多页保态、跨页互调、多弹窗结果分流与 confirm_branch。"""
    script = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

// 构造轻量 DOM 环境，支持 ScreenRuntime 与 QDialog / QMessageBox 真执行
class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...xs) { xs.forEach((x) => x && this._set.add(x)); }
  remove(...xs) { xs.forEach((x) => this._set.delete(x)); }
  toggle(x, force) {
    if (force === undefined) {
      if (this._set.has(x)) { this._set.delete(x); return false; }
      this._set.add(x); return true;
    }
    if (force) this._set.add(x); else this._set.delete(x);
    return !!force;
  }
  contains(x) { return this._set.has(x); }
}

class FakeElement {
  constructor(tag = "div") {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.classList = new FakeClassList();
    this.hidden = false;
    this._listeners = {};
    this._textContent = "";
    this._innerHTML = "";
    this.focused = false;
  }
  get className() { return [...this.classList._set].join(" "); }
  set className(v) {
    this.classList = new FakeClassList();
    String(v || "").split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  get textContent() { return this._textContent; }
  set textContent(v) { this._textContent = String(v ?? ""); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v ?? "");
    // 为 confirm_branch 模态框自动解析关键按钮，支持真点击模拟
    if (this._innerHTML.includes('data-mb-act="ok"')) {
      this.children = [];
      const foot = new FakeElement("div");
      foot.className = "qct-msgbox-foot";
      const okBtn = new FakeElement("button");
      okBtn.dataset.mbAct = "ok";
      okBtn.attributes["data-mb-act"] = "ok";
      const noBtn = new FakeElement("button");
      noBtn.dataset.mbAct = "cancel";
      noBtn.attributes["data-mb-act"] = "cancel";
      foot.appendChild(noBtn);
      foot.appendChild(okBtn);
      this.appendChild(foot);
    }
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(el) { el.parentNode = this; this.children.push(el); return el; }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); }
  removeEventListener(ev, fn) {
    if (!this._listeners[ev]) return;
    this._listeners[ev] = this._listeners[ev].filter((f) => f !== fn);
  }
  dispatchEvent(ev) {
    const list = this._listeners[ev.type] || [];
    for (const fn of [...list]) fn(ev);
  }
  click() { this.dispatchEvent({ type: "click", target: this, stopPropagation() {}, preventDefault() {} }); }
  focus() { this.focused = true; globalThis.__lastFocused = this; }
  _matches(sel) {
    if (sel.startsWith(".qct-dialog-backdrop[data-dlg-id=")) {
      const m = sel.match(/data-dlg-id="([^"]+)"/);
      return this.classList.contains("qct-dialog-backdrop") && m && this.dataset.dlgId === m[1];
    }
    if (sel === '[data-mb-act="ok"]') return this.dataset.mbAct === "ok";
    if (sel === '[data-mb-act="cancel"]' || sel === '.qct-msgbox-foot [data-mb-act="cancel"]') return this.dataset.mbAct === "cancel";
    if (sel === ".qct-msgbox-backdrop") return this.classList.contains("qct-msgbox-backdrop");
    return false;
  }
  querySelector(sel) {
    for (const ch of this.children) {
      if (ch._matches(sel)) return ch;
      const hit = ch.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children) {
        if (ch._matches(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
}

const docListeners = {};
const winListeners = {};
const bodyEl = new FakeElement("body");
globalThis.document = {
  body: bodyEl,
  createElement: (tag) => new FakeElement(tag),
  querySelector: (sel) => bodyEl.querySelector(sel) || (curCanvas ? curCanvas.querySelector(sel) : null),
  querySelectorAll: (sel) => [...bodyEl.querySelectorAll(sel), ...(curCanvas ? curCanvas.querySelectorAll(sel) : [])],
  addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
  removeEventListener: (ev, fn) => {
    if (!docListeners[ev]) return;
    docListeners[ev] = docListeners[ev].filter((f) => f !== fn);
  },
  dispatchEvent: (ev) => {
    for (const fn of [...(docListeners[ev.type] || [])]) fn(ev);
  },
};
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = {
  location: { origin: "http://127.0.0.1:18085", href: "http://127.0.0.1:18085/" },
  addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); },
  removeEventListener: (ev, fn) => {
    if (!winListeners[ev]) return;
    winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
  },
  dispatchEvent: (ev) => {
    for (const fn of [...(winListeners[ev.type] || [])]) fn(ev);
  },
};
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };

const rtUrl = pathToFileURL(process.argv[1]).href;
const { ScreenRuntime, createScreenSharedState } = await import(rtUrl);

// 构造 3 子页测试配置（覆盖所有新能力）
const config = {
  vars: { unit: "U1", mw: "200", decision: "init", approve: "pending", note: "" },
  pages: [
    {
      name: "P1-Main",
      widgets: [
        { id: "btn_d1", type: "ctrl_button", title: "开弹窗1" },
        { id: "btn_d2", type: "ctrl_button", title: "开弹窗2" },
        { id: "btn_cb", type: "ctrl_button", title: "高危双分支" },
        { id: "btn_go2", type: "ctrl_button", title: "跳P2" },
        { id: "dlg1", type: "ctrl_dialog", title: "参数下发弹窗" },
        { id: "dlg1_mw", type: "ctrl_spinbox", title: "出力", parentId: "dlg1", style: { defaultValue: 260 } },
        { id: "dlg2", type: "ctrl_dialog", title: "快速审批弹窗" },
        { id: "p1_log", type: "ctrl_log", title: "主日志" },
      ],
    },
    {
      name: "P2-Detail",
      widgets: [
        { id: "p2_cmd", type: "ctrl_label", title: "跨页指令" },
        { id: "p2_back", type: "ctrl_button", title: "返回上一页" },
        { id: "p2_silent", type: "ctrl_button", title: "静默回写P1" },
      ],
    },
    {
      name: "P3-Emergency",
      widgets: [
        { id: "dlg3", type: "ctrl_dialog", title: "应急处置弹窗" },
        { id: "p3_log", type: "ctrl_log", title: "应急日志" },
      ],
    },
  ],
  interactions: [
    { sourceId: "btn_d1", signal: "onClick", slot: "open_dialog", targetId: "dlg1", params: { dialogParams: { decision: "editing_d1" } } },
    { sourceId: "btn_d2", signal: "onClick", slot: "open_dialog", targetId: "dlg2", params: {} },
    { sourceId: "dlg1", signal: "onAccept", slot: "set_var", targetId: "", params: { varName: "mw", value: "{{event.form.dlg1_mw}}" } },
    { sourceId: "dlg1", signal: "onAccept", slot: "call_page", targetId: "", params: { pageIndex: 1, switchToPage: true, action: "set_widget_value", targetWidgetId: "p2_cmd", value: "CMD:{{event.form.dlg1_mw}}", pageParams: { decision: "d1_accepted" } } },
    { sourceId: "dlg1", signal: "onReject", slot: "set_var", targetId: "", params: { varName: "decision", value: "d1_rejected" } },
    { sourceId: "dlg2", signal: "onActionButton", condition: { left: "{{event.buttonKey}}", op: "eq", right: "draft" }, slot: "set_var", targetId: "", params: { varName: "approve", value: "draft_saved" } },
    { sourceId: "dlg2", signal: "onActionButton", condition: { left: "{{event.buttonKey}}", op: "eq", right: "draft" }, slot: "close_dialog", targetId: "dlg2", params: { result: "close" } },
    { sourceId: "p2_back", signal: "onClick", slot: "page_back", targetId: "", params: { fallbackPageIndex: 0, returnParams: { note: "from_p2" } } },
    { sourceId: "p2_silent", signal: "onClick", slot: "call_page", targetId: "", params: { pageIndex: 0, switchToPage: false, action: "append_log", targetWidgetId: "p1_log", value: "SILENT_OK", pageParams: { note: "silent_updated" } } },
    {
      sourceId: "btn_cb",
      signal: "onClick",
      slot: "confirm_branch",
      targetId: "",
      params: {
        level: "danger",
        title: "紧急停机？",
        message: "确认切到P3并开弹窗",
        okText: "确认停机",
        cancelText: "取消保留",
        resultVar: "decision",
        logTargetId: "p1_log",
        onConfirm: [
          { slot: "call_page", targetId: "", params: { pageIndex: 2, switchToPage: true, action: "open_dialog", targetWidgetId: "dlg3", pageParams: { unit: "U1-EMG" } } },
        ],
        onCancel: [
          { slot: "set_var", targetId: "", params: { varName: "approve", value: "safe_cancelled" } },
        ],
      },
    },
  ],
};

const sharedState = createScreenSharedState(config);
let curPage = 0;
let curRt = null;
let curCanvas = null;

function mountPage(idx) {
  if (curRt) curRt.dispose();
  curPage = idx;
  curCanvas = new FakeElement("div");
  const pg = config.pages[idx];
  // 为当前页 ctrl_dialog 挂载真实 backdrop DOM
  for (const w of pg.widgets) {
    if (w.type === "ctrl_dialog") {
      const bd = new FakeElement("div");
      bd.className = "qct-dialog-backdrop";
      bd.dataset.dlgId = w.id;
      bd.hidden = true;
      curCanvas.appendChild(bd);
    }
  }
  curRt = new ScreenRuntime({
    config,
    widgets: pg.widgets,
    datasetsMap: {},
    canvasEl: curCanvas,
    interactive: true,
    sharedState,
    activePageIdx: idx,
    onSwitchScreenPage: (nextIdx) => {
      mountPage(nextIdx);
      curRt.flushPendingPageCalls();
    },
  });
}

mountPage(0);

// 1. 按钮 1 打开 dlg1 -> 写入参数 -> 取消走 onReject（留在 P1）
await curRt.emit("btn_d1", "onClick", {});
assert.equal(curRt.vars.decision, "editing_d1");
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg1"]').hidden, false);
await curRt.finishDialog("dlg1", "reject");
assert.equal(curPage, 0);
assert.equal(curRt.vars.decision, "d1_rejected");
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg1"]').hidden, true);

// 2. 同页叠层打开 dlg1 + dlg2，验证 zIndex 递升与 Esc 只关栈顶 dlg2
await curRt.emit("btn_d1", "onClick", {});
await curRt.emit("btn_d2", "onClick", {});
const z1 = Number(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg1"]').style.zIndex);
const z2 = Number(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg2"]').style.zIndex);
assert.ok(z2 > z1, `expected dlg2 zIndex(${z2}) > dlg1 zIndex(${z1})`);
window.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg2"]').hidden, true);
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg1"]').hidden, false);

// 3. dlg2 附加按钮 onActionButton(buttonKey="draft") 分流并自动关闭
await curRt.emit("btn_d2", "onClick", {});
await curRt.emit("dlg2", "onActionButton", { buttonKey: "draft", form: {} });
assert.equal(curRt.vars.approve, "draft_saved");
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg2"]').hidden, true);

// 4. dlg1 修改子表单值为 315 并点击确认 -> 触发 onAccept -> call_page 跳至 P2 并写 p2_cmd
await curRt.emit("dlg1_mw", "onChange", { value: 315 });
await curRt.finishDialog("dlg1", "accept");
assert.equal(curPage, 1);
assert.equal(curRt.vars.mw, "315");
assert.equal(curRt.vars.decision, "d1_accepted");
assert.equal(curRt.widgetValues.p2_cmd, "CMD:315");

// 5. 在 P2 静默回写 P1 日志与变量（不切页），再 page_back 返回 P1 验证无损保态
await curRt.emit("p2_silent", "onClick", {});
assert.equal(curPage, 1);
assert.equal(curRt.vars.note, "silent_updated");
assert.ok((sharedState.widgetLogs.p1_log || []).some((l) => String(l.text || l).includes("SILENT_OK")));

await curRt.emit("p2_back", "onClick", {});
assert.equal(curPage, 0);
assert.equal(curRt.vars.note, "from_p2");
assert.equal(curRt.vars.mw, "315");

// 6. confirm_branch 取消分支（danger 默认聚焦取消按钮）
const pCancel = curRt.emit("btn_cb", "onClick", {});
await Promise.resolve();
const msgMask1 = document.querySelector(".qct-msgbox-backdrop");
assert.ok(msgMask1, "confirm_branch modal should be mounted");
assert.equal(globalThis.__lastFocused?.dataset?.mbAct, "cancel", "danger confirm_branch must focus cancel button by default");
msgMask1.querySelector('[data-mb-act="cancel"]').click();
await pCancel;
assert.equal(curPage, 0);
assert.equal(curRt.vars.decision, "rejected");
assert.equal(curRt.vars.approve, "safe_cancelled");

// 7. confirm_branch 确认分支 -> 跨页跳至 P3 并自动打开 dlg3
const pConfirm = curRt.emit("btn_cb", "onClick", {});
await Promise.resolve();
const msgMask2 = document.querySelector(".qct-msgbox-backdrop");
assert.ok(msgMask2, "second confirm_branch modal should be mounted");
msgMask2.querySelector('[data-mb-act="ok"]').click();
await pConfirm;
assert.equal(curPage, 2);
assert.equal(curRt.vars.unit, "U1-EMG");
assert.equal(curCanvas.querySelector('.qct-dialog-backdrop[data-dlg-id="dlg3"]').hidden, false);

console.log("NODE_QT_RUNTIME_PASS");
"""
    res = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(ROOT / "frontend" / "js" / "screen_runtime.js")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Node runtime test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "NODE_QT_RUNTIME_PASS" in res.stdout


def test_demo_dashboard_and_manual_and_standalone_website() -> None:
    """验证新示范大屏已幂等落库、说明书收录应用案例演示步骤、独立站运行态接入跨页共享状态。"""
    with TestClient(app) as client:
        # 1. 验证示范大屏已落库且包含 3 子页、多弹窗与全部新槽
        dashes = client.get("/api/dashboards").json()
        hit = next((d for d in dashes if d.get("code") == "bi_v24_qt_multipage_dialog_demo"), None)
        assert hit is not None, "示范大屏 bi_v24_qt_multipage_dialog_demo 未落库"
        detail = client.get(f"/api/dashboards/{hit['id']}").json()
        cfg = detail["config"]
        pages = cfg.get("pages") or []
        assert len(pages) == 3, f"期望 3 个子页，实际 {len(pages)}"
        all_widgets = [w for pg in pages for w in (pg.get("widgets") or [])]
        dialogs = [w for w in all_widgets if w.get("type") == "ctrl_dialog"]
        assert len(dialogs) == 3, f"期望 3 个 ctrl_dialog，实际 {len(dialogs)}"
        slots = {ix.get("slot") for ix in (cfg.get("interactions") or [])}
        for required_slot in ("open_dialog", "close_dialog", "switch_screen_page", "page_back", "call_page", "confirm_branch"):
            assert required_slot in slots, f"示范大屏缺少槽动作 {required_slot}"

        # 2. 验证使用说明书包含类 Qt 多页互调与案例演示章节
        manual = client.get("/static/manual_data.json").json()
        all_ids = {it.get("id") for grp in manual for it in (grp.get("items") or [])}
        assert "screen-qt-multipage-dialog" in all_ids
        assert "ind-qt-multipage-dialog-case" in all_ids
        manual_txt = json.dumps(manual, ensure_ascii=False)
        assert "bi_v24_qt_multipage_dialog_demo" in manual_txt
        assert "confirm_branch" in manual_txt

    # 3. 验证独立站渲染 HTML 导出跨页共享状态与挂起调用派发
    html_out = render_published_site_html(
        {"id": 999, "name": "QtDemoSite", "code": "qt_demo_site", "config": {"site": {"title": "QtDemo"}, "nav": []}},
        standalone=False,
    )
    assert "createScreenSharedState" in html_out
    assert "flushPendingPageCalls" in html_out


def test_design_mode_dialogs_hidden_by_default_and_isolated_on_focus() -> None:
    """真运行 renderScreenWithContainers(designMode=true)：默认收起所有弹窗不遮挡主画布；聚焦单个弹窗时仅挂载该弹窗与聚焦遮罩。"""
    script = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...xs) { xs.forEach((x) => x && this._set.add(x)); }
  remove(...xs) { xs.forEach((x) => this._set.delete(x)); }
  contains(x) { return this._set.has(x); }
}

class FakeEl {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._listeners = {};
    this._innerHTML = "";
  }
  get className() { return [...this.classList._set].join(" "); }
  set className(v) {
    this.classList = new FakeClassList();
    String(v || "").split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) { this._innerHTML = String(v ?? ""); }
  appendChild(el) { el.parentNode = this; this.children.push(el); return el; }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); }
  dispatchEvent(ev) { for (const fn of [...(this._listeners[ev.type] || [])]) fn(ev); }
  querySelector(sel) {
    if (sel.startsWith(":scope > .bi-widget[data-wid=")) {
      const m = sel.match(/data-wid="([^"]+)"/);
      return this.children.find((c) => c.classList.contains("bi-widget") && m && c.dataset.wid === m[1]) || null;
    }
    if (sel === ":scope > .bi-widget-body") {
      return this.children.find((c) => c.classList.contains("bi-widget-body")) || null;
    }
    if (sel === ".bi-dlg-design-mask") {
      return this.children.find((c) => c.classList.contains("bi-dlg-design-mask")) || null;
    }
    return null;
  }
}

globalThis.document = { createElement: (t) => new FakeEl(t) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { location: { origin: "http://127.0.0.1:18085", href: "http://127.0.0.1:18085/" } };

const { renderScreenWithContainers } = await import(pathToFileURL(process.argv[1]).href);

const widgets = [
  { id: "tbl_main", type: "table", title: "主画面台账" },
  { id: "dlg_a", type: "ctrl_dialog", title: "弹窗A", style: { showFooter: true, okText: "确定A", cancelText: "取消A" } },
  { id: "dlg_a_inp", type: "ctrl_input", title: "输入A", parentId: "dlg_a" },
  { id: "dlg_b", type: "ctrl_dialog", title: "弹窗B", style: { showFooter: true, okText: "确定B", cancelText: "取消B" } },
];

const mkNode = (w) => {
  const el = new FakeEl("div");
  el.className = "bi-widget";
  el.dataset.wid = w.id;
  const body = new FakeEl("div");
  body.className = "bi-widget-body";
  el.appendChild(body);
  return el;
};

// 1. 默认 activeDesignDialogId = null -> 只挂载主画面组件，所有弹窗收起，无遮罩
const canvas1 = new FakeEl("div");
renderScreenWithContainers(canvas1, widgets, mkNode, { designMode: true, activeDesignDialogId: null });
const mountedIds1 = canvas1.children.map((c) => c.dataset.wid).filter(Boolean);
assert.deepEqual(mountedIds1, ["tbl_main"]);
assert.equal(canvas1.querySelector(".bi-dlg-design-mask"), null);

// 2. 聚焦编辑 dlg_a -> 仅显示 tbl_main + 聚焦遮罩 + dlg_a（dlg_b 保持隐藏），且点击遮罩可退出
let exited = false;
const canvas2 = new FakeEl("div");
renderScreenWithContainers(canvas2, widgets, mkNode, {
  designMode: true,
  activeDesignDialogId: "dlg_a",
  onExitDesignDialog: () => { exited = true; },
});
const mountedIds2 = canvas2.children.map((c) => c.dataset.wid).filter(Boolean);
assert.deepEqual(mountedIds2, ["tbl_main", "dlg_a"]);
const mask = canvas2.querySelector(".bi-dlg-design-mask");
assert.ok(mask, "聚焦编辑弹窗时应挂载半透明聚焦遮罩");
const dlgNode = canvas2.querySelector(':scope > .bi-widget[data-wid="dlg_a"]');
assert.ok(dlgNode.classList.contains("is-design-dialog-active"));
assert.equal(dlgNode.style.zIndex, "500");
mask.dispatchEvent({ type: "mousedown", target: mask, stopPropagation() {} });
assert.equal(exited, true);

console.log("DESIGN_DIALOG_ISOLATION_PASS");
"""
    res = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(ROOT / "frontend" / "js" / "screen_runtime.js")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Design dialog isolation test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "DESIGN_DIALOG_ISOLATION_PASS" in res.stdout


def test_custom_memory_vars_twoway_binding_global_bus_and_watch_live_node() -> None:
    """真运行 ScreenRuntime + getGlobalMemoryBus：校验双作用域(screen/global)、零连线 bindVar 双向同步、inc/toggle/push/batch/reset 运算与 __var__.onVarChange 监听。"""
    script = r"""
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

globalThis.document = { createElement: () => ({}), querySelector: () => null };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const sessStore = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (sessStore.has(k) ? sessStore.get(k) : null),
  setItem: (k, v) => sessStore.set(k, String(v)),
  removeItem: (k) => sessStore.delete(k),
};
globalThis.window = {
  location: { origin: "http://127.0.0.1:18085", href: "http://127.0.0.1:18085/" },
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };

const { ScreenRuntime, createScreenSharedState, getGlobalMemoryBus } = await import(pathToFileURL(process.argv[1]).href);
getGlobalMemoryBus().clearAll();

const cfgA = {
  vars: { target_mw: 220, enabled: false, tags: ["init"], cfg: { limit: 300 } },
  varSchema: [
    { name: "target_mw", type: "number", scope: "screen", defaultValue: 220 },
    { name: "enabled", type: "boolean", scope: "screen", defaultValue: false },
    { name: "tags", type: "json", scope: "screen", defaultValue: ["init"] },
    { name: "cfg", type: "json", scope: "screen", defaultValue: { limit: 300 } },
    { name: "operator_shift", type: "string", scope: "global", defaultValue: "早班A", persist: true },
  ],
  widgets: [
    { id: "w_slider", type: "ctrl_slider", style: { bindVar: "target_mw", bindMode: "two_way", defaultValue: 220 } },
    { id: "w_lcd", type: "ctrl_lcd", style: { bindVar: "target_mw", bindMode: "read", defaultValue: 220 } },
    { id: "w_led", type: "ctrl_led", style: { status: "ok" } },
    { id: "w_shift_a", type: "ctrl_input", style: { bindVar: "global.operator_shift", bindMode: "two_way" } },
    { id: "btn_inc", type: "ctrl_button" },
    { id: "btn_tog", type: "ctrl_button" },
    { id: "btn_push", type: "ctrl_button" },
    { id: "btn_batch", type: "ctrl_button" },
    { id: "btn_reset", type: "ctrl_button" },
  ],
  interactions: [
    { sourceId: "btn_inc", signal: "onClick", slot: "set_var", params: { varName: "target_mw", op: "inc", value: "110" } },
    { sourceId: "btn_tog", signal: "onClick", slot: "set_var", params: { varName: "enabled", op: "toggle" } },
    { sourceId: "btn_push", signal: "onClick", slot: "set_var", params: { varName: "tags", op: "push", value: "peak" } },
    { sourceId: "btn_batch", signal: "onClick", slot: "batch_set_var", params: { values: { "cfg.limit": 350, "global.operator_shift": "夜班C" } } },
    { sourceId: "btn_reset", signal: "onClick", slot: "reset_vars", params: { includeGlobal: false } },
    { sourceId: "__var__", signal: "onVarChange", condition: { left: "{{event.value}}", op: "gt", right: "320" }, slot: "set_widget_value", targetId: "w_led", params: { watchVar: "target_mw", value: "warn" } },
    { sourceId: "__var__", signal: "onVarChange", condition: { left: "{{event.value}}", op: "lte", right: "320" }, slot: "set_widget_value", targetId: "w_led", params: { watchVar: "target_mw", value: "ok" } },
  ],
};

// 大屏 B（独立大屏，通过 global 作用域与大屏 A 实时互通）
const cfgB = {
  vars: {},
  varSchema: [{ name: "operator_shift", type: "string", scope: "global", defaultValue: "早班A", persist: true }],
  widgets: [
    { id: "w_shift_b", type: "ctrl_label", style: { bindVar: "global.operator_shift", bindMode: "read" } },
    { id: "b_log", type: "ctrl_log" },
  ],
  interactions: [
    { sourceId: "__var__", signal: "onVarChange", slot: "append_log", targetId: "b_log", params: { watchVar: "global.operator_shift", text: "跨屏收到班组={{event.value}}" } },
  ],
};

const rtA = new ScreenRuntime({ config: cfgA, widgets: cfgA.widgets, sharedState: createScreenSharedState(cfgA), interactive: true });
const rtB = new ScreenRuntime({ config: cfgB, widgets: cfgB.widgets, sharedState: createScreenSharedState(cfgB), interactive: true });

// 1. 零连线双向绑定：修改滑块 w_slider -> target_mw 更新 -> 只读 w_lcd 同步更新
await rtA.emit("w_slider", "onChange", { value: 260 });
assert.equal(rtA.getVar("target_mw"), 260);
assert.equal(rtA.widgetValues.w_lcd, 260);

// 2. 数值加减 inc (+110 -> 370) 触发 __var__.onVarChange (>320) 自动切 w_led = "warn"
await rtA.emit("btn_inc", "onClick", {});
assert.equal(rtA.getVar("target_mw"), 370);
assert.equal(rtA.widgetValues.w_lcd, 370);
assert.equal(rtA.widgetValues.w_led, "warn");

// 3. 布尔翻转 toggle 与列表追加 push
await rtA.emit("btn_tog", "onClick", {});
assert.equal(rtA.getVar("enabled"), true);
await rtA.emit("btn_push", "onClick", {});
assert.deepEqual(rtA.getVar("tags"), ["init", "peak"]);

// 4. 批量写深层路径 cfg.limit + 全局跨屏变量 global.operator_shift -> 独立大屏 B 实时同步并触发 onVarChange
await rtA.emit("btn_batch", "onClick", {});
assert.equal(rtA.resolveTemplate("{{vars.cfg.limit}}|{{global.operator_shift}}"), "350|夜班C");
assert.equal(rtB.getVar("global.operator_shift"), "夜班C");
assert.equal(rtB.widgetValues.w_shift_b, "夜班C");
assert.ok((rtB.widgetLogs.b_log || []).some((l) => String(l.text).includes("跨屏收到班组=夜班C")));
assert.ok(sessStore.has("report_global_mem_vars_v1"), "global persist var should sync to sessionStorage");

// 5. reset_vars 重置本屏变量为初值 (220) -> 触发 onVarChange (<=320) 恢复 w_led = "ok"，且不破坏 global 变量
await rtA.emit("btn_reset", "onClick", {});
assert.equal(rtA.getVar("target_mw"), 220);
assert.equal(rtA.widgetValues.w_led, "ok");
assert.equal(rtB.getVar("global.operator_shift"), "夜班C");

rtA.dispose();
rtB.dispose();
console.log("MEM_VARS_BUS_PASS");
"""
    res = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(ROOT / "frontend" / "js" / "screen_runtime.js")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert res.returncode == 0, f"Memory vars runtime test failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"
    assert "MEM_VARS_BUS_PASS" in res.stdout
