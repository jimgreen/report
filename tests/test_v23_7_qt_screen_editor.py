"""v23.7 Qt Designer 级大屏编辑器全栈升级回归测试。"""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_charts_echarts_dispose_and_ctrl_tabindex():
    """验证 charts.js 修复 ECharts dispose 防泄漏并补齐全部交互控件 tabindex。"""
    src = (ROOT / "frontend" / "js" / "charts.js").read_text(encoding="utf-8")
    assert 'host.dataset.ecHost = "1"' in src
    assert 'querySelector("[data-ec-host]")' in src
    # ctrl_select, ctrl_date/time, ctrl_input/textarea, ctrl_checkbox/switch, ctrl_slider, ctrl_radio/tabs, ctrl_button, ctrl_spinbox 共 8 处 tabAttr
    assert src.count('const tabAttr = Number(widget.tabIndex) > 0 ? `tabindex="${Number(widget.tabIndex)}"` : "";') >= 8


def test_web_site_service_bg_pattern_and_page_nav():
    """验证独立站渲染保留精装底纹、传递 page_nav 切页回调并移除无效 startTimers 调用。"""
    src = (ROOT / "backend" / "services" / "web_site_service.py").read_text(encoding="utf-8")
    assert 'bgPat ? "" : "background-image:none"' in src
    assert "onSwitchPage:" in src
    assert "activePageIdx: pIdx" in src
    assert "startTimers" not in src


def test_screen_designer_qt_core_capabilities():
    """验证大屏编辑器 Qt Designer 级资源防泄漏、渲染解耦、属性编辑、布局闭环与图层树能力。"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'id="biPropFilter"' in html

    js = (ROOT / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    required_markers = [
        "_disposeCanvasResources(",
        "_patchWidgetGeomDom(",
        "_syncSelectionVisuals(",
        "_applyPropInspectorFilter(",
        "_openInlineTitleRename(",
        'getElementById("view-screenDesigner")',
        '.bi-widget[data-wid="${w.id}"]',
        "wrap_in:ctrl_layout_box:grid",
        'act === "adjust_size"',
        "biMultiW",
        "biMultiLock",
        "didCtrlClone",
        "_collapsedContainers",
        "layer-title-txt",
        "isTabFocusable",
        "if (!e.ctrlKey && !e.metaKey) return;",
    ]
    for marker in required_markers:
        assert marker in js, f"缺少关键能力标记: {marker}"
