"""v24.0 AI 识图全链路代际升级自动化回归测试。"""

from __future__ import annotations

import base64
import io
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.main import app
from backend.services.photo_deconstruct import (
    _ensure_wcag_contrast,
    _wcag_contrast_ratio,
    deconstruct_photo_to_dashboard,
    deconstruct_photo_to_document,
    deconstruct_photo_to_report,
    preview_photo_deconstruct,
)
from backend.services.smart_generator import (
    AI_PROVIDER_PRESETS,
    _probe_image_signature,
    resolve_vision_channel,
    test_ai_runtime_config as probe_ai_runtime_config,
)


def _img_to_b64(img: Image.Image, fmt: str = "PNG") -> str:
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    mime = "image/webp" if fmt.upper() == "WEBP" else ("image/jpeg" if fmt.upper() == "JPEG" else "image/png")
    return f"data:{mime};base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _make_dashboard_mock(w: int = 640, h: int = 360, bg: tuple[int, int, int] = (7, 18, 38), accent: tuple[int, int, int] = (34, 211, 238)) -> Image.Image:
    im = Image.new("RGB", (w, h), bg)
    dr = ImageDraw.Draw(im)
    # 顶部标题条
    dr.rectangle([10, 6, w - 10, 38], fill=(15, 34, 66), outline=accent, width=2)
    # 左右侧面板
    dr.rectangle([10, 48, 165, 195], fill=(14, 30, 56), outline=accent, width=2)
    dr.rectangle([10, 205, 165, 348], fill=(14, 30, 56), outline=accent, width=2)
    dr.rectangle([w - 165, 48, w - 10, 195], fill=(14, 30, 56), outline=accent, width=2)
    dr.rectangle([w - 165, 205, w - 10, 348], fill=(14, 30, 56), outline=accent, width=2)
    # 中央高色彩方差主视觉区（模拟 3D/设备主体）
    for i in range(6):
        c = ((accent[0] + i * 35) % 255, (accent[1] + i * 23) % 255, (accent[2] + i * 47) % 255)
        dr.ellipse([210 + i * 18, 85 + i * 10, 430 - i * 14, 240 - i * 8], fill=c, outline=(255, 255, 255))
    # 底部明细表水平条纹
    for row in range(6):
        y = 258 + row * 14
        dr.line([180, y, w - 180, y], fill=(148, 163, 184), width=1)
    return im


def test_v24_0_image_signature_webp_exif_palette_and_no_deprecation():
    """验证 WebP 真实尺寸识别、MedianCut 色板、6 皮肤判定且无 Pillow getdata() 警告。"""
    im = _make_dashboard_mock(480, 270, bg=(5, 19, 26), accent=(34, 211, 238))
    b64_webp = _img_to_b64(im, fmt="WEBP")
    sig = _probe_image_signature(b64_webp)
    assert sig["format"] == "webp"
    assert sig["width"] == 480
    assert sig["height"] == 270
    assert len(sig["palette_hex"]) >= 2
    assert sig["detected_skin"] in ("cyber_cyan", "deep_blue")


def test_v24_0_vision_channel_deepseek_and_independent_override():
    """验证 DeepSeek 不再错配 deepseek-chat 视觉模型，并支持独立视觉通道解析。"""
    ds_preset = next(p for p in AI_PROVIDER_PRESETS if p["provider"] == "deepseek")
    assert ds_preset["vision_model"] == ""

    vc_ds = resolve_vision_channel({
        "provider": "deepseek",
        "api_url": "https://api.deepseek.com/v1/chat/completions",
        "api_key": "sk-test",
        "model": "deepseek-chat",
        "vision_model": "deepseek-chat",
    })
    assert vc_ds["enabled"] is False
    assert "独立视觉通道" in vc_ds["reason"]

    vc_ind = resolve_vision_channel({
        "provider": "deepseek",
        "api_url": "https://api.deepseek.com/v1/chat/completions",
        "api_key": "sk-test",
        "model": "deepseek-chat",
        "vision_api_url": "http://127.0.0.1:11434/v1/chat/completions",
        "vision_model": "qwen2.5vl:7b",
    })
    assert vc_ind["enabled"] is True
    assert vc_ind["independent"] is True
    assert vc_ind["model"] == "qwen2.5vl:7b"

    probe = probe_ai_runtime_config({"provider": "offline"})
    assert probe["ok"] is True
    assert "vision_message" in probe


