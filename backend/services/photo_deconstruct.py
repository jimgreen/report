"""v23.2 AI 照片一键解构大屏模板引擎（底图/背景样式 + 视觉主体裁切 + 系列可编辑可视化组件）。

支持双引擎协同：
1. 在线多模态视觉大模型（已配置外部视觉模型时）：精准识别照片标题、皮肤、真实导航项、视觉主体（从原图按坐标
   裁切为独立可编辑 image 图层）、说明文案（透明 textbox）与数据组件（带原图演示初值 demoValue / 单位 / 主色）；
2. 离线计算机视觉解构引擎（Pillow 零外部 API 依赖）：自动提取主背景色/亮暗度/精装皮肤、生成适度柔化的氛围底图并
   落盘至 /api/uploads/{fid}，通过边缘梯度与空间能量分布拆解出零重叠的可编辑组件体系。
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import uuid
from pathlib import Path
from typing import Any

import httpx

from backend.db import get_meta_conn, get_uploads_dir, now_iso
from backend.services.auth_service import get_current_user_ctx
from backend.services.smart_generator import (
    _SCREEN_SKIN_SPECS,
    _probe_image_signature,
    get_ai_runtime_config,
)

# 允许视觉模型直接映射的平台合法大屏组件类型白名单
_VALID_WIDGET_TYPES = {
    "title", "textbox", "image", "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel",
    "scatter", "liquid", "wordcloud", "progress", "map", "clock", "marquee",
    "combo", "carousel_card", "status", "decoration",
    "page_nav", "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp",
    "ec_sankey", "ec_sunburst", "ec_treemap", "ec_heatmap", "ec_polar", "ec_pictorial",
    "ec_stacked_bar", "ec_hbar", "ec_area_stack", "ec_nested_pie", "ec_radial_bar",
}

_DATA_WIDGET_TYPES = {
    "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel", "scatter", "liquid",
    "wordcloud", "progress", "map", "combo", "carousel_card", "status",
    "pk_bar", "peak_bar", "multi_gauge", "quad_kpi", "alert_feed", "device_lamp",
    "ec_sankey", "ec_sunburst", "ec_treemap", "ec_heatmap", "ec_polar", "ec_pictorial",
    "ec_stacked_bar", "ec_hbar", "ec_area_stack", "ec_nested_pie", "ec_radial_bar",
}

_NO_DATA_TYPES = {"title", "textbox", "clock", "marquee", "decoration", "page_nav", "image", "iframe", "shape"}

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


def _decode_image_bytes(image_b64: str) -> bytes:
    raw_s = (image_b64 or "").strip()
    if "," in raw_s and raw_s.lower().startswith("data:"):
        raw_s = raw_s.split(",", 1)[1]
    return base64.b64decode(raw_s, validate=False)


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


def _build_backdrop_asset(raw: bytes, bg_mode: str, is_light: bool) -> tuple[str, dict[str, Any]]:
    """根据底图模式生成落盘底图 URL（clean_blur 轻柔化氛围底图 / original 透底原图 / skin_only 纯皮肤底纹）。"""
    if bg_mode == "skin_only" or not raw:
        return "", {"mode": "skin_only", "url": "", "note": "仅提取配色与皮肤底纹"}
    try:
        from PIL import Image, ImageEnhance, ImageFilter

        with Image.open(io.BytesIO(raw)) as im:
            rgb = im.convert("RGB")
            max_w = 1920
            if rgb.width > max_w:
                nh = max(1, int(round(rgb.height * (max_w / rgb.width))))
                rgb = rgb.resize((max_w, nh), Image.Resampling.LANCZOS)

            if bg_mode == "clean_blur":
                # 轻柔化氛围底图：保留 68% 原图光影质感与构图层次，仅适度柔化消除锐利文字干扰
                blurred = rgb.filter(ImageFilter.GaussianBlur(radius=4.5))
                if is_light:
                    white = Image.new("RGB", blurred.size, (244, 247, 251))
                    out_im = Image.blend(blurred, white, 0.48)
                else:
                    out_im = ImageEnhance.Brightness(blurred).enhance(0.66)
                    out_im = ImageEnhance.Contrast(out_im).enhance(1.06)
                fname = "ai_deconstruct_ambient_v2.jpg"
            else:
                out_im = rgb
                fname = "ai_deconstruct_origin.jpg"

            buf = io.BytesIO()
            out_im.save(buf, format="JPEG", quality=86, optimize=True)
            url = _store_upload_bytes(buf.getvalue(), fname, "image/jpeg")
            return url, {"mode": bg_mode, "url": url, "width": out_im.width, "height": out_im.height}
    except Exception:
        url = _store_upload_bytes(raw, "ai_deconstruct_raw.png", "image/png")
        return url, {"mode": bg_mode, "url": url}


def _crop_region_asset(raw: bytes, x_pct: float, y_pct: float, w_pct: float, h_pct: float, tag: str = "subject") -> str:
    """从上传原图中按归一化区域精确裁切出视觉主体（如 3D 车身/厂区模型/场景图），带柔和边缘羽化落盘为 PNG。"""
    if not raw:
        return ""
    try:
        from PIL import Image, ImageDraw, ImageFilter

        with Image.open(io.BytesIO(raw)) as im:
            rgba = im.convert("RGBA")
            W, H = rgba.size
            x0 = max(0, min(W - 4, int(round(x_pct * W))))
            y0 = max(0, min(H - 4, int(round(y_pct * H))))
            x1 = max(x0 + 4, min(W, int(round((x_pct + w_pct) * W))))
            y1 = max(y0 + 4, min(H, int(round((y_pct + h_pct) * H))))
            crop = rgba.crop((x0, y0, x1, y1))
            if crop.width > 960:
                nh = max(1, int(round(crop.height * (960 / crop.width))))
                crop = crop.resize((960, nh), Image.Resampling.LANCZOS)

            # 四周加轻微柔和羽化蒙版，使裁切出的视觉主体自然融入画布底图无生硬方边
            cw, ch = crop.size
            mask = Image.new("L", (cw, ch), 0)
            draw = ImageDraw.Draw(mask)
            pad = max(6, min(20, int(min(cw, ch) * 0.05)))
            draw.rounded_rectangle([pad, pad, cw - pad, ch - pad], radius=max(8, pad), fill=255)
            mask = mask.filter(ImageFilter.GaussianBlur(radius=max(4, pad * 0.65)))
            crop.putalpha(mask)

            buf = io.BytesIO()
            crop.save(buf, format="PNG", optimize=True)
            return _store_upload_bytes(buf.getvalue(), f"ai_crop_{tag}.png", "image/png")
    except Exception:
        return ""


def _analyze_spatial_energy(raw: bytes) -> dict[str, Any]:
    """用 Pillow 64×36 网格分析照片的边缘能量、三栏分布、顶部卡片特征与背景主色。"""
    info: dict[str, Any] = {
        "layout_pattern": "command_center",
        "edge_bg_hex": "",
        "left_rows": 2,
        "right_rows": 2,
        "center_has_visual": True,
        "has_top_kpi_strip": False,
    }
    if not raw:
        return info
    try:
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as im:
            rgb = im.convert("RGB").resize((64, 36))
            px = rgb.load()
            edge_samples = []
            for x in range(64):
                edge_samples.append(px[x, 0])
                edge_samples.append(px[x, 35])
            for y in range(36):
                edge_samples.append(px[0, y])
                edge_samples.append(px[63, y])
            rs = sorted(c[0] for c in edge_samples)
            gs = sorted(c[1] for c in edge_samples)
            bs = sorted(c[2] for c in edge_samples)
            mid = len(edge_samples) // 2
            info["edge_bg_hex"] = f"#{rs[mid]:02X}{gs[mid]:02X}{bs[mid]:02X}"

            def _luma(c: tuple[int, int, int]) -> float:
                return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]

            grad = [[0.0] * 64 for _ in range(36)]
            for y in range(1, 35):
                for x in range(1, 63):
                    gx = abs(_luma(px[x + 1, y]) - _luma(px[x - 1, y]))
                    gy = abs(_luma(px[x, y + 1]) - _luma(px[x, y - 1]))
                    grad[y][x] = gx + gy

            def _zone_energy(x0: int, x1: int, y0: int, y1: int) -> float:
                vals = [grad[y][x] for y in range(y0, y1) for x in range(x0, x1)]
                return sum(vals) / max(1, len(vals))

            left_e = _zone_energy(1, 18, 5, 34)
            mid_e = _zone_energy(19, 45, 7, 30)
            right_e = _zone_energy(46, 63, 5, 34)
            top_band_e = _zone_energy(3, 61, 4, 10)
            bot_band_e = _zone_energy(3, 61, 24, 34)

            luma_all = sum(_luma(px[x, y]) for y in range(36) for x in range(64)) / (64 * 36)
            if luma_all >= 165 or (top_band_e > left_e * 1.15 and abs(left_e - right_e) < 6 and bot_band_e > mid_e * 0.85):
                info["layout_pattern"] = "kpi_grid"
                info["has_top_kpi_strip"] = True
            else:
                info["layout_pattern"] = "command_center"
                info["center_has_visual"] = mid_e >= min(left_e, right_e) * 0.65

            def _count_rows(x0: int, x1: int) -> int:
                proj = [sum(grad[y][x] for x in range(x0, x1)) / max(1, x1 - x0) for y in range(5, 35)]
                avg = sum(proj) / max(1, len(proj))
                valleys = 0
                in_valley = False
                for v in proj[3:-3]:
                    if v < avg * 0.72 and not in_valley:
                        valleys += 1
                        in_valley = True
                    elif v > avg * 0.92:
                        in_valley = False
                return 3 if valleys >= 2 else 2

            info["left_rows"] = _count_rows(1, 18)
            info["right_rows"] = _count_rows(46, 63)
    except Exception:
        pass
    return info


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


def _sanitize_and_resolve_blocks(
    blocks: list[dict[str, Any]],
    cw: int,
    ch: int,
    raw: bytes,
    skin_key: str,
) -> list[dict[str, Any]]:
    """对视觉大模型识别出的区块做语义纠偏、视觉主体裁切与重叠消解，杜绝乱用 decoration 或遮挡数据组件。"""
    cleaned: list[dict[str, Any]] = []
    for idx, blk in enumerate(blocks):
        b = dict(blk)
        wt = str(b.get("type") or "bar")
        title = str(b.get("title") or "")
        w_px, h_px = int(b.get("w") or 200), int(b.get("h") or 120)
        y_px = int(b.get("y") or 0)

        # 1) 纠正被误标为 decoration 的核心视觉主体 / 静态文字 / 光效
        if wt == "decoration":
            if any(k in title for k in ("3D", "3d", "车身", "汽车", "模型", "展台", "实景", "楼宇", "建筑", "厂区", "园区", "主图", "插画", "展示区")):
                b["type"] = "image"
                b["crop_subject"] = True
            elif any(k in title for k in ("声明", "说明", "标语", "口号", "文字", "简介", "备注", "注释", "标语", "免责", "副标")):
                b["type"] = "textbox"
                b["transparent"] = True
                if not b.get("text"):
                    b["text"] = title
            elif any(k in title for k in ("光效", "背景", "底纹", "氛围", "光晕")):
                # 纯光效已由底图承担，避免在画布上堆出多余方块遮挡图表
                continue
            elif any(k in title for k in ("入口", "按钮", "菜单", "切换", "导航")):
                b["type"] = "page_nav"
                b.setdefault("items", [title])
            else:
                # 仅顶部窄横条允许使用顶栏 decoKind；中大型区域改用边框或光圈，绝不拉伸顶栏
                if y_px < ch * 0.14 and h_px <= 84 and w_px >= cw * 0.35:
                    b["decoKind"] = b.get("decoKind") or _SCREEN_SKIN_SPECS[skin_key]["decoTitle"]
                elif min(w_px, h_px) <= 180 and abs(w_px - h_px) <= 80:
                    b["decoKind"] = "halo_ring"
                elif h_px <= 48:
                    b["decoKind"] = "sub_title_bar"
                else:
                    b["decoKind"] = "border_gold" if skin_key == "black_gold" else "border_tech"

        # 2) 若需要裁切视觉主体为独立 image 图层，从原图按归一化坐标裁切落盘
        if b["type"] == "image" and b.get("crop_subject") and not b.get("url"):
            xp = float(b.get("x_pct", b["x"] / max(1, cw)))
            yp = float(b.get("y_pct", b["y"] / max(1, ch)))
            wp = float(b.get("w_pct", b["w"] / max(1, cw)))
            hp = float(b.get("h_pct", b["h"] / max(1, ch)))
            crop_url = _crop_region_asset(raw, xp, yp, wp, hp, tag=f"m{idx + 1}")
            if crop_url:
                b["url"] = crop_url
            else:
                continue

        cleaned.append(b)

    # 3) 碰撞消解：剔除与数据组件高度重叠（>30%）的非顶栏 decoration，避免遮挡仪表盘/图表
    data_boxes = [b for b in cleaned if b["type"] in _DATA_WIDGET_TYPES]
    final_blocks: list[dict[str, Any]] = []
    for b in cleaned:
        if b["type"] == "decoration" and not str(b.get("decoKind") or "").startswith("title_bar"):
            if any(_box_overlap_ratio(b, db) > 0.30 for db in data_boxes):
                continue
        final_blocks.append(b)
    return final_blocks


def _try_llm_vision_deconstruct(
    image_b64: str,
    sig: dict[str, Any],
    prompt: str,
    cw: int,
    ch: int,
) -> dict[str, Any] | None:
    """若配置了外部视觉大模型，精准识别大屏标题、皮肤、视觉主体、文字说明与数据组件（含初值、单位与配色）。"""
    cfg = get_ai_runtime_config(mask_key=False)
    api_url = str(cfg.get("api_url") or "").strip() if cfg.get("provider") != "offline" else ""
    if not api_url or not image_b64 or len(image_b64) <= 32:
        return None
    data_url = image_b64 if image_b64.startswith("data:") else f"data:image/{sig['format'] if sig['format'] != 'unknown' else 'png'};base64,{image_b64}"
    headers = {"Content-Type": "application/json"}
    if cfg.get("api_key"):
        headers["Authorization"] = f"Bearer {cfg['api_key']}"

    sys_instruction = (
        "你是企业级可视化大屏逆向解构专家。请仔细观察图片，将画面精准拆解为不重叠的可编辑组件清单。\n"
        "严格遵守以下分类规则：\n"
        "1. 顶部主标题（仅限顶部窄条 h_pct<=0.11）：用 type=\"title\"（或 decoration 且 decoKind=\"title_bar_wing\"）；\n"
        "2. 导航/切页菜单（如 动力系统/车身展示/内饰漫游）：用 type=\"page_nav\"，并填写 items 数组；\n"
        "3. 画面中的 3D 模型/汽车/建筑/设备实景/插画主体：必须用 type=\"image\"（系统会自动从原图裁切该主体）；绝不可用 decoration 替代！\n"
        "4. 标语/特性说明/底部注释文字：必须用 type=\"textbox\"，填写 text 与 transparent:true；绝不可用 decoration！\n"
        "5. 数据可视化组件（kpi/gauge/liquid/line/bar/pie/table/map/pk_bar/peak_bar/multi_gauge/quad_kpi/alert_feed/device_lamp）："
        "提取原图中可见的演示数字 demoValue（数值）、unit（如 km/h、%、万元）、max（仪表盘上限）、color（十六进制主色，如红色 #EF4444、青蓝 #38BDF8），"
        "若该组件在原图中没有实心卡片底框则设 transparent:true。\n"
        "6. 不要为纯光效/背景光带创建独立组件，背景底图会保留光效。\n"
        "仅返回严格 JSON（不要 Markdown 代码块）：\n"
        '{"title":"大屏标题","skin":"deep_blue|black_gold|emerald_industrial|clean_light","layout_pattern":"showcase|command_center|kpi_grid",'
        '"widgets":[{"type":"...","title":"中文标题","x_pct":0.02,"y_pct":0.10,"w_pct":0.24,"h_pct":0.28,'
        '"text":"","items":[],"demoValue":null,"unit":"","max":100,"color":"","transparent":false}]}\n'
        f"补充需求：{prompt or '请精准还原图中所有核心视觉主体、导航、仪表/图表和文字区（4~14个不重叠组件）。'}"
    )
    try:
        with httpx.Client(timeout=float(cfg.get("timeout_sec") or 28.0)) as client:
            resp = client.post(
                api_url,
                headers=headers,
                json={
                    "model": cfg.get("vision_model") or cfg.get("model") or "gpt-4o",
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": sys_instruction},
                                {"type": "image_url", "image_url": {"url": data_url}},
                            ],
                        }
                    ],
                    "max_tokens": 1600,
                },
            )
            resp.raise_for_status()
            txt = resp.json()["choices"][0]["message"]["content"]
            m = re.search(r"\{.*\}", txt, re.DOTALL)
            if not m:
                return None
            parsed = json.loads(m.group(0))
            raw_widgets = parsed.get("widgets")
            if not isinstance(raw_widgets, list) or len(raw_widgets) < 2:
                return None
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
                })
            if len(blocks) < 2:
                return None
            return {
                "title": str(parsed.get("title") or "").strip(),
                "skin": str(parsed.get("skin") or "").strip(),
                "layout_pattern": str(parsed.get("layout_pattern") or "command_center").strip(),
                "blocks": blocks,
            }
    except Exception:
        return None


def _build_cv_layout_blocks(
    title: str,
    cw: int,
    ch: int,
    skin_key: str,
    spatial: dict[str, Any],
    hint: str,
) -> list[dict[str, Any]]:
    """根据 CV 空间投影分析结果与画幅，拆解出高精度、零重叠的可视化组件布局区块。"""
    pad = 16
    gap = 12
    blocks: list[dict[str, Any]] = []
    is_wide = cw >= 1600
    is_light = skin_key == "clean_light"
    pattern = spatial.get("layout_pattern") or "command_center"

    if is_light:
        blocks.append({"id": "dec_top_title", "type": "title", "title": title, "x": pad, "y": 10, "w": int(cw * 0.68), "h": 44, "text": title})
        blocks.append({"id": "dec_top_clock", "type": "clock", "title": "实时时钟", "x": pad + int(cw * 0.68) + gap, "y": 10, "w": cw - pad * 2 - int(cw * 0.68) - gap, "h": 44})
        top_y = 66
    else:
        deco_kind = _SCREEN_SKIN_SPECS[skin_key]["decoTitle"]
        blocks.append({"id": "dec_top_bar", "type": "decoration", "title": title, "x": pad, "y": 8, "w": cw - pad * 2, "h": 54, "decoKind": deco_kind, "text": title})
        nav_w = 380
        blocks.append({"id": "dec_page_nav", "type": "page_nav", "title": "大屏分页导航", "x": (cw - nav_w) // 2, "y": 66, "w": nav_w, "h": 34})
        top_y = 108

    avail_h = ch - top_y - pad
    inner_w = cw - pad * 2

    is_factory = any(k in hint for k in ("工厂", "产线", "设备", "管网", "水厂", "工业", "运维", "园区"))
    is_geo = any(k in hint for k in ("地图", "区域", "全国", "城市", "物流", "交通", "地产", "管网", "水厂"))

    if pattern == "kpi_grid" and not is_wide:
        kpi_h = 84
        kpi_w = (inner_w - gap * 3) // 4
        kpi_titles = ["核心指标总计", "目标达成均值", "活跃业务单量", "实时健康评分"]
        for i in range(4):
            blocks.append({
                "id": f"dec_kpi_{i + 1}", "type": "kpi", "title": kpi_titles[i],
                "x": pad + i * (kpi_w + gap), "y": top_y, "w": kpi_w, "h": kpi_h,
            })
        row2_y = top_y + kpi_h + gap
        row2_h = int((avail_h - kpi_h - gap * 2) * 0.50)
        row3_y = row2_y + row2_h + gap
        row3_h = ch - pad - row3_y

        c1_w = int(inner_w * 0.35)
        c2_w = int(inner_w * 0.36)
        c3_w = inner_w - c1_w - c2_w - gap * 2
        blocks.append({"id": "dec_mid_1", "type": "pk_bar", "title": "双维度对比 PK", "x": pad, "y": row2_y, "w": c1_w, "h": row2_h})
        blocks.append({"id": "dec_mid_2", "type": "quad_kpi", "title": "核心构成四象限", "x": pad + c1_w + gap, "y": row2_y, "w": c2_w, "h": row2_h})
        blocks.append({"id": "dec_mid_3", "type": "gauge", "title": "综合达成仪表盘", "x": pad + c1_w + c2_w + gap * 2, "y": row2_y, "w": c3_w, "h": row2_h, "demoValue": 88.5, "unit": "%"})

        b1_w = int(inner_w * 0.44)
        b2_w = inner_w - b1_w - gap
        blocks.append({"id": "dec_bot_1", "type": "bar", "title": "周期趋势分析", "x": pad, "y": row3_y, "w": b1_w, "h": row3_h})
        blocks.append({"id": "dec_bot_2", "type": "table", "title": "重点明细监控表", "x": pad + b1_w + gap, "y": row3_y, "w": b2_w, "h": row3_h})
        return blocks

    side_ratio = 0.23 if is_wide else 0.27
    left_w = int(inner_w * side_ratio)
    right_w = int(inner_w * side_ratio)
    mid_w = inner_w - left_w - right_w - gap * 2
    mid_x = pad + left_w + gap
    right_x = mid_x + mid_w + gap

    l_rows = int(spatial.get("left_rows") or 2)
    l_h = (avail_h - gap * (l_rows - 1)) // l_rows
    l_types = (["device_lamp", "peak_bar", "alert_feed"] if is_factory else ["quad_kpi", "line", "alert_feed"])[:l_rows]
    l_titles = (["设备状态灯牌", "周期峰值趋势", "实时预警事件流"] if is_factory else ["核心结构四象限", "关键指标走势", "异常预警动态"])[:l_rows]
    for i in range(l_rows):
        h_i = (ch - pad - (top_y + i * (l_h + gap))) if i == l_rows - 1 else l_h
        blocks.append({
            "id": f"dec_left_{i + 1}", "type": l_types[i], "title": l_titles[i],
            "x": pad, "y": top_y + i * (l_h + gap), "w": left_w, "h": h_i,
        })

    kpi_n = 4 if is_wide else 3
    kpi_h = 82
    kpi_w = (mid_w - gap * (kpi_n - 1)) // kpi_n
    for i in range(kpi_n):
        blocks.append({
            "id": f"dec_mkpi_{i + 1}", "type": "kpi", "title": f"核心指标 #{i + 1}",
            "x": mid_x + i * (kpi_w + gap), "y": top_y, "w": kpi_w, "h": kpi_h,
        })
    main_y = top_y + kpi_h + gap
    main_h = int((avail_h - kpi_h - gap * 2) * 0.56)
    bot_y = main_y + main_h + gap
    bot_h = ch - pad - bot_y

    center_type = "map" if is_geo else ("peak_bar" if is_factory else "line")
    center_title = "空间态势主视图" if is_geo else ("产线运行主态势" if is_factory else "核心经营主趋势")
    if is_wide:
        mw1 = int(mid_w * 0.70)
        mw2 = mid_w - mw1 - gap
        blocks.append({"id": "dec_center_main", "type": center_type, "title": center_title, "x": mid_x, "y": main_y, "w": mw1, "h": main_h})
        blocks.append({"id": "dec_center_liq", "type": "liquid", "title": "综合达成水球", "x": mid_x + mw1 + gap, "y": main_y, "w": mw2, "h": main_h, "demoValue": 86.0, "unit": "%"})
    else:
        blocks.append({"id": "dec_center_main", "type": center_type, "title": center_title, "x": mid_x, "y": main_y, "w": mid_w, "h": main_h})
    blocks.append({"id": "dec_center_tbl", "type": "table", "title": "实时明细监控台账", "x": mid_x, "y": bot_y, "w": mid_w, "h": bot_h})

    r_rows = int(spatial.get("right_rows") or 2)
    r_h = (avail_h - gap * (r_rows - 1)) // r_rows
    r_types = (["multi_gauge", "pk_bar", "bar"] if r_rows == 3 else ["multi_gauge", "pk_bar"])
    r_titles = (["多维达成率环组", "双向指标 PK 对比", "分类排行统计"] if r_rows == 3 else ["多维达成率环组", "双向指标 PK 对比"])
    for i in range(r_rows):
        h_i = (ch - pad - (top_y + i * (r_h + gap))) if i == r_rows - 1 else r_h
        blocks.append({
            "id": f"dec_right_{i + 1}", "type": r_types[i], "title": r_titles[i],
            "x": right_x, "y": top_y + i * (r_h + gap), "w": right_w, "h": h_i,
        })

    return blocks


def _check_pillow_available() -> bool:
    try:
        import PIL  # noqa: F401
        return True
    except Exception:
        return False


_MAX_PHOTO_UPLOAD_BYTES = 12 * 1024 * 1024


def deconstruct_photo_to_dashboard(
    image_b64: str,
    prompt: str = "",
    bg_mode: str = "clean_blur",
    bind_mode: str = "unbound",
    dataset_code: str | None = None,
) -> dict[str, Any]:
    """将用户上传的照片自动解构为「底图/背景样式 + 视觉主体裁切 + 系列可视化组件」完整可编辑大屏模板配置。"""
    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 照片")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")
    pillow_ok = _check_pillow_available()

    sig = _probe_image_signature(image_b64)
    hint = (prompt or "").strip()
    spatial = _analyze_spatial_energy(raw)
    cw = 1920 if sig.get("is_ultrawide") else 1280
    ch = 740

    # 1. 优先尝试外部多模态视觉模型解构，不可用时回退离线 CV 区块解构
    llm_out = _try_llm_vision_deconstruct(image_b64, sig, hint, cw, ch)
    mode_used = "llm_vision_deconstruct" if llm_out else "offline_cv_deconstruct"

    # 2. 确定视觉皮肤与主色调
    skin_key = (llm_out.get("skin") if llm_out else "") or sig.get("detected_skin") or "deep_blue"
    if skin_key not in _SCREEN_SKIN_SPECS:
        skin_key = sig.get("detected_skin") or "deep_blue"
    if any(k in hint for k in ("黑金", "琥珀", "高端金")):
        skin_key = "black_gold"
    elif any(k in hint for k in ("绿", "工业", "工厂", "水厂", "能源")):
        skin_key = "emerald_industrial"
    elif any(k in hint for k in ("白底", "浅色", "商务白", "简约白")):
        skin_key = "clean_light"

    spec = _SCREEN_SKIN_SPECS[skin_key]
    is_light = skin_key == "clean_light"
    bg_mode_norm = bg_mode if bg_mode in ("clean_blur", "original", "skin_only") else "clean_blur"

    # 3. 解构并生成背景底图落盘资源
    bg_url, bg_meta = _build_backdrop_asset(raw, bg_mode_norm, is_light)

    # 4. 组装标题与可视化组件区块清单（并做语义纠偏、主体裁切与重叠消解）
    title = (
        (llm_out.get("title") if llm_out else "")
        or (hint[:26] if hint else "AI 照片解构·可视化大屏模板")
    )
    raw_blocks = (
        _sanitize_and_resolve_blocks(llm_out["blocks"], cw, ch, raw, skin_key)
        if llm_out
        else _build_cv_layout_blocks(title, cw, ch, skin_key, spatial, hint)
    )
    is_showcase_layout = (llm_out or {}).get("layout_pattern") == "showcase" or any(b.get("type") == "image" for b in raw_blocks)

    # 5. 转换为标准大屏组件对象
    widgets: list[dict[str, Any]] = []
    for idx, blk in enumerate(raw_blocks):
        wtype = blk["type"]
        blk_color = blk.get("color") if re.match(r"^#[0-9a-fA-F]{6}$", str(blk.get("color") or "")) else spec["color"]
        is_trans = bool(blk.get("transparent")) or wtype in ("decoration", "page_nav", "image", "textbox") or (is_showcase_layout and wtype in ("title", "gauge", "liquid", "kpi"))
        st: dict[str, Any] = {
            "color": blk_color,
            "accentColor": spec["accent"],
            "textColor": spec["textColor"],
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
            st["color"] = blk_color if blk.get("color") else spec["textColor"]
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
            st["variant"] = "gold_badge" if skin_key == "black_gold" else ("industrial_tile" if skin_key == "emerald_industrial" else "glow_card")
            st["agg"] = "sum"
            if blk.get("demoValue") is not None:
                st["demoValue"] = blk["demoValue"]
            if blk.get("unit"):
                st["unit"] = blk["unit"]
        elif wtype == "gauge":
            st["variant"] = "black_gold" if skin_key == "black_gold" else "arc_tick"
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
            dc = {"text": blk.get("text") or title, "subtitle": ""}
        elif wtype == "image":
            dc = {"url": blk.get("url") or ""}
        elif wtype not in _NO_DATA_TYPES:
            if bind_mode == "auto_sample":
                sample_dc = dict(_SAMPLE_DS_BY_TYPE.get(wtype) or {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"})
                if dataset_code:
                    sample_dc["datasetCode"] = dataset_code
                dc = sample_dc
            else:
                dc = {"datasetCode": "", "aiNeedBind": True}

        # 分层原则：视觉主体 image(z=2) & 非顶栏装饰(z=1) 永远在数据组件(z=4)和顶栏/导航(z=6)下方，绝不遮挡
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
            "style": st,
            "dataConfig": dc,
        })

    bg_color = spec["bg"] if bg_mode_norm == "skin_only" else (spatial.get("edge_bg_hex") or spec["bg"])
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
        "bg_meta": bg_meta,
        "bind_mode": bind_mode,
        "layout_pattern": (llm_out.get("layout_pattern") if llm_out else spatial.get("layout_pattern")) or "command_center",
        "widget_count": len(widgets),
        "data_widget_count": len(data_widgets),
        "widget_summary": [{"id": w["id"], "type": w["type"], "title": w["title"], "bound": bool((w.get("dataConfig") or {}).get("datasetCode"))} for w in widgets],
        "detected": sig,
        "mode": mode_used,
        "pillow_available": pillow_ok,
        "config": config,
    }
