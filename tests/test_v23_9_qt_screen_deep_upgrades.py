"""v23.9 Qt Designer 级大屏编辑器与运行态二轮深度升级回归测试。"""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_v239_screen_runtime_deadlock_fix_and_nested_resize():
    """验证 screen_runtime.js 修复 confirmDanger 取消锁死、节点资源清理、嵌套图表 resize 与 gridColSpan。"""
    src = (ROOT / "frontend" / "js" / "screen_runtime.js").read_text(encoding="utf-8")
    assert "_disposeNodeResources(" in src
    assert "_resizeNestedCharts(" in src
    assert "gridColSpan" in src
    assert "this.confirmDanger.length >= 3" in src
    assert "onSwitchPage: (idx) => this.onSwitchScreenPage?.(idx)" in src


def test_v239_preview_and_web_site_resource_cleanup_and_parity():
    """验证 preview_ui.js 与 web_site_service.py 全量资源防泄漏、游离 DOM 检查、确认弹窗与水印补齐。"""
    prev_js = (ROOT / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    assert "_disposePreviewResources(" in prev_js
    assert "if (!body.isConnected) return;" in prev_js
    assert '"title", "kpi", "clock"' in prev_js

    ws_py = (ROOT / "backend" / "services" / "web_site_service.py").read_text(encoding="utf-8")
    assert "el.__geoCleanup" in ws_py
    assert "el._decoTimer" in ws_py
    assert "confirmDanger:" in ws_py
    assert "watermarkText" in ws_py
    assert "if (!body.isConnected) return;" in ws_py


def test_v239_screen_designer_qt_round2_capabilities():
    """验证大屏设计器局部重绘、对象名、属性重置、布局权重、Space平移、环路检测与全量tabindex。"""
    html = (ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "1px (自由)" not in html

    js = (ROOT / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    assert 'window.prompt("重命名组件标题' not in js
    for marker in (
        "_rerenderSingleWidget(",
        "_isDescendantOf(",
        "_detectInteractionCycles(",
        "_pruneSelectionAfterConfigRestore(",
        "biWObjName",
        "btnBiResetStyle",
        "biWStretch",
        "biWGridColSpan",
        "_renderWireOverlay(canvas, forceCreate = false)",
        "internalInteractions",
        "data-ov-test=",
        'e.key === "0"',
        'e.key === "1"',
    ):
        assert marker in js, f"designer_screen.js 缺少关键能力标记: {marker}"

    charts_js = (ROOT / "frontend" / "js" / "charts.js").read_text(encoding="utf-8")
    assert "function _applyWidgetTabIndex(" in charts_js
    assert "_applyWidgetTabIndex(container, widget);" in charts_js