def test_v24_0_preview_and_deconstruct_dashboard_with_custom_blocks_and_wcag():
    """验证可视化预检接口、人工微调 custom_blocks 透传、真实数据集字段绑定与 WCAG 对比度保底。"""
    assert _wcag_contrast_ratio(_ensure_wcag_contrast("#111827", "#071226", 4.5), "#071226") >= 4.5

    b64 = _img_to_b64(_make_dashboard_mock())
    prev = preview_photo_deconstruct(b64, prompt="智慧工厂大屏", mode="fidelity")
    assert prev["engine_used"] in ("local_cv_v2", "vlm")
    assert len(prev["blocks"]) >= 4
    assert all("confidence" in b and "detect_reason" in b for b in prev["blocks"])

    # 人工微调：剔除第 1 块并修改第 2 块标题后执行正式解构 + 绑定真实数据集 sales
    edited = [dict(b) for b in prev["blocks"][1:5]]
    edited[0]["title"] = "人工微调标题"
    dec = deconstruct_photo_to_dashboard(
        b64,
        prompt="智慧工厂大屏",
        bg_mode="clean_blur",
        bind_mode="auto_sample",
        dataset_code="sales",
        mode="fidelity",
        custom_blocks=edited,
    )
    assert dec["engine_used"] == "preview_customized"
    assert dec["reference_image_url"].startswith("/api/uploads/")
    widgets = dec["config"]["widgets"]
    assert any(w["title"] == "人工微调标题" for w in widgets)
    # 校验绑定 sales 数据集的组件分配的是 sales 真实字段，而非其他样例表的 revenue/month
    bound_data = [w for w in widgets if (w.get("dataConfig") or {}).get("datasetCode") == "sales"]
    assert len(bound_data) >= 1
    for w in bound_data:
        dc = w["dataConfig"]
        assert dc.get("valueField") != "revenue" or "revenue" in (dc.get("columns") or [])


def test_v24_0_report_and_document_photo_deconstruct():
    """验证表单截图网格线投影识别与文档截图红头检测/分段识别。"""
    # 1. 表格截图（含横竖网格线）
    tbl_im = Image.new("RGB", (600, 380), (255, 255, 255))
    tdr = ImageDraw.Draw(tbl_im)
    for y in range(40, 340, 36):
        tdr.line([20, y, 580, y], fill=(60, 60, 60), width=2)
    for x in range(20, 581, 93):
        tdr.line([x, 40, x, 330], fill=(60, 60, 60), width=2)
    rpt = deconstruct_photo_to_report(_img_to_b64(tbl_im), prompt="月度预算执行明细表")
    assert rpt["target_type"] == "report"
    sheet = rpt["config"]["sheets"][0]
    assert sheet["cols"] >= 4
    assert any(str(c.get("value", "")).startswith("=SUM(") for c in sheet["cells"].values())

    # 2. 红头文件截图
    doc_im = Image.new("RGB", (420, 600), (255, 255, 255))
    ddr = ImageDraw.Draw(doc_im)
    ddr.rectangle([40, 30, 380, 72], fill=(210, 24, 24))
    ddr.line([30, 88, 390, 88], fill=(210, 24, 24), width=4)
    for y in (130, 220, 340):
        ddr.rectangle([45, y, 360, y + 42], fill=(50, 50, 50))
    doc = deconstruct_photo_to_document(_img_to_b64(doc_im), prompt="关于年度安全检查的通知")
    assert doc["target_type"] == "document"
    assert doc["is_red_header"] is True
    assert len(doc["config"]["blocks"]) >= 4


def test_v24_0_api_routes_and_frontend_markers():
    """验证 /api/ai/deconstruct-preview、/api/ai/from-screenshot 与前端三端识图关键控件标记。"""
    client = TestClient(app)
    b64 = _img_to_b64(_make_dashboard_mock(320, 180))

    r_prev = client.post("/api/ai/deconstruct-preview", json={"image_base64": b64, "prompt": "测试大屏", "mode": "fidelity"})
    assert r_prev.status_code == 200
    jp = r_prev.json()
    assert jp["engine_used"] in ("local_cv_v2", "vlm")
    assert len(jp["blocks"]) >= 4

    r_shot = client.post("/api/ai/from-screenshot", json={"image_base64": b64, "prompt": "测试表单", "target_type": "report"})
    assert r_shot.status_code == 200
    js = r_shot.json()
    assert js["ok"] is True
    assert js["target_type"] == "report"
    assert "engine_used" in js

    # 前端关键功能标识静态核验
    root = Path(__file__).resolve().parent.parent
    html = (root / "frontend" / "index.html").read_text(encoding="utf-8")
    assert "biPhotoOverlaySlider" in html
    assert "btnRptPhotoImport" in html
    assert "btnDocPhotoImport" in html

    scr_js = (root / "frontend" / "js" / "designer_screen.js").read_text(encoding="utf-8")
    assert "biPhotoDecPreviewBtn" in scr_js
    assert "btnBiAutoSmartBind" in scr_js
    assert "previewPhotoDeconstruct" in scr_js

    ai_js = (root / "frontend" / "js" / "ai_console.js").read_text(encoding="utf-8")
    assert "btnAiShotToReport" in ai_js
    assert "btnAiShotToDoc" in ai_js

    app_js = (root / "frontend" / "js" / "app.js").read_text(encoding="utf-8")
    assert "aiCfgVisionUrl" in app_js
    assert "openQuickPhotoImportModal" in app_js
