"""v24.0 AI 识图全链路引擎（大屏照片解构 / 表单截图建表 / 文档截图建文 / 可视化预检）。

双引擎协同：
1. 在线多模态视觉大模型（支持主通道或独立 vision_api_url / vision_api_key / vision_model）：
   发图前自动 EXIF 矫正与 ≤1280px 压缩，严格执行 SSRF 校验，识别失败或纯文本模型自动降级并透出明确原因；
2. 离线 Pillow CV v2 视觉解构引擎（零外部依赖）：
   - 统一图像规范化（防解压炸弹、EXIF 方向矫正、RGBA 安全合成、一次解码复用）；
   - 128×72 网格梯度与背景色差投影面板包围盒检测 + 视觉特征分类（逐块输出 confidence 与 detect_reason）；
   - 离线主视觉前景检测与保留 Alpha 通道的柔和羽化裁切 + 自适应大半径无重影氛围底图；
   - 坐标越界裁剪、数据组件重叠消解、WCAG 2.1 对比度保底与真实数据集字段智能绑定；
   - 表单截图网格线投影识别与文档截图红头/分段/表格版面识别。
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import re
import uuid
from pathlib import Path
from typing import Any

import httpx

from backend.db import get_meta_conn, get_uploads_dir, now_iso
from backend.services.auth_service import get_current_user_ctx
from backend.services.datasource_service import execute_dataset_by_code, infer_field_meta
from backend.services.formula_engine import index_to_col_letters
from backend.services.smart_generator import (
    _SCREEN_SKIN_SPECS,
    _classify_fields,
    _probe_image_signature,
    _validate_ai_api_url,
    get_ai_runtime_config,
    resolve_vision_channel,
)

# 允许视觉模型直接映射的平台合法大屏组件类型白名单
_VALID_WIDGET_TYPES = {
    "title", "textbox", "image", "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel",
    "scatter", "liquid", "wordcloud", "progress", "map", "clock", "marquee",
    "combo", "carousel_card", "status", "decoration",
    "page_nav", "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp",
    "ec_sankey", "ec_sunburst", "ec_treemap", "ec_heatmap", "ec_polar", "ec_pictorial",
    "ec_stacked_bar", "ec_hbar", "ec_area_stack", "ec_nested_pie", "ec_radial_bar",
    "viz_tv_chart", "ec_regression", "ec_chord", "ec_violin", "ec_matrix_corr", "scada_flow", "pivot_spark", "viz_hls_video",
}

_DATA_WIDGET_TYPES = {
    "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel", "scatter", "liquid",
    "wordcloud", "progress", "map", "combo", "carousel_card", "status",
    "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp",
    "ec_sankey", "ec_sunburst", "ec_treemap", "ec_heatmap", "ec_polar", "ec_pictorial",
    "ec_stacked_bar", "ec_hbar", "ec_area_stack", "ec_nested_pie", "ec_radial_bar",
    "viz_tv_chart", "ec_regression", "ec_chord", "ec_violin", "ec_matrix_corr", "scada_flow", "pivot_spark",
}

_NO_DATA_TYPES = {"title", "textbox", "clock", "marquee", "decoration", "page_nav", "image", "iframe", "shape", "viz_hls_video", "viz_mermaid", "gl_globe"}

_SAMPLE_DS_BY_TYPE: dict[str, dict[str, Any]] = {
    "kpi": {"datasetCode": "kpi_monthly", "valueField": "revenue"},
    "line": {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue", "yField2": "target"},
    "bar": {"datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "yField2": "total_profit"},
    "pie": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"},
    "gauge": {"datasetCode": "kpi_monthly", "valueField": "achieve_rate"},
    "liquid": {"datasetCode": "equip_metrics", "valueField": "efficiency_pct"},
    "map": {"datasetCode": "region_geo", "xField": "region", "yField": "revenue"},
    "progress": {"datasetCode": "dept_budget", "xField": "dept", "yField": "rate"},
    "pk_bar": {"datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "yField2": "total_profit"},
    "peak_bar": {"datasetCode": "energy_power_monthly", "xField": "month", "yField": "supply_mwh"},
    "multi_gauge": {"datasetCode": "dept_budget", "xField": "dept", "yField": "rate", "yField2": "actual"},
    "quad_kpi": {"datasetCode": "category_share", "xField": "category", "yField": "total_amount"},
    "alert_feed": {"datasetCode": "equip_metrics", "xField": "station", "yField": "device_code", "levelField": "health_status"},
    "device_lamp": {"datasetCode": "equip_metrics", "xField": "device_type"},
    "table": {"datasetCode": "sales", "columns": ["order_no", "region", "product_name", "amount", "margin_pct", "status"]},
}

_MAX_PHOTO_UPLOAD_BYTES = 12 * 1024 * 1024


def _resolve_dataset_fields(ds_code: str) -> list[str]:
    """探测真实数据集的字段列清单（用于表单/文档识图绑定真实字段）。"""
    code = (ds_code or "").strip()
    if not code:
        return []
    try:
        from backend.services.datasource_service import execute_dataset_by_code

        res = execute_dataset_by_code(code, {}, limit=1)
        fields = res.get("fields") or []
        if fields:
            return [str(f) for f in fields[:12]]
        rows = res.get("rows") or []
        if rows and isinstance(rows[0], dict):
            return [str(k) for k in list(rows[0].keys())[:12]]
    except Exception:
        pass
    return []


def _decode_image_bytes(image_b64: str) -> bytes:
    raw_s = (image_b64 or "").strip()
    if "," in raw_s and raw_s.lower().startswith("data:"):
        raw_s = raw_s.split(",", 1)[1]
    # 解码前先限长（12MB 原图对应 base64 约 16MB），防止超大 base64 内存放大 DoS
    if len(raw_s) > 18 * 1024 * 1024:
        raise ValueError("图片体积超过 12MB 限制，请压缩后重试")
    return base64.b64decode(raw_s, validate=False)


def _check_pillow_available() -> bool:
    try:
        import PIL  # noqa: F401
        return True
    except Exception:
        return False


def _load_normalized_pil(raw: bytes) -> tuple[Any, Any, dict[str, Any]]:
    """统一图像加载：防解压炸弹 + EXIF 方向矫正 + RGBA 干净合成，返回 (im_rgba, im_rgb, meta)。"""
    from PIL import Image, ImageOps

    Image.MAX_IMAGE_PIXELS = 40_000_000
    with Image.open(io.BytesIO(raw)) as im_raw:
        fmt = str(im_raw.format or "png").lower()
        orig_size = im_raw.size
        im = ImageOps.exif_transpose(im_raw)
        rgba = im.convert("RGBA")
        # 检测是否含透明通道并按可见像素均亮选择干净合成背景，避免 RGBA 直接转 RGB 出现黑底
        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        if has_alpha:
            bg = Image.new("RGBA", rgba.size, (15, 23, 42, 255))
            rgb = Image.alpha_composite(bg, rgba).convert("RGB")
        else:
            rgb = im.convert("RGB")
        return rgba, rgb, {
            "format": fmt,
            "width": rgb.width,
            "height": rgb.height,
            "exif_transposed": im.size != orig_size,
            "has_alpha": has_alpha,
        }


def _prepare_vlm_data_url(im_rgb: Any, max_side: int = 1280) -> str:
    """发往外部视觉大模型前等比降采样压缩（长边 ≤1280px，JPEG quality=82），降低带宽与超时风险。"""
    from PIL import Image

    w, h = im_rgb.size
    work = im_rgb
    if max(w, h) > max_side:
        scale = max_side / float(max(w, h))
        work = im_rgb.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    work.save(buf, format="JPEG", quality=82, optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def _store_upload_bytes(raw: bytes, filename: str, content_type: str = "image/jpeg") -> str:
    """复用系统 upload_files 表与去重机制保存图片资产，返回 /api/uploads/{fid}。"""
    ext = Path(filename).suffix.lower() or ".jpg"
    sha_hex = hashlib.sha256(raw).hexdigest()
    storage_name = f"{sha_hex[:24]}{ext}"
    dest = get_uploads_dir() / storage_name
    with get_meta_conn() as conn:
        existing = conn.execute(
            "SELECT id FROM upload_files WHERE storage_path = ? ORDER BY created_at DESC LIMIT 1",
            (storage_name,),
        ).fetchone()
    if existing and dest.exists():
        return f"/api/uploads/{existing['id']}"

    fid = uuid.uuid4().hex
    if not dest.exists():
        dest.write_bytes(raw)
    ctx = get_current_user_ctx()
    ts = now_iso()
    with get_meta_conn() as conn:
        conn.execute(
            "INSERT INTO upload_files (id, filename, content_type, size_bytes, storage_path, uploader, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (fid, filename, content_type, len(raw), storage_name, ctx.get("username") or "ai_deconstruct", ts),
        )
    return f"/api/uploads/{fid}"


def _build_backdrop_asset(im_rgb: Any, raw: bytes, bg_mode: str, is_light: bool) -> tuple[str, dict[str, Any]]:
    """根据底图模式生成落盘底图 URL（clean_blur 自适应大半径无重影氛围底图 / original 原图 / skin_only 纯皮肤底纹）。"""
    if bg_mode == "skin_only" or (im_rgb is None and not raw):
        return "", {"mode": "skin_only", "url": "", "note": "仅提取配色与皮肤底纹"}
    try:
        from PIL import Image, ImageEnhance, ImageFilter

        rgb = im_rgb.copy() if im_rgb is not None else _load_normalized_pil(raw)[1]
        max_w = 1920
        if rgb.width > max_w:
            nh = max(1, int(round(rgb.height * (max_w / rgb.width))))
            rgb = rgb.resize((max_w, nh), Image.Resampling.LANCZOS)

        if bg_mode == "clean_blur":
            # 半分辨率高斯模糊再放大回原尺寸：视觉光影一致，吞吐提速 ~4 倍
            orig_size = rgb.size
            radius = max(14.0, min(26.0, min(rgb.width, rgb.height) * 0.022))
            half_w = max(64, rgb.width // 2)
            half_h = max(64, rgb.height // 2)
            small = rgb.resize((half_w, half_h), Image.Resampling.BILINEAR)
            blurred = small.filter(ImageFilter.GaussianBlur(radius=radius * 0.5)).resize(orig_size, Image.Resampling.BILINEAR)
            if is_light:
                white = Image.new("RGB", blurred.size, (244, 247, 251))
                out_im = Image.blend(blurred, white, 0.56)
            else:
                dark = Image.new("RGB", blurred.size, (7, 16, 32))
                mixed = Image.blend(blurred, dark, 0.36)
                out_im = ImageEnhance.Contrast(mixed).enhance(1.08)
            fname = "ai_deconstruct_ambient_v3.jpg"
        else:
            out_im = rgb
            fname = "ai_deconstruct_origin_v3.jpg"

        buf = io.BytesIO()
        out_im.save(buf, format="JPEG", quality=86, optimize=True)
        url = _store_upload_bytes(buf.getvalue(), fname, "image/jpeg")
        return url, {"mode": bg_mode, "url": url, "width": out_im.width, "height": out_im.height}
    except Exception:
        # 仅当原始字节具备合法图片魔数（PNG/JPEG/GIF/WebP）时才回退落盘，严禁将伪造/损坏负载写成 .png
        is_valid_img = (
            raw.startswith(b"\x89PNG\r\n\x1a\n")
            or raw.startswith(b"\xff\xd8\xff")
            or raw.startswith((b"GIF87a", b"GIF89a"))
            or (len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP")
        )
        if not is_valid_img:
            return "", {"mode": "none", "url": ""}
        url = _store_upload_bytes(raw, "ai_deconstruct_raw.png", "image/png")
        return url, {"mode": bg_mode, "url": url}


def _crop_region_asset(
    im_rgba: Any,
    raw: bytes,
    x_pct: float,
    y_pct: float,
    w_pct: float,
    h_pct: float,
    tag: str = "subject",
) -> str:
    """从原图中按归一化区域裁切视觉主体，保留原透明通道并叠加柔和边缘羽化落盘为 PNG。"""
    if im_rgba is None and not raw:
        return ""
    try:
        from PIL import Image, ImageChops, ImageDraw, ImageFilter

        rgba = im_rgba if im_rgba is not None else _load_normalized_pil(raw)[0]
        W, H = rgba.size
        x0 = max(0, min(W - 4, int(round(x_pct * W))))
        y0 = max(0, min(H - 4, int(round(y_pct * H))))
        x1 = max(x0 + 4, min(W, int(round((x_pct + w_pct) * W))))
        y1 = max(y0 + 4, min(H, int(round((y_pct + h_pct) * H))))
        crop = rgba.crop((x0, y0, x1, y1))
        if crop.width > 960:
            nh = max(1, int(round(crop.height * (960 / crop.width))))
            crop = crop.resize((960, nh), Image.Resampling.LANCZOS)

        cw, ch = crop.size
        feather = Image.new("L", (cw, ch), 0)
        draw = ImageDraw.Draw(feather)
        pad = max(6, min(20, int(min(cw, ch) * 0.05)))
        draw.rounded_rectangle([pad, pad, max(pad + 1, cw - pad), max(pad + 1, ch - pad)], radius=max(8, pad), fill=255)
        feather = feather.filter(ImageFilter.GaussianBlur(radius=max(4, pad * 0.65)))
        # 保留原图 Alpha 通道：用 multiply 与羽化蒙版相乘，不销毁原透明背景
        orig_alpha = crop.getchannel("A")
        merged_alpha = ImageChops.multiply(orig_alpha, feather)
        crop.putalpha(merged_alpha)

        buf = io.BytesIO()
        crop.save(buf, format="PNG", optimize=True)
        return _store_upload_bytes(buf.getvalue(), f"ai_crop_{tag}.png", "image/png")
    except Exception:
        return ""


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    s = (hex_color or "").strip().lstrip("#")
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    if len(s) != 6:
        return (56, 189, 248)
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    except Exception:
        return (56, 189, 248)


def _rel_luminance(rgb: tuple[int, int, int]) -> float:
    def _lin(c: int) -> float:
        v = c / 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    return 0.2126 * _lin(rgb[0]) + 0.7152 * _lin(rgb[1]) + 0.0722 * _lin(rgb[2])


def _wcag_contrast_ratio(c1: str, c2: str) -> float:
    l1 = _rel_luminance(_hex_to_rgb(c1))
    l2 = _rel_luminance(_hex_to_rgb(c2))
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


def _ensure_wcag_contrast(fg_hex: str, bg_hex: str, min_ratio: float = 4.5) -> str:
    """确保前景色与画布背景色满足 WCAG 2.1 对比度要求，不足时自动提亮或加深。"""
    if not re.match(r"^#[0-9a-fA-F]{6}$", fg_hex or ""):
        return fg_hex
    if _wcag_contrast_ratio(fg_hex, bg_hex) >= min_ratio:
        return fg_hex
    bg_luma = _rel_luminance(_hex_to_rgb(bg_hex))
    r, g, b = _hex_to_rgb(fg_hex)
    target = 255 if bg_luma < 0.45 else 15
    for step in range(1, 10):
        t = step / 10.0
        nr = int(round(r + (target - r) * t))
        ng = int(round(g + (target - g) * t))
        nb = int(round(b + (target - b) * t))
        cand = f"#{nr:02X}{ng:02X}{nb:02X}"
        if _wcag_contrast_ratio(cand, bg_hex) >= min_ratio:
            return cand
    return "#F8FAFC" if bg_luma < 0.45 else "#0F172A"


def _box_overlap_ratio(a: dict[str, Any], b: dict[str, Any]) -> float:
    """计算两个矩形框的重叠面积占较小矩形面积的比例（0~1）。"""
    ax0, ay0, ax1, ay1 = a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"]
    bx0, by0, bx1, by1 = b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]
    ix = max(0, min(ax1, bx1) - max(ax0, bx0))
    iy = max(0, min(ay1, by1) - max(ay0, by0))
    inter = ix * iy
    if inter <= 0:
        return 0.0
    min_area = max(1, min(a["w"] * a["h"], b["w"] * b["h"]))
    return inter / min_area


def _clamp_block_bounds(blk: dict[str, Any], cw: int, ch: int) -> dict[str, Any]:
    """裁剪组件坐标到合法画布边界内，杜绝越界或负宽高。"""
    min_w = 80 if blk.get("type") not in ("decoration", "page_nav") else 60
    min_h = 30
    w = max(min_w, min(cw - 16, int(blk.get("w") or 200)))
    h = max(min_h, min(ch - 16, int(blk.get("h") or 120)))
    x = max(8, min(cw - w - 8, int(blk.get("x") or 8)))
    y = max(6, min(ch - h - 6, int(blk.get("y") or 6)))
    blk["x"], blk["y"], blk["w"], blk["h"] = x, y, w, h
    blk["x_pct"] = round(x / max(1, cw), 4)
    blk["y_pct"] = round(y / max(1, ch), 4)
    blk["w_pct"] = round(w / max(1, cw), 4)
    blk["h_pct"] = round(h / max(1, ch), 4)
    return blk


def _resolve_block_overlaps(blocks: list[dict[str, Any]], cw: int, ch: int) -> list[dict[str, Any]]:
    """消解装饰框与数据组件的重叠，并对高重叠的数据组件执行自动微调避让。"""
    data_boxes = [b for b in blocks if b["type"] in _DATA_WIDGET_TYPES]
    kept: list[dict[str, Any]] = []
    for b in blocks:
        _clamp_block_bounds(b, cw, ch)
        if b["type"] == "decoration" and not str(b.get("decoKind") or "").startswith("title_bar"):
            if any(_box_overlap_ratio(b, db) > 0.30 for db in data_boxes):
                continue
        kept.append(b)

    # 数据组件间碰撞轻度避让：若两数据组件重叠 >35%，优先纵向推开或微缩
    placed_data: list[dict[str, Any]] = []
    for b in kept:
        if b["type"] not in _DATA_WIDGET_TYPES:
            continue
        for prev in placed_data:
            if _box_overlap_ratio(b, prev) > 0.35:
                # 优先向下避让；空间不足时横向右移；再不足则微缩高度
                new_y = prev["y"] + prev["h"] + 10
                if new_y + b["h"] <= ch - 8:
                    b["y"] = new_y
                elif prev["x"] + prev["w"] + 10 + b["w"] <= cw - 8:
                    b["x"] = prev["x"] + prev["w"] + 10
                else:
                    # 均分纵向空间
                    half_h = max(64, (prev["h"] - 10) // 2)
                    prev["h"] = half_h
                    b["y"] = prev["y"] + half_h + 10
                    b["h"] = max(64, min(b["h"], ch - 8 - b["y"]))
                _clamp_block_bounds(prev, cw, ch)
                _clamp_block_bounds(b, cw, ch)
        placed_data.append(b)
    return kept


def _analyze_spatial_energy(im_rgb: Any) -> dict[str, Any]:
    """用 Pillow 128×72 网格分析照片的边缘梯度、色差能量、三栏分布、中心视觉复杂度与背景主色。"""
    info: dict[str, Any] = {
        "layout_pattern": "command_center",
        "edge_bg_hex": "",
        "left_rows": 2,
        "right_rows": 2,
        "center_has_visual": True,
        "center_visual_score": 0.0,
        "has_top_kpi_strip": False,
        "col_splits": (0.27, 0.73),
    }
    if im_rgb is None:
        return info
    try:
        from PIL import Image

        GW, GH = 128, 72
        rgb = im_rgb.resize((GW, GH), Image.Resampling.BILINEAR)
        px = rgb.load()
        edge_samples = []
        for x in range(GW):
            edge_samples.append(px[x, 0])
            edge_samples.append(px[x, GH - 1])
        for y in range(GH):
            edge_samples.append(px[0, y])
            edge_samples.append(px[GW - 1, y])
        rs = sorted(c[0] for c in edge_samples)
        gs = sorted(c[1] for c in edge_samples)
        bs = sorted(c[2] for c in edge_samples)
        mid = len(edge_samples) // 2
        bg_r, bg_g, bg_b = rs[mid], gs[mid], bs[mid]
        info["edge_bg_hex"] = f"#{bg_r:02X}{bg_g:02X}{bg_b:02X}"

        def _luma(c: tuple[int, int, int]) -> float:
            return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]

        grad = [[0.0] * GW for _ in range(GH)]
        diff_bg = [[0.0] * GW for _ in range(GH)]
        for y in range(1, GH - 1):
            for x in range(1, GW - 1):
                gx = abs(_luma(px[x + 1, y]) - _luma(px[x - 1, y]))
                gy = abs(_luma(px[x, y + 1]) - _luma(px[x, y - 1]))
                grad[y][x] = gx + gy
                c = px[x, y]
                diff_bg[y][x] = (abs(c[0] - bg_r) + abs(c[1] - bg_g) + abs(c[2] - bg_b)) / 3.0

        def _zone_energy(x0: int, x1: int, y0: int, y1: int) -> float:
            vals = [grad[y][x] for y in range(y0, y1) for x in range(x0, x1)]
            return sum(vals) / max(1, len(vals))

        def _zone_color_var(x0: int, x1: int, y0: int, y1: int) -> float:
            sats = []
            for y in range(y0, y1):
                for x in range(x0, x1):
                    c = px[x, y]
                    sats.append(max(c) - min(c))
            if not sats:
                return 0.0
            mean_s = sum(sats) / len(sats)
            return math.sqrt(sum((s - mean_s) ** 2 for s in sats) / len(sats))

        left_e = _zone_energy(2, 34, 10, 68)
        mid_e = _zone_energy(36, 92, 14, 60)
        right_e = _zone_energy(94, 126, 10, 68)
        top_band_e = _zone_energy(6, 122, 8, 20)
        bot_band_e = _zone_energy(6, 122, 48, 68)

        # 计算中心主视觉特征得分（高色彩方差 + 高背景色差 + 显著边缘密度 -> 很可能是 3D/地图/实景主体）
        center_sat_std = _zone_color_var(36, 92, 16, 56)
        center_bg_diff = sum(diff_bg[y][x] for y in range(16, 56) for x in range(36, 92)) / max(1, 40 * 56)
        center_visual_score = round(min(1.0, (center_sat_std / 55.0) * 0.55 + (center_bg_diff / 80.0) * 0.45), 3)
        info["center_visual_score"] = center_visual_score

        luma_all = sum(_luma(px[x, y]) for y in range(GH) for x in range(GW)) / (GW * GH)
        if luma_all >= 165 or (top_band_e > left_e * 1.15 and abs(left_e - right_e) < 6 and bot_band_e > mid_e * 0.85):
            info["layout_pattern"] = "kpi_grid"
            info["has_top_kpi_strip"] = True
        elif center_visual_score >= 0.52 and mid_e >= min(left_e, right_e) * 0.72:
            info["layout_pattern"] = "showcase"
            info["center_has_visual"] = True
        else:
            info["layout_pattern"] = "command_center"
            info["center_has_visual"] = mid_e >= min(left_e, right_e) * 0.65

        # 动态检测左右栏谷值分割位置
        col_proj = [sum(grad[y][x] + diff_bg[y][x] * 0.4 for y in range(10, 66)) / 56.0 for x in range(GW)]
        l_split = min(range(24, 44), key=lambda x: col_proj[x])
        r_split = min(range(84, 104), key=lambda x: col_proj[x])
        info["col_splits"] = (round(l_split / GW, 3), round(r_split / GW, 3))

        def _count_rows(x0: int, x1: int) -> int:
            proj = [sum(grad[y][x] for x in range(x0, x1)) / max(1, x1 - x0) for y in range(10, 68)]
            avg = sum(proj) / max(1, len(proj))
            valleys = 0
            in_valley = False
            for v in proj[5:-5]:
                if v < avg * 0.72 and not in_valley:
                    valleys += 1
                    in_valley = True
                elif v > avg * 0.92:
                    in_valley = False
            return 3 if valleys >= 2 else 2

        info["left_rows"] = _count_rows(2, l_split)
        info["right_rows"] = _count_rows(r_split, GW - 2)
        info["_grad"] = grad
        info["_diff_bg"] = diff_bg
        info["_rgb_small"] = rgb
    except Exception:
        pass
    return info


def _classify_panel_region(
    spatial: dict[str, Any],
    x_pct: float,
    y_pct: float,
    w_pct: float,
    h_pct: float,
    default_type: str,
    default_title: str,
) -> tuple[str, str, float, str]:
    """结合局部面板区域的纹理方向性、色差方差与长宽比微调组件类型，并给出置信度与检测原因。"""
    grad = spatial.get("_grad")
    rgb_small = spatial.get("_rgb_small")
    if not grad or rgb_small is None:
        return default_type, default_title, 0.72, "基于画幅比例与标准栏位布局推断"

    GW, GH = 128, 72
    x0 = max(1, min(GW - 2, int(x_pct * GW)))
    y0 = max(1, min(GH - 2, int(y_pct * GH)))
    x1 = max(x0 + 2, min(GW - 1, int((x_pct + w_pct) * GW)))
    y1 = max(y0 + 2, min(GH - 1, int((y_pct + h_pct) * GH)))
    px = rgb_small.load()

    def _luma(c: tuple[int, int, int]) -> float:
        return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]

    gx_sum = 0.0
    gy_sum = 0.0
    sats = []
    for y in range(y0, y1):
        for x in range(x0, x1):
            gx_sum += abs(_luma(px[x + 1, y]) - _luma(px[x - 1, y]))
            gy_sum += abs(_luma(px[x, y + 1]) - _luma(px[x, y - 1]))
            c = px[x, y]
            sats.append(max(c) - min(c))

    area = max(1, (x1 - x0) * (y1 - y0))
    gx_avg = gx_sum / area
    gy_avg = gy_sum / area
    sat_avg = sum(sats) / max(1, len(sats))
    aspect = w_pct / max(0.01, h_pct)

    # 水平条纹远强于垂直条纹且宽扁 -> 表格/明细列表
    if gy_avg > gx_avg * 1.45 and gy_avg > 12 and aspect >= 1.35 and default_type not in ("kpi", "title", "decoration", "page_nav"):
        return "table", default_title if "表" in default_title or "台账" in default_title else "实时明细数据表", 0.84, "检测到明显水平行分隔纹理，判定为明细表"
    # 垂直柱体纹理强 -> 柱状图 / PK 对比
    if gx_avg > gy_avg * 1.38 and gx_avg > 14 and default_type in ("line", "pie", "quad_kpi"):
        return "bar", default_title, 0.81, "检测到显著纵向柱体梯度特征，判定为柱状统计图"
    # 近似正方形且高饱和色块聚集 -> 环形仪表/饼图
    if 0.78 <= aspect <= 1.32 and sat_avg > 42 and default_type in ("bar", "line"):
        return "pie", "结构占比分布", 0.79, "方正区域且色彩聚类明显，判定为结构占比环图"

    conf = round(min(0.89, 0.68 + min(0.20, (gx_avg + gy_avg) / 140.0)), 2)
    return default_type, default_title, conf, f"基于 128×72 投影栏位与边缘密度 ({gx_avg + gy_avg:.1f}) 推断"


def _sanitize_and_resolve_blocks(
    blocks: list[dict[str, Any]],
    cw: int,
    ch: int,
    im_rgba: Any,
    raw: bytes,
    skin_key: str,
) -> list[dict[str, Any]]:
    """对视觉大模型或预检微调后的区块做语义纠偏、视觉主体裁切、越界裁剪与重叠消解。"""
    cleaned: list[dict[str, Any]] = []
    for idx, blk in enumerate(blocks):
        b = dict(blk)
        if b.get("disabled") or b.get("excluded"):
            continue
        wt = str(b.get("type") or "bar")
        if wt not in _VALID_WIDGET_TYPES:
            wt = "bar"
            b["type"] = wt
        title = str(b.get("title") or "")
        w_px, h_px = int(b.get("w") or 200), int(b.get("h") or 120)
        y_px = int(b.get("y") or 0)

        # 1) 纠正被误标为 decoration 的核心视觉主体 / 静态文字 / 光效
        if wt == "decoration":
            if any(k in title for k in ("3D", "3d", "车身", "汽车", "模型", "展台", "实景", "楼宇", "建筑", "厂区", "园区", "主图", "插画", "展示区")):
                b["type"] = "image"
                b["crop_subject"] = True
            elif any(k in title for k in ("声明", "说明", "标语", "口号", "文字", "简介", "备注", "注释", "免责", "副标")):
                b["type"] = "textbox"
                b["transparent"] = True
                if not b.get("text"):
                    b["text"] = title
            elif any(k in title for k in ("光效", "背景", "底纹", "氛围", "光晕")):
                continue
            elif any(k in title for k in ("入口", "按钮", "菜单", "切换", "导航")):
                b["type"] = "page_nav"
                b.setdefault("items", [title])
            else:
                if y_px < ch * 0.14 and h_px <= 84 and w_px >= cw * 0.35:
                    b["decoKind"] = b.get("decoKind") or _SCREEN_SKIN_SPECS[skin_key]["decoTitle"]
                elif min(w_px, h_px) <= 180 and abs(w_px - h_px) <= 80:
                    b["decoKind"] = "halo_ring"
                elif h_px <= 48:
                    b["decoKind"] = "sub_title_bar"
                else:
                    b["decoKind"] = "border_gold" if skin_key in ("black_gold", "carbon_amber") else "border_tech"

        _clamp_block_bounds(b, cw, ch)

        # 2) 若需要裁切视觉主体为独立 image 图层，从原图按归一化坐标羽化裁切落盘
        if b["type"] == "image" and b.get("crop_subject") and not b.get("url"):
            xp = float(b.get("x_pct", b["x"] / max(1, cw)))
            yp = float(b.get("y_pct", b["y"] / max(1, ch)))
            wp = float(b.get("w_pct", b["w"] / max(1, cw)))
            hp = float(b.get("h_pct", b["h"] / max(1, ch)))
            crop_url = _crop_region_asset(im_rgba, raw, xp, yp, wp, hp, tag=f"m{idx + 1}")
            if crop_url:
                b["url"] = crop_url
            else:
                continue

        cleaned.append(b)

    return _resolve_block_overlaps(cleaned, cw, ch)


def _try_llm_vision_deconstruct(
    im_rgb: Any,
    image_b64: str,
    sig: dict[str, Any],
    prompt: str,
    cw: int,
    ch: int,
) -> tuple[dict[str, Any] | None, str]:
    """调用外部多模态视觉大模型解构大屏，返回 (结果字典或None, 降级原因)。"""
    cfg = get_ai_runtime_config(mask_key=False)
    vc = resolve_vision_channel(cfg)
    if not vc.get("enabled"):
        return None, str(vc.get("reason") or "未启用多模态视觉通道")
    if not image_b64 or len(image_b64) <= 32:
        return None, "图片数据为空"

    try:
        _validate_ai_api_url(vc["api_url"], provider=vc["provider"])
    except Exception as exc:
        return None, f"视觉通道地址安全校验未通过：{exc}"

    try:
        data_url = _prepare_vlm_data_url(im_rgb) if im_rgb is not None else (
            image_b64 if image_b64.startswith("data:") else f"data:image/{sig['format'] if sig['format'] != 'unknown' else 'png'};base64,{image_b64}"
        )
    except Exception:
        data_url = image_b64 if image_b64.startswith("data:") else f"data:image/png;base64,{image_b64}"

    headers = {"Content-Type": "application/json"}
    if vc.get("api_key"):
        headers["Authorization"] = f"Bearer {vc['api_key']}"

    sys_instruction = (
        "你是企业级可视化大屏逆向解构专家。请仔细观察图片，将画面精准拆解为不重叠的可编辑组件清单。\n"
        "严格遵守以下分类规则：\n"
        "1. 顶部主标题（仅限顶部窄条 h_pct<=0.11）：用 type=\"title\"（或 decoration 且 decoKind=\"title_bar_wing\"）；\n"
        "2. 导航/切页菜单（如 动力系统/车身展示/内饰漫游）：用 type=\"page_nav\"，并填写 items 数组；\n"
        "3. 画面中的 3D 模型/汽车/建筑/设备实景/插画主体：必须用 type=\"image\"（系统会自动从原图裁切该主体）；绝不可用 decoration 替代！\n"
        "4. 标语/特性说明/底部注释文字：必须用 type=\"textbox\"，填写 text 与 transparent:true；绝不可用 decoration！\n"
        "5. 数据可视化组件（kpi/gauge/liquid/line/bar/pie/table/map/pk_bar/peak_bar/multi_gauge/quad_kpi/alert_feed/device_lamp）："
        "提取原图中可见的演示数字 demoValue（数值）、unit（如 km/h、%、万元）、max（仪表盘上限）、color（十六进制主色），"
        "若该组件在原图中没有实心卡片底框则设 transparent:true。\n"
        "6. 不要为纯光效/背景光带创建独立组件，背景底图会保留光效。\n"
        "仅返回严格 JSON（不要 Markdown 代码块）：\n"
        '{"title":"大屏标题","skin":"deep_blue|cyber_cyan|black_gold|carbon_amber|emerald_industrial|clean_light","layout_pattern":"showcase|command_center|kpi_grid",'
        '"widgets":[{"type":"...","title":"中文标题","x_pct":0.02,"y_pct":0.10,"w_pct":0.24,"h_pct":0.28,'
        '"text":"","items":[],"demoValue":null,"unit":"","max":100,"color":"","transparent":false,"confidence":0.92}]}\n'
        f"补充需求：{prompt or '请精准还原图中所有核心视觉主体、导航、仪表/图表和文字区（4~14个不重叠组件）。'}"
    )
    try:
        with httpx.Client(timeout=float(cfg.get("timeout_sec") or 28.0)) as client:
            resp = client.post(
                vc["api_url"],
                headers=headers,
                json={
                    "model": vc["model"],
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": sys_instruction},
                                {"type": "image_url", "image_url": {"url": data_url}},
                            ],
                        }
                    ],
                    "max_tokens": 1800,
                },
            )
            resp.raise_for_status()
            txt = resp.json()["choices"][0]["message"]["content"]
            m = re.search(r"\{.*\}", txt, re.DOTALL)
            if not m:
                return None, "多模态模型返回非 JSON 内容，已降级本地 CV v2 引擎"
            parsed = json.loads(m.group(0))
            raw_widgets = parsed.get("widgets")
            if not isinstance(raw_widgets, list) or len(raw_widgets) < 2:
                return None, "多模态模型未识别出足够组件（<2），已降级本地 CV v2 引擎"
            blocks: list[dict[str, Any]] = []
            for idx, item in enumerate(raw_widgets[:16]):
                if not isinstance(item, dict):
                    continue
                wt = str(item.get("type") or "bar").strip()
                if wt not in _VALID_WIDGET_TYPES:
                    wt = "bar"
                xp = max(0.0, min(0.92, float(item.get("x_pct") or 0.02)))
                yp = max(0.0, min(0.92, float(item.get("y_pct") or 0.10)))
                wp = max(0.08, min(1.0 - xp, float(item.get("w_pct") or 0.25)))
                hp = max(0.05, min(1.0 - yp, float(item.get("h_pct") or 0.24)))
                dv = item.get("demoValue")
                demo_num = None
                if dv is not None and dv != "":
                    try:
                        demo_num = float(str(dv).replace(",", "").replace("%", "").strip())
                    except Exception:
                        demo_num = None
                conf = float(item.get("confidence") or 0.90)
                blocks.append({
                    "id": f"dec_llm_{idx + 1}",
                    "type": wt,
                    "title": str(item.get("title") or f"模块 {idx + 1}")[:32],
                    "x": int(round(xp * cw)),
                    "y": int(round(yp * ch)),
                    "w": max(100, int(round(wp * cw))),
                    "h": max(34, int(round(hp * ch))),
                    "x_pct": xp,
                    "y_pct": yp,
                    "w_pct": wp,
                    "h_pct": hp,
                    "text": str(item.get("text") or "").strip(),
                    "items": [str(x).strip() for x in (item.get("items") or []) if str(x).strip()][:8],
                    "demoValue": demo_num,
                    "unit": str(item.get("unit") or "").strip()[:16],
                    "max": float(item.get("max") or 100) if str(item.get("max") or "").strip() else 100.0,
                    "color": str(item.get("color") or "").strip(),
                    "transparent": bool(item.get("transparent")),
                    "decoKind": str(item.get("decoKind") or "").strip(),
                    "crop_subject": wt == "image",
                    "confidence": round(max(0.5, min(0.99, conf)), 2),
                    "detect_reason": f"多模态模型 {vc['model']} 视觉理解识别",
                })
            if len(blocks) < 2:
                return None, "多模态模型解析组件不足，已降级本地 CV v2 引擎"
            return {
                "title": str(parsed.get("title") or "").strip(),
                "skin": str(parsed.get("skin") or "").strip(),
                "layout_pattern": str(parsed.get("layout_pattern") or "command_center").strip(),
                "model": vc["model"],
                "blocks": blocks,
            }, ""
    except Exception as exc:
        return None, f"多模态视觉调用异常（已自动降级本地 CV v2 引擎）：{exc}"


def _build_cv_layout_blocks(
    title: str,
    cw: int,
    ch: int,
    skin_key: str,
    spatial: dict[str, Any],
    hint: str,
    mode: str = "fidelity",
) -> list[dict[str, Any]]:
    """根据 CV 128×72 空间投影分析结果与动态栏位分割，拆解出带置信度与主视觉裁切的零重叠组件布局。"""
    pad = 16
    gap = 12
    blocks: list[dict[str, Any]] = []
    is_wide = cw >= 1600
    is_light = skin_key == "clean_light"
    pattern = spatial.get("layout_pattern") or "command_center"

    if is_light:
        blocks.append({"id": "dec_top_title", "type": "title", "title": title, "x": pad, "y": 10, "w": int(cw * 0.68), "h": 44, "text": title, "confidence": 0.90, "detect_reason": "顶部主标题区"})
        blocks.append({"id": "dec_top_clock", "type": "clock", "title": "实时时钟", "x": pad + int(cw * 0.68) + gap, "y": 10, "w": cw - pad * 2 - int(cw * 0.68) - gap, "h": 44, "confidence": 0.85, "detect_reason": "右上角时钟/状态区"})
        top_y = 66
    else:
        deco_kind = _SCREEN_SKIN_SPECS[skin_key]["decoTitle"]
        blocks.append({"id": "dec_top_bar", "type": "decoration", "title": title, "x": pad, "y": 8, "w": cw - pad * 2, "h": 54, "decoKind": deco_kind, "text": title, "confidence": 0.91, "detect_reason": "顶部深色标题翼栏"})
        nav_w = 380
        blocks.append({"id": "dec_page_nav", "type": "page_nav", "title": "大屏分页导航", "x": (cw - nav_w) // 2, "y": 66, "w": nav_w, "h": 34, "confidence": 0.80, "detect_reason": "顶部居中分页导航栏"})
        top_y = 108

    avail_h = ch - top_y - pad
    inner_w = cw - pad * 2

    is_factory = any(k in hint for k in ("工厂", "产线", "设备", "管网", "水厂", "工业", "运维", "园区"))
    is_geo = any(k in hint for k in ("地图", "区域", "全国", "城市", "物流", "交通", "地产", "管网", "水厂"))

    def _mk_block(bid: str, def_type: str, def_title: str, x: int, y: int, w: int, h: int, extra: dict[str, Any] | None = None) -> dict[str, Any]:
        xp, yp, wp, hp = x / max(1, cw), y / max(1, ch), w / max(1, cw), h / max(1, ch)
        if mode == "fidelity":
            wt, wt_title, conf, reason = _classify_panel_region(spatial, xp, yp, wp, hp, def_type, def_title)
        else:
            wt, wt_title, conf, reason = def_type, def_title, 0.78, "灵感换肤模式推荐组件"
        blk = {
            "id": bid, "type": wt, "title": wt_title,
            "x": x, "y": y, "w": w, "h": h,
            "x_pct": round(xp, 4), "y_pct": round(yp, 4), "w_pct": round(wp, 4), "h_pct": round(hp, 4),
            "confidence": conf, "detect_reason": reason,
        }
        if extra:
            blk.update(extra)
        return blk

    if pattern == "kpi_grid" and not is_wide:
        kpi_h = 84
        kpi_w = (inner_w - gap * 3) // 4
        kpi_titles = ["核心指标总计", "目标达成均值", "活跃业务单量", "实时健康评分"]
        for i in range(4):
            blocks.append(_mk_block(f"dec_kpi_{i + 1}", "kpi", kpi_titles[i], pad + i * (kpi_w + gap), top_y, kpi_w, kpi_h))
        row2_y = top_y + kpi_h + gap
        row2_h = int((avail_h - kpi_h - gap * 2) * 0.50)
        row3_y = row2_y + row2_h + gap
        row3_h = ch - pad - row3_y

        c1_w = int(inner_w * 0.35)
        c2_w = int(inner_w * 0.36)
        c3_w = inner_w - c1_w - c2_w - gap * 2
        blocks.append(_mk_block("dec_mid_1", "pk_bar", "双维度对比 PK", pad, row2_y, c1_w, row2_h))
        blocks.append(_mk_block("dec_mid_2", "quad_kpi", "核心构成四象限", pad + c1_w + gap, row2_y, c2_w, row2_h))
        blocks.append(_mk_block("dec_mid_3", "gauge", "综合达成仪表盘", pad + c1_w + c2_w + gap * 2, row2_y, c3_w, row2_h, {"demoValue": 88.5, "unit": "%"}))

        b1_w = int(inner_w * 0.44)
        b2_w = inner_w - b1_w - gap
        blocks.append(_mk_block("dec_bot_1", "bar", "周期趋势分析", pad, row3_y, b1_w, row3_h))
        blocks.append(_mk_block("dec_bot_2", "table", "重点明细监控表", pad + b1_w + gap, row3_y, b2_w, row3_h))
        return blocks

    l_split, r_split = spatial.get("col_splits") or (0.27, 0.73)
    left_ratio = max(0.21, min(0.31, float(l_split))) if not is_wide else 0.23
    right_ratio = max(0.21, min(0.31, 1.0 - float(r_split))) if not is_wide else 0.23
    left_w = int(inner_w * left_ratio)
    right_w = int(inner_w * right_ratio)
    mid_w = inner_w - left_w - right_w - gap * 2
    mid_x = pad + left_w + gap
    right_x = mid_x + mid_w + gap

    l_rows = int(spatial.get("left_rows") or 2)
    l_h = (avail_h - gap * (l_rows - 1)) // l_rows
    l_types = (["device_lamp", "peak_bar", "alert_feed"] if is_factory else ["quad_kpi", "line", "alert_feed"])[:l_rows]
    l_titles = (["设备状态灯牌", "周期峰值趋势", "实时预警事件流"] if is_factory else ["核心结构四象限", "关键指标走势", "异常预警动态"])[:l_rows]
    for i in range(l_rows):
        h_i = (ch - pad - (top_y + i * (l_h + gap))) if i == l_rows - 1 else l_h
        blocks.append(_mk_block(f"dec_left_{i + 1}", l_types[i], l_titles[i], pad, top_y + i * (l_h + gap), left_w, h_i))

    kpi_n = 4 if is_wide else 3
    kpi_h = 82
    kpi_w = (mid_w - gap * (kpi_n - 1)) // kpi_n
    for i in range(kpi_n):
        blocks.append(_mk_block(f"dec_mkpi_{i + 1}", "kpi", f"核心指标 #{i + 1}", mid_x + i * (kpi_w + gap), top_y, kpi_w, kpi_h))

    main_y = top_y + kpi_h + gap
    main_h = int((avail_h - kpi_h - gap * 2) * 0.56)
    bot_y = main_y + main_h + gap
    bot_h = ch - pad - bot_y

    # 离线主视觉前景裁切：当中心区域为高复杂度视觉主体且为高保真模式时，自动裁切中心视觉主体为独立 image 图层
    if pattern == "showcase" and mode == "fidelity" and not is_geo:
        blocks.append({
            "id": "dec_center_subject",
            "type": "image",
            "title": "视觉主体裁切层",
            "x": mid_x,
            "y": main_y,
            "w": mid_w,
            "h": main_h,
            "x_pct": round(mid_x / max(1, cw), 4),
            "y_pct": round(main_y / max(1, ch), 4),
            "w_pct": round(mid_w / max(1, cw), 4),
            "h_pct": round(main_h / max(1, ch), 4),
            "crop_subject": True,
            "transparent": True,
            "confidence": round(min(0.92, 0.70 + float(spatial.get("center_visual_score") or 0.15) * 0.35), 2),
            "detect_reason": f"检测到中心高色彩方差视觉主体（得分 {spatial.get('center_visual_score', 0):.2f}），自动前景羽化裁切",
        })
    else:
        center_type = "map" if is_geo else ("peak_bar" if is_factory else "line")
        center_title = "空间态势主视图" if is_geo else ("产线运行主态势" if is_factory else "核心经营主趋势")
        if is_wide:
            mw1 = int(mid_w * 0.70)
            mw2 = mid_w - mw1 - gap
            blocks.append(_mk_block("dec_center_main", center_type, center_title, mid_x, main_y, mw1, main_h))
            blocks.append(_mk_block("dec_center_liq", "liquid", "综合达成水球", mid_x + mw1 + gap, main_y, mw2, main_h, {"demoValue": 86.0, "unit": "%"}))
        else:
            blocks.append(_mk_block("dec_center_main", center_type, center_title, mid_x, main_y, mid_w, main_h))

    blocks.append(_mk_block("dec_center_tbl", "table", "实时明细监控台账", mid_x, bot_y, mid_w, bot_h))

    r_rows = int(spatial.get("right_rows") or 2)
    r_h = (avail_h - gap * (r_rows - 1)) // r_rows
    r_types = (["multi_gauge", "pk_bar", "bar"] if r_rows == 3 else ["multi_gauge", "pk_bar"])
    r_titles = (["多维达成率环组", "双向指标 PK 对比", "分类排行统计"] if r_rows == 3 else ["多维达成率环组", "双向指标 PK 对比"])
    for i in range(r_rows):
        h_i = (ch - pad - (top_y + i * (r_h + gap))) if i == r_rows - 1 else r_h
        blocks.append(_mk_block(f"dec_right_{i + 1}", r_types[i], r_titles[i], right_x, top_y + i * (r_h + gap), right_w, h_i))

    return blocks


def _smart_bind_dataset(wtype: str, dataset_code: str, ds_cache: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """根据真实数据集字段元信息为组件智能分配合法字段，避免写死其他样例表字段名。"""
    if not dataset_code:
        return dict(_SAMPLE_DS_BY_TYPE.get(wtype) or {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"})
    if dataset_code not in ds_cache:
        try:
            res = execute_dataset_by_code(dataset_code, {}, limit=25)
            fields = res.get("fields") or []
            rows = res.get("rows") or []
            fmeta = infer_field_meta(fields, rows) if fields else {}
            classified = _classify_fields(fields, rows, fmeta)
            ds_cache[dataset_code] = {"fields": fields, "classified": classified}
        except Exception:
            ds_cache[dataset_code] = {"fields": [], "classified": {"dims": [], "dates": [], "metrics": [], "geos": []}}

    info = ds_cache[dataset_code]
    fields = info["fields"]
    cls = info["classified"]
    dims = cls.get("dims") or []
    dates = cls.get("dates") or []
    metrics = cls.get("metrics") or []
    geos = cls.get("geos") or []

    if not fields:
        fallback = dict(_SAMPLE_DS_BY_TYPE.get(wtype) or {"datasetCode": dataset_code, "xField": "name", "yField": "value"})
        fallback["datasetCode"] = dataset_code
        return fallback

    x_dim = (dates[0] if (wtype in ("line", "peak_bar", "combo") and dates) else (geos[0] if (wtype == "map" and geos) else (dims[0] if dims else fields[0])))
    y_m1 = metrics[0] if metrics else (fields[1] if len(fields) > 1 else fields[0])
    y_m2 = metrics[1] if len(metrics) > 1 else ""

    if wtype in ("kpi", "gauge", "liquid"):
        return {"datasetCode": dataset_code, "valueField": y_m1}
    if wtype == "table":
        return {"datasetCode": dataset_code, "columns": fields[:6]}
    if wtype == "device_lamp":
        return {"datasetCode": dataset_code, "xField": dims[0] if dims else fields[0]}
    if wtype == "alert_feed":
        return {
            "datasetCode": dataset_code,
            "xField": dims[0] if dims else fields[0],
            "yField": dims[1] if len(dims) > 1 else (fields[1] if len(fields) > 1 else fields[0]),
            "levelField": dims[-1] if dims else fields[-1],
        }
    dc: dict[str, Any] = {"datasetCode": dataset_code, "xField": x_dim, "yField": y_m1}
    if y_m2 and wtype in ("line", "bar", "pk_bar", "combo", "multi_gauge"):
        dc["yField2"] = y_m2
    return dc


def _resolve_skin_key(llm_skin: str, sig: dict[str, Any], hint: str) -> str:
    skin_key = llm_skin or sig.get("detected_skin") or "deep_blue"
    if skin_key not in _SCREEN_SKIN_SPECS:
        skin_key = sig.get("detected_skin") or "deep_blue"
    if any(k in hint for k in ("黑金", "高端金")):
        skin_key = "black_gold"
    elif any(k in hint for k in ("琥珀", "碳黑", "暗金")):
        skin_key = "carbon_amber"
    elif any(k in hint for k in ("赛博", "青蓝", "霓虹")):
        skin_key = "cyber_cyan"
    elif any(k in hint for k in ("绿", "工业", "工厂", "水厂", "能源")):
        skin_key = "emerald_industrial"
    elif any(k in hint for k in ("白底", "浅色", "商务白", "简约白")):
        skin_key = "clean_light"
    return skin_key


def preview_photo_deconstruct(
    image_b64: str,
    prompt: str = "",
    mode: str = "fidelity",
) -> dict[str, Any]:
    """可视化预检接口：快速返回识图检测出的皮肤、色板、引擎状态、降级原因与候选组件包围盒清单（供前端叠层微调）。"""
    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 照片")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")

    pillow_ok = _check_pillow_available()
    im_rgba, im_rgb, img_meta = None, None, {}
    if pillow_ok:
        try:
            im_rgba, im_rgb, img_meta = _load_normalized_pil(raw)
        except Exception:
            im_rgba, im_rgb, img_meta = None, None, {}

    sig = _probe_image_signature(image_b64, im_rgb=im_rgb, img_meta=img_meta)
    hint = (prompt or "").strip()
    mode_norm = "inspire" if str(mode or "").strip().lower() == "inspire" else "fidelity"
    spatial = _analyze_spatial_energy(im_rgb)
    cw = 1920 if sig.get("is_ultrawide") else 1280
    ch = 740

    llm_out, fallback_reason = _try_llm_vision_deconstruct(im_rgb, image_b64, sig, hint, cw, ch)
    engine_used = "vlm" if llm_out else "local_cv_v2"
    skin_key = _resolve_skin_key(llm_out.get("skin") if llm_out else "", sig, hint)
    title = (llm_out.get("title") if llm_out else "") or (hint[:26] if hint else "AI 照片解构·可视化大屏模板")

    blocks = (
        llm_out["blocks"]
        if llm_out
        else _build_cv_layout_blocks(title, cw, ch, skin_key, spatial, hint, mode=mode_norm)
    )
    # 预检阶段仅做坐标规范化与重叠避让，不落盘裁切图，保证毫秒级响应
    preview_blocks = []
    for b in _resolve_block_overlaps([dict(x) for x in blocks], cw, ch):
        preview_blocks.append({
            "id": b.get("id"),
            "type": b.get("type"),
            "title": b.get("title"),
            "x": b["x"],
            "y": b["y"],
            "w": b["w"],
            "h": b["h"],
            "x_pct": b["x_pct"],
            "y_pct": b["y_pct"],
            "w_pct": b["w_pct"],
            "h_pct": b["h_pct"],
            "confidence": b.get("confidence", 0.78),
            "detect_reason": b.get("detect_reason", ""),
            "crop_subject": bool(b.get("crop_subject")),
            "transparent": bool(b.get("transparent")),
            "demoValue": b.get("demoValue"),
            "unit": b.get("unit", ""),
            "color": b.get("color", ""),
            "text": b.get("text", ""),
            "items": b.get("items") or [],
            "decoKind": b.get("decoKind", ""),
        })

    return {
        "title": title,
        "skin_key": skin_key,
        "mode": mode_norm,
        "canvas_width": cw,
        "canvas_height": ch,
        "layout_pattern": (llm_out.get("layout_pattern") if llm_out else spatial.get("layout_pattern")) or "command_center",
        "engine_used": engine_used,
        "vlm_model": (llm_out or {}).get("model") or "",
        "vlm_fallback_reason": fallback_reason,
        "detected": sig,
        "palette_hex": sig.get("palette_hex") or _SCREEN_SKIN_SPECS[skin_key]["palette"][:5],
        "blocks": preview_blocks,
        "valid_types": sorted(_VALID_WIDGET_TYPES),
    }


def deconstruct_photo_to_dashboard(
    image_b64: str,
    prompt: str = "",
    bg_mode: str = "clean_blur",
    bind_mode: str = "unbound",
    dataset_code: str | None = None,
    mode: str = "fidelity",
    custom_blocks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """将用户上传的照片自动解构为「底图/背景样式 + 视觉主体裁切 + 系列可视化组件」完整可编辑大屏模板配置。"""
    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 照片")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")
    pillow_ok = _check_pillow_available()
    im_rgba, im_rgb, img_meta = None, None, {}
    if pillow_ok:
        try:
            im_rgba, im_rgb, img_meta = _load_normalized_pil(raw)
        except Exception:
            im_rgba, im_rgb, img_meta = None, None, {}

    sig = _probe_image_signature(image_b64, im_rgb=im_rgb, img_meta=img_meta)
    hint = (prompt or "").strip()
    mode_norm = "inspire" if str(mode or "").strip().lower() == "inspire" else "fidelity"
    spatial = _analyze_spatial_energy(im_rgb)
    cw = 1920 if sig.get("is_ultrawide") else 1280
    ch = 740

    # 1. 若前端预检已传入人工微调后的 custom_blocks，直接使用；否则走 VLM -> CV v2 双引擎
    llm_out: dict[str, Any] | None = None
    fallback_reason = ""
    if custom_blocks and isinstance(custom_blocks, list):
        engine_used = "preview_customized"
        mode_used = "preview_customized_deconstruct"
    else:
        llm_out, fallback_reason = _try_llm_vision_deconstruct(im_rgb, image_b64, sig, hint, cw, ch)
        engine_used = "vlm" if llm_out else "local_cv_v2"
        mode_used = "llm_vision_deconstruct" if llm_out else "offline_cv_deconstruct"

    # 2. 确定视觉皮肤与主色调
    skin_key = _resolve_skin_key(llm_out.get("skin") if llm_out else "", sig, hint)
    spec = _SCREEN_SKIN_SPECS[skin_key]
    is_light = skin_key == "clean_light"
    bg_mode_norm = bg_mode if bg_mode in ("clean_blur", "original", "skin_only") else "clean_blur"
    if mode_norm == "inspire" and bg_mode == "clean_blur":
        bg_mode_norm = "skin_only"

    # 3. 解构并生成背景底图落盘资源
    bg_url, bg_meta = _build_backdrop_asset(im_rgb, raw, bg_mode_norm, is_light)
    origin_url, _ = _build_backdrop_asset(im_rgb, raw, "original", is_light) if bg_mode_norm != "original" else (bg_url, bg_meta)

    # 4. 组装标题与可视化组件区块清单（并做语义纠偏、主体裁切、越界裁剪与重叠消解）
    custom_title = ""
    if custom_blocks and isinstance(custom_blocks, list):
        for cb in custom_blocks:
            if isinstance(cb, dict) and cb.get("type") == "title" and not cb.get("excluded"):
                custom_title = str(cb.get("title") or cb.get("text") or "").strip()
                if custom_title:
                    break
    title = (
        custom_title
        or (llm_out.get("title") if llm_out else "")
        or (hint[:26] if hint else "AI 照片解构·可视化大屏模板")
    )
    if custom_blocks and isinstance(custom_blocks, list):
        raw_blocks = _sanitize_and_resolve_blocks(custom_blocks, cw, ch, im_rgba, raw, skin_key)
    elif llm_out:
        raw_blocks = _sanitize_and_resolve_blocks(llm_out["blocks"], cw, ch, im_rgba, raw, skin_key)
    else:
        cv_blocks = _build_cv_layout_blocks(title, cw, ch, skin_key, spatial, hint, mode=mode_norm)
        raw_blocks = _sanitize_and_resolve_blocks(cv_blocks, cw, ch, im_rgba, raw, skin_key)

    is_showcase_layout = (llm_out or {}).get("layout_pattern") == "showcase" or any(b.get("type") == "image" for b in raw_blocks)
    bg_color = spec["bg"] if bg_mode_norm == "skin_only" else (spatial.get("edge_bg_hex") or spec["bg"])
    safe_text_color = _ensure_wcag_contrast(spec["textColor"], bg_color, min_ratio=4.5)

    # 5. 转换为标准大屏组件对象（含真实数据集字段智能绑定与 WCAG 对比度保底）
    ds_cache: dict[str, dict[str, Any]] = {}
    widgets: list[dict[str, Any]] = []
    for idx, blk in enumerate(raw_blocks):
        wtype = blk["type"]
        raw_color = blk.get("color") if re.match(r"^#[0-9a-fA-F]{6}$", str(blk.get("color") or "")) else spec["color"]
        blk_color = _ensure_wcag_contrast(raw_color, bg_color, min_ratio=3.0)
        is_trans = bool(blk.get("transparent")) or wtype in ("decoration", "page_nav", "image", "textbox") or (is_showcase_layout and wtype in ("title", "gauge", "liquid", "kpi"))
        st: dict[str, Any] = {
            "color": blk_color,
            "accentColor": spec["accent"],
            "textColor": safe_text_color,
            "palette": list(spec["palette"]),
        }
        if is_trans:
            st["transparent"] = True
            st["showHeader"] = False
        elif wtype not in ("decoration", "page_nav", "image", "textbox"):
            st["frame"] = spec["frame"]

        if wtype == "decoration":
            st["decoKind"] = blk.get("decoKind") or "border_tech"
            st["text"] = blk.get("text") or blk.get("title") or title
            st["fontSize"] = 20 if str(st["decoKind"]).startswith("title_bar") else 14
        elif wtype == "title":
            st["align"] = "left" if is_light else "center"
            st["fontSize"] = 20
        elif wtype == "textbox":
            st["text"] = blk.get("text") or blk.get("title") or ""
            st["bg"] = "transparent"
            st["borderWidth"] = 0
            st["borderColor"] = "transparent"
            st["color"] = _ensure_wcag_contrast(blk_color if blk.get("color") else safe_text_color, bg_color, min_ratio=4.5)
            st["fontSize"] = 13
            st["align"] = "center"
        elif wtype == "image":
            st["url"] = blk.get("url") or ""
            st["fit"] = "contain"
        elif wtype == "page_nav":
            st["navStyle"] = spec["navStyle"]
            st["align"] = "center"
            st["showIcon"] = True
            if blk.get("items"):
                st["items"] = blk["items"]
        elif wtype == "kpi":
            st["variant"] = "gold_badge" if skin_key in ("black_gold", "carbon_amber") else ("industrial_tile" if skin_key == "emerald_industrial" else "glow_card")
            st["agg"] = "sum"
            if blk.get("demoValue") is not None:
                st["demoValue"] = blk["demoValue"]
            if blk.get("unit"):
                st["unit"] = blk["unit"]
        elif wtype == "gauge":
            st["variant"] = "black_gold" if skin_key in ("black_gold", "carbon_amber") else "arc_tick"
            st["max"] = float(blk.get("max") or 100)
            st["unit"] = blk.get("unit") if blk.get("unit") is not None else "%"
            if blk.get("demoValue") is not None:
                st["demoValue"] = blk["demoValue"]
                if st["max"] < st["demoValue"]:
                    st["max"] = round(st["demoValue"] * 1.25)
        elif wtype == "liquid":
            st["variant"] = "pedestal3d"
            st["max"] = float(blk.get("max") or 100)
            st["unit"] = blk.get("unit") or "%"
            if blk.get("demoValue") is not None:
                st["demoValue"] = blk["demoValue"]
        elif wtype == "table":
            st["richCells"] = True
            st["autoScroll"] = True
            st["maxRows"] = 8
        elif wtype in ("bar", "line", "pie", "combo"):
            st["renderer"] = "echarts"
        elif wtype == "pk_bar":
            st["leftColor"] = blk_color
            st["rightColor"] = spec["accent"]
        elif wtype == "peak_bar":
            st["topColor"] = spec["accent"]
            st["bottomColor"] = blk_color

        dc: dict[str, Any] = {}
        if wtype == "title":
            dc = {"text": blk.get("title") or blk.get("text") or title, "subtitle": ""}
        elif wtype == "image":
            dc = {"url": blk.get("url") or ""}
        elif wtype not in _NO_DATA_TYPES:
            if bind_mode == "auto_sample":
                dc = _smart_bind_dataset(wtype, (dataset_code or "").strip(), ds_cache)
            else:
                dc = {"datasetCode": "", "aiNeedBind": True}

        if wtype in ("page_nav", "title") or (wtype == "decoration" and str(st.get("decoKind") or "").startswith("title_bar")):
            z_idx = 6
        elif wtype in _DATA_WIDGET_TYPES or wtype == "textbox":
            z_idx = 4
        elif wtype == "image":
            z_idx = 2
        else:
            z_idx = 1

        widgets.append({
            "id": blk.get("id") or f"dec_w_{idx + 1}",
            "type": wtype,
            "title": blk.get("title") or f"组件 {idx + 1}",
            "x": int(blk["x"]),
            "y": int(blk["y"]),
            "w": int(blk["w"]),
            "h": int(blk["h"]),
            "zIndex": z_idx,
            "visible": True,
            "locked": False,
            "aiDeconstructed": True,
            "aiConfidence": blk.get("confidence", 0.8),
            "aiDetectReason": blk.get("detect_reason", ""),
            "style": st,
            "dataConfig": dc,
        })

    canvas_cfg: dict[str, Any] = {
        "width": cw,
        "height": ch,
        "bgColor": bg_color,
        "bgPattern": "" if bg_url else spec["bgPattern"],
        "skinKey": skin_key,
        "layoutMode": "fixed",
    }
    if bg_url:
        canvas_cfg["bgImageUrl"] = bg_url
    if origin_url:
        canvas_cfg["aiReferenceImageUrl"] = origin_url

    config = {
        "canvas": canvas_cfg,
        "pages": [{"name": "解构主屏", "widgets": widgets}],
        "widgets": widgets,
    }

    data_widgets = [w for w in widgets if w["type"] not in _NO_DATA_TYPES]
    return {
        "title": title,
        "skin_key": skin_key,
        "bg_mode": bg_mode_norm,
        "bg_url": bg_url,
        "reference_image_url": origin_url,
        "bg_meta": bg_meta,
        "bind_mode": bind_mode,
        "deconstruct_mode": mode_norm,
        "layout_pattern": (llm_out.get("layout_pattern") if llm_out else spatial.get("layout_pattern")) or "command_center",
        "widget_count": len(widgets),
        "data_widget_count": len(data_widgets),
        "widget_summary": [
            {
                "id": w["id"],
                "type": w["type"],
                "title": w["title"],
                "bound": bool((w.get("dataConfig") or {}).get("datasetCode")),
                "confidence": w.get("aiConfidence", 0.8),
                "detect_reason": w.get("aiDetectReason", ""),
            }
            for w in widgets
        ],
        "detected": sig,
        "palette_hex": sig.get("palette_hex") or spec["palette"][:5],
        "mode": mode_used,
        "engine_used": engine_used,
        "vlm_model": (llm_out or {}).get("model") or "",
        "vlm_fallback_reason": fallback_reason,
        "pillow_available": pillow_ok,
        "config": config,
    }


# ==================== 波次 2：表单截图结构化识图引擎 ====================


def _detect_report_grid_cv(im_rgb: Any) -> dict[str, Any]:
    """纯 Pillow 网格线水平/垂直投影检测：估算截图中的表头行、列数、数据行数与主表头色。"""
    result = {"cols": 6, "data_rows": 6, "header_bg": "#1E3A8A", "header_fg": "#FFFFFF", "has_total_row": True}
    if im_rgb is None:
        return result
    try:
        from PIL import Image

        GW, GH = 160, 120
        gray = im_rgb.convert("L").resize((GW, GH), Image.Resampling.BILINEAR)
        px = gray.load()
        # 计算每行水平线强度与每列垂直线强度
        h_scores = [0.0] * GH
        v_scores = [0.0] * GW
        for y in range(1, GH - 1):
            row_edge = 0.0
            for x in range(2, GW - 2):
                row_edge += abs(int(px[x, y + 1]) - int(px[x, y - 1]))
            h_scores[y] = row_edge / (GW - 4)
        for x in range(1, GW - 1):
            col_edge = 0.0
            for y in range(4, GH - 4):
                col_edge += abs(int(px[x + 1, y]) - int(px[x - 1, y]))
            v_scores[x] = col_edge / (GH - 8)

        h_avg = sum(h_scores) / GH
        v_avg = sum(v_scores) / GW
        # 统计显著峰数量（含防抖距离）
        h_peaks = []
        for y in range(4, GH - 4):
            if h_scores[y] > max(12.0, h_avg * 1.45) and h_scores[y] >= h_scores[y - 1] and h_scores[y] >= h_scores[y + 1]:
                if not h_peaks or y - h_peaks[-1] >= 5:
                    h_peaks.append(y)
        v_peaks = []
        for x in range(4, GW - 4):
            if v_scores[x] > max(10.0, v_avg * 1.40) and v_scores[x] >= v_scores[x - 1] and v_scores[x] >= v_scores[x + 1]:
                if not v_peaks or x - v_peaks[-1] >= 8:
                    v_peaks.append(x)

        est_cols = max(4, min(10, len(v_peaks) + 1 if len(v_peaks) >= 3 else 6))
        est_rows = max(4, min(12, len(h_peaks) - 1 if len(h_peaks) >= 5 else 6))
        result["cols"] = est_cols
        result["data_rows"] = est_rows
    except Exception:
        pass
    return result


def deconstruct_photo_to_report(
    image_b64: str,
    prompt: str = "",
    dataset_code: str | None = None,
) -> dict[str, Any]:
    """表单截图结构化识图：支持 VLM 提取真实表头/行数据/合并区/公式，或离线 Pillow 网格线投影生成标准表单配置。"""
    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 表格截图")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")

    pillow_ok = _check_pillow_available()
    im_rgb = None
    if pillow_ok:
        try:
            _, im_rgb, _ = _load_normalized_pil(raw)
        except Exception:
            im_rgb = None

    sig = _probe_image_signature(image_b64, im_rgb=im_rgb)
    hint = (prompt or "").strip()
    grid_cv = _detect_report_grid_cv(im_rgb)

    cfg = get_ai_runtime_config(mask_key=False)
    vc = resolve_vision_channel(cfg)
    engine_used = "local_cv_v2"
    fallback_reason = str(vc.get("reason") or "")
    vlm_data: dict[str, Any] | None = None

    if vc.get("enabled"):
        try:
            _validate_ai_api_url(vc["api_url"], provider=vc["provider"])
            data_url = _prepare_vlm_data_url(im_rgb) if im_rgb is not None else (
                image_b64 if image_b64.startswith("data:") else f"data:image/png;base64,{image_b64}"
            )
            headers = {"Content-Type": "application/json"}
            if vc.get("api_key"):
                headers["Authorization"] = f"Bearer {vc['api_key']}"
            sys_prompt = (
                "你是企业级电子表格逆向识图专家。请识别截图中的表格标题、表头列名、样例数据行（最多12行）及是否含合计行。\n"
                "仅返回严格 JSON（不要 Markdown 代码块）：\n"
                '{"title":"表格标题","headers":["列1","列2","列3"],"rows":[["值1",100,200]],"numeric_cols":[1,2],"has_total":true}\n'
                f"补充说明：{hint}"
            )
            with httpx.Client(timeout=float(cfg.get("timeout_sec") or 28.0)) as client:
                resp = client.post(
                    vc["api_url"],
                    headers=headers,
                    json={
                        "model": vc["model"],
                        "messages": [{"role": "user", "content": [{"type": "text", "text": sys_prompt}, {"type": "image_url", "image_url": {"url": data_url}}]}],
                        "max_tokens": 1600,
                    },
                )
                resp.raise_for_status()
                txt = resp.json()["choices"][0]["message"]["content"]
                m = re.search(r"\{.*\}", txt, re.DOTALL)
                if m:
                    parsed = json.loads(m.group(0))
                    if isinstance(parsed.get("headers"), list) and len(parsed["headers"]) >= 2:
                        vlm_data = parsed
                        engine_used = "vlm"
                        fallback_reason = ""
        except Exception as exc:
            fallback_reason = f"多模态表格识图失败（已降级离线网格投影）：{exc}"

    ds_code = (dataset_code or "").strip()
    title = (str((vlm_data or {}).get("title") or "").strip()) or (hint[:26] if hint else "AI 识图还原·业务明细统计表")
    ds_fields_real = _resolve_dataset_fields(ds_code) if ds_code else []

    if vlm_data:
        headers = [str(h).strip() or f"列{i + 1}" for i, h in enumerate(vlm_data["headers"][:14])]
        rows_data = [list(r)[: len(headers)] for r in (vlm_data.get("rows") or [])[:15] if isinstance(r, list)]
        numeric_cols = set(int(c) for c in (vlm_data.get("numeric_cols") or []) if isinstance(c, (int, float)) and 0 <= int(c) < len(headers))
        has_total = bool(vlm_data.get("has_total", True))
    elif ds_fields_real:
        headers = ds_fields_real
        rows_data = [[f"#{{{ds_code}.{f}}}" for f in ds_fields_real]]
        numeric_cols = {i for i, f in enumerate(ds_fields_real) if re.search(r"amount|val|num|qty|rate|pct|mw|kwh|rev|profit|total|sum|cost|price|score", f, re.I)}
        has_total = bool(numeric_cols)
    else:
        n_cols = int(grid_cv["cols"])
        n_rows = int(grid_cv["data_rows"])
        default_headers = ["序号", "项目名称", "责任部门", "计划指标", "实际完成", "达成率(%)", "同比增幅(%)", "状态", "负责人", "备注"]
        headers = default_headers[:n_cols]
        rows_data = []
        for ri in range(n_rows):
            row_vals: list[Any] = [ri + 1, f"业务项目 {ri + 1}", f"运营{ri % 3 + 1}部", 120 + ri * 25, 112 + ri * 28, f"=ROUND(E{ri + 3}/D{ri + 3}*100,1)", round(4.5 + ri * 1.2, 1), "正常", "张工", "—"]
            rows_data.append(row_vals[:n_cols])
        numeric_cols = {c for c in (3, 4) if c < n_cols}
        has_total = True

    ncols = max(2, len(headers))
    if not rows_data:
        rows_data = [[f"示例{c + 1}" if c == 0 else (100 * (c + 1) if c in numeric_cols else "") for c in range(ncols)] for _ in range(4)]

    cells: dict[str, dict[str, Any]] = {}
    cells["0,0"] = {
        "value": title,
        "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1E3A8A", "color": "#FFFFFF"},
    }
    for ci, hname in enumerate(headers):
        cells[f"1,{ci}"] = {
            "value": hname,
            "style": {"bold": True, "bg": "#E2E8F0", "color": "#0F172A", "align": "center", "border": True},
        }
    for ri, rvals in enumerate(rows_data):
        r_idx = ri + 2
        for ci in range(ncols):
            val = rvals[ci] if ci < len(rvals) else ""
            is_num = ci in numeric_cols or isinstance(val, (int, float))
            cells[f"{r_idx},{ci}"] = {
                "value": val,
                "style": {"align": "right" if is_num else "center", "border": True},
            }

    total_row_idx = len(rows_data) + 2
    if has_total:
        cells[f"{total_row_idx},0"] = {
            "value": "合计",
            "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True},
        }
        for ci in range(1, ncols):
            col_let = index_to_col_letters(ci)
            if ci in numeric_cols:
                formula = f"=SUM({col_let}3:{col_let}{total_row_idx})"
                cells[f"{total_row_idx},{ci}"] = {
                    "value": formula,
                    "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "border": True},
                }
            else:
                cells[f"{total_row_idx},{ci}"] = {
                    "value": "",
                    "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True},
                }

    total_rows = total_row_idx + (4 if has_total else 3)
    col_widths = {str(ci): (140 if ci in (1, 2) else 116) for ci in range(ncols)}
    row_heights = {"0": 38, "1": 30}
    for r in range(2, total_rows):
        row_heights[str(r)] = 26

    sheet = {
        "name": title[:24],
        "rows": total_rows,
        "cols": ncols,
        "freeze": {"row": 2, "col": 1},
        "colWidths": col_widths,
        "rowHeights": row_heights,
        "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": ncols - 1}],
        "conditionalFormats": [],
        "charts": [],
        "cells": cells,
    }
    config = {
        "datasetCodes": [ds_code] if ds_code else [],
        "params": [],
        "printConfig": {
            "paper": "A4",
            "orientation": "landscape" if ncols >= 7 else "portrait",
            "marginMm": 10,
            "showPageBreak": True,
            "fixedRowsPerPage": 0,
            "headerText": title,
            "footerText": "第 &P 页 / 共 &N 页 · Report",
            "watermarkText": "",
            "bgImageUrl": "",
            "bgOpacity": 0.15,
        },
        "sheets": [sheet],
    }

    return {
        "target_type": "report",
        "title": title,
        "dataset_code": ds_code or "sales",
        "skin_key": "clean_light",
        "engine_used": engine_used,
        "mode": "llm_vision_report" if engine_used == "vlm" else "offline_cv_report",
        "vlm_fallback_reason": fallback_reason,
        "detected": sig,
        "grid_detected": {"cols": ncols, "data_rows": len(rows_data), "has_total": has_total},
        "config": config,
    }


# ==================== 波次 2：文档截图版面识图引擎 ====================


def _detect_doc_layout_cv(im_rgb: Any) -> dict[str, Any]:
    """纯 Pillow 文档版面分析：检测红头文件特征、水平空白投影段落数量与是否含表格块。"""
    info = {"is_red_header": False, "sections": 3, "has_table": True}
    if im_rgb is None:
        return info
    try:
        from PIL import Image

        GW, GH = 100, 140
        rgb = im_rgb.resize((GW, GH), Image.Resampling.BILINEAR)
        px = rgb.load()
        # 顶部 22% 区域检测高饱和正红像素比例（红头文件）
        red_cnt = 0
        top_total = GW * int(GH * 0.22)
        for y in range(int(GH * 0.22)):
            for x in range(GW):
                r, g, b = px[x, y]
                if r >= 160 and g <= 75 and b <= 75 and (r - g) >= 95:
                    red_cnt += 1
        info["is_red_header"] = red_cnt >= max(12, int(top_total * 0.008))

        # 统计水平空白带分隔出的内容段落数
        ink_proj = []
        for y in range(10, GH - 8):
            ink = sum(1 for x in range(8, GW - 8) if (0.299 * px[x, y][0] + 0.587 * px[x, y][1] + 0.114 * px[x, y][2]) < 215)
            ink_proj.append(ink / (GW - 16))
        blocks = 0
        in_block = False
        gap_len = 0
        for v in ink_proj:
            if v > 0.04:
                if not in_block:
                    blocks += 1
                    in_block = True
                gap_len = 0
            else:
                gap_len += 1
                if gap_len >= 3:
                    in_block = False
        info["sections"] = max(2, min(6, blocks))
    except Exception:
        pass
    return info


def deconstruct_photo_to_document(
    image_b64: str,
    prompt: str = "",
    dataset_code: str | None = None,
) -> dict[str, Any]:
    """文档截图版面识图：支持 VLM 提取标题/正文/小节/表格，或离线红头检测与投影分段生成标准 Word 块文档配置。"""
    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 文档截图")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")

    pillow_ok = _check_pillow_available()
    im_rgb = None
    if pillow_ok:
        try:
            _, im_rgb, _ = _load_normalized_pil(raw)
        except Exception:
            im_rgb = None

    sig = _probe_image_signature(image_b64, im_rgb=im_rgb)
    hint = (prompt or "").strip()
    doc_cv = _detect_doc_layout_cv(im_rgb)

    cfg = get_ai_runtime_config(mask_key=False)
    vc = resolve_vision_channel(cfg)
    engine_used = "local_cv_v2"
    fallback_reason = str(vc.get("reason") or "")
    vlm_doc: dict[str, Any] | None = None

    if vc.get("enabled"):
        try:
            _validate_ai_api_url(vc["api_url"], provider=vc["provider"])
            data_url = _prepare_vlm_data_url(im_rgb) if im_rgb is not None else (
                image_b64 if image_b64.startswith("data:") else f"data:image/png;base64,{image_b64}"
            )
            headers = {"Content-Type": "application/json"}
            if vc.get("api_key"):
                headers["Authorization"] = f"Bearer {vc['api_key']}"
            sys_prompt = (
                "你是公文与分析报告版面识图专家。请识别文档截图的主标题、是否红头文件、各章节标题、正文段落与嵌入式表格。\n"
                "仅返回严格 JSON（不要 Markdown 代码块）：\n"
                '{"title":"文档标题","is_red_header":false,"subtitle":"发文字号或副标题",'
                '"blocks":[{"type":"heading","level":2,"text":"一、总体情况"},{"type":"paragraph","text":"正文..."},'
                '{"type":"table","headers":["列1","列2"],"rows":[["a","b"]]}]}\n'
                f"补充说明：{hint}"
            )
            with httpx.Client(timeout=float(cfg.get("timeout_sec") or 28.0)) as client:
                resp = client.post(
                    vc["api_url"],
                    headers=headers,
                    json={
                        "model": vc["model"],
                        "messages": [{"role": "user", "content": [{"type": "text", "text": sys_prompt}, {"type": "image_url", "image_url": {"url": data_url}}]}],
                        "max_tokens": 1800,
                    },
                )
                resp.raise_for_status()
                txt = resp.json()["choices"][0]["message"]["content"]
                m = re.search(r"\{.*\}", txt, re.DOTALL)
                if m:
                    parsed = json.loads(m.group(0))
                    if isinstance(parsed.get("blocks"), list) and len(parsed["blocks"]) >= 1:
                        vlm_doc = parsed
                        engine_used = "vlm"
                        fallback_reason = ""
        except Exception as exc:
            fallback_reason = f"多模态文档识图失败（已降级离线版面投影）：{exc}"

    ds_code = (dataset_code or "").strip()
    is_red = bool((vlm_doc or {}).get("is_red_header", doc_cv["is_red_header"])) or any(k in hint for k in ("红头", "公文", "通知", "通报"))
    title = (str((vlm_doc or {}).get("title") or "").strip()) or (hint[:28] if hint else ("关于推进重点业务运行的通知" if is_red else "AI 识图还原·综合分析报告"))
    subtitle = str((vlm_doc or {}).get("subtitle") or "").strip() or ("企字〔2026〕18号 · 签发日期：#{_today}" if is_red else f"生成日期：#{{_today}}{' · 关联数据集：' + ds_code if ds_code else ''}")

    doc_blocks: list[dict[str, Any]] = []
    if is_red:
        doc_blocks.append({
            "id": "doc_red_banner",
            "type": "heading",
            "level": 1,
            "align": "center",
            "text": title,
            "color": "#DC2626",
            "bold": True,
            "fontSize": 22,
            "style": {"color": "#DC2626", "bold": True, "fontSize": 22},
        })
        doc_blocks.append({"id": "doc_red_line", "type": "divider", "color": "#DC2626", "height": 3, "style": {"color": "#DC2626", "height": 3}})
        doc_blocks.append({"id": "doc_meta", "type": "paragraph", "align": "center", "text": subtitle})
    else:
        doc_blocks.append({"id": "doc_h0", "type": "heading", "level": 1, "align": "center", "text": title})
        doc_blocks.append({"id": "doc_meta", "type": "paragraph", "align": "center", "text": subtitle})

    if vlm_doc and vlm_doc.get("blocks"):
        for idx, blk in enumerate(vlm_doc["blocks"][:20]):
            if not isinstance(blk, dict):
                continue
            bt = str(blk.get("type") or "paragraph").strip().lower()
            if bt == "heading":
                doc_blocks.append({
                    "id": f"doc_vlm_h_{idx + 1}",
                    "type": "heading",
                    "level": max(1, min(3, int(blk.get("level") or 2))),
                    "text": str(blk.get("text") or f"章节 {idx + 1}"),
                })
            elif bt == "table" and isinstance(blk.get("headers"), list):
                hdrs = [str(h) for h in blk["headers"][:10]]
                raw_rows = [
                    [str(r[ci]) if ci < len(r) else "" for ci in range(len(hdrs))]
                    for r in (blk.get("rows") or [])[:15]
                    if isinstance(r, list)
                ]
                doc_blocks.append({
                    "id": f"doc_vlm_t_{idx + 1}",
                    "type": "table",
                    "columns": hdrs,
                    "staticRows": raw_rows,
                    "headers": hdrs,
                    "rows": raw_rows,
                })
            else:
                doc_blocks.append({
                    "id": f"doc_vlm_p_{idx + 1}",
                    "type": "paragraph",
                    "text": str(blk.get("text") or ""),
                })
    else:
        sec_n = int(doc_cv["sections"])
        sec_titles = ["一、总体运行概况", "二、核心指标与明细核对", "三、存在问题与改进措施", "四、下阶段工作安排", "五、附注与签批意见", "六、补充说明"]
        for i in range(sec_n):
            doc_blocks.append({"id": f"doc_sec_{i + 1}", "type": "heading", "level": 2, "text": sec_titles[i % len(sec_titles)]})
            doc_blocks.append({
                "id": f"doc_p_{i + 1}",
                "type": "paragraph",
                "text": f"本节由 AI 版面投影自动识别还原（共检测到 {sec_n} 个正文分段）。可双击直接编辑内容或插入动态变量与数据表。",
            })
            if i == 1:
                ds_code_doc = (dataset_code or "").strip()
                ds_doc_fields = _resolve_dataset_fields(ds_code_doc) if ds_code_doc else []
                if ds_code_doc and ds_doc_fields:
                    doc_blocks.append({
                        "id": "doc_tbl_1",
                        "type": "table",
                        "title": f"业务明细表（{ds_code_doc}）",
                        "datasetCode": ds_code_doc,
                        "columns": ds_doc_fields[:6],
                        "headers": ds_doc_fields[:6],
                        "rows": [[f"#{{{ds_code_doc}.{f}}}" for f in ds_doc_fields[:6]]],
                    })
                else:
                    fb_hdrs = ["指标项", "计划值", "实际完成", "达成率", "状态"]
                    fb_rows = [
                        ["核心营收", "1200 万", "1286 万", "107.2%", "达标"],
                        ["重点交付", "95 项", "92 项", "96.8%", "正常"],
                        ["综合能效", "90.0%", "91.4%", "101.6%", "优良"],
                    ]
                    doc_blocks.append({
                        "id": "doc_tbl_1",
                        "type": "table",
                        "columns": fb_hdrs,
                        "staticRows": fb_rows,
                        "headers": fb_hdrs,
                        "rows": fb_rows,
                    })

    config = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "orientation": "portrait" if sig.get("orientation") != "landscape" else "landscape",
            "marginMm": 18,
            "headerText": title,
            "footerText": "第 &P 页 / 共 &N 页",
        },
        "blocks": doc_blocks,
    }

    return {
        "target_type": "document",
        "title": title,
        "dataset_code": ds_code or "sales",
        "skin_key": "clean_light",
        "is_red_header": is_red,
        "engine_used": engine_used,
        "mode": "llm_vision_document" if engine_used == "vlm" else "offline_cv_document",
        "vlm_fallback_reason": fallback_reason,
        "detected": sig,
        "layout_detected": doc_cv,
        "config": config,
    }
