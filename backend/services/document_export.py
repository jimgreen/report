"""纯 Python 零依赖多格式文档导出器：
原生支持 DOCX / WPS / DOC / PDF / HTML，并实现 Word/WPS 标准母版无损数据与图表注入。
"""

from __future__ import annotations

import copy
import html
from html.parser import HTMLParser
import io
import math
import re
import struct
import zipfile
import zlib
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as _raw_xml_escape

_XML_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def _xml_clean_text(s: Any) -> str:
    """剥除 XML 1.0 非法控制字符，防止损坏 DOCX/OOXML 解析。"""
    return _XML_CTRL_RE.sub("", "" if s is None else str(s))


def xml_escape(s: Any) -> str:
    """安全转义 XML 文本与属性值（剥除控制字符并转义双引号/单引号）。"""
    return _raw_xml_escape(_xml_clean_text(s), {'"': "&quot;", "'": "&apos;"})


from backend.db import get_doc_templates_dir
from backend.services.doc_shapes_catalog import (
    get_shape_ooxml_prst,
    get_shape_pdf_paths,
    get_shape_spec,
    render_shape_svg_py,
)
from backend.services.document_engine import (
    EXPR_RE,
    MUSTACHE_RE,
    W_NS,
    W_PREFIX,
    _safe_docx_zip_check,
    _safe_xml_fromstring,
)

# 注册全部常见 OOXML 命名空间，防止修改原模板 XML 时前缀变化
_OOXML_NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "wps": "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "w14": "http://schemas.microsoft.com/office/word/2010/wordml",
    "w15": "http://schemas.microsoft.com/office/word/2012/wordml",
    "v": "urn:schemas-microsoft-com:vml",
    "o": "urn:schemas-microsoft-com:office:office",
}
for _pfx, _uri in _OOXML_NS.items():
    ET.register_namespace(_pfx, _uri)

R_NS = _OOXML_NS["r"]
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"

_PALETTE_RGB = [
    (29, 78, 216),    # #1D4ED8
    (14, 165, 233),   # #0EA5E9
    (16, 185, 129),   # #10B981
    (245, 158, 11),   # #F59E0B
    (139, 92, 246),   # #8B5CF6
    (239, 68, 68),    # #EF4444
]
_PALETTE_HEX = ["#1D4ED8", "#0EA5E9", "#10B981", "#F59E0B", "#8B5CF6", "#EF4444"]


# ======================== 1. 纯 Python 轻量 PNG 栅格图表渲染器 ========================

# 极简 5x7 ASCII 位图字模（用于 PNG 坐标轴数字与标签绘制）
_FONT_5X7: dict[str, list[str]] = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    "%": ["11001", "11010", "00100", "00100", "01011", "10011", "00000"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "M": ["10001", "11011", "10101", "10001", "10001", "10001", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "#": ["01010", "11111", "01010", "01010", "11111", "01010", "00000"],
}


class _CanvasRGB:
    """极轻量内存 RGB 画布，支持像素、矩形、抗锯齿直线、圆与 PNG 编码。"""

    def __init__(self, width: int, height: int, bg: tuple[int, int, int] = (255, 255, 255)):
        self.w = width
        self.h = height
        row = bytes(bg) * width
        self.buf = bytearray(row * height)

    def px(self, x: int, y: int, col: tuple[int, int, int]) -> None:
        if 0 <= x < self.w and 0 <= y < self.h:
            i = (y * self.w + x) * 3
            self.buf[i] = col[0]
            self.buf[i + 1] = col[1]
            self.buf[i + 2] = col[2]

    def rect(self, x1: int, y1: int, x2: int, y2: int, col: tuple[int, int, int]) -> None:
        xa, xb = max(0, min(x1, x2)), min(self.w - 1, max(x1, x2))
        ya, yb = max(0, min(y1, y2)), min(self.h - 1, max(y1, y2))
        if xa > xb or ya > yb:
            return
        span = bytes(col) * (xb - xa + 1)
        for y in range(ya, yb + 1):
            i = (y * self.w + xa) * 3
            self.buf[i : i + len(span)] = span

    def rect_border(self, x1: int, y1: int, x2: int, y2: int, col: tuple[int, int, int]) -> None:
        self.rect(x1, y1, x2, y1, col)
        self.rect(x1, y2, x2, y2, col)
        self.rect(x1, y1, x1, y2, col)
        self.rect(x2, y1, x2, y2, col)

    def line(self, x0: int, y0: int, x1: int, y1: int, col: tuple[int, int, int], width: int = 2) -> None:
        dx = abs(x1 - x0)
        dy = abs(y1 - y0)
        steps = max(dx, dy, 1)
        r = max(0, width // 2)
        for s in range(steps + 1):
            x = int(round(x0 + (x1 - x0) * s / steps))
            y = int(round(y0 + (y1 - y0) * s / steps))
            if r == 0:
                self.px(x, y, col)
            else:
                self.rect(x - r, y - r, x + r, y + r, col)

    def circle(self, cx: int, cy: int, rad: int, col: tuple[int, int, int]) -> None:
        r2 = rad * rad
        for dy in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
                if dx * dx + dy * dy <= r2:
                    self.px(cx + dx, cy + dy, col)

    def draw_text(self, x: int, y: int, text: str, col: tuple[int, int, int]) -> None:
        cx = x
        for ch in text.upper():
            glyph = _FONT_5X7.get(ch)
            if glyph:
                for gy, row in enumerate(glyph):
                    for gx, bit in enumerate(row):
                        if bit == "1":
                            self.px(cx + gx, y + gy, col)
            cx += 6

    def to_png(self) -> bytes:
        raw = bytearray()
        stride = self.w * 3
        for y in range(self.h):
            raw.append(0)
            start = y * stride
            raw.extend(self.buf[start : start + stride])

        def _chunk(ctype: bytes, data: bytes) -> bytes:
            crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
            return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

        ihdr = struct.pack(">IIBBBBB", self.w, self.h, 8, 2, 0, 0, 0)
        idat = zlib.compress(bytes(raw), level=6)
        return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


def _short_num(v: float) -> str:
    av = abs(v)
    if av >= 1_000_000:
        return f"{v / 1_000_000:.1f}M"
    if av >= 1_000:
        return f"{v / 1_000:.1f}K"
    return f"{v:.0f}"


def render_chart_png(chart: dict[str, Any], width: int = 640, height: int = 280) -> bytes:
    """将文档/报表内嵌的全部大屏可视化控件渲染为高清零依赖 PNG（用于嵌入 .docx / .wps）。"""
    c = _CanvasRGB(width, height, bg=(252, 253, 255))
    c.rect_border(0, 0, width - 1, height - 1, (226, 232, 240))

    ctype = (chart.get("chartType") or chart.get("type") or "bar").lower()
    style = chart.get("style") if isinstance(chart.get("style"), dict) else {}
    labels: list[str] = chart.get("labels") or []
    vals1: list[float] = [float(v) for v in (chart.get("values") or [])]
    vals2: list[float] = [float(v) for v in (chart.get("values2") or [])]
    rows_raw: list[dict[str, Any]] = chart.get("rows") or []

    def _agg_value() -> float:
        arr = vals1
        if not arr and rows_raw:
            vf = chart.get("valueField") or chart.get("yField") or ""
            for r in rows_raw:
                v = r.get(vf)
                if isinstance(v, (int, float)):
                    arr.append(float(v))
                else:
                    try:
                        arr.append(float(str(v).replace(",", "")))
                    except Exception:
                        pass
        if not arr:
            return 0.0
        agg = str(style.get("agg") or ("avg" if ctype in ("gauge", "liquid") else "sum")).lower()
        if agg == "avg":
            return sum(arr) / len(arr)
        if agg == "max":
            return max(arr)
        if agg == "min":
            return min(arr)
        if agg == "count":
            return float(len(arr))
        return sum(arr)

    # 1. 仪表盘 (gauge)
    if ctype == "gauge":
        val = _agg_value()
        max_v = float(style.get("max") or 100.0) or 100.0
        pct = max(0.0, min(1.0, val / max_v))
        cx, cy = width // 2, int(height * 0.58)
        r_out = int(min(width, height) * 0.38)
        r_in = int(r_out * 0.76)
        start_a, end_a = math.pi * 0.78, math.pi * 2.22
        span_a = end_a - start_a
        steps = 260
        for s in range(steps + 1):
            frac = s / steps
            ang = start_a + span_a * frac
            col = _PALETTE_RGB[0] if frac <= pct else (226, 232, 240)
            for rr in range(r_in, r_out + 1, 2):
                c.px(int(cx + rr * math.cos(ang)), int(cy + rr * math.sin(ang)), col)
        # 指针
        pa = start_a + span_a * pct
        c.line(cx, cy, int(cx + (r_in - 6) * math.cos(pa)), int(cy + (r_in - 6) * math.sin(pa)), (220, 38, 38), width=3)
        c.circle(cx, cy, 6, (30, 41, 59))
        txt = f"{val:.1f}{style.get('unit') or '%'}"
        c.draw_text(cx - len(txt) * 3, cy + 20, txt, (15, 23, 42))
        return c.to_png()

    # 2. 水球图 (liquid)
    if ctype == "liquid":
        val = _agg_value()
        max_v = float(style.get("max") or 100.0) or 100.0
        pct = max(0.0, min(1.0, val / max_v))
        cx, cy = width // 2, height // 2
        rad = min(width, height) // 2 - 22
        water_y = int(cy + rad - 2 * rad * pct)
        for y in range(cy - rad, cy + rad + 1):
            for x in range(cx - rad, cx + rad + 1):
                dx, dy = x - cx, y - cy
                d2 = dx * dx + dy * dy
                if (rad - 3) ** 2 <= d2 <= rad ** 2:
                    c.px(x, y, _PALETTE_RGB[0])
                elif d2 < (rad - 4) ** 2:
                    wave = int(5 * math.sin((x - cx) * 0.08))
                    if y >= water_y + wave:
                        c.px(x, y, (59, 130, 246))
        txt = f"{pct * 100:.1f}%"
        c.draw_text(cx - len(txt) * 3, cy - 3, txt, (15, 23, 42))
        return c.to_png()

    # 3. KPI 翻牌卡 (kpi)
    if ctype == "kpi":
        val = _agg_value()
        c.rect(0, 0, width - 1, 6, _PALETTE_RGB[0])
        txt = f"{_short_num(val)} {style.get('unit') or ''}".strip()
        c.draw_text(width // 2 - len(txt) * 3, height // 2 - 4, txt, _PALETTE_RGB[0])
        return c.to_png()

    # 4. 状态指示灯 (status)
    if ctype == "status":
        items = rows_raw[:8] or [{"k": f"NODE-{i+1}", "v": "OK"} for i in range(4)]
        cols_n = 2
        cw = (width - 48) // cols_n
        ch = 44
        for idx, it in enumerate(items[:8]):
            gx, gy = idx % cols_n, idx // cols_n
            x0, y0 = 18 + gx * (cw + 12), 20 + gy * (ch + 12)
            c.rect(x0, y0, x0 + cw, y0 + ch, (248, 250, 252))
            c.rect_border(x0, y0, x0 + cw, y0 + ch, (203, 213, 225))
            sv = " ".join(str(v) for v in it.values()).lower()
            dot_col = (220, 38, 38) if any(k in sv for k in ("err", "fail", "alarm", "告警", "故障")) else ((217, 119, 6) if any(k in sv for k in ("warn", "预警", "重载")) else (16, 185, 129))
            c.circle(x0 + 18, y0 + ch // 2, 6, dot_col)
            c.draw_text(x0 + 34, y0 + ch // 2 - 3, f"ITEM {idx + 1}", (30, 41, 59))
        return c.to_png()

    if not vals1:
        c.draw_text(width // 2 - 20, height // 2, "0", (148, 163, 184))
        return c.to_png()

    # 5. 横向进度排行 (progress)
    if ctype == "progress":
        top = vals1[:7]
        mx = max(top) or 1.0
        row_h = max(24, (height - 32) // max(1, len(top)))
        for i, v in enumerate(top):
            y0 = 18 + i * row_h
            bar_w = int((width - 150) * max(0.0, v) / mx)
            c.draw_text(14, y0 + 6, f"#{i + 1}", (71, 85, 105))
            c.rect(52, y0 + 4, width - 90, y0 + 18, (226, 232, 240))
            c.rect(52, y0 + 4, 52 + max(4, bar_w), y0 + 18, _PALETTE_RGB[i % len(_PALETTE_RGB)])
            c.draw_text(width - 80, y0 + 6, _short_num(v), (30, 41, 59))
        return c.to_png()

    # 6. 漏斗图 (funnel)
    if ctype == "funnel":
        top = sorted(vals1[:6], reverse=True)
        mx = max(top) or 1.0
        n_f = len(top)
        band_h = max(22, (height - 36) // max(1, n_f))
        for i, v in enumerate(top):
            w_f = max(40, int((width - 120) * (max(0.0, v) / mx)))
            x0 = (width - w_f) // 2
            y0 = 18 + i * band_h
            c.rect(x0, y0, x0 + w_f, y0 + band_h - 4, _PALETTE_RGB[i % len(_PALETTE_RGB)])
            c.draw_text(width // 2 - 14, y0 + (band_h - 10) // 2, _short_num(v), (255, 255, 255))
        return c.to_png()

    # 7. 雷达图 (radar)
    if ctype == "radar":
        top = vals1[:8]
        n_r = max(3, len(top))
        mx = max(top) or 1.0
        cx, cy = width // 2, height // 2
        rad = min(width, height) // 2 - 28
        for ring in (0.33, 0.66, 1.0):
            pts = [
                (int(cx + rad * ring * math.cos(-math.pi / 2 + 2 * math.pi * i / n_r)),
                 int(cy + rad * ring * math.sin(-math.pi / 2 + 2 * math.pi * i / n_r)))
                for i in range(n_r)
            ]
            for i in range(n_r):
                c.line(pts[i][0], pts[i][1], pts[(i + 1) % n_r][0], pts[(i + 1) % n_r][1], (203, 213, 225), width=1)
        data_pts = [
            (int(cx + rad * (max(0.0, top[i % len(top)]) / mx) * math.cos(-math.pi / 2 + 2 * math.pi * i / n_r)),
             int(cy + rad * (max(0.0, top[i % len(top)]) / mx) * math.sin(-math.pi / 2 + 2 * math.pi * i / n_r)))
            for i in range(n_r)
        ]
        for i in range(n_r):
            c.line(data_pts[i][0], data_pts[i][1], data_pts[(i + 1) % n_r][0], data_pts[(i + 1) % n_r][1], _PALETTE_RGB[0], width=3)
            c.circle(data_pts[i][0], data_pts[i][1], 4, _PALETTE_RGB[0])
        return c.to_png()

    if ctype in ("pie", "donut"):
        cx, cy = width // 2 - 40, height // 2
        outer_r = min(width, height) // 2 - 26
        inner_r = int(outer_r * 0.52) if ctype == "donut" else 0
        total = sum(max(0.0, v) for v in vals1) or 1.0
        angles: list[tuple[float, float, tuple[int, int, int]]] = []
        acc = -math.pi / 2
        for i, v in enumerate(vals1):
            span = (max(0.0, v) / total) * 2 * math.pi
            angles.append((acc, acc + span, _PALETTE_RGB[i % len(_PALETTE_RGB)]))
            acc += span
        for y in range(cy - outer_r, cy + outer_r + 1):
            for x in range(cx - outer_r, cx + outer_r + 1):
                dx, dy = x - cx, y - cy
                d2 = dx * dx + dy * dy
                if inner_r * inner_r <= d2 <= outer_r * outer_r:
                    ang = math.atan2(dy, dx)
                    if ang < -math.pi / 2:
                        ang += 2 * math.pi
                    for a0, a1, col in angles:
                        if a0 <= ang <= a1:
                            c.px(x, y, col)
                            break
        # 右侧图例色块
        lx = cx + outer_r + 30
        ly = 40
        for i, v in enumerate(vals1[:6]):
            col = _PALETTE_RGB[i % len(_PALETTE_RGB)]
            c.rect(lx, ly + i * 28, lx + 14, ly + i * 28 + 12, col)
            pct = f"{(max(0.0, v) / total) * 100:.1f}%"
            c.draw_text(lx + 22, ly + i * 28 + 2, f"#{i + 1} {pct}", (51, 65, 85))
        return c.to_png()

    pad_l, pad_r, pad_t, pad_b = 58, 24, 24, 34
    pw = width - pad_l - pad_r
    ph = height - pad_t - pad_b
    all_v = vals1 + vals2
    max_v = max(all_v) if all_v else 1.0
    if max_v <= 0:
        max_v = 1.0
    max_v *= 1.12

    # 水平网格线与 Y 轴刻度
    for g in range(5):
        gy = pad_t + int(ph * g / 4)
        c.rect(pad_l, gy, width - pad_r, gy, (226, 232, 240))
        tick_v = max_v * (1.0 - g / 4.0)
        c.draw_text(6, gy - 3, _short_num(tick_v), (100, 116, 139))

    # 坐标轴
    c.rect(pad_l, pad_t, pad_l, pad_t + ph, (148, 163, 184))
    c.rect(pad_l, pad_t + ph, width - pad_r, pad_t + ph, (148, 163, 184))

    n = len(vals1)
    if ctype in ("ec_hbar", "ec_race_bar"):
        # 水平条形排行图
        slot_h = ph / max(1, n)
        bh = max(8, int(slot_h * 0.56))
        for i in range(n):
            cy = int(pad_t + slot_h * (i + 0.5))
            bw = int((max(0.0, vals1[i]) / max_v) * pw)
            col = _PALETTE_RGB[i % len(_PALETTE_RGB)]
            c.rect(pad_l + 1, cy - bh // 2, pad_l + 1 + max(2, bw), cy + bh // 2, col)
    elif ctype == "ec_stacked_bar":
        # 堆积柱状图
        slot = pw / max(1, n)
        bar_w = max(10, int(slot * 0.52))
        s_max = max([(vals1[i] + (vals2[i] if i < len(vals2) else 0.0)) for i in range(n)] or [1.0]) * 1.12
        for i in range(n):
            cx = int(pad_l + slot * (i + 0.5))
            h1 = int((max(0.0, vals1[i]) / max(1.0, s_max)) * ph)
            h2 = int((max(0.0, vals2[i]) / max(1.0, s_max)) * ph) if i < len(vals2) else 0
            c.rect(cx - bar_w // 2, pad_t + ph - h1, cx + bar_w // 2, pad_t + ph - 1, _PALETTE_RGB[0])
            if h2 > 0:
                c.rect(cx - bar_w // 2, pad_t + ph - h1 - h2, cx + bar_w // 2, pad_t + ph - h1 - 1, _PALETTE_RGB[1])
    elif ctype == "ec_waterfall":
        # 瀑布增减图（累计阶梯）
        slot = pw / max(1, n)
        bar_w = max(10, int(slot * 0.52))
        running = 0.0
        span_vals = [0.0]
        for i in range(n):
            v = float(vals1[i])
            if i == n - 1 and n > 2 and v >= running * 0.85:
                span_vals.append(v)
            else:
                running += v
                span_vals.append(running)
        w_max = max(max(span_vals), 1.0) * 1.12
        running = 0.0
        for i in range(n):
            cx = int(pad_l + slot * (i + 0.5))
            v = float(vals1[i])
            if i == 0 or (i == n - 1 and n > 2 and v >= running * 0.85):
                y_bot = pad_t + ph - 1
                y_top = pad_t + ph - int((max(0.0, v) / w_max) * ph)
                col = (37, 99, 235)
                if i == 0:
                    running = v
            else:
                y0 = pad_t + ph - int((max(0.0, running) / w_max) * ph)
                running += v
                y1 = pad_t + ph - int((max(0.0, running) / w_max) * ph)
                y_top, y_bot = min(y0, y1), max(y0, y1)
                col = (16, 185, 129) if v >= 0 else (239, 68, 68)
            c.rect(cx - bar_w // 2, y_top, cx + bar_w // 2, max(y_top + 2, y_bot), col)
    elif ctype == "peak_bar":
        # 尖峰渐变柱图
        slot = pw / max(1, n)
        bar_w = max(8, int(slot * 0.54))
        for i in range(n):
            cx = int(pad_l + slot * (i + 0.5))
            bh = max(4, int((max(0.0, vals1[i]) / max_v) * ph))
            top_y = pad_t + ph - bh
            col = _PALETTE_RGB[i % len(_PALETTE_RGB)]
            c.rect(cx - bar_w // 2, top_y + 4, cx + bar_w // 2, pad_t + ph, col)
            c.circle(cx, top_y + 4, max(3, bar_w // 3), (245, 158, 11))
    elif ctype == "pk_bar":
        # 双向对称 PK 对比条
        slot_h = ph / max(1, n)
        bh = max(8, int(slot_h * 0.46))
        mid_x = pad_l + pw // 2
        half_w = max(20, pw // 2 - 12)
        c.line(mid_x, pad_t, mid_x, pad_t + ph, (148, 163, 184), width=1)
        for i in range(n):
            cy = int(pad_t + slot_h * (i + 0.5))
            lw = max(4, int((max(0.0, vals1[i]) / max_v) * half_w))
            v2 = vals2[i] if i < len(vals2) else vals1[i] * 0.78
            rw = max(4, int((max(0.0, v2) / max_v) * half_w))
            c.rect(mid_x - lw, cy - bh // 2, mid_x - 2, cy + bh // 2, _PALETTE_RGB[0])
            c.rect(mid_x + 2, cy - bh // 2, mid_x + rw, cy + bh // 2, _PALETTE_RGB[3])
    elif ctype == "multi_gauge":
        # 多环仪表盘组（3环并排）
        cnt = max(1, min(3, n))
        slot = pw / cnt
        rad = max(18, min(int(slot * 0.36), ph // 2 - 12))
        cy = pad_t + ph // 2
        for i in range(cnt):
            cx = int(pad_l + slot * (i + 0.5))
            c.circle(cx, cy, rad, (226, 232, 240))
            c.circle(cx, cy, max(10, rad - 8), (255, 255, 255))
            c.circle(cx, cy, max(6, rad - 13), _PALETTE_RGB[i % len(_PALETTE_RGB)])
    elif ctype == "quad_kpi":
        # 四象限中心环指标卡
        qw = max(30, (pw - 16) // 2)
        qh = max(24, (ph - 16) // 2)
        for i in range(min(4, max(1, n))):
            gx = pad_l + (i % 2) * (qw + 16)
            gy = pad_t + (i // 2) * (qh + 16)
            c.rect(gx, gy, gx + qw, gy + qh, (241, 245, 249))
            c.rect(gx, gy, gx + 5, gy + qh, _PALETTE_RGB[i % len(_PALETTE_RGB)])
        c.circle(pad_l + pw // 2, pad_t + ph // 2, max(16, min(pw, ph) // 7), _PALETTE_RGB[0])
    elif ctype in ("alert_feed", "device_lamp", "page_nav"):
        # 预警滚动流 / 设备状态灯牌 / 多页导航条
        cnt = max(2, min(6, n))
        slot_h = ph / cnt
        for i in range(cnt):
            y0 = int(pad_t + i * slot_h + 4)
            y1 = int(pad_t + (i + 1) * slot_h - 4)
            c.rect(pad_l + 2, y0, pad_l + pw - 2, max(y0 + 8, y1), (241, 245, 249))
            dot_col = (239, 68, 68) if ctype == "alert_feed" and i == 0 else ((16, 185, 129) if i % 2 == 0 else (245, 158, 11))
            c.circle(pad_l + 16, (y0 + max(y0 + 8, y1)) // 2, 5, dot_col)
    elif ctype in ("viz_tv_chart", "ec_regression", "ec_violin"):
        # 行情时序 / 统计回归 / 小提琴分布离线位图绘制
        pts_v: list[tuple[int, int]] = []
        for i in range(max(2, n)):
            px_i = int(pad_l + (pw * i) / max(1, max(2, n) - 1))
            val_i = vals1[i] if i < len(vals1) else max_v * 0.5
            py_i = int(pad_t + ph - (max(0.0, val_i) / max_v) * ph)
            pts_v.append((px_i, py_i))
            if ctype == "ec_regression":
                c.circle(px_i, py_i, 4, _PALETTE_RGB[0])
            elif ctype == "ec_violin":
                half_w = max(8, pw // max(6, n * 3))
                c.rect(px_i - half_w, max(pad_t, py_i - 16), px_i + half_w, min(pad_t + ph - 2, py_i + 16), _PALETTE_RGB[i % len(_PALETTE_RGB)])
        for i in range(len(pts_v) - 1):
            c.line(pts_v[i][0], pts_v[i][1], pts_v[i + 1][0], pts_v[i + 1][1], _PALETTE_RGB[1] if ctype == "ec_regression" else _PALETTE_RGB[0], width=2)
    elif ctype in ("ec_chord", "scada_flow", "viz_hls_video"):
        # 弦图 / SCADA 工艺组态 / 视频监控离线位图示意
        if ctype == "ec_chord":
            cx, cy = pad_l + pw // 2, pad_t + ph // 2
            rad = max(24, min(pw, ph) // 2 - 12)
            node_pts = [(int(cx + rad * math.cos(2 * math.pi * i / 6)), int(cy + rad * math.sin(2 * math.pi * i / 6))) for i in range(6)]
            for i in range(6):
                c.line(node_pts[i][0], node_pts[i][1], node_pts[(i + 2) % 6][0], node_pts[(i + 2) % 6][1], _PALETTE_RGB[i % len(_PALETTE_RGB)], width=2)
                c.circle(node_pts[i][0], node_pts[i][1], 6, _PALETTE_RGB[i % len(_PALETTE_RGB)])
        elif ctype == "scada_flow":
            c.line(pad_l + 30, pad_t + ph // 2, pad_l + pw - 30, pad_t + ph // 2, (56, 189, 248), width=4)
            for idx_s in range(4):
                bx = int(pad_l + 24 + idx_s * ((pw - 80) / 3))
                c.rect(bx, pad_t + ph // 2 - 22, bx + 42, pad_t + ph // 2 + 22, _PALETTE_RGB[idx_s % len(_PALETTE_RGB)])
        else:
            c.rect(pad_l + 8, pad_t + 8, pad_l + pw - 8, pad_t + ph - 8, (15, 23, 42))
            c.circle(pad_l + 24, pad_t + 24, 5, (239, 68, 68))
    elif ctype in ("ec_matrix_corr", "pivot_spark"):
        # 相关性矩阵 / 透视迷你图矩阵
        grid_n = 4
        cw_g = pw / grid_n
        ch_g = ph / grid_n
        for r_i in range(grid_n):
            for c_i in range(grid_n):
                x0 = int(pad_l + c_i * cw_g + 2)
                y0 = int(pad_t + r_i * ch_g + 2)
                col = _PALETTE_RGB[0] if r_i == c_i else ((16, 185, 129) if (r_i + c_i) % 2 == 0 else (203, 213, 225))
                c.rect(x0, y0, int(x0 + cw_g - 4), int(y0 + ch_g - 4), col)
    elif ctype == "ec_bullet":
        # 目标达成子弹图
        slot_h = ph / max(1, n)
        bg_h = max(10, int(slot_h * 0.62))
        fg_h = max(5, int(bg_h * 0.48))
        for i in range(n):
            cy = int(pad_t + slot_h * (i + 0.5))
            c.rect(pad_l + 1, cy - bg_h // 2, pad_l + 1 + pw, cy + bg_h // 2, (226, 232, 240))
            c.rect(pad_l + 1, cy - bg_h // 2, pad_l + 1 + int(pw * 0.78), cy + bg_h // 2, (203, 213, 225))
            c.rect(pad_l + 1, cy - bg_h // 2, pad_l + 1 + int(pw * 0.52), cy + bg_h // 2, (148, 163, 184))
            bw = int((max(0.0, vals1[i]) / max_v) * pw)
            c.rect(pad_l + 1, cy - fg_h // 2, pad_l + 1 + max(2, bw), cy + fg_h // 2, _PALETTE_RGB[0])
            tgt = vals2[i] if i < len(vals2) else max_v * 0.78
            tx = pad_l + 1 + int((max(0.0, tgt) / max_v) * pw)
            c.rect(tx - 1, cy - bg_h // 2 - 2, tx + 1, cy + bg_h // 2 + 2, (239, 68, 68))
    elif ctype == "ec_dumbbell":
        # 哑铃区间对比图
        slot_h = ph / max(1, n)
        for i in range(n):
            cy = int(pad_t + slot_h * (i + 0.5))
            x1 = pad_l + int((max(0.0, vals1[i]) / max_v) * pw)
            x2 = pad_l + int((max(0.0, vals2[i] if i < len(vals2) else vals1[i] * 0.72) / max_v) * pw)
            c.line(min(x1, x2), cy, max(x1, x2), cy, (148, 163, 184), width=3)
            c.circle(x1, cy, 5, _PALETTE_RGB[0])
            c.circle(x2, cy, 5, _PALETTE_RGB[3])
    elif ctype == "ec_histogram_pareto":
        # 直方图 + 帕累托累计折线
        slot = pw / max(1, n)
        bar_w = max(8, int(slot * 0.58))
        total = sum(max(0.0, v) for v in vals1) or 1.0
        acc = 0.0
        pts_p: list[tuple[int, int]] = []
        for i in range(n):
            cx = int(pad_l + slot * (i + 0.5))
            h1 = int((max(0.0, vals1[i]) / max_v) * ph)
            c.rect(cx - bar_w // 2, pad_t + ph - h1, cx + bar_w // 2, pad_t + ph - 1, _PALETTE_RGB[0])
            acc += max(0.0, vals1[i])
            pts_p.append((cx, pad_t + ph - int((acc / total) * ph)))
        for i in range(len(pts_p) - 1):
            c.line(pts_p[i][0], pts_p[i][1], pts_p[i + 1][0], pts_p[i + 1][1], _PALETTE_RGB[3], width=2)
    elif ctype == "ec_mindmap":
        # 思维导图/树图
        rx, ry = pad_l + 38, pad_t + ph // 2
        c.rect(rx - 32, ry - 12, rx + 32, ry + 12, _PALETTE_RGB[0])
        cnt = min(6, max(1, n))
        for i in range(cnt):
            ny = pad_t + int(ph * (i + 0.5) / cnt)
            nx = width - pad_r - 78
            c.line(rx + 32, ry, nx - 8, ny, _PALETTE_RGB[1], width=2)
            c.rect(nx - 8, ny - 10, width - pad_r - 4, ny + 10, _PALETTE_RGB[(i + 1) % len(_PALETTE_RGB)])
    elif ctype in ("line", "xy_curve", "ec_area_stack"):
        pts1: list[tuple[int, int]] = []
        pts2: list[tuple[int, int]] = []
        for i in range(n):
            px = pad_l + (int(pw * i / max(1, n - 1)) if n > 1 else pw // 2)
            py1 = pad_t + ph - int((max(0.0, vals1[i]) / max_v) * ph)
            pts1.append((px, py1))
            if i < len(vals2):
                py2 = pad_t + ph - int((max(0.0, vals2[i]) / max_v) * ph)
                pts2.append((px, py2))
            if n <= 12 or i % max(1, n // 8) == 0:
                lbl = re.sub(r"[^0-9A-Za-z\-]", "", labels[i])[-5:] if i < len(labels) else f"#{i+1}"
                c.draw_text(px - 10, pad_t + ph + 10, lbl or f"#{i+1}", (100, 116, 139))
        for i in range(len(pts2) - 1):
            c.line(pts2[i][0], pts2[i][1], pts2[i + 1][0], pts2[i + 1][1], _PALETTE_RGB[3], width=2)
        for p in pts2:
            c.circle(p[0], p[1], 3, _PALETTE_RGB[3])
        for i in range(len(pts1) - 1):
            c.line(pts1[i][0], pts1[i][1], pts1[i + 1][0], pts1[i + 1][1], _PALETTE_RGB[0], width=3)
        for p in pts1:
            c.circle(p[0], p[1], 4, _PALETTE_RGB[0])
    else:
        # 柱状图
        slot = pw / max(1, n)
        has2 = bool(vals2)
        bar_w = max(8, int(slot * (0.34 if has2 else 0.56)))
        for i in range(n):
            cx = int(pad_l + slot * (i + 0.5))
            h1 = int((max(0.0, vals1[i]) / max_v) * ph)
            if has2:
                x1a = cx - bar_w - 2
                c.rect(x1a, pad_t + ph - h1, x1a + bar_w, pad_t + ph - 1, _PALETTE_RGB[0])
                if i < len(vals2):
                    h2 = int((max(0.0, vals2[i]) / max_v) * ph)
                    x2a = cx + 2
                    c.rect(x2a, pad_t + ph - h2, x2a + bar_w, pad_t + ph - 1, _PALETTE_RGB[1])
            else:
                x1a = cx - bar_w // 2
                col = _PALETTE_RGB[i % len(_PALETTE_RGB)] if n <= 6 else _PALETTE_RGB[0]
                c.rect(x1a, pad_t + ph - h1, x1a + bar_w, pad_t + ph - 1, col)
            lbl = re.sub(r"[^0-9A-Za-z\-]", "", labels[i])[-5:] if i < len(labels) else f"#{i+1}"
            c.draw_text(cx - 10, pad_t + ph + 10, lbl or f"#{i+1}", (100, 116, 139))

    return c.to_png()


def render_chart_svg(chart: dict[str, Any], width: int = 620, height: int = 230) -> str:
    """生成离线矢量 SVG 图表（用于 HTML 与 .doc 导出）。"""
    ctype = (chart.get("chartType") or "bar").lower()
    title = html.escape(chart.get("title", ""))
    labels: list[str] = chart.get("labels") or []
    vals1: list[float] = [float(v) for v in (chart.get("values") or [])]
    vals2: list[float] = [float(v) for v in (chart.get("values2") or [])]

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" style="background:#FCFDFD;border:1px solid #E2E8F0;border-radius:6px;font-family:sans-serif">',
        f'<text x="16" y="22" font-size="13" font-weight="600" fill="#0F172A">{title}</text>',
    ]
    if not vals1:
        parts.append(f'<text x="{width//2}" y="{height//2}" text-anchor="middle" font-size="12" fill="#94A3B8">暂无数据</text></svg>')
        return "".join(parts)

    if ctype in ("pie", "donut", "ec_nested_pie", "ec_radial_bar"):
        cx, cy = width // 2 - 70, height // 2 + 10
        r = min(width, height) // 2 - 34
        total = sum(max(0.0, v) for v in vals1) or 1.0
        acc = -math.pi / 2
        for i, v in enumerate(vals1):
            frac = max(0.0, v) / total
            a0, a1 = acc, acc + frac * 2 * math.pi
            acc = a1
            x0, y0 = cx + r * math.cos(a0), cy + r * math.sin(a0)
            x1, y1 = cx + r * math.cos(a1), cy + r * math.sin(a1)
            large = 1 if frac > 0.5 else 0
            col = _PALETTE_HEX[i % len(_PALETTE_HEX)]
            parts.append(f'<path d="M {cx} {cy} L {x0:.1f} {y0:.1f} A {r} {r} 0 {large} 1 {x1:.1f} {y1:.1f} Z" fill="{col}"/>')
            lbl = html.escape(labels[i] if i < len(labels) else f"项{i+1}")
            ly = 44 + i * 22
            if ly < height - 10:
                parts.append(f'<rect x="{cx + r + 26}" y="{ly - 10}" width="10" height="10" rx="2" fill="{col}"/>')
                parts.append(f'<text x="{cx + r + 42}" y="{ly - 1}" font-size="11" fill="#334155">{lbl} ({frac*100:.1f}%)</text>')
        if ctype in ("donut", "ec_nested_pie", "ec_radial_bar"):
            parts.append(f'<circle cx="{cx}" cy="{cy}" r="{int(r * 0.54)}" fill="#FCFDFD"/>')
        if ctype == "ec_nested_pie":
            parts.append(f'<circle cx="{cx}" cy="{cy}" r="{int(r * 0.34)}" fill="none" stroke="{_PALETTE_HEX[1]}" stroke-width="6" stroke-dasharray="18 6"/>')
        parts.append("</svg>")
        return "".join(parts)

    pad_l, pad_r, pad_t, pad_b = 56, 20, 36, 32
    pw, ph = width - pad_l - pad_r, height - pad_t - pad_b
    max_v = max(vals1 + vals2) if (vals1 or vals2) else 1.0
    max_v = max(max_v, 1.0) * 1.12

    for g in range(5):
        gy = pad_t + ph * g / 4
        tv = max_v * (1 - g / 4)
        parts.append(f'<line x1="{pad_l}" y1="{gy:.1f}" x2="{width - pad_r}" y2="{gy:.1f}" stroke="#E2E8F0" stroke-width="1"/>')
        parts.append(f'<text x="{pad_l - 6}" y="{gy + 4:.1f}" text-anchor="end" font-size="10" fill="#64748B">{_short_num(tv)}</text>')

    n = len(vals1)
    if ctype in ("ec_hbar", "ec_race_bar"):
        slot_h = ph / max(1, n)
        bh = max(8, slot_h * 0.56)
        for i in range(n):
            cy = pad_t + slot_h * (i + 0.5)
            bw = (max(0.0, vals1[i]) / max_v) * pw
            col = _PALETTE_HEX[i % len(_PALETTE_HEX)]
            parts.append(f'<rect x="{pad_l}" y="{cy - bh/2:.1f}" width="{max(2.0, bw):.1f}" height="{bh:.1f}" rx="3" fill="{col}"/>')
            lbl = html.escape((labels[i] if i < len(labels) else f"项{i+1}")[:8])
            parts.append(f'<text x="{pad_l - 6}" y="{cy + 4:.1f}" text-anchor="end" font-size="10" fill="#334155">{lbl}</text>')
    elif ctype == "ec_stacked_bar":
        slot = pw / max(1, n)
        bw = max(10, slot * 0.52)
        s_max = max([(vals1[i] + (vals2[i] if i < len(vals2) else 0.0)) for i in range(n)] or [1.0]) * 1.12
        for i in range(n):
            cx = pad_l + slot * (i + 0.5)
            h1 = (max(0.0, vals1[i]) / max(1.0, s_max)) * ph
            h2 = (max(0.0, vals2[i]) / max(1.0, s_max)) * ph if i < len(vals2) else 0.0
            parts.append(f'<rect x="{cx - bw/2:.1f}" y="{pad_t + ph - h1:.1f}" width="{bw:.1f}" height="{h1:.1f}" rx="2" fill="{_PALETTE_HEX[0]}"/>')
            if h2 > 0:
                parts.append(f'<rect x="{cx - bw/2:.1f}" y="{pad_t + ph - h1 - h2:.1f}" width="{bw:.1f}" height="{h2:.1f}" rx="2" fill="{_PALETTE_HEX[1]}"/>')
    elif ctype == "ec_waterfall":
        slot = pw / max(1, n)
        bw = max(10, slot * 0.52)
        running = 0.0
        span_vals = [0.0]
        for i in range(n):
            v = float(vals1[i])
            if i == n - 1 and n > 2 and v >= running * 0.85:
                span_vals.append(v)
            else:
                running += v
                span_vals.append(running)
        w_max = max(max(span_vals), 1.0) * 1.12
        running = 0.0
        for i in range(n):
            cx = pad_l + slot * (i + 0.5)
            v = float(vals1[i])
            if i == 0 or (i == n - 1 and n > 2 and v >= running * 0.85):
                y_bot = pad_t + ph
                y_top = pad_t + ph - (max(0.0, v) / w_max) * ph
                col = "#2563EB"
                if i == 0:
                    running = v
            else:
                y0 = pad_t + ph - (max(0.0, running) / w_max) * ph
                running += v
                y1 = pad_t + ph - (max(0.0, running) / w_max) * ph
                y_top, y_bot = min(y0, y1), max(y0, y1)
                col = "#10B981" if v >= 0 else "#EF4444"
            parts.append(f'<rect x="{cx - bw/2:.1f}" y="{y_top:.1f}" width="{bw:.1f}" height="{max(2.0, y_bot - y_top):.1f}" rx="2" fill="{col}"/>')
    elif ctype == "peak_bar":
        slot = pw / max(1, n)
        bw = max(10.0, slot * 0.54)
        for i in range(n):
            cx = pad_l + slot * (i + 0.5)
            bh = max(4.0, (max(0.0, vals1[i]) / max_v) * ph)
            top_y = pad_t + ph - bh
            col = _PALETTE_HEX[i % len(_PALETTE_HEX)]
            parts.append(f'<polygon points="{cx - bw/2:.1f},{pad_t + ph:.1f} {cx:.1f},{top_y:.1f} {cx + bw/2:.1f},{pad_t + ph:.1f}" fill="{col}" fill-opacity="0.88"/>')
            parts.append(f'<circle cx="{cx:.1f}" cy="{top_y:.1f}" r="3.5" fill="#F59E0B"/>')
            lbl = html.escape((labels[i] if i < len(labels) else f"项{i+1}")[:6])
            parts.append(f'<text x="{cx:.1f}" y="{pad_t + ph + 14:.1f}" text-anchor="middle" font-size="9" fill="#475569">{lbl}</text>')
    elif ctype == "pk_bar":
        slot_h = ph / max(1, n)
        bh = max(8.0, slot_h * 0.48)
        mid_x = pad_l + pw / 2.0
        half_w = max(24.0, pw / 2.0 - 14.0)
        parts.append(f'<line x1="{mid_x:.1f}" y1="{pad_t:.1f}" x2="{mid_x:.1f}" y2="{pad_t + ph:.1f}" stroke="#94A3B8" stroke-width="1"/>')
        for i in range(n):
            cy = pad_t + slot_h * (i + 0.5)
            lw = max(4.0, (max(0.0, vals1[i]) / max_v) * half_w)
            v2 = vals2[i] if i < len(vals2) else vals1[i] * 0.78
            rw = max(4.0, (max(0.0, v2) / max_v) * half_w)
            parts.append(f'<rect x="{mid_x - lw:.1f}" y="{cy - bh/2:.1f}" width="{lw - 2:.1f}" height="{bh:.1f}" rx="2" fill="{_PALETTE_HEX[0]}"/>')
            parts.append(f'<rect x="{mid_x + 2:.1f}" y="{cy - bh/2:.1f}" width="{rw - 2:.1f}" height="{bh:.1f}" rx="2" fill="{_PALETTE_HEX[3]}"/>')
            lbl = html.escape((labels[i] if i < len(labels) else f"项{i+1}")[:8])
            parts.append(f'<text x="{pad_l - 6}" y="{cy + 4:.1f}" text-anchor="end" font-size="10" fill="#334155">{lbl}</text>')
    elif ctype == "multi_gauge":
        cnt = max(1, min(3, n))
        slot = pw / cnt
        rad = max(20.0, min(slot * 0.34, ph / 2.0 - 16.0))
        cy = pad_t + ph / 2.0
        for i in range(cnt):
            cx = pad_l + slot * (i + 0.5)
            pct = min(1.0, max(0.0, vals1[i] / max_v))
            circ = 2 * math.pi * rad
            parts.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{rad:.1f}" fill="none" stroke="#E2E8F0" stroke-width="8"/>')
            parts.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{rad:.1f}" fill="none" stroke="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}" stroke-width="8" stroke-dasharray="{circ * pct:.1f} {circ:.1f}" transform="rotate(-90 {cx:.1f} {cy:.1f})"/>')
            lbl = html.escape((labels[i] if i < len(labels) else f"环{i+1}")[:8])
            parts.append(f'<text x="{cx:.1f}" y="{cy + 4:.1f}" text-anchor="middle" font-size="11" font-weight="700" fill="#0F172A">{vals1[i]:.1f}</text>')
            parts.append(f'<text x="{cx:.1f}" y="{cy + rad + 16:.1f}" text-anchor="middle" font-size="10" fill="#475569">{lbl}</text>')
    elif ctype == "quad_kpi":
        qw = max(40.0, (pw - 18.0) / 2.0)
        qh = max(32.0, (ph - 18.0) / 2.0)
        for i in range(min(4, max(1, n))):
            gx = pad_l + (i % 2) * (qw + 18.0)
            gy = pad_t + (i // 2) * (qh + 18.0)
            col = _PALETTE_HEX[i % len(_PALETTE_HEX)]
            lbl = html.escape((labels[i] if i < len(labels) else f"指标{i+1}")[:10])
            parts.append(f'<rect x="{gx:.1f}" y="{gy:.1f}" width="{qw:.1f}" height="{qh:.1f}" rx="6" fill="#F8FAFC" stroke="#E2E8F0"/>')
            parts.append(f'<rect x="{gx:.1f}" y="{gy:.1f}" width="4" height="{qh:.1f}" rx="2" fill="{col}"/>')
            parts.append(f'<text x="{gx + 12:.1f}" y="{gy + 20:.1f}" font-size="10" fill="#64748B">{lbl}</text>')
            parts.append(f'<text x="{gx + 12:.1f}" y="{gy + qh - 12:.1f}" font-size="14" font-weight="700" fill="#0F172A">{vals1[i]:.1f}</text>')
    elif ctype in ("alert_feed", "device_lamp", "page_nav"):
        cnt = max(2, min(6, n))
        slot_h = ph / cnt
        for i in range(cnt):
            y0 = pad_t + i * slot_h + 4
            rh = max(14.0, slot_h - 8)
            dot = "#EF4444" if ctype == "alert_feed" and i == 0 else ("#10B981" if i % 2 == 0 else "#F59E0B")
            lbl = html.escape((labels[i] if i < len(labels) else f"条目{i+1}")[:24])
            parts.append(f'<rect x="{pad_l}" y="{y0:.1f}" width="{pw:.1f}" height="{rh:.1f}" rx="4" fill="#F8FAFC" stroke="#E2E8F0"/>')
            parts.append(f'<circle cx="{pad_l + 12:.1f}" cy="{y0 + rh/2:.1f}" r="4.5" fill="{dot}"/>')
            parts.append(f'<text x="{pad_l + 24:.1f}" y="{y0 + rh/2 + 4:.1f}" font-size="10" fill="#1E293B">{lbl}</text>')
    elif ctype in ("viz_tv_chart", "ec_regression", "ec_violin", "ec_chord", "ec_matrix_corr", "scada_flow", "pivot_spark", "viz_hls_video"):
        if ctype in ("viz_tv_chart", "ec_regression", "ec_violin"):
            pts_s = []
            cnt = max(2, n)
            for i in range(cnt):
                px_i = pad_l + (pw * i) / max(1, cnt - 1)
                val_i = vals1[i] if i < len(vals1) else max_v * 0.5
                py_i = pad_t + ph - (max(0.0, val_i) / max_v) * ph
                pts_s.append(f"{px_i:.1f},{py_i:.1f}")
                if ctype == "ec_regression":
                    parts.append(f'<circle cx="{px_i:.1f}" cy="{py_i:.1f}" r="3.5" fill="{_PALETTE_HEX[0]}"/>')
                elif ctype == "ec_violin":
                    parts.append(f'<ellipse cx="{px_i:.1f}" cy="{py_i:.1f}" rx="12" ry="22" fill="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}" fill-opacity="0.35" stroke="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}"/>')
            parts.append(f'<polyline fill="none" stroke="{_PALETTE_HEX[1] if ctype == "ec_regression" else _PALETTE_HEX[0]}" stroke-width="2" points="{" ".join(pts_s)}"/>')
        elif ctype == "ec_chord":
            cx, cy = pad_l + pw / 2, pad_t + ph / 2
            rad = max(24.0, min(pw, ph) / 2 - 12)
            pts_c = [(cx + rad * math.cos(2 * math.pi * i / 6), cy + rad * math.sin(2 * math.pi * i / 6)) for i in range(6)]
            for i in range(6):
                p1, p2 = pts_c[i], pts_c[(i + 2) % 6]
                parts.append(f'<path d="M {p1[0]:.1f} {p1[1]:.1f} Q {cx:.1f} {cy:.1f} {p2[0]:.1f} {p2[1]:.1f}" fill="none" stroke="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}" stroke-width="2" opacity="0.65"/>')
                parts.append(f'<circle cx="{p1[0]:.1f}" cy="{p1[1]:.1f}" r="5.5" fill="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}"/>')
        elif ctype in ("ec_matrix_corr", "pivot_spark"):
            gn = 4
            cw_g, ch_g = pw / gn, ph / gn
            for ri in range(gn):
                for ci in range(gn):
                    col = _PALETTE_HEX[0] if ri == ci else ("#10B981" if (ri + ci) % 2 == 0 else "#CBD5E1")
                    parts.append(f'<rect x="{pad_l + ci * cw_g + 2:.1f}" y="{pad_t + ri * ch_g + 2:.1f}" width="{cw_g - 4:.1f}" height="{ch_g - 4:.1f}" rx="2" fill="{col}" opacity="0.85"/>')
        elif ctype == "scada_flow":
            mid_y = pad_t + ph / 2
            parts.append(f'<line x1="{pad_l + 24:.1f}" y1="{mid_y:.1f}" x2="{pad_l + pw - 24:.1f}" y2="{mid_y:.1f}" stroke="#0EA5E9" stroke-width="4" stroke-dasharray="8 4"/>')
            for i in range(4):
                bx = pad_l + 20 + i * ((pw - 84) / 3)
                parts.append(f'<rect x="{bx:.1f}" y="{mid_y - 20:.1f}" width="44" height="40" rx="5" fill="#0F172A" stroke="{_PALETTE_HEX[i % len(_PALETTE_HEX)]}" stroke-width="2"/>')
        else:
            parts.append(f'<rect x="{pad_l}" y="{pad_t}" width="{pw:.1f}" height="{ph:.1f}" rx="6" fill="#0F172A" stroke="#334155"/>')
            parts.append(f'<circle cx="{pad_l + 18:.1f}" cy="{pad_t + 18:.1f}" r="4.5" fill="#EF4444"/>')
            parts.append(f'<text x="{pad_l + pw/2:.1f}" y="{pad_t + ph/2:.1f}" text-anchor="middle" font-size="11" fill="#CBD5E1">HLS / MP4 视频监控流</text>')
    elif ctype == "ec_bullet":
        slot_h = ph / max(1, n)
        bg_h = max(10.0, slot_h * 0.62)
        fg_h = max(5.0, bg_h * 0.48)
        for i in range(n):
            cy = pad_t + slot_h * (i + 0.5)
            parts.append(f'<rect x="{pad_l}" y="{cy - bg_h/2:.1f}" width="{pw:.1f}" height="{bg_h:.1f}" rx="2" fill="#E2E8F0"/>')
            parts.append(f'<rect x="{pad_l}" y="{cy - bg_h/2:.1f}" width="{pw * 0.78:.1f}" height="{bg_h:.1f}" rx="2" fill="#CBD5E1"/>')
            parts.append(f'<rect x="{pad_l}" y="{cy - bg_h/2:.1f}" width="{pw * 0.52:.1f}" height="{bg_h:.1f}" rx="2" fill="#94A3B8"/>')
            bw = (max(0.0, vals1[i]) / max_v) * pw
            parts.append(f'<rect x="{pad_l}" y="{cy - fg_h/2:.1f}" width="{max(2.0, bw):.1f}" height="{fg_h:.1f}" rx="2" fill="{_PALETTE_HEX[0]}"/>')
            tgt = vals2[i] if i < len(vals2) else max_v * 0.78
            tx = pad_l + (max(0.0, tgt) / max_v) * pw
            parts.append(f'<line x1="{tx:.1f}" y1="{cy - bg_h/2 - 2:.1f}" x2="{tx:.1f}" y2="{cy + bg_h/2 + 2:.1f}" stroke="#EF4444" stroke-width="2.5"/>')
            lbl = html.escape((labels[i] if i < len(labels) else f"项{i+1}")[:8])
            parts.append(f'<text x="{pad_l - 6}" y="{cy + 4:.1f}" text-anchor="end" font-size="10" fill="#334155">{lbl}</text>')
    elif ctype == "ec_dumbbell":
        slot_h = ph / max(1, n)
        for i in range(n):
            cy = pad_t + slot_h * (i + 0.5)
            x1 = pad_l + (max(0.0, vals1[i]) / max_v) * pw
            x2 = pad_l + (max(0.0, vals2[i] if i < len(vals2) else vals1[i] * 0.72) / max_v) * pw
            parts.append(f'<line x1="{min(x1, x2):.1f}" y1="{cy:.1f}" x2="{max(x1, x2):.1f}" y2="{cy:.1f}" stroke="#94A3B8" stroke-width="2.5"/>')
            parts.append(f'<circle cx="{x1:.1f}" cy="{cy:.1f}" r="4.5" fill="{_PALETTE_HEX[0]}"/>')
            parts.append(f'<circle cx="{x2:.1f}" cy="{cy:.1f}" r="4.5" fill="{_PALETTE_HEX[3]}"/>')
    elif ctype == "ec_histogram_pareto":
        slot = pw / max(1, n)
        bw = max(10, slot * 0.58)
        total = sum(max(0.0, v) for v in vals1) or 1.0
        acc = 0.0
        pts_p = []
        for i in range(n):
            cx = pad_l + slot * (i + 0.5)
            bh = (max(0.0, vals1[i]) / max_v) * ph
            parts.append(f'<rect x="{cx - bw/2:.1f}" y="{pad_t + ph - bh:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{_PALETTE_HEX[0]}"/>')
            acc += max(0.0, vals1[i])
            pts_p.append((cx, pad_t + ph - (acc / total) * ph))
        parts.append(f'<polyline fill="none" stroke="{_PALETTE_HEX[3]}" stroke-width="2.2" points="{" ".join(f"{x:.1f},{y:.1f}" for x, y in pts_p)}"/>')
    elif ctype == "ec_mindmap":
        rx, ry = pad_l + 48, pad_t + ph / 2
        parts.append(f'<rect x="{rx - 44}" y="{ry - 14:.1f}" width="88" height="28" rx="6" fill="{_PALETTE_HEX[0]}"/>')
        parts.append(f'<text x="{rx}" y="{ry + 4:.1f}" text-anchor="middle" font-size="11" fill="#FFFFFF">{title[:8] or "中心主题"}</text>')
        cnt = min(6, max(1, n))
        for i in range(cnt):
            ny = pad_t + ph * (i + 0.5) / cnt
            nx = width - pad_r - 108
            lbl = html.escape((labels[i] if i < len(labels) else f"分支{i+1}")[:10])
            col = _PALETTE_HEX[(i + 1) % len(_PALETTE_HEX)]
            parts.append(f'<path d="M {rx + 44} {ry:.1f} C {rx + 96} {ry:.1f}, {nx - 52} {ny:.1f}, {nx} {ny:.1f}" fill="none" stroke="{col}" stroke-width="1.8"/>')
            parts.append(f'<rect x="{nx}" y="{ny - 11:.1f}" width="100" height="22" rx="5" fill="{col}" fill-opacity="0.16" stroke="{col}"/>')
            parts.append(f'<text x="{nx + 50}" y="{ny + 4:.1f}" text-anchor="middle" font-size="10.5" fill="#0F172A">{lbl}</text>')
    elif ctype in ("line", "xy_curve", "ec_area_stack"):
        pts1, pts2 = [], []
        for i in range(n):
            px = pad_l + (pw * i / max(1, n - 1) if n > 1 else pw / 2)
            py1 = pad_t + ph - (max(0.0, vals1[i]) / max_v) * ph
            pts1.append((px, py1))
            if i < len(vals2):
                py2 = pad_t + ph - (max(0.0, vals2[i]) / max_v) * ph
                pts2.append((px, py2))
            if n <= 12 or i % max(1, n // 8) == 0:
                lbl = html.escape((labels[i] if i < len(labels) else "")[:8])
                parts.append(f'<text x="{px:.1f}" y="{height - 10}" text-anchor="middle" font-size="10" fill="#64748B">{lbl}</text>')
        if ctype == "ec_area_stack" and pts1:
            area_d = f"M {pts1[0][0]:.1f} {pad_t + ph:.1f} " + " ".join(f"L {x:.1f} {y:.1f}" for x, y in pts1) + f" L {pts1[-1][0]:.1f} {pad_t + ph:.1f} Z"
            parts.append(f'<path d="{area_d}" fill="#38BDF8" fill-opacity="0.22"/>')
        if pts2:
            d2 = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts2)
            parts.append(f'<polyline fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="4,3" points="{d2}"/>')
        d1 = " ".join(f"{x:.1f},{y:.1f}" for x, y in pts1)
        parts.append(f'<polyline fill="none" stroke="#1D4ED8" stroke-width="2.5" points="{d1}"/>')
        for x, y in pts1:
            parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.5" fill="#1D4ED8"/>')
    else:
        slot = pw / max(1, n)
        bw = max(10, slot * 0.54)
        for i in range(n):
            cx = pad_l + slot * (i + 0.5)
            bh = (max(0.0, vals1[i]) / max_v) * ph
            col = _PALETTE_HEX[i % len(_PALETTE_HEX)] if n <= 6 else _PALETTE_HEX[0]
            parts.append(f'<rect x="{cx - bw/2:.1f}" y="{pad_t + ph - bh:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{col}"/>')
            lbl = html.escape((labels[i] if i < len(labels) else "")[:8])
            parts.append(f'<text x="{cx:.1f}" y="{height - 10}" text-anchor="middle" font-size="10" fill="#64748B">{lbl}</text>')
    parts.append("</svg>")
    return "".join(parts)


# ======================== 2. OOXML (.docx / .wps) 生成与原模板无损注入 ========================


def _ooxml_table_element(columns: list[str], rows: list[list[str]]) -> ET.Element:
    """构造带清晰边框与表头底色的标准 Word <w:tbl> 元素。"""
    tbl = ET.Element(f"{W_PREFIX}tbl")
    tbl_pr = ET.SubElement(tbl, f"{W_PREFIX}tblPr")
    ET.SubElement(tbl_pr, f"{W_PREFIX}tblW", {f"{W_PREFIX}w": "9200", f"{W_PREFIX}type": "dxa"})
    borders = ET.SubElement(tbl_pr, f"{W_PREFIX}tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        ET.SubElement(borders, f"{W_PREFIX}{side}", {
            f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "4", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": "CBD5E1"
        })

    # 表头行（默认开启跨页重复表头 w:tblHeader）
    tr_h = ET.SubElement(tbl, f"{W_PREFIX}tr")
    tr_h_pr = ET.SubElement(tr_h, f"{W_PREFIX}trPr")
    ET.SubElement(tr_h_pr, f"{W_PREFIX}tblHeader")
    for col in columns:
        tc = ET.SubElement(tr_h, f"{W_PREFIX}tc")
        tc_pr = ET.SubElement(tc, f"{W_PREFIX}tcPr")
        ET.SubElement(tc_pr, f"{W_PREFIX}shd", {f"{W_PREFIX}val": "clear", f"{W_PREFIX}fill": "EFF6FF"})
        p = ET.SubElement(tc, f"{W_PREFIX}p")
        r = ET.SubElement(p, f"{W_PREFIX}r")
        rpr = ET.SubElement(r, f"{W_PREFIX}rPr")
        ET.SubElement(rpr, f"{W_PREFIX}b")
        ET.SubElement(rpr, f"{W_PREFIX}sz", {f"{W_PREFIX}val": "19"})
        ET.SubElement(rpr, f"{W_PREFIX}color", {f"{W_PREFIX}val": "1E3A8A"})
        t = ET.SubElement(r, f"{W_PREFIX}t")
        t.text = str(col)

    # 数据行
    for r_idx, row in enumerate(rows):
        tr = ET.SubElement(tbl, f"{W_PREFIX}tr")
        bg = "F8FAFC" if r_idx % 2 == 1 else "FFFFFF"
        for val in row:
            tc = ET.SubElement(tr, f"{W_PREFIX}tc")
            tc_pr = ET.SubElement(tc, f"{W_PREFIX}tcPr")
            ET.SubElement(tc_pr, f"{W_PREFIX}shd", {f"{W_PREFIX}val": "clear", f"{W_PREFIX}fill": bg})
            p = ET.SubElement(tc, f"{W_PREFIX}p")
            r = ET.SubElement(p, f"{W_PREFIX}r")
            rpr = ET.SubElement(r, f"{W_PREFIX}rPr")
            ET.SubElement(rpr, f"{W_PREFIX}sz", {f"{W_PREFIX}val": "18"})
            t = ET.SubElement(r, f"{W_PREFIX}t")
            t.text = str(val)

    return tbl


def resolve_upload_img_to_data_url(url: str) -> str:
    """将 /api/uploads/{id} 媒体短链接解析为自包含 data:image/...;base64,...，供离线 DOCX/HTML/PDF 导出无缝内嵌。"""
    s = str(url or "").strip()
    if not s or s.startswith("data:image/"):
        return s
    if s.startswith("/api/uploads/"):
        fid = s.split("/api/uploads/", 1)[1].split("?", 1)[0].strip().strip("/")
        if fid:
            try:
                import base64 as _b64
                from pathlib import Path as _Path
                from backend.db import get_meta_conn, get_uploads_dir

                with get_meta_conn() as conn:
                    row = conn.execute("SELECT content_type, storage_path FROM upload_files WHERE id = ?", (fid,)).fetchone()
                if row:
                    fpath = get_uploads_dir() / _Path(row["storage_path"]).name
                    if fpath.exists():
                        ctype = str(row["content_type"] or "image/png")
                        if not ctype.startswith("image/"):
                            ctype = "image/png"
                        b64 = _b64.b64encode(fpath.read_bytes()).decode("ascii")
                        return f"data:{ctype};base64,{b64}"
            except Exception:
                return s
    return s


def _ooxml_report_grid_table(grid: dict[str, Any]) -> ET.Element:
    """将含合并单元格与单元格配色的 reportGrid 高保真转换为原生 Word <w:tbl>。"""
    rows_cnt = max(1, int(grid.get("rows") or 1))
    cols_cnt = max(1, int(grid.get("cols") or 1))
    cells = grid.get("cells") or {}
    merges = grid.get("merges") or []

    # 解析横向跨列 gridSpan 与纵向合并 vMerge
    h_skip: set[tuple[int, int]] = set()
    span_map: dict[tuple[int, int], int] = {}
    vmerge_map: dict[tuple[int, int], str] = {}
    for m in merges:
        r1, c1, r2, c2 = int(m["r1"]), int(m["c1"]), int(m["r2"]), int(m["c2"])
        cs = max(1, c2 - c1 + 1)
        for rr in range(r1, r2 + 1):
            if cs > 1:
                span_map[(rr, c1)] = cs
                for cc in range(c1 + 1, c2 + 1):
                    h_skip.add((rr, cc))
            if r2 > r1:
                vmerge_map[(rr, c1)] = "restart" if rr == r1 else "continue"

    tbl = ET.Element(f"{W_PREFIX}tbl")
    tbl_pr = ET.SubElement(tbl, f"{W_PREFIX}tblPr")
    tbl_w_px = int(grid.get("tableWidthPx") or 0)
    tbl_w_dxa = max(1800, min(9200, int(round(tbl_w_px * 14)))) if tbl_w_px > 0 else 9200
    ET.SubElement(tbl_pr, f"{W_PREFIX}tblW", {f"{W_PREFIX}w": str(tbl_w_dxa), f"{W_PREFIX}type": "dxa"})
    tbl_al = str(grid.get("tableAlign") or "").lower()
    if tbl_al in ("left", "center", "right"):
        ET.SubElement(tbl_pr, f"{W_PREFIX}jc", {f"{W_PREFIX}val": tbl_al})
    tbl_style = str(grid.get("tblStyle") or "grid")
    tbl_style_key = str(grid.get("tblStyleKey") or tbl_style)
    style_opts = grid.get("styleOpts") if isinstance(grid.get("styleOpts"), dict) else {}
    borders = ET.SubElement(tbl_pr, f"{W_PREFIX}tblBorders")
    if tbl_style == "three_line":
        ET.SubElement(borders, f"{W_PREFIX}top", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "12", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": "0F172A"})
        ET.SubElement(borders, f"{W_PREFIX}bottom", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "12", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": "0F172A"})
        for side in ("left", "right", "insideH", "insideV"):
            ET.SubElement(borders, f"{W_PREFIX}{side}", {f"{W_PREFIX}val": "none"})
    elif tbl_style == "borderless":
        for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
            ET.SubElement(borders, f"{W_PREFIX}{side}", {f"{W_PREFIX}val": "none"})
    else:
        default_bdr_hex = "047857" if tbl_style_key == "green_grid" else ("475569" if tbl_style_key == "header_accent" else "334155")
        for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
            ET.SubElement(borders, f"{W_PREFIX}{side}", {
                f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "4", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": default_bdr_hex
            })

    raw_cw = grid.get("colWidths")
    col_w_dxa: dict[int, int] = {}
    if isinstance(raw_cw, dict):
        for ck, cv in raw_cw.items():
            try:
                col_w_dxa[int(ck)] = max(600, int(round(float(cv) * 15)))
            except Exception:
                pass
    elif isinstance(raw_cw, list) and raw_cw:
        tot_pct = sum(float(x or 0) for x in raw_cw) or 100.0
        for ci, cv in enumerate(raw_cw):
            try:
                col_w_dxa[ci] = max(600, int(round(9000 * float(cv) / tot_pct)))
            except Exception:
                pass
    if col_w_dxa:
        tbl_grid = ET.SubElement(tbl, f"{W_PREFIX}tblGrid")
        for c in range(cols_cnt):
            ET.SubElement(tbl_grid, f"{W_PREFIX}gridCol", {f"{W_PREFIX}w": str(col_w_dxa.get(c, 1650))})

    repeat_header = bool(grid.get("repeatHeader", False))
    raw_rh = grid.get("rowHeights") if isinstance(grid.get("rowHeights"), dict) else {}
    for r in range(rows_cnt):
        tr = ET.SubElement(tbl, f"{W_PREFIX}tr")
        rh_px = raw_rh.get(str(r))
        if (r == 0 and repeat_header) or rh_px:
            tr_pr = ET.SubElement(tr, f"{W_PREFIX}trPr")
            if r == 0 and repeat_header:
                ET.SubElement(tr_pr, f"{W_PREFIX}tblHeader")
            if rh_px:
                try:
                    ET.SubElement(tr_pr, f"{W_PREFIX}trHeight", {f"{W_PREFIX}val": str(max(240, int(round(float(rh_px) * 15)))), f"{W_PREFIX}hRule": "atLeast"})
                except Exception:
                    pass
        for c in range(cols_cnt):
            if (r, c) in h_skip:
                continue
            cell = cells.get(f"{r},{c}") or {}
            st = cell.get("style") or {}
            tc = ET.SubElement(tr, f"{W_PREFIX}tc")
            tc_pr = ET.SubElement(tc, f"{W_PREFIX}tcPr")
            cs_val = int(span_map.get((r, c), 1) or 1)
            if c in col_w_dxa:
                span_w = sum(col_w_dxa.get(ci, col_w_dxa[c]) for ci in range(c, min(cols_cnt, c + cs_val)))
                ET.SubElement(tc_pr, f"{W_PREFIX}tcW", {f"{W_PREFIX}w": str(span_w), f"{W_PREFIX}type": "dxa"})
            # 按 ECMA-376 OOXML 规范顺序：tcW -> gridSpan -> vMerge -> tcBorders -> shd -> textDirection -> vAlign
            if (r, c) in span_map:
                ET.SubElement(tc_pr, f"{W_PREFIX}gridSpan", {f"{W_PREFIX}val": str(span_map[(r, c)])})
            vm = vmerge_map.get((r, c))
            if vm == "restart":
                ET.SubElement(tc_pr, f"{W_PREFIX}vMerge", {f"{W_PREFIX}val": "restart"})
            elif vm == "continue":
                ET.SubElement(tc_pr, f"{W_PREFIX}vMerge")
            # 单元格级边框 / 三线表首行底线 / 斜线表头
            bdr_sides = {
                "top": st.get("borderTop"),
                "bottom": st.get("borderBottom"),
                "left": st.get("borderLeft"),
                "right": st.get("borderRight"),
            }
            diag_cfg = cell.get("diagonal") if isinstance(cell.get("diagonal"), dict) else None
            has_custom_bdr = any(bdr_sides.values()) or (tbl_style == "three_line" and r == 0) or (style_opts.get("totalRow") and r == rows_cnt - 1) or bool(diag_cfg and diag_cfg.get("mode") in ("two", "three"))
            if has_custom_bdr:
                tc_bdr = ET.SubElement(tc_pr, f"{W_PREFIX}tcBorders")
                b_hex = _css_color_to_hex6(st.get("borderColor")) or "334155"
                bw_str = str(st.get("borderWidth") or "1px")
                bw_sz = "18" if "3" in bw_str else ("12" if "2" in bw_str else ("6" if "1.5" in bw_str else "4"))
                for s_name, s_val in bdr_sides.items():
                    if not s_val:
                        continue
                    if s_val == "none":
                        ET.SubElement(tc_bdr, f"{W_PREFIX}{s_name}", {f"{W_PREFIX}val": "none"})
                    elif s_val == "dashed":
                        ET.SubElement(tc_bdr, f"{W_PREFIX}{s_name}", {f"{W_PREFIX}val": "dashed", f"{W_PREFIX}sz": bw_sz, f"{W_PREFIX}space": "0", f"{W_PREFIX}color": b_hex})
                    elif s_val == "double":
                        ET.SubElement(tc_bdr, f"{W_PREFIX}{s_name}", {f"{W_PREFIX}val": "double", f"{W_PREFIX}sz": "6", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": b_hex})
                    elif s_val == "thick":
                        ET.SubElement(tc_bdr, f"{W_PREFIX}{s_name}", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "12", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": b_hex})
                    else:
                        ET.SubElement(tc_bdr, f"{W_PREFIX}{s_name}", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": bw_sz, f"{W_PREFIX}space": "0", f"{W_PREFIX}color": b_hex})
                if tbl_style == "three_line" and r == 0 and not bdr_sides.get("bottom"):
                    ET.SubElement(tc_bdr, f"{W_PREFIX}bottom", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "6", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": "0F172A"})
                if style_opts.get("totalRow") and r == rows_cnt - 1 and not bdr_sides.get("top"):
                    ET.SubElement(tc_bdr, f"{W_PREFIX}top", {f"{W_PREFIX}val": "double", f"{W_PREFIX}sz": "6", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": "334155"})
                if diag_cfg and diag_cfg.get("mode") in ("two", "three"):
                    ET.SubElement(tc_bdr, f"{W_PREFIX}tl2br", {f"{W_PREFIX}val": "single", f"{W_PREFIX}sz": "4", f"{W_PREFIX}space": "0", f"{W_PREFIX}color": b_hex})
            # 单元格底纹：优先用户手工 st.bg，其次 styleOpts + 主题预设
            bg = _css_color_to_hex6(st.get("bg")) or ""
            opt_bold = False
            opt_fg = ""
            if not bg:
                if style_opts.get("headerRow") and r == 0:
                    opt_bold = True
                    if tbl_style_key == "zebra":
                        bg, opt_fg = "1E3A8A", "FFFFFF"
                    elif tbl_style_key == "header_accent":
                        bg, opt_fg = "334155", "FFFFFF"
                    elif tbl_style_key == "green_grid":
                        bg, opt_fg = "059669", "FFFFFF"
                    else:
                        bg = "EEF2FF"
                elif style_opts.get("totalRow") and r == rows_cnt - 1:
                    opt_bold = True
                    bg = "F1F5F9"
                elif style_opts.get("bandedRows") and r % 2 == 1:
                    bg = "ECFDF5" if tbl_style_key == "green_grid" else "F8FAFC"
                elif style_opts.get("bandedCols") and c % 2 == 1:
                    bg = "F8FAFC"
                if (style_opts.get("firstCol") and c == 0) or (style_opts.get("lastCol") and c == cols_cnt - 1):
                    opt_bold = True
                    if not bg:
                        bg = "F8FAFC"
            if len(bg) == 6:
                ET.SubElement(tc_pr, f"{W_PREFIX}shd", {f"{W_PREFIX}val": "clear", f"{W_PREFIX}fill": bg.upper()})
            if str(st.get("writingMode") or "").startswith("vertical"):
                ET.SubElement(tc_pr, f"{W_PREFIX}textDirection", {f"{W_PREFIX}val": "tbRl"})
            valign = str(st.get("valign") or "").lower()
            if valign in ("top", "middle", "center", "bottom"):
                ET.SubElement(tc_pr, f"{W_PREFIX}vAlign", {f"{W_PREFIX}val": "center" if valign == "middle" else valign})
            p = ET.SubElement(tc, f"{W_PREFIX}p")
            ppr = ET.SubElement(p, f"{W_PREFIX}pPr")
            al = st.get("align")
            if al in ("left", "center", "right"):
                ET.SubElement(ppr, f"{W_PREFIX}jc", {f"{W_PREFIX}val": al})
            if vm != "continue":
                fs = max(16, min(40, int(float(st.get("fontSize") or 10) * 1.8)))
                fg = _css_color_to_hex6(st.get("color")) or opt_fg or "1E293B"
                if diag_cfg and diag_cfg.get("mode") in ("two", "three"):
                    parts_d = [str(diag_cfg.get("topRight") or ""), str(diag_cfg.get("mid") or ""), str(diag_cfg.get("bottomLeft") or "")]
                    d_txt = " / ".join(x for x in parts_d if x) or str(cell.get("display", ""))
                    run = ET.SubElement(p, f"{W_PREFIX}r")
                    rpr = ET.SubElement(run, f"{W_PREFIX}rPr")
                    ET.SubElement(rpr, f"{W_PREFIX}sz", {f"{W_PREFIX}val": str(fs)})
                    ET.SubElement(rpr, f"{W_PREFIX}color", {f"{W_PREFIX}val": fg})
                    t_el = ET.SubElement(run, f"{W_PREFIX}t")
                    t_el.text = d_txt
                    continue
                cell_html = str(cell.get("html") or "").strip()
                if cell_html:
                    base_r = {"bold": bool(st.get("bold") or opt_bold), "italic": bool(st.get("italic")), "underline": False, "strike": False, "vert": "", "sz": fs, "color": fg, "bg": "", "href": ""}
                    for r_it in _parse_inline_html_runs(cell_html, base_r):
                        if r_it.get("br"):
                            ET.SubElement(ET.SubElement(p, f"{W_PREFIX}r"), f"{W_PREFIX}br")
                            continue
                        run = ET.SubElement(p, f"{W_PREFIX}r")
                        rpr = ET.SubElement(run, f"{W_PREFIX}rPr")
                        if r_it.get("bold"):
                            ET.SubElement(rpr, f"{W_PREFIX}b")
                        if r_it.get("italic"):
                            ET.SubElement(rpr, f"{W_PREFIX}i")
                        if r_it.get("underline"):
                            ET.SubElement(rpr, f"{W_PREFIX}u", {f"{W_PREFIX}val": "single"})
                        if r_it.get("strike"):
                            ET.SubElement(rpr, f"{W_PREFIX}strike")
                        if r_it.get("vert") in ("superscript", "subscript"):
                            ET.SubElement(rpr, f"{W_PREFIX}vertAlign", {f"{W_PREFIX}val": r_it["vert"]})
                        ET.SubElement(rpr, f"{W_PREFIX}sz", {f"{W_PREFIX}val": str(int(r_it.get("sz") or fs))})
                        ET.SubElement(rpr, f"{W_PREFIX}color", {f"{W_PREFIX}val": r_it.get("color") or fg})
                        if r_it.get("bg"):
                            ET.SubElement(rpr, f"{W_PREFIX}shd", {f"{W_PREFIX}val": "clear", f"{W_PREFIX}fill": r_it["bg"]})
                        t_el = ET.SubElement(run, f"{W_PREFIX}t", {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
                        t_el.text = str(r_it.get("text", ""))
                else:
                    disp_lines = str(cell.get("display", "")).replace("\r\n", "\n").split("\n")
                    for li, ln_txt in enumerate(disp_lines):
                        if li > 0:
                            ET.SubElement(ET.SubElement(p, f"{W_PREFIX}r"), f"{W_PREFIX}br")
                        run = ET.SubElement(p, f"{W_PREFIX}r")
                        rpr = ET.SubElement(run, f"{W_PREFIX}rPr")
                        if st.get("bold") or opt_bold:
                            ET.SubElement(rpr, f"{W_PREFIX}b")
                        if st.get("italic"):
                            ET.SubElement(rpr, f"{W_PREFIX}i")
                        if st.get("underline"):
                            ET.SubElement(rpr, f"{W_PREFIX}u", {f"{W_PREFIX}val": "single"})
                        if st.get("strike"):
                            ET.SubElement(rpr, f"{W_PREFIX}strike")
                        ET.SubElement(rpr, f"{W_PREFIX}sz", {f"{W_PREFIX}val": str(fs)})
                        if fg:
                            ET.SubElement(rpr, f"{W_PREFIX}color", {f"{W_PREFIX}val": fg})
                        t_el = ET.SubElement(run, f"{W_PREFIX}t", {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
                        t_el.text = ln_txt
    return tbl


def _ooxml_image_paragraph(rel_id: str, doc_pr_id: int, caption: str = "", cx: int = 5486400, cy: int = 2400300, align: str = "center") -> list[ET.Element]:
    """构造内嵌 PNG 图表的 Word <w:p> 段落（支持对齐方式与自定义尺寸 EMU）。"""
    jc_val = align if align in ("left", "center", "right") else "center"
    out: list[ET.Element] = []
    if caption:
        p_cap = ET.fromstring(
            f'<w:p xmlns:w="{W_NS}"><w:pPr><w:jc w:val="{jc_val}"/><w:spacing w:before="100" w:after="60"/></w:pPr>'
            f'<w:r><w:rPr><w:b/><w:sz w:val="20"/><w:color w:val="334155"/></w:rPr>'
            f'<w:t>{xml_escape(caption)}</w:t></w:r></w:p>'
        )
        out.append(p_cap)

    p_img = ET.fromstring(
        f"""<w:p xmlns:w="{W_NS}" xmlns:r="{R_NS}"
             xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <w:pPr><w:jc w:val="{jc_val}"/><w:spacing w:after="160"/></w:pPr>
          <w:r>
            <w:drawing>
              <wp:inline distT="0" distB="0" distL="0" distR="0">
                <wp:extent cx="{cx}" cy="{cy}"/>
                <wp:docPr id="{doc_pr_id}" name="ReportChart{doc_pr_id}"/>
                <a:graphic>
                  <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                    <pic:pic>
                      <pic:nvPicPr>
                        <pic:cNvPr id="{doc_pr_id}" name="chart_{doc_pr_id}.png"/>
                        <pic:cNvPicPr/>
                      </pic:nvPicPr>
                      <pic:blipFill>
                        <a:blip r:embed="{rel_id}"/>
                        <a:stretch><a:fillRect/></a:stretch>
                      </pic:blipFill>
                      <pic:spPr>
                        <a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>
                        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                      </pic:spPr>
                    </pic:pic>
                  </a:graphicData>
                </a:graphic>
              </wp:inline>
            </w:drawing>
          </w:r>
        </w:p>"""
    )
    out.append(p_img)
    return out


def _replace_paragraph_text_preserve_style(
    p_elem: ET.Element,
    new_text: str,
    style_override: dict[str, Any] | None = None,
) -> None:
    """替换段落纯文本 Run，完整保留原 <w:rPr> 样式以及同段内图片(<w:drawing>)、页码域(<w:fldChar>/<w:instrText>)与分页符(<w:br>)。"""
    _PRESERVE_TAGS = (
        f"{W_PREFIX}drawing",
        f"{W_PREFIX}pict",
        f"{W_PREFIX}fldChar",
        f"{W_PREFIX}instrText",
        f"{W_PREFIX}br",
        f"{W_PREFIX}object",
    )
    runs = p_elem.findall(f"{W_PREFIX}r")
    first_rpr = None
    text_runs: list[ET.Element] = []
    for r in runs:
        if any(r.find(tag) is not None for tag in _PRESERVE_TAGS):
            continue
        text_runs.append(r)
        if first_rpr is None:
            rpr = r.find(f"{W_PREFIX}rPr")
            if rpr is not None:
                first_rpr = copy.deepcopy(rpr)
    for r in text_runs:
        p_elem.remove(r)

    st = style_override or {}
    # 应用段落级对齐/底色/缩进覆盖
    if any(k in st for k in ("align", "bg", "indent")):
        ppr = p_elem.find(f"{W_PREFIX}pPr")
        if ppr is None:
            ppr = ET.Element(f"{W_PREFIX}pPr")
            p_elem.insert(0, ppr)
        if st.get("align"):
            jc_val = {"left": "left", "center": "center", "right": "right", "justify": "both"}.get(str(st["align"]), "left")
            jc = ppr.find(f"{W_PREFIX}jc")
            if jc is None:
                jc = ET.SubElement(ppr, f"{W_PREFIX}jc")
            jc.set(f"{W_PREFIX}val", jc_val)
        if st.get("bg"):
            hex_bg = str(st["bg"]).lstrip("#").upper()
            if len(hex_bg) == 6:
                shd = ppr.find(f"{W_PREFIX}shd")
                if shd is None:
                    shd = ET.SubElement(ppr, f"{W_PREFIX}shd")
                shd.set(f"{W_PREFIX}val", "clear")
                shd.set(f"{W_PREFIX}fill", hex_bg)
        if st.get("indent"):
            ind = ppr.find(f"{W_PREFIX}ind")
            if ind is None:
                ind = ET.SubElement(ppr, f"{W_PREFIX}ind")
            ind.set(f"{W_PREFIX}left", str(int(st["indent"]) * 360))

    new_r = ET.SubElement(p_elem, f"{W_PREFIX}r")
    rpr = first_rpr if first_rpr is not None else ET.Element(f"{W_PREFIX}rPr")
    if st:
        def _set_flag(tag_name: str, enabled: bool, attrs: dict[str, str] | None = None) -> None:
            el = rpr.find(f"{W_PREFIX}{tag_name}")
            if enabled:
                if el is None:
                    ET.SubElement(rpr, f"{W_PREFIX}{tag_name}", attrs or {})
            elif el is not None:
                rpr.remove(el)

        if "bold" in st:
            _set_flag("b", bool(st["bold"]))
        if "italic" in st:
            _set_flag("i", bool(st["italic"]))
        if "underline" in st:
            _set_flag("u", bool(st["underline"]), {f"{W_PREFIX}val": "single"})
        if "strike" in st:
            _set_flag("strike", bool(st["strike"]))
        if st.get("color"):
            hex_c = str(st["color"]).lstrip("#").upper()
            if len(hex_c) == 6:
                col_el = rpr.find(f"{W_PREFIX}color")
                if col_el is None:
                    col_el = ET.SubElement(rpr, f"{W_PREFIX}color")
                col_el.set(f"{W_PREFIX}val", hex_c)
        if st.get("fontSize"):
            half_pt = str(max(14, int(float(st["fontSize"]) * 1.5)))
            sz_el = rpr.find(f"{W_PREFIX}sz")
            if sz_el is None:
                sz_el = ET.SubElement(rpr, f"{W_PREFIX}sz")
            sz_el.set(f"{W_PREFIX}val", half_pt)
    if len(rpr):
        new_r.append(rpr)
    t = ET.SubElement(new_r, f"{W_PREFIX}t")
    t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    t.text = new_text


def _inject_template_docx(template_bytes: bytes, rendered: dict[str, Any]) -> bytes:
    """核心能力：以用户 Word/WPS 母版为蓝本，无损保留封面/目录/红头/页眉页脚/原样式，注入实时数据、动态表与高清图表。"""
    resolved_map: dict[str, dict[str, Any]] = rendered.get("resolvedBindings") or {}

    with zipfile.ZipFile(io.BytesIO(template_bytes), "r") as zin:
        _safe_docx_zip_check(zin)
        files: dict[str, bytes] = {name: zin.read(name) for name in zin.namelist()}

    # 1. 读取/准备 document.xml.rels，记录最大 rId
    rels_path = "word/_rels/document.xml.rels"
    if rels_path in files:
        rels_root = _safe_xml_fromstring(files[rels_path])
    else:
        rels_root = ET.Element(f"{{{REL_NS}}}Relationships")

    max_rid = 10
    for rel in rels_root:
        rid = rel.attrib.get("Id", "")
        m = re.match(r"rId(\d+)", rid)
        if m:
            max_rid = max(max_rid, int(m.group(1)))

    new_media: dict[str, bytes] = {}
    chart_seq = 1

    def _register_chart_png(chart_data: dict[str, Any]) -> tuple[str, int]:
        nonlocal max_rid, chart_seq
        png_bytes = render_chart_png(chart_data, width=640, height=280)
        media_name = f"media/report_chart_{chart_seq}.png"
        new_media[f"word/{media_name}"] = png_bytes
        max_rid += 1
        rid = f"rId{max_rid}"
        ET.SubElement(rels_root, f"{{{REL_NS}}}Relationship", {
            "Id": rid,
            "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
            "Target": media_name,
        })
        doc_pr_id = 500 + chart_seq
        chart_seq += 1
        return rid, doc_pr_id

    def _replace_text_in_str(text: str) -> tuple[str, bool]:
        changed = False

        def _rep_m(m: re.Match[str]) -> str:
            nonlocal changed
            k = m.group(1).strip()
            item = resolved_map.get(k)
            if item and item["kind"] == "text":
                changed = True
                return str(item.get("value", ""))
            return m.group(0)

        out = MUSTACHE_RE.sub(_rep_m, text)
        for k, item in resolved_map.items():
            if k.startswith("#{") and item["kind"] == "text" and k in out:
                out = out.replace(k, str(item.get("value", "")))
                changed = True
        return out, changed

    # 2. 处理主文档 word/document.xml
    # 完整回写：templateEdits(改文本)、templateStyles(改样式)、templateDeleted(删段)、resolvedInserts(插段/插表/插报表/插大屏控件)
    tpl_edits: dict[str, str] = rendered.get("templateEdits") or {}
    tpl_styles: dict[str, dict[str, Any]] = rendered.get("templateStyles") or {}
    tpl_deleted: set[str] = {str(x) for x in (rendered.get("templateDeleted") or [])}
    resolved_inserts: dict[str, list[dict[str, Any]]] = rendered.get("resolvedInserts") or {}

    def _build_inserted_ooxml_elements(ins_blocks: list[dict[str, Any]]) -> list[ET.Element]:
        elems: list[ET.Element] = []
        for ib in ins_blocks:
            bt = ib.get("type", "paragraph")
            if bt in ("heading", "paragraph", "callout"):
                lvl = int(ib.get("level") or 2)
                sz = 34 if (bt == "heading" and lvl == 1) else (26 if bt == "heading" else max(16, int(float(ib.get("fontSize") or 13.5) * 1.5)))
                is_b = bt == "heading" or bool(ib.get("bold"))
                jc = {"left": "left", "center": "center", "right": "right", "justify": "both"}.get(ib.get("align", "left"), "left")
                fill = str(ib.get("bg") or ("EFF6FF" if bt == "callout" else "")).lstrip("#").upper()
                shd = f'<w:shd w:val="clear" w:fill="{fill}"/>' if len(fill) == 6 else ""
                col = str(ib.get("color") or "1E293B").lstrip("#").upper()
                if len(col) != 6:
                    col = "1E293B"
                flags = ("<w:b/>" if is_b else "") + ("<w:i/>" if ib.get("italic") else "") + ('<w:u w:val="single"/>' if ib.get("underline") else "") + ("<w:strike/>" if ib.get("strike") else "")
                txt_v = ib.get("text", "")
                if ib.get("listType") == "ul":
                    txt_v = f"• {txt_v}"
                elems.append(ET.fromstring(
                    f'<w:p xmlns:w="{W_NS}"><w:pPr><w:jc w:val="{jc}"/><w:spacing w:before="80" w:after="100"/>{shd}</w:pPr>'
                    f'<w:r><w:rPr>{flags}<w:sz w:val="{sz}"/><w:color w:val="{col}"/></w:rPr>'
                    f'<w:t xml:space="preserve">{xml_escape(txt_v)}</w:t></w:r></w:p>'
                ))
            elif bt == "table":
                if ib.get("title"):
                    elems.append(ET.fromstring(
                        f'<w:p xmlns:w="{W_NS}"><w:pPr><w:spacing w:before="100" w:after="40"/></w:pPr>'
                        f'<w:r><w:rPr><w:b/><w:sz w:val="20"/></w:rPr><w:t>{xml_escape(str(ib["title"]))}</w:t></w:r></w:p>'
                    ))
                elems.append(_ooxml_table_element(ib.get("columns") or [], ib.get("rows") or []))
            elif bt == "chart":
                rid, dpid = _register_chart_png(ib)
                elems.extend(_ooxml_image_paragraph(rid, dpid, caption=ib.get("title", "")))
            elif bt == "kpi":
                items = ib.get("items") or []
                if items:
                    elems.append(_ooxml_table_element([it.get("label", "") for it in items], [[it.get("value", "") for it in items]]))
            elif bt == "pagebreak":
                elems.append(ET.fromstring(f'<w:p xmlns:w="{W_NS}"><w:r><w:br w:type="page"/></w:r></w:p>'))
            elif bt == "divider":
                elems.append(ET.fromstring(
                    f'<w:p xmlns:w="{W_NS}"><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>'
                ))
        return elems

    doc_root = ET.fromstring(files["word/document.xml"])
    body = doc_root.find(f"{W_PREFIX}body")
    if body is not None:
        # 2a. 处理 body 直接子段落（支持删段、改文本、改样式、插入新块及占位符替换）
        children = list(body)
        if "__start__" in resolved_inserts:
            for off, ins_el in enumerate(_build_inserted_ooxml_elements(resolved_inserts["__start__"])):
                body.insert(off, ins_el)

        for orig_idx, child in enumerate(children):
            tag = child.tag.split("}")[-1]
            p_key = str(orig_idx)
            after_els = _build_inserted_ooxml_elements(resolved_inserts.get(p_key) or [])

            if tag == "p":
                if p_key in tpl_deleted:
                    idx_del = list(body).index(child)
                    body.remove(child)
                    for off, ael in enumerate(after_els):
                        body.insert(idx_del + off, ael)
                    continue

                edited_raw = tpl_edits.get(p_key)
                style_ov = tpl_styles.get(p_key)
                ptxt = edited_raw if edited_raw is not None else "".join(t.text or "" for t in child.iter(f"{W_PREFIX}t"))
                replaced_block = False
                if ptxt:
                    for m in MUSTACHE_RE.finditer(ptxt):
                        k = m.group(1).strip()
                        item = resolved_map.get(k)
                        if not item:
                            continue
                        idx = list(body).index(child)
                        if item["kind"] == "table":
                            tbl_data = item["table"]
                            tbl_el = _ooxml_table_element(tbl_data["columns"], tbl_data["rows"])
                            body.remove(child)
                            body.insert(idx, tbl_el)
                            for off, ael in enumerate(after_els):
                                body.insert(idx + 1 + off, ael)
                            replaced_block = True
                            break
                        if item["kind"] == "chart":
                            ch_data = item["chart"]
                            rid, dpid = _register_chart_png(ch_data)
                            img_ps = _ooxml_image_paragraph(rid, dpid, caption=ch_data.get("title", ""))
                            body.remove(child)
                            for off, pel in enumerate(img_ps):
                                body.insert(idx + off, pel)
                            for off, ael in enumerate(after_els):
                                body.insert(idx + len(img_ps) + off, ael)
                            replaced_block = True
                            break
                if replaced_block:
                    continue
                new_txt, changed = _replace_text_in_str(ptxt) if ptxt else ("", False)
                if changed or edited_raw is not None or style_ov:
                    _replace_paragraph_text_preserve_style(child, new_txt, style_override=style_ov)
                if after_els:
                    idx_cur = list(body).index(child)
                    for off, ael in enumerate(after_els):
                        body.insert(idx_cur + 1 + off, ael)

            elif tag == "tbl":
                # 优先检查表格中是否包含 {{row.field}} 动态模板行并自动克隆展开
                row_tpl_re = re.compile(r"\{\{\s*row\.([a-zA-Z0-9_]+)\s*\}\}")
                first_table_binding = next((v["table"] for v in resolved_map.values() if v.get("kind") == "table"), None)
                trs = list(child.findall(f"{W_PREFIX}tr"))
                for tr in trs:
                    tr_text = "".join(t.text or "" for t in tr.iter(f"{W_PREFIX}t"))
                    if row_tpl_re.search(tr_text) and first_table_binding:
                        cols = first_table_binding.get("columns") or []
                        rows_data = first_table_binding.get("rows") or []
                        tr_pos = list(child).index(tr)
                        child.remove(tr)
                        for r_off, r_vals in enumerate(rows_data):
                            row_dict = {cols[ci]: r_vals[ci] for ci in range(min(len(cols), len(r_vals)))}
                            cloned = copy.deepcopy(tr)
                            for p in cloned.iter(f"{W_PREFIX}p"):
                                ptxt = "".join(t.text or "" for t in p.iter(f"{W_PREFIX}t"))
                                if row_tpl_re.search(ptxt):
                                    rep = row_tpl_re.sub(lambda m: str(row_dict.get(m.group(1), "")), ptxt)
                                    _replace_paragraph_text_preserve_style(p, rep)
                            child.insert(tr_pos + r_off, cloned)
                        continue
                    for p in tr.iter(f"{W_PREFIX}p"):
                        ptxt = "".join(t.text or "" for t in p.iter(f"{W_PREFIX}t"))
                        if not ptxt:
                            continue
                        new_txt, changed = _replace_text_in_str(ptxt)
                        if changed:
                            _replace_paragraph_text_preserve_style(p, new_txt)
                if after_els:
                    idx_cur = list(body).index(child)
                    for off, ael in enumerate(after_els):
                        body.insert(idx_cur + 1 + off, ael)

        if "__end__" in resolved_inserts:
            sect_pr = body.find(f"{W_PREFIX}sectPr")
            insert_pos = list(body).index(sect_pr) if sect_pr is not None else len(body)
            for off, ael in enumerate(_build_inserted_ooxml_elements(resolved_inserts["__end__"])):
                body.insert(insert_pos + off, ael)

    files["word/document.xml"] = ET.tostring(doc_root, encoding="utf-8", xml_declaration=True)

    # 3. 处理全部页眉与页脚中的占位符
    for part_name in list(files.keys()):
        if re.fullmatch(r"word/(header|footer)\d+\.xml", part_name):
            try:
                part_root = ET.fromstring(files[part_name])
                dirty = False
                for p in part_root.iter(f"{W_PREFIX}p"):
                    ptxt = "".join(t.text or "" for t in p.iter(f"{W_PREFIX}t"))
                    new_txt, changed = _replace_text_in_str(ptxt)
                    if changed:
                        _replace_paragraph_text_preserve_style(p, new_txt)
                        dirty = True
                if dirty:
                    files[part_name] = ET.tostring(part_root, encoding="utf-8", xml_declaration=True)
            except ET.ParseError:
                pass

    # 4. 确保 word/settings.xml 启用自动更新目录/页码域 (<w:updateFields w:val="true"/>)
    if "word/settings.xml" in files:
        try:
            set_root = ET.fromstring(files["word/settings.xml"])
            if set_root.find(f"{W_PREFIX}updateFields") is None:
                ET.SubElement(set_root, f"{W_PREFIX}updateFields", {f"{W_PREFIX}val": "true"})
                files["word/settings.xml"] = ET.tostring(set_root, encoding="utf-8", xml_declaration=True)
        except ET.ParseError:
            pass
    else:
        files["word/settings.xml"] = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:updateFields w:val="true"/></w:settings>'
        ).encode("utf-8")
        max_rid += 1
        ET.SubElement(rels_root, f"{{{REL_NS}}}Relationship", {
            "Id": f"rId{max_rid}",
            "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings",
            "Target": "settings.xml",
        })

    # 5. 确保 [Content_Types].xml 注册 png 与 settings.xml
    if "[Content_Types].xml" in files:
        try:
            ct_root = ET.fromstring(files["[Content_Types].xml"])
            has_png = any(el.attrib.get("Extension", "").lower() == "png" for el in ct_root.findall(f"{{{CT_NS}}}Default"))
            if not has_png:
                ET.SubElement(ct_root, f"{{{CT_NS}}}Default", {"Extension": "png", "ContentType": "image/png"})
            files["[Content_Types].xml"] = ET.tostring(ct_root, encoding="utf-8", xml_declaration=True)
        except ET.ParseError:
            pass

    files[rels_path] = ET.tostring(rels_root, encoding="utf-8", xml_declaration=True)
    files.update(new_media)

    out_buf = io.BytesIO()
    with zipfile.ZipFile(out_buf, "w", zipfile.ZIP_DEFLATED) as zout:
        for name, data in files.items():
            zout.writestr(name, data)
    return out_buf.getvalue()


PAPER_MM_MAP: dict[str, tuple[float, float]] = {
    "A3": (297.0, 420.0),
    "A4": (210.0, 297.0),
    "A5": (148.0, 210.0),
    "B5": (176.0, 250.0),
    "Letter": (215.9, 279.4),
    "Legal": (215.9, 355.6),
}


def _resolve_paper_mm(page: dict[str, Any]) -> tuple[float, float]:
    """根据纸型与方向解析物理宽高（毫米）。"""
    paper = str(page.get("paper") or "A4")
    if paper == "Custom":
        w_mm = float(page.get("customWidthMm") or 210.0)
        h_mm = float(page.get("customHeightMm") or 297.0)
    else:
        w_mm, h_mm = PAPER_MM_MAP.get(paper, (210.0, 297.0))
    if page.get("orientation") == "landscape" and w_mm < h_mm:
        w_mm, h_mm = h_mm, w_mm
    elif page.get("orientation") != "landscape" and w_mm > h_mm and paper != "Custom":
        w_mm, h_mm = h_mm, w_mm
    return w_mm, h_mm


def _extract_hf_slots(page: dict[str, Any], kind: str, fallback: str = "") -> tuple[str, str, str]:
    """读取页眉或页脚的左/中/右三栏文本，并兼容历史单栏字段。"""
    if kind == "header":
        has_slots = any(k in page for k in ("headerLeft", "headerCenter", "headerRight"))
        if has_slots:
            return str(page.get("headerLeft") or ""), str(page.get("headerCenter") or ""), str(page.get("headerRight") or "")
        return "", "", str(page.get("headerText") or fallback)
    has_slots = any(k in page for k in ("footerLeft", "footerCenter", "footerRight"))
    if has_slots:
        return str(page.get("footerLeft") or ""), str(page.get("footerCenter") or ""), str(page.get("footerRight") or "")
    return "", str(page.get("footerText") or fallback), ""


def _ooxml_hf_runs_xml(text: str, sz_half_pt: int, color_hex: str, page_num_format: str = "arabic") -> str:
    """将含 &P / &N 令牌的文本转换为带原生 Word PAGE / NUMPAGES 域的 OOXML <w:r> 序列。"""
    if not text:
        return ""
    rpr = f'<w:rPr><w:sz w:val="{sz_half_pt}"/><w:color w:val="{color_hex}"/></w:rPr>'
    fmt_switch_map = {
        "roman": r" \* ROMAN",
        "upperRoman": r" \* ROMAN",
        "lowerRoman": r" \* roman",
        "chinese": r" \* CHINESENUM3",
    }
    num_switch = fmt_switch_map.get(str(page_num_format or "arabic"), "")
    parts: list[str] = []
    tokens = re.split(r"(&P|&N)", text)
    for tok in tokens:
        if not tok:
            continue
        if tok == "&P":
            parts.append(
                f'<w:r>{rpr}<w:fldChar w:fldCharType="begin"/></w:r>'
                f'<w:r>{rpr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
                f'<w:r>{rpr}<w:fldChar w:fldCharType="separate"/></w:r>'
                f'<w:r>{rpr}<w:t>1</w:t></w:r>'
                f'<w:r>{rpr}<w:fldChar w:fldCharType="end"/></w:r>'
            )
        elif tok == "&N":
            parts.append(
                f'<w:r>{rpr}<w:fldChar w:fldCharType="begin"/></w:r>'
                f'<w:r>{rpr}<w:instrText xml:space="preserve"> NUMPAGES{num_switch} </w:instrText></w:r>'
                f'<w:r>{rpr}<w:fldChar w:fldCharType="separate"/></w:r>'
                f'<w:r>{rpr}<w:t>1</w:t></w:r>'
                f'<w:r>{rpr}<w:fldChar w:fldCharType="end"/></w:r>'
            )
        else:
            parts.append(f'<w:r>{rpr}<w:t xml:space="preserve">{xml_escape(tok)}</w:t></w:r>')
    return "".join(parts)


def _css_color_to_hex6(val: str | None) -> str:
    """将 #rgb / #rrggbb / rgb(r,g,b) 统一规整为 6 位大写十六进制色值（不带 #），非法返回空串。"""
    s = str(val or "").strip()
    if not s:
        return ""
    m_rgb = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", s, re.IGNORECASE)
    if m_rgb:
        r, g, b = (max(0, min(255, int(m_rgb.group(i)))) for i in (1, 2, 3))
        return f"{r:02X}{g:02X}{b:02X}"
    h = s.lstrip("#")
    if len(h) == 3 and all(c in "0123456789abcdefABCDEF" for c in h):
        return "".join(c * 2 for c in h).upper()
    if len(h) == 6 and all(c in "0123456789abcdefABCDEF" for c in h):
        return h.upper()
    return ""


def _hex6_to_pdf_rgb(val: str | None) -> tuple[float, float, float] | None:
    hx = _css_color_to_hex6(val)
    if not hx:
        return None
    return (int(hx[0:2], 16) / 255.0, int(hx[2:4], 16) / 255.0, int(hx[4:6], 16) / 255.0)


def _parse_inline_html_runs(raw_html: str, base: dict[str, Any]) -> list[dict[str, Any]]:
    """解析段内安全富文本 HTML 为扁平 OOXML run 列表，支持局部粗斜下删/上下标/颜色/底色/字号/超链接/换行。"""
    runs: list[dict[str, Any]] = []
    stack: list[dict[str, Any]] = [dict(base)]

    class _RunParser(HTMLParser):
        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            t = tag.lower()
            if t == "br":
                runs.append({**stack[-1], "text": "", "br": True})
                return
            cur = dict(stack[-1])
            attr_map = {k.lower(): (v or "") for k, v in attrs}
            if t in ("b", "strong"):
                cur["bold"] = True
            elif t in ("i", "em"):
                cur["italic"] = True
            elif t == "u":
                cur["underline"] = True
            elif t == "ins":
                cur["underline"] = True
                if "doc-rev-ins" in attr_map.get("class", ""):
                    cur["color"] = "DC2626"
            elif t in ("s", "del", "strike"):
                cur["strike"] = True
                if t == "del" and "doc-rev-del" in attr_map.get("class", ""):
                    cur["color"] = "DC2626"
            elif t == "sup":
                cur["vert"] = "superscript"
            elif t == "sub":
                cur["vert"] = "subscript"
            elif t == "a":
                href = attr_map.get("href", "").strip()
                if re.match(r"^(https?://|mailto:)", href, re.IGNORECASE):
                    cur["href"] = href
                    cur["underline"] = True
                    cur["color"] = "2563EB"
            elif t == "font":
                c = _css_color_to_hex6(attr_map.get("color"))
                if c:
                    cur["color"] = c

            st = attr_map.get("style", "")
            if st:
                for decl in st.split(";"):
                    if ":" not in decl:
                        continue
                    k, v = decl.split(":", 1)
                    k, v = k.strip().lower(), v.strip()
                    if k == "color":
                        hx = _css_color_to_hex6(v)
                        if hx:
                            cur["color"] = hx
                    elif k in ("background", "background-color"):
                        hx = _css_color_to_hex6(v)
                        if hx and hx != "FFFFFF":
                            cur["bg"] = hx
                    elif k == "font-weight" and (v == "bold" or (v.isdigit() and int(v) >= 600)):
                        cur["bold"] = True
                    elif k == "font-style" and v == "italic":
                        cur["italic"] = True
                    elif k == "text-decoration":
                        if "underline" in v:
                            cur["underline"] = True
                        if "line-through" in v:
                            cur["strike"] = True
                    elif k == "font-size":
                        m_sz = re.match(r"([\d.]+)\s*(px|pt)?", v, re.IGNORECASE)
                        if m_sz:
                            val_f = float(m_sz.group(1))
                            unit = (m_sz.group(2) or "px").lower()
                            pt = val_f if unit == "pt" else val_f * 0.75
                            cur["sz"] = max(14, min(72, int(round(pt * 2))))
            stack.append(cur)

        def handle_endtag(self, tag: str) -> None:
            if tag.lower() != "br" and len(stack) > 1:
                stack.pop()

        def handle_data(self, data: str) -> None:
            if data:
                runs.append({**stack[-1], "text": data, "br": False})

    parser = _RunParser(convert_charrefs=True)
    parser.feed(raw_html)
    parser.close()
    return runs


def _build_ooxml_hf_part(
    kind: str,
    left: str,
    center: str,
    right: str,
    *,
    show_border: bool = True,
    font_size_px: float = 11.0,
    color: str = "#64748B",
    watermark_text: str = "",
    center_width_pct: int = 34,
    page_num_format: str = "arabic",
) -> str:
    """生成 Word 原生三栏页眉 (<w:hdr>) 或页脚 (<w:ftr>) XML，自动支持动态页码域、边框分隔线与斜向水印。"""
    root_tag = "w:hdr" if kind == "header" else "w:ftr"
    sz_half = max(14, min(40, int(round(float(font_size_px or 11.0) * 1.55))))
    col_hex = _css_color_to_hex6(color) or "64748B"
    bdr_edge = "bottom" if kind == "header" else "top"
    bdr_xml = f'<w:pBdr><w:{bdr_edge} w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr>' if show_border else ""
    tbl_bdr = (
        f'<w:tblBorders><w:top w:val="{"single" if (show_border and kind == "footer") else "none"}" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        f'<w:bottom w:val="{"single" if (show_border and kind == "header") else "none"}" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders>'
    )
    wm_xml = ""
    if kind == "header" and watermark_text:
        safe_wm = xml_escape(watermark_text)
        wm_xml = (
            '<w:p><w:r><w:pict>'
            '<v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" path="m@7,l@8,m@5,21600l@6,21600e">'
            '<v:path textpathok="t" o:connecttype="rect"/></v:shapetype>'
            '<v:shape id="PowerPlusWaterMarkObject" o:spid="_x0000_s2049" type="#_x0000_t136" '
            'style="position:absolute;margin-left:0;margin-top:0;width:460pt;height:115pt;rotation:315;'
            'z-index:-251658240;mso-position-horizontal:center;mso-position-horizontal-relative:margin;'
            'mso-position-vertical:center;mso-position-vertical-relative:margin" '
            'fillcolor="#CBD5E1" stroked="f">'
            '<v:fill opacity=".35"/>'
            f'<v:textpath style="font-family:&quot;Microsoft YaHei&quot;;font-size:1pt" string="{safe_wm}"/>'
            '</v:shape></w:pict></w:r></w:p>'
        )
    ns_attrs = f'xmlns:w="{W_NS}" xmlns:v="{_OOXML_NS["v"]}" xmlns:o="{_OOXML_NS["o"]}"'

    non_empty = [(al, txt) for al, txt in (("left", left), ("center", center), ("right", right)) if txt]
    if not non_empty:
        return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><{root_tag} {ns_attrs}>{wm_xml or "<w:p/>"}</{root_tag}>'

    if len(non_empty) == 1:
        al, txt = non_empty[0]
        runs = _ooxml_hf_runs_xml(txt, sz_half, col_hex, page_num_format=page_num_format)
        return (
            f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<{root_tag} {ns_attrs}>{wm_xml}<w:p><w:pPr><w:jc w:val="{al}"/>{bdr_xml}</w:pPr>{runs}</w:p></{root_tag}>'
        )

    # 多栏内容采用无内框 3 列表格，按 center_width_pct 对称分配左/中/右列宽（总计 5000 pct），确保中栏始终居中
    c_pct = max(14, min(82, int(center_width_pct or 34)))
    c_w = int(round(c_pct * 50))
    side_w = max(400, (5000 - c_w) // 2)
    mid_w = max(700, 5000 - 2 * side_w)
    col_widths = (side_w, mid_w, side_w)
    cells = []
    for (al, txt), w_pct in zip((("left", left), ("center", center), ("right", right)), col_widths):
        runs = _ooxml_hf_runs_xml(txt, sz_half, col_hex, page_num_format=page_num_format)
        cells.append(
            f'<w:tc><w:tcPr><w:tcW w:w="{w_pct}" w:type="pct"/></w:tcPr>'
            f'<w:p><w:pPr><w:jc w:val="{al}"/><w:spacing w:before="0" w:after="40"/></w:pPr>{runs}</w:p></w:tc>'
        )
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<{root_tag} {ns_attrs}>{wm_xml}<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>{tbl_bdr}</w:tblPr>'
        f'<w:tr>{"".join(cells)}</w:tr></w:tbl><w:p/></{root_tag}>'
    )


def _build_blocks_docx(rendered: dict[str, Any], title: str) -> bytes:
    """从零生成块级排版模式的 OOXML .docx 文件，完整还原纸型、四边距、三栏页眉页脚、首页不同与分栏。"""
    page = rendered.get("page") or {}
    w_mm, h_mm = _resolve_paper_mm(page)
    is_land = page.get("orientation") == "landscape"
    pg_w = str(int(round(w_mm * 56.6929)))
    pg_h = str(int(round(h_mm * 56.6929)))

    base_m = float(page.get("marginMm", 18) or 18)
    m_top = str(int(round(float(page.get("marginTopMm", base_m) if page.get("marginTopMm") is not None else base_m) * 56.6929)))
    m_bottom = str(int(round(float(page.get("marginBottomMm", base_m) if page.get("marginBottomMm") is not None else base_m) * 56.6929)))
    m_left = str(int(round(float(page.get("marginLeftMm", base_m) if page.get("marginLeftMm") is not None else base_m) * 56.6929)))
    m_right = str(int(round(float(page.get("marginRightMm", base_m) if page.get("marginRightMm") is not None else base_m) * 56.6929)))
    hdr_dist = str(int(round(float(page.get("headerDistanceMm", 12) if page.get("headerDistanceMm") is not None else 12) * 56.6929)))
    ftr_dist = str(int(round(float(page.get("footerDistanceMm", 12) if page.get("footerDistanceMm") is not None else 12) * 56.6929)))

    show_hdr = bool(page.get("showHeader", True))
    show_ftr = bool(page.get("showFooter", True))
    diff_first = bool(page.get("differentFirstPage", False))
    diff_odd_even = bool(page.get("differentOddEven") or page.get("oddAndEvenPages"))
    page_num_start = max(1, int(page.get("pageNumberStart", 1) or 1))
    cols_num = max(1, min(3, int(page.get("columns", 1) or 1)))
    show_pg_border = bool(page.get("showPageBorder", False))
    page_bg_hex = _css_color_to_hex6(page.get("pageBg"))
    wm_text = str(page.get("watermarkText") or "").strip()
    need_hdr_part = show_hdr

    h_left, h_center, h_right = _extract_hf_slots(page, "header", fallback=title)
    f_left, f_center, f_right = _extract_hf_slots(page, "footer", fallback="第 &P 页 / 共 &N 页")
    eh_left = str(page.get("evenHeaderLeft") or "")
    eh_center = str(page.get("evenHeaderCenter") or "")
    eh_right = str(page.get("evenHeaderRight") or "")
    if not (eh_left or eh_center or eh_right):
        eh_left, eh_center, eh_right = h_right, h_center, h_left
    ef_left = str(page.get("evenFooterLeft") or "")
    ef_center = str(page.get("evenFooterCenter") or "")
    ef_right = str(page.get("evenFooterRight") or "")
    if not (ef_left or ef_center or ef_right):
        ef_left, ef_center, ef_right = f_right, f_center, f_left

    body_el = ET.Element(f"{W_PREFIX}body")
    # (rId, Type, Target, External)
    rels_items: list[tuple[str, str, str, bool]] = [
        ("rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles", "styles.xml", False),
        ("rId4", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings", "settings.xml", False),
    ]
    if need_hdr_part:
        rels_items.append(("rId2", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header", "header1.xml", False))
    if show_ftr:
        rels_items.append(("rId3", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer", "footer1.xml", False))
    if diff_first:
        rels_items.append(("rId5", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header", "headerFirst.xml", False))
        rels_items.append(("rId6", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer", "footerFirst.xml", False))
    if diff_odd_even:
        if need_hdr_part:
            rels_items.append(("rId7", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header", "headerEven.xml", False))
        if show_ftr:
            rels_items.append(("rId8", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer", "footerEven.xml", False))
    media_files: dict[str, bytes] = {}
    rid_seq = 10
    doc_comments: list[dict[str, Any]] = []
    cur_sect_land = is_land

    def _build_sect_pr_xml(sect_land: bool) -> str:
        w_use, h_use = (max(w_mm, h_mm), min(w_mm, h_mm)) if sect_land else (min(w_mm, h_mm), max(w_mm, h_mm))
        sw = str(int(round(w_use * 56.6929)))
        sh = str(int(round(h_use * 56.6929)))
        o_attr = ' w:orient="landscape"' if sect_land else ""
        s_refs = []
        if need_hdr_part:
            s_refs.append('<w:headerReference w:type="default" r:id="rId2"/>')
        if show_ftr:
            s_refs.append('<w:footerReference w:type="default" r:id="rId3"/>')
        if diff_first:
            s_refs.append('<w:headerReference w:type="first" r:id="rId5"/>')
            s_refs.append('<w:footerReference w:type="first" r:id="rId6"/>')
        if diff_odd_even:
            if need_hdr_part:
                s_refs.append('<w:headerReference w:type="even" r:id="rId7"/>')
            if show_ftr:
                s_refs.append('<w:footerReference w:type="even" r:id="rId8"/>')
        t_pg = "<w:titlePg/>" if diff_first else ""
        pn_fmt_map = {
            "roman": "upperRoman",
            "upperRoman": "upperRoman",
            "lowerRoman": "lowerRoman",
            "chinese": "chineseCountingThousand",
            "dash": "numberInDash",
            "arabic": "decimal",
        }
        pn_fmt_raw = str(page.get("pageNumFormat") or "arabic")
        pn_fmt = pn_fmt_map.get(pn_fmt_raw, "decimal")
        pn_attrs = []
        if pn_fmt != "decimal":
            pn_attrs.append(f'w:fmt="{pn_fmt}"')
        if page_num_start > 1:
            pn_attrs.append(f'w:start="{page_num_start}"')
        pn_xml = f'<w:pgNumType {" ".join(pn_attrs)}/>' if pn_attrs else ""
        c_xml = f'<w:cols w:num="{cols_num}" w:space="425"/>' if cols_num in (2, 3) else ""
        td_xml = '<w:textDirection w:val="tbRl"/>' if page.get("textDirection") == "vertical" else ""
        ln_xml = '<w:lnNumType w:countBy="1" w:restart="newPage"/>' if page.get("showLineNumbers") else ""
        bdr_xml = (
            '<w:pgBorders w:offsetFrom="page">'
            '<w:top w:val="single" w:sz="6" w:space="18" w:color="94A3B8"/>'
            '<w:left w:val="single" w:sz="6" w:space="18" w:color="94A3B8"/>'
            '<w:bottom w:val="single" w:sz="6" w:space="18" w:color="94A3B8"/>'
            '<w:right w:val="single" w:sz="6" w:space="18" w:color="94A3B8"/>'
            "</w:pgBorders>"
            if show_pg_border else ""
        )
        return (
            f'<w:sectPr xmlns:w="{W_NS}" xmlns:r="{R_NS}">'
            f'{"".join(s_refs)}'
            f'<w:pgSz w:w="{sw}" w:h="{sh}"{o_attr}/>'
            f'<w:pgMar w:top="{m_top}" w:right="{m_right}" w:bottom="{m_bottom}" w:left="{m_left}" w:header="{hdr_dist}" w:footer="{ftr_dist}" w:gutter="0"/>'
            f'{bdr_xml}{ln_xml}{pn_xml}{c_xml}{t_pg}{td_xml}</w:sectPr>'
        )

    def _attach_comments_to_p(p_el: ET.Element, comments_list: list[dict[str, Any]] | None) -> None:
        if not comments_list:
            return
        for cm in comments_list:
            if not isinstance(cm, dict) or not str(cm.get("text") or "").strip():
                continue
            cid = len(doc_comments)
            doc_comments.append({
                "id": cid,
                "author": str(cm.get("author") or "审阅人"),
                "text": str(cm.get("text") or ""),
                "time": str(cm.get("time") or ""),
            })
            p_el.insert(1 if (len(p_el) > 0 and p_el[0].tag.endswith("pPr")) else 0, ET.fromstring(f'<w:commentRangeStart xmlns:w="{W_NS}" w:id="{cid}"/>'))
            p_el.append(ET.fromstring(f'<w:commentRangeEnd xmlns:w="{W_NS}" w:id="{cid}"/>'))
            p_el.append(ET.fromstring(f'<w:r xmlns:w="{W_NS}"><w:commentReference w:id="{cid}"/></w:r>'))

    def _add_p(
        text: str,
        *,
        rich_html: str = "",
        prefix: str = "",
        bold: bool = False,
        italic: bool = False,
        underline: bool = False,
        underline_style: str = "",
        strike: bool = False,
        double_strike: bool = False,
        text_transform: str = "",
        font_family: str = "",
        sz: int = 21,
        color: str = "1E293B",
        align: str = "left",
        fill: str = "",
        para_border: str = "",
        para_border_color: str = "CBD5E1",
        page_break_before: bool = False,
        indent_lvl: int = 0,
        indent_right_em: float = 0.0,
        first_line_em: float = 0.0,
        hanging_em: float = 0.0,
        letter_spacing: float = 0.0,
        line_height: float = 0.0,
        line_height_mode: str = "",
        line_height_pt: float = 0.0,
        space_before: int = 80,
        space_after: int = 120,
        p_style: str = "",
        outline_lvl: int | None = None,
    ) -> ET.Element:
        nonlocal rid_seq
        jc = {"left": "left", "center": "center", "right": "right", "justify": "both", "distribute": "distribute"}.get(align, "left")
        shd = f'<w:shd w:val="clear" w:fill="{fill}"/>' if fill else ""
        ind_attrs: list[str] = []
        left_twips = int(indent_lvl * 360)
        if hanging_em > 0:
            hang_twips = int(round(hanging_em * sz * 10))
            left_twips += hang_twips
            ind_attrs.append(f'w:left="{left_twips}"')
            ind_attrs.append(f'w:hanging="{hang_twips}"')
        else:
            if left_twips > 0:
                ind_attrs.append(f'w:left="{left_twips}"')
            if first_line_em > 0:
                ind_attrs.append(f'w:firstLine="{int(round(first_line_em * sz * 10))}"')
        if indent_right_em > 0:
            ind_attrs.append(f'w:right="{int(round(indent_right_em * sz * 10))}"')
        ind_xml = f'<w:ind {" ".join(ind_attrs)}/>' if ind_attrs else ""
        ls_twips = int(round(float(letter_spacing or 0) * 15))
        ls_xml = f'<w:spacing w:val="{ls_twips}"/>' if ls_twips else ""
        # 行距（固定值 exact / 多倍 auto）
        lh_attr = ""
        if line_height_mode == "exact" and line_height_pt > 0:
            lh_attr = f' w:line="{int(round(line_height_pt * 20))}" w:lineRule="exact"'
        elif line_height and line_height > 0:
            lh_attr = f' w:line="{int(round(line_height * 240))}" w:lineRule="auto"'
        # 段落边框
        pbdr_xml = ""
        if para_border and para_border != "none":
            bcol = _css_color_to_hex6(para_border_color) or "94A3B8"
            if para_border == "box":
                pbdr_xml = f'<w:pBdr><w:top w:val="single" w:sz="6" w:space="4" w:color="{bcol}"/><w:left w:val="single" w:sz="6" w:space="6" w:color="{bcol}"/><w:bottom w:val="single" w:sz="6" w:space="4" w:color="{bcol}"/><w:right w:val="single" w:sz="6" w:space="6" w:color="{bcol}"/></w:pBdr>'
            elif para_border == "bottom":
                pbdr_xml = f'<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="{bcol}"/></w:pBdr>'
            elif para_border == "left":
                pbdr_xml = f'<w:pBdr><w:left w:val="single" w:sz="16" w:space="8" w:color="{bcol}"/></w:pBdr>'
            elif para_border == "top_bottom":
                pbdr_xml = f'<w:pBdr><w:top w:val="single" w:sz="6" w:space="4" w:color="{bcol}"/><w:bottom w:val="single" w:sz="6" w:space="4" w:color="{bcol}"/></w:pBdr>'
        pbb_xml = "<w:pageBreakBefore/>" if page_break_before else ""
        u_val = {"double": "double", "wavy": "wave", "dotted": "dotted", "dashed": "dash"}.get(underline_style, "single")
        clean_ff = font_family.split(",")[0].strip().strip('"').strip("'") if font_family else ""

        base_run = {
            "bold": bold,
            "italic": italic,
            "underline": underline or bool(underline_style and underline_style != "none"),
            "strike": strike,
            "vert": "",
            "sz": sz,
            "color": _css_color_to_hex6(color) or "1E293B",
            "bg": "",
            "href": "",
        }
        if rich_html:
            run_list = _parse_inline_html_runs(rich_html, base_run)
            if prefix:
                run_list.insert(0, {**base_run, "text": prefix, "br": False})
        else:
            run_list = [{**base_run, "text": prefix + text, "br": False}]

        run_xmls: list[str] = []
        for r_item in run_list:
            if r_item.get("br"):
                run_xmls.append("<w:r><w:br/></w:r>")
                continue
            r_txt = r_item.get("text", "")
            if not r_txt and len(run_list) > 1:
                continue
            rpr_parts = []
            if clean_ff:
                ff_esc = xml_escape(clean_ff)
                rpr_parts.append(f'<w:rFonts w:ascii="{ff_esc}" w:eastAsia="{ff_esc}" w:hAnsi="{ff_esc}"/>')
            if r_item.get("bold"):
                rpr_parts.append("<w:b/>")
            if r_item.get("italic"):
                rpr_parts.append("<w:i/>")
            if r_item.get("underline"):
                rpr_parts.append(f'<w:u w:val="{u_val}"/>')
            if double_strike:
                rpr_parts.append("<w:dstrike/>")
            elif r_item.get("strike"):
                rpr_parts.append("<w:strike/>")
            if text_transform == "uppercase":
                rpr_parts.append("<w:caps/>")
            elif text_transform == "small-caps":
                rpr_parts.append("<w:smallCaps/>")
            if r_item.get("vert") in ("superscript", "subscript"):
                rpr_parts.append(f'<w:vertAlign w:val="{r_item["vert"]}"/>')
            rpr_parts.append(f'<w:sz w:val="{int(r_item.get("sz") or sz)}"/>')
            rpr_parts.append(f'<w:color w:val="{r_item.get("color") or "1E293B"}"/>')
            if ls_xml:
                rpr_parts.append(ls_xml)
            if r_item.get("bg"):
                rpr_parts.append(f'<w:shd w:val="clear" w:fill="{r_item["bg"]}"/>')
            r_xml = f'<w:r><w:rPr>{"".join(rpr_parts)}</w:rPr><w:t xml:space="preserve">{xml_escape(r_txt)}</w:t></w:r>'
            href = r_item.get("href") or ""
            if href:
                rid_seq += 1
                h_rid = f"rId{rid_seq}"
                rels_items.append((h_rid, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", href, True))
                run_xmls.append(f'<w:hyperlink r:id="{h_rid}">{r_xml}</w:hyperlink>')
            else:
                run_xmls.append(r_xml)

        pstyle_xml = f'<w:pStyle w:val="{xml_escape(p_style)}"/>' if p_style else ""
        keep_next_xml = "<w:keepNext/>" if outline_lvl is not None else ""
        outline_xml = f'<w:outlineLvl w:val="{int(outline_lvl)}"/>' if outline_lvl is not None else ""
        p_xml = (
            f'<w:p xmlns:w="{W_NS}" xmlns:r="{R_NS}">'
            f'<w:pPr>{pstyle_xml}{keep_next_xml}{pbb_xml}{pbdr_xml}{shd}<w:spacing w:before="{space_before}" w:after="{space_after}"{lh_attr}/>{ind_xml}<w:jc w:val="{jc}"/>{outline_xml}</w:pPr>'
            f'{"".join(run_xmls)}</w:p>'
        )
        p_node = ET.fromstring(p_xml)
        body_el.append(p_node)
        return p_node

    def _px_to_half_pt(val: Any, default_pt: float) -> int:
        if val in (None, ""):
            return int(round(default_pt * 2))
        try:
            fv = float(val)
            # 前端字号下拉按 CSS px 存储（如 14px = 10.5pt），换算为 Word half-pt（px * 0.75 * 2 = px * 1.5）
            return max(14, min(96, int(round(fv * 1.5))))
        except (TypeError, ValueError):
            return int(round(default_pt * 2))

    def _format_ol_prefix(counter: int, indent_lvl: int) -> str:
        if indent_lvl == 1:
            ch = chr(ord("a") + ((counter - 1) % 26))
            return f"{ch}. "
        if indent_lvl >= 2:
            romans = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"]
            return f"{romans[(counter - 1) % len(romans)]}. "
        return f"{counter}. "

    bm_seq = 100

    def _attach_bookmark_to_p(p_node: ET.Element, bm_name: str) -> None:
        nonlocal bm_seq
        safe_bm = re.sub(r"[^A-Za-z0-9_\u4e00-\u9fff]", "_", str(bm_name or "").strip())[:40]
        if not safe_bm:
            return
        bm_seq += 1
        p_node.insert(0, ET.fromstring(f'<w:bookmarkStart xmlns:w="{W_NS}" w:id="{bm_seq}" w:name="{xml_escape(safe_bm)}"/>'))
        p_node.append(ET.fromstring(f'<w:bookmarkEnd xmlns:w="{W_NS}" w:id="{bm_seq}"/>'))

    ol_counter = 0
    ml_counters = [0, 0, 0]
    fig_counter = 0
    tbl_counter = 0
    for blk in rendered.get("blocks") or []:
        btype = blk.get("type", "paragraph")
        if btype == "paragraph" and blk.get("listType") == "ol":
            if blk.get("olStart") not in (None, ""):
                try:
                    ol_counter = max(1, int(blk.get("olStart"))) - 1
                except (TypeError, ValueError):
                    pass
            elif blk.get("olReset"):
                ol_counter = 0
            ol_counter += 1
        elif not (btype == "chart" and blk.get("chartType") == "image"):
            ol_counter = 0
        ml_prefix = ""
        if btype == "paragraph" and blk.get("listType") == "ml":
            lvl_i = max(0, min(2, int(blk.get("indent") or 0)))
            ml_counters[lvl_i] += 1
            for k in range(lvl_i + 1, 3):
                ml_counters[k] = 0
            ml_prefix = ".".join(str(max(1, n)) for n in ml_counters[: lvl_i + 1]) + ". "
        elif btype == "heading":
            ml_counters = [0, 0, 0]
        if btype == "cover_banner":
            _add_p("", space_before=1600, space_after=200)
            _add_p(blk.get("title", title), bold=True, sz=52, color="0F2942", align="center", space_before=400, space_after=200)
            if blk.get("subtitle"):
                _add_p(blk["subtitle"], sz=24, color="475569", align="center", space_before=100, space_after=120)
            if blk.get("date"):
                _add_p(blk["date"], sz=22, color="64748B", align="center", space_before=160, space_after=400)
            body_el.append(ET.fromstring(f'<w:p xmlns:w="{W_NS}"><w:r><w:br w:type="page"/></w:r></w:p>'))
        elif btype == "toc_preview":
            toc_title = str(blk.get("title") or "目    录")
            is_fig_toc = str(blk.get("tocKind") or "") == "figure" or ("图表目录" in re.sub(r"\s+", "", toc_title))
            _add_p(toc_title, bold=True, sz=34, color="0F2942", align="center", space_before=120, space_after=180)
            if is_fig_toc and (blk.get("items") or []):
                for it in (blk.get("items") or []):
                    it_txt = f"{it.get('text', '')}  ······  p.{it.get('page')}" if (isinstance(it, dict) and it.get("page")) else (str(it.get("text", "")) if isinstance(it, dict) else str(it))
                    _add_p(it_txt, sz=21, color="334155", space_before=40, space_after=60)
            else:
                toc_max = max(1, min(4, int(blk.get("maxLevel", 3) or 3)))
                toc_xml = (
                    f'<w:p xmlns:w="{W_NS}">'
                    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
                    f'<w:r><w:instrText xml:space="preserve"> TOC \\o "1-{toc_max}" \\h \\z \\u </w:instrText></w:r>'
                    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
                    '<w:r><w:rPr><w:color w:val="64748B"/></w:rPr><w:t>（在 Word / WPS 中打开时自动更新目录与页码）</w:t></w:r>'
                    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
                )
                body_el.append(ET.fromstring(toc_xml))
            body_el.append(ET.fromstring(f'<w:p xmlns:w="{W_NS}"><w:r><w:br w:type="page"/></w:r></w:p>'))
        elif btype == "heading":
            lvl = max(1, min(4, int(blk.get("level", 2) or 2)))
            def_pt = {1: 20, 2: 15, 3: 13, 4: 11.5}[lvl]
            sz = _px_to_half_pt(blk.get("fontSize"), def_pt)
            col = _css_color_to_hex6(blk.get("color")) or ("0F2942" if lvl == 1 else "1E3A8A")
            sb = int(float(blk["spaceBefore"]) * 15) if blk.get("spaceBefore") not in (None, "") else 220
            sa = int(float(blk["spaceAfter"]) * 15) if blk.get("spaceAfter") not in (None, "") else 120
            h_el = _add_p(
                blk.get("text", ""),
                rich_html=str(blk.get("html") or ""),
                bold=blk.get("bold", True) is not False,
                italic=bool(blk.get("italic")),
                underline=bool(blk.get("underline")),
                underline_style=str(blk.get("underlineStyle") or ""),
                strike=bool(blk.get("strike")),
                double_strike=bool(blk.get("doubleStrike")),
                text_transform=str(blk.get("textTransform") or ""),
                font_family=str(blk.get("fontFamily") or ""),
                sz=sz,
                color=col,
                fill=_css_color_to_hex6(blk.get("paraBg") or blk.get("bg") or (blk.get("style") or {}).get("bg")),
                para_border=str(blk.get("paraBorder") or ""),
                para_border_color=str(blk.get("paraBorderColor") or "CBD5E1"),
                page_break_before=bool(blk.get("pageBreakBefore")),
                align=blk.get("align", "left"),
                indent_lvl=int(blk.get("indent") or 0),
                indent_right_em=float(blk.get("indentRight") or 0),
                line_height=float(blk.get("lineHeight") or 0),
                line_height_mode=str(blk.get("lineHeightMode") or ""),
                line_height_pt=float(blk.get("lineHeightPt") or 0),
                space_before=sb,
                space_after=sa,
                p_style=f"Heading{lvl}",
                outline_lvl=lvl - 1,
            )
            if blk.get("bookmark"):
                _attach_bookmark_to_p(h_el, str(blk["bookmark"]))
        elif btype == "paragraph":
            col = _css_color_to_hex6(blk.get("color")) or "1E293B"
            bg = _css_color_to_hex6(blk.get("paraBg") or blk.get("bg") or (blk.get("style") or {}).get("bg"))
            sz = _px_to_half_pt(blk.get("fontSize"), 10.5)
            prefix = "• " if blk.get("listType") == "ul" else (_format_ol_prefix(ol_counter, int(blk.get("indent") or 0)) if blk.get("listType") == "ol" else (ml_prefix if blk.get("listType") == "ml" else ""))
            sb = int(float(blk["spaceBefore"]) * 15) if blk.get("spaceBefore") not in (None, "") else 80
            sa = int(float(blk["spaceAfter"]) * 15) if blk.get("spaceAfter") not in (None, "") else 120
            p_el = _add_p(
                blk.get("text", ""),
                rich_html=str(blk.get("html") or ""),
                prefix=prefix,
                bold=bool(blk.get("bold")),
                italic=bool(blk.get("italic")),
                underline=bool(blk.get("underline")),
                underline_style=str(blk.get("underlineStyle") or ""),
                strike=bool(blk.get("strike")),
                double_strike=bool(blk.get("doubleStrike")),
                text_transform=str(blk.get("textTransform") or ""),
                font_family=str(blk.get("fontFamily") or ""),
                sz=sz,
                color=col,
                fill=bg,
                para_border=str(blk.get("paraBorder") or ""),
                para_border_color=str(blk.get("paraBorderColor") or "CBD5E1"),
                page_break_before=bool(blk.get("pageBreakBefore")),
                align=blk.get("align", "left"),
                indent_lvl=int(blk.get("indent") or 0),
                indent_right_em=float(blk.get("indentRight") or 0),
                first_line_em=float(blk.get("firstLineIndent") or 0),
                hanging_em=float(blk.get("hangingIndent") or 0),
                letter_spacing=float(blk.get("letterSpacing") or 0),
                line_height=float(blk.get("lineHeight") or 0),
                line_height_mode=str(blk.get("lineHeightMode") or ""),
                line_height_pt=float(blk.get("lineHeightPt") or 0),
                space_before=sb,
                space_after=sa,
            )
            if blk.get("bookmark"):
                _attach_bookmark_to_p(p_el, str(blk["bookmark"]))
            _attach_comments_to_p(p_el, blk.get("comments"))
        elif btype == "callout":
            _add_p(
                blk.get("text", ""),
                rich_html=str(blk.get("html") or ""),
                sz=20,
                color="1E3A8A",
                fill="EFF6FF",
                space_before=120,
                space_after=140,
            )
        elif btype == "ai_analysis":
            ai_ttl = str(blk.get("title") or "AI 智能分析结论").strip()
            _add_p(f"✦ {ai_ttl}", bold=True, sz=22, color="4338CA", fill="EEF2FF", space_before=120, space_after=40)
            for line_p in str(blk.get("text") or "").splitlines():
                if line_p.strip():
                    _add_p(line_p.strip(), sz=20, color="1E1B4B", fill="F5F3FF", space_before=30, space_after=60)
        elif btype == "kpi":
            items = blk.get("items") or []
            if items:
                cols = [it.get("label", "") for it in items]
                vals = [it.get("value", "") for it in items]
                body_el.append(_ooxml_table_element(cols, [vals]))
                _add_p("", space_before=0, space_after=60)
        elif btype == "table":
            tbl_counter += 1
            raw_t_title = str(blk.get("title") or "").strip()
            if blk.get("autoCaption"):
                if raw_t_title and re.match(r"^\s*表\s*\d+", raw_t_title):
                    eff_t_title = raw_t_title
                else:
                    eff_t_title = f"表 {tbl_counter} · {raw_t_title}" if raw_t_title else f"表 {tbl_counter}"
            else:
                eff_t_title = raw_t_title
            if eff_t_title:
                _add_p(eff_t_title, bold=True, sz=22, color="0F172A", space_before=120, space_after=60)
            if blk.get("reportGrid") and blk["reportGrid"].get("cells"):
                body_el.append(_ooxml_report_grid_table(blk["reportGrid"]))
            else:
                body_el.append(_ooxml_table_element(blk.get("columns") or [], blk.get("rows") or []))
            _add_p("", space_before=0, space_after=80)
        elif btype == "chart":
            cw = int(blk.get("w") or 0)
            ch = int(blk.get("height") or 240)
            png_w = max(280, min(680, cw or 640))
            png_h = max(140, min(460, ch or 260))
            img_url = resolve_upload_img_to_data_url(str(blk.get("imageDataUrl") or (blk.get("style") or {}).get("url") or ""))
            img_bytes: bytes | None = None
            img_ext = "png"
            if ((blk.get("chartType") or "").lower() == "image" or blk.get("imageDataUrl")) and img_url.startswith("data:image/") and ";base64," in img_url:
                import base64 as _b64
                try:
                    hdr_part, b64_part = img_url.split(",", 1)
                    mime_sub = hdr_part.split("data:image/", 1)[1].split(";", 1)[0].lower()
                    ext_map = {"png": "png", "jpeg": "jpg", "jpg": "jpg", "gif": "gif", "webp": "webp", "bmp": "bmp"}
                    if mime_sub in ext_map:
                        img_ext = ext_map[mime_sub]
                        img_bytes = _b64.b64decode(b64_part)
                except Exception:
                    img_bytes = None
            if not img_bytes:
                img_bytes = render_chart_png(blk, width=png_w, height=png_h)
                img_ext = "png"
            rid_seq += 1
            rid = f"rId{rid_seq}"
            mname = f"media/report_chart_{rid_seq}.{img_ext}"
            media_files[f"word/{mname}"] = img_bytes
            rels_items.append((rid, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", mname, False))
            cx_emu = min(5600000, max(450000, int((cw or png_w) * 8600)))
            cy_emu = min(4200000, max(320000, int((ch or png_h) * 8600)))
            mode = blk.get("layoutMode") or "inline"
            img_align = "left" if mode == "wrap_left" else ("right" if mode == "wrap_right" else (blk.get("align") or "center"))
            fig_counter += 1
            cap_txt = f"图 {fig_counter} · {blk.get('title', '')}" if blk.get("autoCaption") else blk.get("title", "")
            for pel in _ooxml_image_paragraph(rid, rid_seq, caption=cap_txt, cx=cx_emu, cy=cy_emu, align=img_align):
                body_el.append(pel)
        elif btype == "textbox":
            tb_bg = _css_color_to_hex6(blk.get("bg")) or "F8FAFC"
            tb_bdr = _css_color_to_hex6(blk.get("borderColor")) or "2563EB"
            tb_col = _css_color_to_hex6(blk.get("color")) or "0F172A"
            tb_w = max(2400, min(9200, int(round(float(blk.get("w") or 320) * 15))))
            tb_jc = {"left": "left", "center": "center", "right": "right"}.get(blk.get("align", "left"), "left")
            tb_xml = (
                f'<w:tbl xmlns:w="{W_NS}"><w:tblPr><w:tblW w:w="{tb_w}" w:type="dxa"/><w:jc w:val="{tb_jc}"/>'
                f'<w:tblBorders>'
                f'<w:top w:val="single" w:sz="8" w:space="0" w:color="{tb_bdr}"/>'
                f'<w:left w:val="single" w:sz="8" w:space="0" w:color="{tb_bdr}"/>'
                f'<w:bottom w:val="single" w:sz="8" w:space="0" w:color="{tb_bdr}"/>'
                f'<w:right w:val="single" w:sz="8" w:space="0" w:color="{tb_bdr}"/>'
                f'</w:tblBorders></w:tblPr><w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:fill="{tb_bg}"/></w:tcPr>'
                f'<w:p><w:pPr><w:jc w:val="{tb_jc}"/><w:spacing w:before="80" w:after="80"/></w:pPr>'
                f'<w:r><w:rPr><w:sz w:val="20"/><w:color w:val="{tb_col}"/></w:rPr>'
                f'<w:t xml:space="preserve">{xml_escape(str(blk.get("text") or ""))}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            )
            body_el.append(ET.fromstring(tb_xml))
            _add_p("", space_before=0, space_after=60)
        elif btype == "shape":
            stp = str(blk.get("shapeType") or "rect")
            s_spec = get_shape_spec(stp)
            prst = get_shape_ooxml_prst(stp)
            line_only = bool(s_spec.get("lineOnly"))
            w_px = max(24.0, min(620.0, float(blk.get("w") or s_spec.get("defW") or 180)))
            h_px = max(16.0, min(420.0, float(blk.get("height") or s_spec.get("defH") or 76)))
            cx_emu = int(round(w_px * 9525))
            cy_emu = int(round(h_px * 9525))
            rot_val = int(round((int(blk.get("rotate") or 0) % 360) * 60000))
            rot_attr = f' rot="{rot_val}"' if rot_val else ""

            raw_bg = blk.get("bg")
            no_fill = line_only or (raw_bg is not None and str(raw_bg).strip().lower() in ("none", "transparent", ""))
            sh_bg = _css_color_to_hex6(raw_bg) or "EFF6FF"
            fill_xml = "<a:noFill/>" if no_fill else f'<a:solidFill><a:srgbClr val="{sh_bg}"/></a:solidFill>'

            bst = str(blk.get("borderStyle") or "solid")
            no_stroke = bst == "none" or (blk.get("borderWidth") is not None and float(blk.get("borderWidth") or 0) == 0)
            sh_bdr = _css_color_to_hex6(blk.get("borderColor")) or "2563EB"
            ln_w_emu = int(round(max(1.0, float(blk.get("borderWidth") if blk.get("borderWidth") is not None else 2)) * 9525))
            dash_xml = '<a:prstDash val="dash"/>' if bst == "dashed" else ('<a:prstDash val="sysDot"/>' if bst == "dotted" else "")
            head_xml = '<a:headEnd type="triangle" w="med" len="med"/>' if s_spec.get("arrowStart") else ""
            tail_xml = '<a:tailEnd type="triangle" w="med" len="med"/>' if s_spec.get("arrowEnd") else ""
            ln_xml = (
                "<a:ln><a:noFill/></a:ln>"
                if no_stroke
                else f'<a:ln w="{ln_w_emu}"><a:solidFill><a:srgbClr val="{sh_bdr}"/></a:solidFill>{dash_xml}{head_xml}{tail_xml}</a:ln>'
            )

            sh_txt = str(blk.get("text") or "").strip()
            sh_col = _css_color_to_hex6(blk.get("color")) or "1E3A8A"
            sh_sz = max(14, min(64, int(round(float(blk.get("fontSize") or 13) * 1.5))))
            txbx_xml = ""
            if sh_txt and not line_only:
                txbx_xml = (
                    f'<wps:txbx><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
                    f'<w:r><w:rPr><w:b/><w:sz w:val="{sh_sz}"/><w:color w:val="{sh_col}"/></w:rPr>'
                    f'<w:t xml:space="preserve">{xml_escape(sh_txt)}</w:t></w:r></w:p></w:txbxContent></wps:txbx>'
                )

            sh_jc = {"left": "left", "center": "center", "right": "right"}.get(blk.get("align", "center"), "center")
            doc_pr_id = 5000 + len(body_el) + 1
            wps_ns = _OOXML_NS["wps"]
            wp_ns = _OOXML_NS["wp"]
            a_ns = _OOXML_NS["a"]
            sh_xml = (
                f'<w:p xmlns:w="{W_NS}" xmlns:wp="{wp_ns}" xmlns:a="{a_ns}" xmlns:wps="{wps_ns}">'
                f'<w:pPr><w:jc w:val="{sh_jc}"/><w:spacing w:before="60" w:after="80"/></w:pPr>'
                f'<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
                f'<wp:extent cx="{cx_emu}" cy="{cy_emu}"/>'
                f'<wp:docPr id="{doc_pr_id}" name="shape_{xml_escape(stp)}_{doc_pr_id}"/>'
                f'<a:graphic><a:graphicData uri="{wps_ns}">'
                f'<wps:wsp><wps:cNvSpPr/><wps:spPr>'
                f'<a:xfrm{rot_attr}><a:off x="0" y="0"/><a:ext cx="{cx_emu}" cy="{cy_emu}"/></a:xfrm>'
                f'<a:prstGeom prst="{xml_escape(prst)}"><a:avLst/></a:prstGeom>'
                f'{fill_xml}{ln_xml}</wps:spPr>{txbx_xml}'
                f'<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="45720" tIns="22860" rIns="45720" bIns="22860" anchor="ctr"/>'
                f'</wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
            )
            body_el.append(ET.fromstring(sh_xml))
        elif btype == "section_break":
            # 结束当前节（保留当前节纸张方向），后续块切换至分节符指定的新方向
            sect_p = ET.fromstring(f'<w:p xmlns:w="{W_NS}" xmlns:r="{R_NS}"><w:pPr>{_build_sect_pr_xml(cur_sect_land)}</w:pPr></w:p>')
            body_el.append(sect_p)
            cur_sect_land = blk.get("orientation") == "landscape"
        elif btype == "wordart":
            wa_sz = int(round(float(blk.get("fontSize") or 28) * 1.5))
            wa_col = {"gradient_blue": "1D4ED8", "gradient_gold": "B45309", "outline_dark": "0F172A", "shadow_red": "DC2626"}.get(str(blk.get("preset") or ""), "1D4ED8")
            _add_p(blk.get("text", "艺术字标题"), bold=True, sz=wa_sz, color=wa_col, align=blk.get("align", "center"), space_before=160, space_after=160)
        elif btype in ("footnote", "endnote"):
            n_tag = "尾注" if btype == "endnote" else "脚注"
            n_m = str(blk.get("marker") or "•")
            _add_p(f"[{n_tag} {n_m}] {blk.get('text', '')}", sz=18, color="64748B", para_border="top_bottom" if btype == "footnote" else "", space_before=60, space_after=60)
        elif btype == "attachment":
            kb = round(int(blk.get("sizeBytes") or 0) / 1024, 1)
            _add_p(f"📎 附件：{blk.get('filename', '文件')} ({kb} KB)", bold=True, sz=20, color="1E3A8A", fill="F1F5F9", para_border="box", para_border_color="CBD5E1", space_before=80, space_after=80)
        elif btype == "math":
            expr_txt = str(blk.get("expr") or "")
            lbl_txt = str(blk.get("label") or "")
            disp = f"{expr_txt}    {lbl_txt}".strip()
            _add_p(disp, italic=True, sz=24, color="0F172A", align="center", fill="F8FAFC", para_border="box", para_border_color="E2E8F0", space_before=100, space_after=100)
        elif btype == "code":
            lang_lbl = str(blk.get("lang") or "code").upper()
            _add_p(f"[{lang_lbl}]", bold=True, sz=18, color="334155", fill="E2E8F0", space_before=80, space_after=20)
            for line in str(blk.get("code") or "").splitlines() or [""]:
                _add_p(line or " ", sz=19, color="0F172A", fill="F1F5F9", font_family="Consolas", space_before=0, space_after=20)
        elif btype == "barcode":
            _add_p(f"[{blk.get('codeType', 'barcode').upper()}] {blk.get('text', '')}", bold=True, sz=20, color="1E293B", align="center", fill="F1F5F9")
        elif btype == "image":
            raw_img_u = resolve_upload_img_to_data_url(str(blk.get("imageDataUrl") or blk.get("url") or blk.get("src") or "").strip())
            if raw_img_u.startswith("data:image/") and "," in raw_img_u:
                import base64 as _b64_img
                hdr_p, b64_p = raw_img_u.split(",", 1)
                msub = hdr_p.split("data:image/", 1)[1].split(";", 1)[0].lower()
                iext = "jpg" if msub in ("jpeg", "jpg") else ("gif" if msub == "gif" else "png")
                try:
                    ibytes = _b64_img.b64decode(b64_p)
                except Exception:
                    ibytes = b""
                if ibytes:
                    rid_seq += 1
                    rid = f"rId{rid_seq}"
                    mname = f"media/doc_img_{rid_seq}.{iext}"
                    media_files[f"word/{mname}"] = ibytes
                    rels_items.append((rid, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", mname, False))
                    w_px = max(80, min(640, int(blk.get("width") or 460)))
                    h_px = max(60, min(480, int(blk.get("height") or int(w_px * 0.56))))
                    for pel in _ooxml_image_paragraph(rid, rid_seq, caption=str(blk.get("caption") or blk.get("title") or ""), cx=w_px * 9525, cy=h_px * 9525, align=str(blk.get("align") or "center")):
                        body_el.append(pel)
        elif btype == "divider":
            d_hex = re.sub(r"[^0-9A-Fa-f]", "", str(blk.get("color") or "CBD5E1"))
            if len(d_hex) != 6:
                d_hex = "CBD5E1"
            d_sz = max(4, min(48, int(round(float(blk.get("height") or 1) * 6))))
            body_el.append(ET.fromstring(
                f'<w:p xmlns:w="{W_NS}"><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="{d_sz}" w:space="1" w:color="{d_hex.upper()}"/></w:pBdr></w:pPr></w:p>'
            ))
        elif btype == "pagebreak":
            body_el.append(ET.fromstring(f'<w:p xmlns:w="{W_NS}"><w:r><w:br w:type="page"/></w:r></w:p>'))
        elif btype == "signature":
            body_el.append(_ooxml_table_element(
                [blk.get("left", ""), blk.get("center", ""), blk.get("right", "")],
                [],
            ))

    body_el.append(ET.fromstring(_build_sect_pr_xml(cur_sect_land)))

    doc_root = ET.Element(f"{W_PREFIX}document")
    if page_bg_hex and page_bg_hex != "FFFFFF":
        doc_root.append(ET.fromstring(f'<w:background xmlns:w="{W_NS}" w:color="{page_bg_hex}"/>'))
    doc_root.append(body_el)

    if doc_comments:
        rels_items.append(("rId9", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments", "comments.xml", False))

    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(
            '<Relationship Id="%s" Type="%s" Target="%s"%s/>'
            % (rid, tp, xml_escape(tg), ' TargetMode="External"' if is_ext else "")
            for rid, tp, tg, is_ext in rels_items
        )
        + "</Relationships>"
    )
    extra_overrides = ""
    if need_hdr_part:
        extra_overrides += '\n  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    if show_ftr:
        extra_overrides += '\n  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    if diff_first:
        extra_overrides += (
            '\n  <Override PartName="/word/headerFirst.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
            '\n  <Override PartName="/word/footerFirst.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
        )
    if diff_odd_even:
        if need_hdr_part:
            extra_overrides += '\n  <Override PartName="/word/headerEven.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
        if show_ftr:
            extra_overrides += '\n  <Override PartName="/word/footerEven.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    if doc_comments:
        extra_overrides += '\n  <Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
    content_types = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Default Extension="gif" ContentType="image/gif"/>
  <Default Extension="webp" ContentType="image/webp"/>
  <Default Extension="bmp" ContentType="image/bmp"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>{extra_overrides}
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>"""

    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

    styles_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults><w:rPrDefault><w:rPr>
    <w:rFonts w:ascii="Calibri" w:eastAsia="微软雅黑" w:hAnsi="Calibri"/>
    <w:sz w:val="21"/><w:color w:val="1E293B"/>
  </w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/><w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="40"/><w:color w:val="0F2942"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="1E3A8A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="1E3A8A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:outlineLvl w:val="3"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="23"/><w:color w:val="334155"/></w:rPr>
  </w:style>
</w:styles>"""

    hdr_center_pct = max(14, min(82, int(float(page.get("headerCenterWidth", 34) or 34))))
    ftr_center_pct = max(14, min(82, int(float(page.get("footerCenterWidth", 34) or 34))))
    pn_fmt_str = str(page.get("pageNumFormat") or "arabic")
    header_xml = _build_ooxml_hf_part(
        "header",
        h_left,
        h_center,
        h_right,
        show_border=show_hdr and bool(page.get("headerBorder", True)),
        font_size_px=float(page.get("headerFontSize", 11) or 11),
        color=str(page.get("headerColor") or "#64748B"),
        watermark_text=wm_text,
        center_width_pct=hdr_center_pct,
        page_num_format=pn_fmt_str,
    )
    footer_xml = _build_ooxml_hf_part(
        "footer",
        f_left,
        f_center,
        f_right,
        show_border=bool(page.get("footerBorder", True)),
        font_size_px=float(page.get("footerFontSize", 11) or 11),
        color=str(page.get("footerColor") or "#64748B"),
        center_width_pct=ftr_center_pct,
        page_num_format=pn_fmt_str,
    )
    empty_hdr_xml = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="{W_NS}"><w:p/></w:hdr>'
    empty_ftr_xml = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="{W_NS}"><w:p/></w:ftr>'

    bg_disp_xml = "<w:displayBackgroundShape/>" if (page_bg_hex and page_bg_hex != "FFFFFF") else ""
    odd_even_xml = "<w:evenAndOddHeaders/>" if diff_odd_even else ""
    settings_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'<w:updateFields w:val="true"/>{bg_disp_xml}{odd_even_xml}</w:settings>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("word/_rels/document.xml.rels", rels_xml)
        zf.writestr("word/settings.xml", settings_xml)
        zf.writestr("word/styles.xml", styles_xml)
        if need_hdr_part:
            zf.writestr("word/header1.xml", header_xml)
        if show_ftr:
            zf.writestr("word/footer1.xml", footer_xml)
        if diff_first:
            zf.writestr("word/headerFirst.xml", empty_hdr_xml)
            zf.writestr("word/footerFirst.xml", empty_ftr_xml)
        if diff_odd_even:
            if need_hdr_part:
                zf.writestr("word/headerEven.xml", _build_ooxml_hf_part(
                    "header", eh_left, eh_center, eh_right,
                    show_border=show_hdr and bool(page.get("headerBorder", True)),
                    font_size_px=float(page.get("headerFontSize", 11) or 11),
                    color=str(page.get("headerColor") or "#64748B"),
                    watermark_text=wm_text,
                    center_width_pct=hdr_center_pct,
                    page_num_format=pn_fmt_str,
                ))
            if show_ftr:
                zf.writestr("word/footerEven.xml", _build_ooxml_hf_part(
                    "footer", ef_left, ef_center, ef_right,
                    show_border=bool(page.get("footerBorder", True)),
                    font_size_px=float(page.get("footerFontSize", 11) or 11),
                    color=str(page.get("footerColor") or "#64748B"),
                    center_width_pct=ftr_center_pct,
                    page_num_format=pn_fmt_str,
                ))
        if doc_comments:
            cmt_items = "".join(
                f'<w:comment w:id="{cm["id"]}" w:author="{xml_escape(cm["author"])}" w:initials="TH">'
                f'<w:p><w:r><w:t xml:space="preserve">{xml_escape(cm["text"])}</w:t></w:r></w:p></w:comment>'
                for cm in doc_comments
            )
            zf.writestr(
                "word/comments.xml",
                f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="{W_NS}">{cmt_items}</w:comments>',
            )
        zf.writestr("word/document.xml", ET.tostring(doc_root, encoding="utf-8", xml_declaration=True))
        for k, v in media_files.items():
            zf.writestr(k, v)
    return buf.getvalue()


def _apply_chart_images_override(rendered: dict[str, Any], chart_images: dict[str, str] | None) -> dict[str, Any]:
    """将前端 ECharts 采集的高清 Base64 PNG（chart_images）注入对应图表块，实现线上所见即所得导出。"""
    if not chart_images or not isinstance(chart_images, dict):
        return rendered
    blocks = rendered.get("blocks") or []
    if not blocks:
        return rendered
    new_blocks: list[dict[str, Any]] = []
    for idx, blk in enumerate(blocks):
        if isinstance(blk, dict) and blk.get("type") == "chart":
            hit = (
                chart_images.get(str(idx))
                or chart_images.get(str(blk.get("id") or ""))
                or chart_images.get(str(blk.get("title") or ""))
            )
            if isinstance(hit, str) and hit.strip().startswith("data:image/"):
                nb = dict(blk)
                st = dict(nb.get("style") or {})
                st["url"] = hit.strip()
                nb["style"] = st
                nb["imageDataUrl"] = hit.strip()
                new_blocks.append(nb)
                continue
        new_blocks.append(blk)
    out = dict(rendered)
    out["blocks"] = new_blocks
    return out


def export_document_to_docx(
    doc_config: dict[str, Any],
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
) -> bytes:
    """导出标准 .docx（原模板模式无损注入封面/目录/样式；自由排版模式生成 OOXML）。"""
    eff_rendered = _apply_chart_images_override(rendered, chart_images)
    if eff_rendered.get("mode") == "template" and eff_rendered.get("templateFile"):
        tpl_path = get_doc_templates_dir() / Path(eff_rendered["templateFile"]).name
        if tpl_path.exists():
            return _inject_template_docx(tpl_path.read_bytes(), eff_rendered)
    return _build_blocks_docx(eff_rendered, title=title)


def export_document_to_wps(
    doc_config: dict[str, Any],
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
) -> bytes:
    """导出金山 WPS 文字原生兼容 .wps 文档（保持 OOXML 样式、目录与高清图表）。"""
    return export_document_to_docx(doc_config, rendered, title=title, chart_images=chart_images)


# ======================== 3. 原生 HTML 与 Word 兼容 .doc 导出 ========================


def format_page_num(num: int, fmt: str = "arabic") -> str:
    """将正整数页码按指定格式转为字符串（支持 arabic / roman / upperRoman / lowerRoman / chinese / dash）。"""
    n = max(1, int(num or 1))
    key = str(fmt or "arabic").strip()
    if key in ("roman", "upperRoman", "ROMAN", "lowerRoman"):
        pairs = (
            (1000, "M"), (900, "CM"), (500, "D"), (400, "CD"),
            (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
            (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"),
        )
        rem = n
        out = []
        for val, sym in pairs:
            while rem >= val:
                out.append(sym)
                rem -= val
        res = "".join(out)
        return res.lower() if key == "lowerRoman" else res
    if key in ("chinese", "zh"):
        digits = "零一二三四五六七八九"
        if n < 10:
            return digits[n]
        if n < 100:
            tens, ones = divmod(n, 10)
            return ("" if tens == 1 else digits[tens]) + "十" + (digits[ones] if ones else "")
        return "".join(digits[int(ch)] for ch in str(n))
    if key == "dash":
        return f"- {n} -"
    return str(n)


def _render_html_body(rendered: dict[str, Any], title: str, for_word_doc: bool = False) -> str:
    page = rendered.get("page") or {}
    wm = page.get("watermarkText", "")
    w_mm, h_mm = _resolve_paper_mm(page)
    base_m = int(page.get("marginMm", 18) or 18)
    m_top = int(page.get("marginTopMm", base_m) if page.get("marginTopMm") is not None else base_m)
    m_bottom = int(page.get("marginBottomMm", base_m) if page.get("marginBottomMm") is not None else base_m)
    m_left = int(page.get("marginLeftMm", base_m) if page.get("marginLeftMm") is not None else base_m)
    m_right = int(page.get("marginRightMm", base_m) if page.get("marginRightMm") is not None else base_m)
    show_hdr = bool(page.get("showHeader", True))
    show_ftr = bool(page.get("showFooter", True))
    hdr_bdr = bool(page.get("headerBorder", True))
    ftr_bdr = bool(page.get("footerBorder", True))
    hdr_sz = float(page.get("headerFontSize", 11) or 11)
    ftr_sz = float(page.get("footerFontSize", 11) or 11)
    hdr_col = html.escape(str(page.get("headerColor") or "#64748B"))
    ftr_col = html.escape(str(page.get("footerColor") or "#64748B"))
    page_num_start = max(1, int(page.get("pageNumberStart", 1) or 1))
    cols_num = max(1, min(3, int(page.get("columns", 1) or 1)))
    text_dir = "vertical" if page.get("textDirection") == "vertical" else "horizontal"
    page_bg = html.escape(str(page.get("pageBg") or "#FFFFFF"))
    show_pg_bdr = bool(page.get("showPageBorder", False))
    pn_fmt = str(page.get("pageNumFormat") or "arabic")

    est_pages = max(1, 1 + sum(1 for b in (rendered.get("blocks") or []) if b.get("type") in ("pagebreak", "section_break", "cover_banner") or b.get("pageBreakBefore")))

    def _sub_pn(s: str) -> str:
        return html.escape(
            s.replace("&P", format_page_num(page_num_start, pn_fmt))
             .replace("&N", format_page_num(est_pages, pn_fmt))
        )

    hl, hc, hr = _extract_hf_slots(page, "header", fallback=title)
    fl, fc, fr = _extract_hf_slots(page, "footer", fallback="")
    hdr_center_w = max(14, min(82, int(float(page.get("headerCenterWidth", 34) or 34))))
    ftr_center_w = max(14, min(82, int(float(page.get("footerCenterWidth", 34) or 34))))
    header_html = (
        f'<div class="hdr" style="--hf-center:{hdr_center_w}%;font-size:{hdr_sz}px;color:{hdr_col};border-bottom:{"1px solid #E2E8F0" if hdr_bdr else "none"};">'
        f'<span style="text-align:left;">{_sub_pn(hl)}</span>'
        f'<span style="text-align:center;">{_sub_pn(hc)}</span>'
        f'<span style="text-align:right;">{_sub_pn(hr)}</span></div>'
        if show_hdr else ""
    )
    footer_html = (
        f'<div class="ftr" style="--hf-center:{ftr_center_w}%;font-size:{ftr_sz}px;color:{ftr_col};border-top:{"1px solid #E2E8F0" if ftr_bdr else "none"};">'
        f'<span style="text-align:left;">{_sub_pn(fl)}</span>'
        f'<span style="text-align:center;">{_sub_pn(fc)}</span>'
        f'<span style="text-align:right;">{_sub_pn(fr)}</span></div>'
        if show_ftr else ""
    )
    blocks_html: list[str] = []

    def _word_box_style(b: dict[str, Any], default_w: int = 420) -> str:
        mode = b.get("layoutMode") or "inline"
        al = b.get("align") or "left"
        w_px = int(b.get("w") or 0)
        if mode == "wrap_left":
            return f"float:left;width:{w_px or 340}px;margin:4px 16px 10px 0;background:#fff;border:1px solid #E2E8F0;border-radius:4px;padding:6px;"
        if mode == "wrap_right":
            return f"float:right;width:{w_px or 340}px;margin:4px 0 10px 16px;background:#fff;border:1px solid #E2E8F0;border-radius:4px;padding:6px;"
        if mode == "float_front":
            return f"position:absolute;z-index:20;left:{int(b.get('x') or 36)}px;top:{int(b.get('y') or 80)}px;width:{w_px or default_w}px;background:#fff;border:1px solid #CBD5E1;border-radius:6px;padding:6px;box-shadow:0 4px 16px rgba(15,23,42,0.14);"
        if mode == "float_back":
            return f"position:absolute;z-index:0;opacity:0.82;left:{int(b.get('x') or 36)}px;top:{int(b.get('y') or 80)}px;width:{w_px or default_w}px;background:#fff;border:1px dashed #CBD5E1;border-radius:6px;padding:6px;"
        margin_css = "margin:12px auto;" if al == "center" else ("margin:12px 0 12px auto;" if al == "right" else "margin:12px 0;")
        w_css = f"width:{w_px}px;max-width:100%;" if w_px > 0 else "width:100%;"
        clr = "clear:both;" if mode == "top_bottom" else ""
        return f"{clr}{w_css}{margin_css}"

    def _rich_text_css(b: dict[str, Any], default_sz: float) -> str:
        al_raw = str(b.get("align", "left") or "left")
        al_css = "justify" if al_raw == "distribute" else al_raw
        lh_mode = str(b.get("lineHeightMode") or "")
        lh_css = f"{float(b['lineHeightPt'])}pt" if lh_mode == "exact" and b.get("lineHeightPt") else f"{b.get('lineHeight') or 1.75}"
        parts = [
            f"text-align:{al_css}",
            f"font-size:{b.get('fontSize') or default_sz}px",
            f"line-height:{lh_css}",
        ]
        if al_raw == "distribute":
            parts.append("text-align-last:justify")
        if b.get("fontFamily"):
            parts.append(f"font-family:{html.escape(str(b['fontFamily']))}")
        if b.get("bold"):
            parts.append("font-weight:700")
        if b.get("italic"):
            parts.append("font-style:italic")
        decos = []
        if b.get("underline") or (b.get("underlineStyle") and b.get("underlineStyle") != "none"):
            decos.append("underline")
        if b.get("strike") or b.get("doubleStrike"):
            decos.append("line-through")
        if decos:
            parts.append(f"text-decoration:{' '.join(decos)}")
            ust = str(b.get("underlineStyle") or "")
            if b.get("doubleStrike") and not ust:
                parts.append("text-decoration-style:double")
            elif ust in ("double", "wavy", "dotted", "dashed"):
                parts.append(f"text-decoration-style:{ust}")
        tt = str(b.get("textTransform") or "")
        if tt in ("uppercase", "lowercase", "capitalize"):
            parts.append(f"text-transform:{tt}")
        elif tt == "small-caps":
            parts.append("font-variant:small-caps")
        if b.get("textShadow"):
            parts.append("text-shadow:1px 1px 2px rgba(15,23,42,0.3)")
        if b.get("color"):
            parts.append(f"color:{html.escape(str(b['color']))}")
        bg_use = b.get("paraBg") or b.get("bg") or (b.get("style") or {}).get("bg")
        if bg_use:
            parts.append(f"background:{html.escape(str(bg_use))};padding:3px 7px;border-radius:3px")
        pbdr = str(b.get("paraBorder") or "")
        pbcol = html.escape(str(b.get("paraBorderColor") or "#94A3B8"))
        if pbdr == "box":
            parts.append(f"border:1px solid {pbcol};padding:6px 10px;border-radius:3px")
        elif pbdr == "bottom":
            parts.append(f"border-bottom:1.5px solid {pbcol};padding-bottom:4px")
        elif pbdr == "left":
            parts.append(f"border-left:3px solid {pbcol};padding-left:10px")
        elif pbdr == "top_bottom":
            parts.append(f"border-top:1px solid {pbcol};border-bottom:1px solid {pbcol};padding:5px 0")
        if b.get("indent"):
            parts.append(f"padding-left:{int(b['indent']) * 24}px")
        if b.get("indentRight"):
            parts.append(f"padding-right:{round(float(b['indentRight']) * 14)}px")
        if b.get("hangingIndent"):
            pad_b = int(b.get("indent") or 0) * 24 + int(round(float(b["hangingIndent"]) * 14))
            parts.append(f"padding-left:{pad_b}px")
            parts.append(f"text-indent:-{float(b['hangingIndent'])}em")
        elif b.get("firstLineIndent"):
            parts.append(f"text-indent:{float(b['firstLineIndent'])}em")
        if b.get("letterSpacing"):
            parts.append(f"letter-spacing:{float(b['letterSpacing'])}px")
        if b.get("spaceBefore") not in (None, ""):
            parts.append(f"margin-top:{float(b['spaceBefore'])}px")
        if b.get("spaceAfter") not in (None, ""):
            parts.append(f"margin-bottom:{float(b['spaceAfter'])}px")
        if b.get("pageBreakBefore"):
            parts.append("page-break-before:always")
        return ";".join(parts)

    def _render_shape_svg(b: dict[str, Any]) -> str:
        """渲染全部 8 大类 151 种标准矢量形状 SVG（与前端画布 1:1 对齐）。"""
        return render_shape_svg_py(b)

    html_ol_counter = 0
    html_ml_counters = [0, 0, 0]
    html_fig_counter = 0
    html_tbl_counter = 0
    for blk in rendered.get("blocks") or []:
        bt = blk.get("type", "paragraph")
        if bt == "paragraph" and blk.get("listType") == "ol":
            if blk.get("olReset"):
                html_ol_counter = 0
            html_ol_counter += 1
        elif not (bt == "chart" and blk.get("chartType") == "image"):
            html_ol_counter = 0
        html_ml_pfx = ""
        if bt == "paragraph" and blk.get("listType") == "ml":
            li = max(0, min(2, int(blk.get("indent") or 0)))
            html_ml_counters[li] += 1
            for k in range(li + 1, 3):
                html_ml_counters[k] = 0
            html_ml_pfx = ".".join(str(max(1, n)) for n in html_ml_counters[: li + 1]) + ". "
        elif bt == "heading":
            html_ml_counters = [0, 0, 0]
        if bt == "cover_banner":
            blocks_html.append(
                f'<div style="border:2px solid #1D4ED8;border-radius:8px;padding:36px 24px;text-align:center;margin-bottom:24px;background:#F8FAFC">'
                f'<div style="font-size:12px;color:#1D4ED8;letter-spacing:2px;font-weight:700">STANDARD TEMPLATE COVER</div>'
                f'<h1 style="margin:14px 0 8px;font-size:26px;color:#0F2942">{html.escape(blk.get("title", ""))}</h1>'
                f'<div style="font-size:13px;color:#64748B">{html.escape(blk.get("subtitle", ""))} · {html.escape(blk.get("date", ""))}</div>'
                f'</div>'
            )
        elif bt == "toc_preview":
            def _toc_item_str(x: Any) -> str:
                if isinstance(x, dict):
                    txt = str(x.get("text") or "")
                    pg = x.get("page")
                    return f"{txt}  (p.{pg})" if pg else txt
                return str(x)
            lis = "".join(f'<li style="margin:4px 0">{html.escape(_toc_item_str(x))}</li>' for x in (blk.get("items") or []))
            toc_hdr = html.escape(str(blk.get("title") or "自动目录（Word/WPS 打开可自动更新页码）"))
            blocks_html.append(
                f'<div style="border:1px dashed #94A3B8;padding:12px 18px;border-radius:6px;margin-bottom:18px;background:#FFFFFF">'
                f'<div style="font-weight:700;color:#0F2942;margin-bottom:6px">{toc_hdr}</div>'
                f'<ul style="margin:0;padding-left:20px;color:#334155;font-size:13px">{lis}</ul></div>'
            )
        elif bt == "heading":
            lvl = max(1, min(4, int(blk.get("level", 2) or 2)))
            def_sz = {1: 22, 2: 17, 3: 14, 4: 13}[lvl]
            bdr = "border-bottom:2px solid #1D4ED8;padding-bottom:6px;" if lvl == 2 else ""
            inner_h = blk.get("html") or html.escape(blk.get("text", ""))
            bm_id = f' id="bm-{html.escape(str(blk["bookmark"]))}"' if blk.get("bookmark") else ""
            blocks_html.append(
                f'<h{lvl}{bm_id} style="color:#0F2942;margin:18px 0 10px;{_rich_text_css(blk, def_sz)};{bdr}">{inner_h}</h{lvl}>'
            )
        elif bt == "paragraph":
            inner_p = blk.get("html") or html.escape(blk.get("text", ""))
            list_pfx = "• " if blk.get("listType") == "ul" else (f"{html_ol_counter}. " if blk.get("listType") == "ol" else (html_ml_pfx if blk.get("listType") == "ml" else ""))
            dc_cls = ' class="drop-cap"' if blk.get("dropCap") else ""
            bm_id = f' id="bm-{html.escape(str(blk["bookmark"]))}"' if blk.get("bookmark") else ""
            blocks_html.append(f'<p{bm_id}{dc_cls} style="color:#1E293B;margin:8px 0;position:relative;z-index:2;{_rich_text_css(blk, 13.5)}">{list_pfx}{inner_p}</p>')
        elif bt == "callout":
            inner_c = blk.get("html") or html.escape(blk.get("text", ""))
            blocks_html.append(
                f'<div style="background:#EFF6FF;border-left:4px solid #1D4ED8;padding:12px 14px;border-radius:4px;margin:12px 0;color:#1E3A8A;{_rich_text_css(blk, 13.5)}">{inner_c}</div>'
            )
        elif bt == "ai_analysis":
            ai_ttl = html.escape(str(blk.get("title") or "AI 智能分析结论"))
            ai_body = "<br/>".join(html.escape(ln) for ln in str(blk.get("text") or "").splitlines() if ln.strip())
            blocks_html.append(
                f'<div style="background:linear-gradient(135deg,#EEF2FF,#F5F3FF);border:1px solid #C7D2FE;border-left:4px solid #4F46E5;padding:12px 15px;border-radius:6px;margin:12px 0;color:#1E1B4B;">'
                f'<div style="font-weight:700;font-size:13.5px;color:#4338CA;margin-bottom:6px;">✦ {ai_ttl}</div>'
                f'<div style="font-size:13px;line-height:1.7;">{ai_body}</div></div>'
            )
        elif bt == "kpi":
            tds = "".join(
                f'<td style="border:1px solid #CBD5E1;padding:10px;text-align:center;background:#F8FAFC">'
                f'<div style="font-size:11px;color:#64748B">{html.escape(it.get("label", ""))}</div>'
                f'<div style="font-size:18px;font-weight:700;color:#1D4ED8;margin-top:4px">{html.escape(it.get("value", ""))}</div></td>'
                for it in (blk.get("items") or [])
            )
            blocks_html.append(f'<table style="width:100%;border-collapse:collapse;margin:12px 0"><tr>{tds}</tr></table>')
        elif bt == "table":
            html_tbl_counter += 1
            raw_ht = str(blk.get("title") or "").strip()
            if blk.get("autoCaption"):
                eff_ht = raw_ht if (raw_ht and re.match(r"^\s*表\s*\d+", raw_ht)) else (f"表 {html_tbl_counter} · {raw_ht}" if raw_ht else f"表 {html_tbl_counter}")
            else:
                eff_ht = raw_ht
            t_title = f'<div style="font-weight:600;margin:8px 0 6px;color:#0F172A">{html.escape(eff_ht)}</div>' if eff_ht else ""
            if blk.get("reportGrid") and blk["reportGrid"].get("cells"):
                g = blk["reportGrid"]
                g_rows, g_cols = int(g.get("rows") or 0), int(g.get("cols") or 0)
                g_cells = g.get("cells") or {}
                skip_s: set[tuple[int, int]] = set()
                sp_m: dict[tuple[int, int], tuple[int, int]] = {}
                for m in (g.get("merges") or []):
                    r1, c1, r2, c2 = int(m["r1"]), int(m["c1"]), int(m["r2"]), int(m["c2"])
                    sp_m[(r1, c1)] = (r2 - r1 + 1, c2 - c1 + 1)
                    for rr in range(r1, r2 + 1):
                        for cc in range(c1, c2 + 1):
                            if (rr, cc) != (r1, c1):
                                skip_s.add((rr, cc))
                tbl_st_name = str(g.get("tblStyle") or "grid")
                tbl_st_key = str(g.get("tblStyleKey") or tbl_st_name)
                s_opts_h = g.get("styleOpts") if isinstance(g.get("styleOpts"), dict) else {}
                raw_rh_h = g.get("rowHeights") if isinstance(g.get("rowHeights"), dict) else {}
                raw_cw_h = g.get("colWidths")
                if isinstance(raw_cw_h, dict) and raw_cw_h:
                    tot_cw_h = sum(max(24.0, float(raw_cw_h.get(str(ci)) or 90)) for ci in range(g_cols)) or 1.0
                    cg_html = "<colgroup>" + "".join(f'<col style="width:{(max(24.0, float(raw_cw_h.get(str(ci)) or 90)) / tot_cw_h) * 100:.2f}%">' for ci in range(g_cols)) + "</colgroup>"
                elif isinstance(raw_cw_h, list) and raw_cw_h:
                    cg_html = "<colgroup>" + "".join(
                        f'<col style="width:{float(raw_cw_h[ci]):.1f}%">' if ci < len(raw_cw_h) and raw_cw_h[ci] else "<col>"
                        for ci in range(g_cols)
                    ) + "</colgroup>"
                else:
                    cg_html = ""
                trs_g = []
                for rr in range(g_rows):
                    tds_g = []
                    for cc in range(g_cols):
                        if (rr, cc) in skip_s:
                            continue
                        cell = g_cells.get(f"{rr},{cc}") or {}
                        st = cell.get("style") or {}
                        sp_attr = ""
                        if (rr, cc) in sp_m:
                            rs, cs = sp_m[(rr, cc)]
                            sp_attr = (f' rowspan="{rs}"' if rs > 1 else "") + (f' colspan="{cs}"' if cs > 1 else "")
                        if tbl_st_name == "three_line":
                            bdr_s = "border:none;"
                            if rr == 0:
                                bdr_s += "border-top:2px solid #0F172A;border-bottom:1px solid #0F172A;font-weight:700;"
                            if rr == g_rows - 1:
                                bdr_s += "border-bottom:2px solid #0F172A;"
                        elif tbl_st_name == "borderless":
                            bdr_s = "border:none;"
                        else:
                            b_col_h = html.escape(str(st.get("borderColor") or ("#047857" if tbl_st_key == "green_grid" else ("#475569" if tbl_st_key == "header_accent" else "#334155"))))
                            bw_h = html.escape(str(st.get("borderWidth") or "1px"))
                            bdr_s = f"border:1px solid {b_col_h};"
                            for s_k, s_css in (("borderTop", "top"), ("borderBottom", "bottom"), ("borderLeft", "left"), ("borderRight", "right")):
                                sv = st.get(s_k)
                                if sv == "none":
                                    bdr_s += f"border-{s_css}:none;"
                                elif sv == "dashed":
                                    bdr_s += f"border-{s_css}:{bw_h} dashed {b_col_h};"
                                elif sv == "double":
                                    bdr_s += f"border-{s_css}:3px double {b_col_h};"
                                elif sv == "thick":
                                    bdr_s += f"border-{s_css}:2px solid {b_col_h};"
                                elif sv == "thin":
                                    bdr_s += f"border-{s_css}:{bw_h} solid {b_col_h};"
                        safe_al = str(st.get("align", "left")).strip().lower()
                        if safe_al not in ("left", "center", "right", "justify"):
                            safe_al = "left"
                        safe_val = str(st.get("valign", "middle")).strip().lower()
                        if safe_val not in ("top", "middle", "bottom"):
                            safe_val = "middle"
                        c_css = f"{bdr_s}padding:5px 7px;font-size:12px;text-align:{safe_al};vertical-align:{safe_val};"
                        if st.get("writingMode") and st.get("writingMode") != "horizontal-tb":
                            c_css += f"writing-mode:{html.escape(str(st['writingMode']))};"
                        bg_eff = str(st.get("bg") or "")
                        fg_eff = str(st.get("color") or "")
                        bold_eff = bool(st.get("bold"))
                        if not bg_eff:
                            if s_opts_h.get("headerRow") and rr == 0:
                                bold_eff = True
                                if tbl_st_key == "zebra":
                                    bg_eff, fg_eff = "#1E3A8A", fg_eff or "#FFFFFF"
                                elif tbl_st_key == "header_accent":
                                    bg_eff, fg_eff = "#334155", fg_eff or "#FFFFFF"
                                elif tbl_st_key == "green_grid":
                                    bg_eff, fg_eff = "#059669", fg_eff or "#FFFFFF"
                                else:
                                    bg_eff = "#EEF2FF"
                            elif s_opts_h.get("totalRow") and rr == g_rows - 1:
                                bold_eff = True
                                bg_eff = "#F1F5F9"
                                c_css += "border-top:2px double #334155;"
                            elif s_opts_h.get("bandedRows") and rr % 2 == 1:
                                bg_eff = "#ECFDF5" if tbl_st_key == "green_grid" else "#F8FAFC"
                            elif s_opts_h.get("bandedCols") and cc % 2 == 1:
                                bg_eff = "#F8FAFC"
                            if (s_opts_h.get("firstCol") and cc == 0) or (s_opts_h.get("lastCol") and cc == g_cols - 1):
                                bold_eff = True
                                bg_eff = bg_eff or "#F8FAFC"
                        if bg_eff:
                            c_css += f"background:{html.escape(bg_eff)};"
                        if fg_eff:
                            c_css += f"color:{html.escape(fg_eff)};"
                        if bold_eff:
                            c_css += "font-weight:700;"
                        diag_h = cell.get("diagonal") if isinstance(cell.get("diagonal"), dict) else None
                        if diag_h and diag_h.get("mode") in ("two", "three"):
                            tr_t = html.escape(str(diag_h.get("topRight") or ""))
                            bl_t = html.escape(str(diag_h.get("bottomLeft") or ""))
                            mid_t = html.escape(str(diag_h.get("mid") or ""))
                            lines_svg = '<line x1="0" y1="0" x2="100" y2="100" stroke="#334155" stroke-width="1"/>' if diag_h.get("mode") == "two" else '<line x1="0" y1="0" x2="100" y2="55" stroke="#334155" stroke-width="1"/><line x1="0" y1="0" x2="55" y2="100" stroke="#334155" stroke-width="1"/>'
                            inner_h = f'<div style="position:relative;min-height:36px;"><svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;">{lines_svg}</svg><span style="position:absolute;top:1px;right:3px;font-size:10.5px;">{tr_t}</span>{f"<span style=position:absolute;top:40%;left:36%;font-size:10px;>{mid_t}</span>" if diag_h.get("mode") == "three" else ""}<span style="position:absolute;bottom:1px;left:3px;font-size:10.5px;">{bl_t}</span></div>'
                            c_css += "padding:0;position:relative;"
                        else:
                            inner_h = cell.get("svg") or cell.get("html") or html.escape(str(cell.get("display", "")))
                        tds_g.append(f'<td{sp_attr} style="{c_css}">{inner_h}</td>')
                    rh_h = raw_rh_h.get(str(rr))
                    tr_st = f' style="height:{int(float(rh_h))}px;"' if rh_h else ""
                    trs_g.append(f"<tr{tr_st}>{''.join(tds_g)}</tr>")
                tw_px = int(g.get("tableWidthPx") or blk.get("w") or 0)
                tal_h = str(g.get("tableAlign") or blk.get("align") or "left").lower()
                margin_css = "margin:0 auto;" if tal_h == "center" else ("margin-left:auto;" if tal_h == "right" else "")
                tw_css = f"width:{tw_px}px;max-width:100%;" if tw_px > 0 else "width:100%;"
                tbl_block = f'{t_title}<table style="{tw_css}border-collapse:collapse;{margin_css}">{cg_html}<tbody>{"".join(trs_g)}</tbody></table>'
            else:
                ths = "".join(f'<th style="border:1px solid #CBD5E1;background:#EFF6FF;color:#1E3A8A;padding:7px 8px;text-align:left;font-size:12.5px">{html.escape(str(c))}</th>' for c in (blk.get("columns") or []))
                trs = []
                for ri, row in enumerate(blk.get("rows") or []):
                    bg = "#F8FAFC" if ri % 2 else "#FFFFFF"
                    tds = "".join(f'<td style="border:1px solid #CBD5E1;padding:6px 8px;background:{bg};font-size:12.5px">{html.escape(str(v))}</td>' for v in row)
                    trs.append(f"<tr>{tds}</tr>")
                tbl_block = f'{t_title}<table style="width:100%;border-collapse:collapse;margin-bottom:14px"><thead><tr>{ths}</tr></thead><tbody>{"".join(trs)}</tbody></table>'
            if blk.get("isReport") and (blk.get("layoutMode") not in (None, "", "inline") or int(blk.get("w") or 0) > 0):
                blocks_html.append(f'<div style="{_word_box_style(blk, 460)}">{tbl_block}</div>')
            else:
                blocks_html.append(tbl_block)
        elif bt == "chart":
            cw = int(blk.get("w") or 0)
            ch = int(blk.get("height") or 220)
            rot_deg = int(blk.get("rotate") or 0)
            rot_css = f"transform:rotate({rot_deg}deg);" if rot_deg else ""
            html_fig_counter += 1
            cap_h = f'<div style="text-align:center;font-size:11.5px;color:#64748B;margin-top:4px;">图 {html_fig_counter} · {html.escape(blk.get("title", ""))}</div>' if blk.get("autoCaption") else ""
            img_url = resolve_upload_img_to_data_url(str((blk.get("style") or {}).get("url") or ""))
            if (blk.get("chartType") or "").lower() == "image" and (img_url.startswith("data:image/") or img_url.startswith("http://") or img_url.startswith("https://")):
                blocks_html.append(f'<div style="{_word_box_style(blk, 420)}"><img src="{html.escape(img_url)}" style="max-width:100%;max-height:{ch}px;display:block;margin:0 auto;object-fit:contain;{rot_css}" />{cap_h}</div>')
            else:
                svg = render_chart_svg(blk, width=max(260, min(620, cw or 620)), height=max(120, min(420, ch)))
                blocks_html.append(f'<div style="{_word_box_style(blk, 420)}"><div style="{rot_css}">{svg}</div>{cap_h}</div>')
        elif bt == "textbox":
            tw = int(blk.get("w") or 320)
            th = int(blk.get("height") or 84)
            tbg = html.escape(str(blk.get("bg") or "#F8FAFC"))
            tbc = html.escape(str(blk.get("borderColor") or "#2563EB"))
            tbw = float(blk.get("borderWidth") if blk.get("borderWidth") is not None else 1.5)
            tbs = html.escape(str(blk.get("borderStyle") or "solid"))
            tcol = html.escape(str(blk.get("color") or "#0F172A"))
            tal = html.escape(str(blk.get("align") or "left"))
            tm = "8px auto" if tal == "center" else ("8px 0 8px auto" if tal == "right" else "8px 0")
            blocks_html.append(
                f'<div style="width:{tw}px;max-width:100%;min-height:{th}px;background:{tbg};border:{tbw}px {tbs} {tbc};border-radius:4px;padding:8px 12px;color:{tcol};text-align:{tal};margin:{tm};box-sizing:border-box;">'
                f'{html.escape(str(blk.get("text") or "")).replace(chr(10), "<br/>")}</div>'
            )
        elif bt == "shape":
            sw_px = int(blk.get("w") or 220)
            sal = str(blk.get("align") or "center")
            sm = "8px auto" if sal == "center" else ("8px 0 8px auto" if sal == "right" else "8px 0")
            box_st = _word_box_style(blk, sw_px) if blk.get("layoutMode") not in (None, "", "inline") else f"width:{sw_px}px;max-width:100%;margin:{sm};"
            blocks_html.append(f'<div style="{box_st}">{_render_shape_svg(blk)}</div>')
        elif bt == "wordart":
            wa_sz = float(blk.get("fontSize") or 30)
            wa_al = html.escape(str(blk.get("align") or "center"))
            wa_preset = str(blk.get("preset") or "gradient_blue")
            wa_styles = {
                "gradient_blue": "background:linear-gradient(135deg,#1D4ED8,#0EA5E9);-webkit-background-clip:text;color:transparent;text-shadow:0 3px 10px rgba(29,78,216,0.2);",
                "gradient_gold": "background:linear-gradient(135deg,#B45309,#F59E0B);-webkit-background-clip:text;color:transparent;text-shadow:0 3px 8px rgba(180,83,9,0.2);",
                "outline_dark": "color:#FFFFFF;-webkit-text-stroke:1.5px #0F172A;text-shadow:2px 2px 0 #CBD5E1;",
                "shadow_red": "color:#DC2626;text-shadow:2px 3px 0 rgba(220,38,38,0.25);",
            }
            blocks_html.append(
                f'<div style="text-align:{wa_al};font-size:{wa_sz}px;font-weight:800;letter-spacing:2px;margin:14px 0;{wa_styles.get(wa_preset, wa_styles["gradient_blue"])}">'
                f'{html.escape(str(blk.get("text") or "艺术字标题"))}</div>'
            )
        elif bt in ("footnote", "endnote"):
            n_tag = "尾注" if bt == "endnote" else "脚注"
            n_m = html.escape(str(blk.get("marker") or "•"))
            blocks_html.append(
                f'<div style="font-size:11.5px;color:#64748B;border-top:1px solid #E2E8F0;padding-top:4px;margin:8px 0;">'
                f'<sup>{n_m}</sup> [{n_tag}] {html.escape(str(blk.get("text") or ""))}</div>'
            )
        elif bt == "attachment":
            fn = html.escape(str(blk.get("filename") or "附件"))
            kb = round(int(blk.get("sizeBytes") or 0) / 1024, 1)
            du = html.escape(str(blk.get("dataUrl") or ""))
            dl_a = f'<a href="{du}" download="{fn}" style="color:#1D4ED8;font-weight:600;text-decoration:none;">下载附件</a>' if du else ""
            blocks_html.append(
                f'<div style="display:flex;align-items:center;justify-content:space-between;border:1px solid #CBD5E1;background:#F8FAFC;border-radius:6px;padding:8px 12px;margin:10px 0;font-size:12.5px;">'
                f'<span>📎 <b>{fn}</b> <span style="color:#64748B;">({kb} KB)</span></span>{dl_a}</div>'
            )
        elif bt == "math":
            expr_h = html.escape(str(blk.get("expr") or ""))
            lbl_h = html.escape(str(blk.get("label") or ""))
            blocks_html.append(
                f'<div style="display:flex;align-items:center;justify-content:space-between;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;padding:10px 14px;margin:10px 0;">'
                f'<span style="flex:1;text-align:center;font-family:\'Cambria Math\',\'Times New Roman\',serif;font-size:16px;font-style:italic;color:#0F172A;">{expr_h}</span>'
                f'<span style="font-size:12px;color:#64748B;">{lbl_h}</span></div>'
            )
        elif bt == "code":
            lang_h = html.escape(str(blk.get("lang") or "python").upper())
            code_h = html.escape(str(blk.get("code") or ""))
            blocks_html.append(
                f'<div style="border:1px solid #334155;background:#0F172A;color:#E2E8F0;border-radius:6px;margin:10px 0;overflow:hidden;">'
                f'<div style="background:#1E293B;padding:4px 10px;font-size:11px;font-weight:700;color:#93C5FD;">{lang_h}</div>'
                f'<pre style="margin:0;padding:10px 12px;font-family:Consolas,monospace;font-size:12px;line-height:1.5;white-space:pre-wrap;">{code_h}</pre></div>'
            )
        elif bt == "section_break":
            blocks_html.append('<div style="page-break-before:always;border-top:1px dashed #2563EB;margin:18px 0"></div>')
        elif bt == "barcode":
            blocks_html.append(f'<div style="text-align:center;margin:12px 0">{blk.get("svg", "")}<div style="font-size:11px;color:#64748B">{html.escape(blk.get("text", ""))}</div></div>')
        elif bt == "image":
            img_u = resolve_upload_img_to_data_url(str(blk.get("imageDataUrl") or blk.get("url") or blk.get("src") or "").strip())
            if img_u and re.match(r"^(https?://|data:image/(?:png|jpe?g|gif|webp);base64,|/(?!/))", img_u, re.IGNORECASE):
                iw = max(60, min(900, int(blk.get("width") or 480)))
                ialign = str(blk.get("align") or "center").lower()
                if ialign not in ("left", "center", "right"):
                    ialign = "center"
                cap = html.escape(str(blk.get("caption") or ""))
                blocks_html.append(
                    f'<figure style="margin:12px 0;text-align:{ialign};"><img src="{html.escape(img_u, quote=True)}" alt="{cap}" style="max-width:100%;width:{iw}px;height:auto;border-radius:4px;"/>'
                    + (f'<figcaption style="font-size:11px;color:#64748B;margin-top:4px;">{cap}</figcaption>' if cap else "")
                    + "</figure>"
                )
        elif bt == "divider":
            d_col = str(blk.get("color") or "#CBD5E1").strip()
            if not re.fullmatch(r"#[0-9A-Fa-f]{3,8}", d_col):
                d_col = "#CBD5E1"
            d_h = max(1, min(12, int(round(float(blk.get("height") or 1)))))
            blocks_html.append(f'<hr style="border:none;border-top:{d_h}px solid {d_col};margin:14px 0"/>')
        elif bt == "pagebreak":
            blocks_html.append('<div style="page-break-before:always;border-top:1px dashed #CBD5E1;margin:18px 0"></div>')
        elif bt == "signature":
            blocks_html.append(
                f'<table style="width:100%;border-collapse:collapse;margin-top:26px;font-size:13px;color:#334155"><tr>'
                f'<td style="width:33%">{html.escape(blk.get("left", ""))}</td>'
                f'<td style="width:33%;text-align:center">{html.escape(blk.get("center", ""))}</td>'
                f'<td style="width:34%;text-align:right">{html.escape(blk.get("right", ""))}</td>'
                f'</tr></table>'
            )

    wm_html = (
        f'<div style="position:fixed;top:42%;left:18%;transform:rotate(-28deg);font-size:48px;color:rgba(148,163,184,0.14);pointer-events:none;z-index:0">{html.escape(wm)}</div>'
        if wm and not for_word_doc else ""
    )
    ns_attr = ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"' if for_word_doc else ""
    page_size_css = f"{w_mm}mm {h_mm}mm" if page.get("paper") == "Custom" else f"{page.get('paper', 'A4')} {page.get('orientation', 'portrait')}"
    sheet_w_px = int(round(w_mm * 3.7795))
    pad_css = f"{int(round(m_top * 3.7795))}px {int(round(m_right * 3.7795))}px {int(round(m_bottom * 3.7795))}px {int(round(m_left * 3.7795))}px"
    bdr_css = "border:1.5px solid #94A3B8;" if show_pg_bdr else ""
    cols_css = f"column-count:{cols_num};column-gap:24px;" if cols_num in (2, 3) else ""
    vdir_css = "writing-mode:vertical-rl;text-orientation:mixed;" if text_dir == "vertical" else ""
    from backend.services.export_service import build_custom_fonts_css
    custom_font_css, custom_families = build_custom_fonts_css()
    fam_prefix = "".join(f'"{f}", ' for f in custom_families)
    return f"""<!DOCTYPE html>
<html lang="zh-CN"{ns_attr}>
<head>
<meta charset="UTF-8"/>
<title>{html.escape(title)}</title>
<style>
{custom_font_css}
@page {{ size: {page_size_css}; margin: {m_top}mm {m_right}mm {m_bottom}mm {m_left}mm; }}
body {{ font-family: {fam_prefix}"Microsoft YaHei", "Segoe UI", sans-serif; color: #1E293B; background: #F1F5F9; margin: 0; padding: 20px; }}
.sheet {{ max-width: {sheet_w_px}px; margin: 0 auto; background: {page_bg}; padding: {pad_css}; box-shadow: 0 2px 12px rgba(15,23,42,0.08); position: relative; box-sizing: border-box; {bdr_css} }}
.hdr {{ display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, var(--hf-center, 34%)) minmax(0, 1fr); gap: 8px; padding-bottom: 6px; margin-bottom: 18px; }}
.ftr {{ display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, var(--hf-center, 34%)) minmax(0, 1fr); gap: 8px; padding-top: 6px; margin-top: 24px; }}
.doc-cols {{ {cols_css}{vdir_css} }}
p.drop-cap::first-letter {{ float: left; font-size: 2.8em; line-height: 0.9; padding-right: 6px; font-weight: 700; color: #1D4ED8; }}
@media print {{ body {{ background: #FFF; padding: 0; }} .sheet {{ box-shadow: none; padding: 0; max-width: none; }} }}
  ins.doc-rev-ins {{ color: #DC2626; background: #FEF2F2; text-decoration: underline; }}
  del.doc-rev-del {{ color: #DC2626; text-decoration: line-through; opacity: 0.85; }}
</style>
</head>
<body>
{wm_html}
<div class="sheet">
  {header_html}
  <div class="doc-cols">{"".join(blocks_html)}</div>
  {footer_html}
</div>
</body>
</html>"""


def export_document_to_html(
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
) -> bytes:
    return _render_html_body(_apply_chart_images_override(rendered, chart_images), title=title, for_word_doc=False).encode("utf-8")


def export_document_to_doc(rendered: dict[str, Any], title: str = "Report") -> bytes:
    """导出 MS Word / WPS 兼容 .doc 单文件文档。"""
    return _render_html_body(rendered, title=title, for_word_doc=True).encode("utf-8")


# ======================== 4. 纯 Python 零依赖原生矢量 PDF 1.4 生成器 ========================

# 标准 PDF Type1 Helvetica (WinAnsiEncoding) 精确 AFM 字符宽度表（单位：1/1000 em）
_HELVETICA_WIDTHS: dict[int, float] = {
    32: 0.278, 33: 0.278, 34: 0.355, 35: 0.556, 36: 0.556, 37: 0.889, 38: 0.667, 39: 0.191,
    40: 0.333, 41: 0.333, 42: 0.389, 43: 0.584, 44: 0.278, 45: 0.333, 46: 0.278, 47: 0.278,
    48: 0.556, 49: 0.556, 50: 0.556, 51: 0.556, 52: 0.556, 53: 0.556, 54: 0.556, 55: 0.556,
    56: 0.556, 57: 0.556, 58: 0.278, 59: 0.278, 60: 0.584, 61: 0.584, 62: 0.584, 63: 0.556,
    64: 1.015, 65: 0.667, 66: 0.667, 67: 0.722, 68: 0.722, 69: 0.667, 70: 0.611, 71: 0.778,
    72: 0.722, 73: 0.278, 74: 0.500, 75: 0.667, 76: 0.556, 77: 0.833, 78: 0.722, 79: 0.778,
    80: 0.667, 81: 0.778, 82: 0.722, 83: 0.667, 84: 0.611, 85: 0.722, 86: 0.667, 87: 0.944,
    88: 0.667, 89: 0.667, 90: 0.611, 91: 0.278, 92: 0.278, 93: 0.278, 94: 0.469, 95: 0.556,
    96: 0.333, 97: 0.556, 98: 0.556, 99: 0.500, 100: 0.556, 101: 0.556, 102: 0.278, 103: 0.556,
    104: 0.556, 105: 0.222, 106: 0.222, 107: 0.500, 108: 0.222, 109: 0.833, 110: 0.556, 111: 0.556,
    112: 0.556, 113: 0.556, 114: 0.333, 115: 0.500, 116: 0.278, 117: 0.556, 118: 0.500, 119: 0.722,
    120: 0.500, 121: 0.500, 122: 0.500, 123: 0.334, 124: 0.260, 125: 0.334, 126: 0.584,
}

# WinAnsi 常用符号映射（Unicode -> (单字节码, 近似宽度)）
_WINANSI_EXTRA: dict[str, tuple[int, float]] = {
    "·": (0xB7, 0.278),
    "•": (0x95, 0.350),
    "—": (0x97, 1.000),
    "–": (0x96, 0.556),
    "×": (0xD7, 0.584),
    "°": (0xB0, 0.400),
}

# UniGB-UCS2-H 容易缺字变空白的特殊符号规范化映射
_PDF_CHAR_NORMALIZE: dict[str, str] = {
    "→": " -> ",
    "←": " <- ",
    "↔": " <-> ",
    "↗": "",
    "✕": "x",
    "✓": "[OK]",
    "▲": "+",
    "▼": "-",
    "★": "*",
    "☆": "*",
    "✎": "[填报]",
    "⊞": "[分组]",
    "≡": "[列表]",
    "①": "[单值]",
    "¥": "RMB ",
    "\u00a0": " ",
}


def _normalize_pdf_text(text: str) -> str:
    """规范化 PDF 文本，规避 CJK CIDFont 缺字导致的空白洞。"""
    if not text:
        return ""
    out: list[str] = []
    for ch in str(text):
        rep = _PDF_CHAR_NORMALIZE.get(ch)
        if rep is not None:
            out.append(rep)
        elif ord(ch) < 32 and ch not in ("\n", "\r", "\t"):
            continue
        elif ch == "\t":
            out.append("  ")
        else:
            out.append(ch)
    return "".join(out)


def _pdf_hex_utf16be(text: str) -> str:
    """编码为 PDF Type0 CIDFont (UniGB-UCS2-H) 标准 UTF-16BE Hex 字符串。"""
    return "<" + text.encode("utf-16-be", errors="replace").hex().upper() + ">"


def _pdf_winansi_literal(seg: str) -> str:
    """将 ASCII 与 WinAnsi 符号编码为 PDF Literal String（纯 ASCII 安全字节）。"""
    out: list[str] = ["("]
    for ch in seg:
        if ch in _WINANSI_EXTRA:
            code = _WINANSI_EXTRA[ch][0]
            out.append(f"\\{code:03o}")
        else:
            oc = ord(ch)
            if ch in ("\\", "(", ")"):
                out.append("\\" + ch)
            elif 32 <= oc <= 126:
                out.append(ch)
            else:
                out.append(" ")
    out.append(")")
    return "".join(out)


def _is_winansi_char(ch: str) -> bool:
    oc = ord(ch)
    return (32 <= oc <= 126) or (ch in _WINANSI_EXTRA)


def _char_visual_width(ch: str, mono: bool = False, bold: bool = False) -> float:
    """返回单个字符在 PDF 渲染时的真实视觉宽度系数（相对 font_size）。"""
    oc = ord(ch)
    if 32 <= oc <= 126:
        if mono:
            return 0.60
        w = _HELVETICA_WIDTHS.get(oc, 0.556)
        return w * 1.06 if bold else w
    if ch in _WINANSI_EXTRA:
        return 0.60 if mono else _WINANSI_EXTRA[ch][1]
    return 1.08 if bold else 1.05


def _text_visual_width(text: str, size: float, mono: bool = False, bold: bool = False) -> float:
    """精确测量规范化后文本在 PDF 中的渲染宽度（pt）。"""
    norm = _normalize_pdf_text(text)
    return sum(_char_visual_width(c, mono=mono, bold=bold) for c in norm) * size


def _pdf_mixed_text_ops(text: str, size: float, bold: bool = False, mono: bool = False) -> str:
    """将中英混排文本拆分为 WinAnsi(/F2|/F3|/F4) 与 CJK(/F1) 连续片段，无缝切换字体绘制。"""
    norm = _normalize_pdf_text(text)
    if not norm:
        return ""
    latin_font = "/F4" if mono else ("/F3" if bold else "/F2")
    ops: list[str] = []
    cur_buf: list[str] = []
    cur_latin: bool | None = None

    def _flush() -> None:
        if not cur_buf:
            return
        seg = "".join(cur_buf)
        if cur_latin:
            ops.append(f"{latin_font} {size:.1f} Tf {_pdf_winansi_literal(seg)} Tj")
        else:
            ops.append(f"/F1 {size:.1f} Tf {_pdf_hex_utf16be(seg)} Tj")
        cur_buf.clear()

    for ch in norm:
        is_lat = _is_winansi_char(ch)
        if cur_latin is not None and is_lat != cur_latin:
            _flush()
        cur_latin = is_lat
        cur_buf.append(ch)
    _flush()
    return " ".join(ops)


def _wrap_text(text: str, max_units: float, mono: bool = False, bold: bool = False) -> list[str]:
    """按精确双字体字符宽度自动折行（预留 4% 安全余量，防右侧截断与越界）。"""
    safe_units = max(2.0, float(max_units) * 0.96)
    lines: list[str] = []
    norm_all = _normalize_pdf_text(text or "")
    for para in norm_all.splitlines() or [""]:
        cur: list[str] = []
        w = 0.0
        for ch in para:
            cw = _char_visual_width(ch, mono=mono, bold=bold)
            if cur and w + cw > safe_units:
                lines.append("".join(cur))
                cur = [ch]
                w = cw
            else:
                cur.append(ch)
                w += cw
        lines.append("".join(cur))
    return lines


def _decode_png_to_rgb_flate(png_bytes: bytes) -> tuple[int, int, bytes] | None:
    """零依赖纯 Python 解析 8-bit RGB/RGBA PNG，去滤波并在白底合成 RGB 后返回 FlateDecode 字节流。"""
    import struct as _st

    if len(png_bytes) < 33 or png_bytes[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos = 8
    w = h = bit_depth = color_type = 0
    idat_parts: list[bytes] = []
    while pos + 8 <= len(png_bytes):
        clen, ctype = _st.unpack(">I4s", png_bytes[pos : pos + 8])
        pos += 8
        cdata = png_bytes[pos : pos + clen]
        pos += clen + 4
        if ctype == b"IHDR" and len(cdata) >= 13:
            w, h, bit_depth, color_type = _st.unpack(">IIBB", cdata[:10])
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break
    if w <= 0 or h <= 0 or bit_depth != 8 or color_type not in (2, 6):
        return None
    bpp = 3 if color_type == 2 else 4
    stride = w * bpp
    raw = zlib.decompress(b"".join(idat_parts))
    if len(raw) < h * (stride + 1):
        return None
    rgb_out = bytearray(w * h * 3)
    prev = bytearray(stride)
    idx = 0
    out_pos = 0
    for _ in range(h):
        ftype = raw[idx]
        idx += 1
        cur = bytearray(raw[idx : idx + stride])
        idx += stride
        if ftype == 1:
            for i in range(bpp, stride):
                cur[i] = (cur[i] + cur[i - bpp]) & 0xFF
        elif ftype == 2:
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 0xFF
        elif ftype == 3:
            for i in range(stride):
                left = cur[i - bpp] if i >= bpp else 0
                cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif ftype == 4:
            for i in range(stride):
                a = cur[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                cur[i] = (cur[i] + pr) & 0xFF
        prev = cur
        if bpp == 3:
            rgb_out[out_pos : out_pos + stride] = cur
            out_pos += stride
        else:
            for px in range(0, stride, 4):
                r_v, g_v, b_v, a_v = cur[px], cur[px + 1], cur[px + 2], cur[px + 3]
                if a_v == 255:
                    rgb_out[out_pos] = r_v
                    rgb_out[out_pos + 1] = g_v
                    rgb_out[out_pos + 2] = b_v
                else:
                    inv = 255 - a_v
                    rgb_out[out_pos] = (r_v * a_v + 255 * inv) // 255
                    rgb_out[out_pos + 1] = (g_v * a_v + 255 * inv) // 255
                    rgb_out[out_pos + 2] = (b_v * a_v + 255 * inv) // 255
                out_pos += 3
    return w, h, zlib.compress(bytes(rgb_out), level=6)


def export_document_to_pdf(
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
) -> bytes:
    rendered = _apply_chart_images_override(rendered, chart_images)
    """纯 Python 原生 PDF 1.4 矢量生成器（内置 CJK 中文字体映射、纸型/四边距、三栏页眉页脚与矢量图表）。"""
    page_cfg = rendered.get("page") or {}
    w_mm, h_mm = _resolve_paper_mm(page_cfg)
    pw, ph = w_mm * 2.83464567, h_mm * 2.83464567
    base_m = float(page_cfg.get("marginMm", 18) or 18)
    m_top = max(20.0, min(140.0, float(page_cfg.get("marginTopMm", base_m) if page_cfg.get("marginTopMm") is not None else base_m) * 2.8346))
    m_bottom = max(20.0, min(140.0, float(page_cfg.get("marginBottomMm", base_m) if page_cfg.get("marginBottomMm") is not None else base_m) * 2.8346))
    m_left = max(20.0, min(140.0, float(page_cfg.get("marginLeftMm", base_m) if page_cfg.get("marginLeftMm") is not None else base_m) * 2.8346))
    m_right = max(20.0, min(140.0, float(page_cfg.get("marginRightMm", base_m) if page_cfg.get("marginRightMm") is not None else base_m) * 2.8346))
    margin = m_left
    content_w = max(120.0, pw - m_left - m_right)
    show_hdr = bool(page_cfg.get("showHeader", True))
    show_ftr = bool(page_cfg.get("showFooter", True))
    top_y = ph - m_top - (18.0 if show_hdr else 4.0)
    bottom_y = m_bottom + (20.0 if show_ftr else 4.0)

    pages: list[tuple[list[str], float, float]] = []
    cur_cmds: list[str] = []
    y = top_y

    def _new_page(next_orient: str | None = None) -> None:
        nonlocal cur_cmds, y, pw, ph, content_w, top_y
        if cur_cmds:
            pages.append((cur_cmds, pw, ph))
        if next_orient in ("portrait", "landscape"):
            if next_orient == "landscape" and pw < ph:
                pw, ph = ph, pw
            elif next_orient == "portrait" and pw > ph:
                pw, ph = ph, pw
            content_w = max(120.0, pw - m_left - m_right)
            top_y = ph - m_top - (18.0 if show_hdr else 4.0)
        cur_cmds = []
        y = top_y

    def _ensure_space(need: float) -> None:
        if y - need < bottom_y:
            _new_page()

    def _draw_text(
        x: float,
        ty: float,
        txt: str,
        size: float = 10.5,
        rgb: tuple[float, float, float] = (0.12, 0.16, 0.23),
        bold: bool = False,
        mono: bool = False,
    ) -> None:
        mixed = _pdf_mixed_text_ops(txt, size=size, bold=bold, mono=mono)
        if mixed:
            cur_cmds.append(f"BT {rgb[0]:.3f} {rgb[1]:.3f} {rgb[2]:.3f} rg 1 0 0 1 {x:.2f} {ty:.2f} Tm {mixed} ET")

    def _draw_rect(rx: float, ry: float, rw: float, rh: float, fill: tuple[float, float, float] | None = None, stroke: tuple[float, float, float] | None = None, lw: float = 0.6) -> None:
        ops: list[str] = [f"{lw:.2f} w"]
        if fill:
            ops.append(f"{fill[0]:.3f} {fill[1]:.3f} {fill[2]:.3f} rg")
        if stroke:
            ops.append(f"{stroke[0]:.3f} {stroke[1]:.3f} {stroke[2]:.3f} RG")
        ops.append(f"{rx:.2f} {ry:.2f} {rw:.2f} {rh:.2f} re")
        if fill and stroke:
            ops.append("B")
        elif fill:
            ops.append("f")
        elif stroke:
            ops.append("S")
        cur_cmds.append(" ".join(ops))

    def _draw_line(x1: float, y1: float, x2: float, y2: float, rgb: tuple[float, float, float] = (0.8, 0.84, 0.88), lw: float = 0.8) -> None:
        cur_cmds.append(f"{lw:.2f} w {rgb[0]:.3f} {rgb[1]:.3f} {rgb[2]:.3f} RG {x1:.2f} {y1:.2f} m {x2:.2f} {y2:.2f} l S")

    _new_page()

    pdf_ol_counter = 0
    pdf_ml_counters = [0, 0, 0]
    pdf_fig_counter = 0
    pdf_tbl_counter = 0
    pdf_images: list[tuple[str, int, int, bytes]] = []
    for blk in rendered.get("blocks") or []:
        bt = blk.get("type", "paragraph")
        if bt == "paragraph" and blk.get("listType") == "ol":
            if blk.get("olReset"):
                pdf_ol_counter = 0
            pdf_ol_counter += 1
        elif not (bt == "chart" and blk.get("chartType") == "image"):
            pdf_ol_counter = 0
        pdf_ml_pfx = ""
        if bt == "paragraph" and blk.get("listType") == "ml":
            li = max(0, min(2, int(blk.get("indent") or 0)))
            pdf_ml_counters[li] += 1
            for k in range(li + 1, 3):
                pdf_ml_counters[k] = 0
            pdf_ml_pfx = ".".join(str(max(1, n)) for n in pdf_ml_counters[: li + 1]) + ". "
        elif bt == "heading":
            pdf_ml_counters = [0, 0, 0]
        if bt == "pagebreak":
            _new_page()
            continue
        if bt == "section_break":
            _new_page(str(blk.get("orientation") or "portrait"))
            continue

        if bt == "cover_page":
            # 独立出版级封面页（深蓝装饰顶栏 + 主副标题 + 自动折行特性摘要卡 + 版本落款，自动换页）
            _draw_rect(margin, ph - m_top - 10, content_w, 8, fill=(0.11, 0.31, 0.85))
            cy_cov = ph - m_top - 86
            cov_title = str(blk.get("title") or title)
            for ln in _wrap_text(cov_title, (content_w - 16.0) / 20.5, bold=True):
                tw = _text_visual_width(ln, 20.5, bold=True)
                _draw_text(margin + max(0.0, (content_w - tw) / 2.0), cy_cov, ln, size=20.5, rgb=(0.06, 0.16, 0.28), bold=True)
                cy_cov -= 29.0
            cy_cov -= 8.0
            cov_sub = str(blk.get("subtitle") or "")
            if cov_sub:
                for ln in _wrap_text(cov_sub, (content_w - 24.0) / 11.5):
                    tw = _text_visual_width(ln, 11.5)
                    _draw_text(margin + max(0.0, (content_w - tw) / 2.0), cy_cov, ln, size=11.5, rgb=(0.30, 0.38, 0.50))
                    cy_cov -= 19.0
            cy_cov -= 18.0
            _draw_line(margin + content_w * 0.18, cy_cov, margin + content_w * 0.82, cy_cov, rgb=(0.11, 0.31, 0.85), lw=1.4)
            cy_cov -= 26.0
            highlights = blk.get("highlights") or []
            if highlights:
                box_x = margin + 6.0
                box_w = max(120.0, content_w - 12.0)
                text_x = box_x + 16.0
                hl_sz = 10.2
                hl_lh = 16.0
                # 为续行悬挂缩进（10pt）与右侧留白预留充足空间，确保每行稳居浅蓝框内
                wrap_w = max(80.0, box_w - 38.0)
                wrapped_hls: list[list[str]] = [
                    _wrap_text(f"• {str(hl)}", wrap_w / hl_sz) or [""]
                    for hl in highlights
                ]
                total_hl_lines = sum(len(ls) for ls in wrapped_hls)
                box_h = 36.0 + total_hl_lines * hl_lh + max(0, len(wrapped_hls) - 1) * 5.0 + 10.0
                _draw_rect(box_x, cy_cov - box_h, box_w, box_h, fill=(0.95, 0.97, 1.0), stroke=(0.76, 0.84, 0.95), lw=0.9)
                _draw_rect(box_x, cy_cov - box_h, 4.5, box_h, fill=(0.11, 0.31, 0.85))
                _draw_text(text_x, cy_cov - 22, "本手册核心涵盖内容", size=11.5, rgb=(0.10, 0.24, 0.54), bold=True)
                hy = cy_cov - 44.0
                for ls in wrapped_hls:
                    for li_idx, hln in enumerate(ls):
                        _draw_text(text_x + (0.0 if li_idx == 0 else 10.0), hy, hln, size=hl_sz, rgb=(0.16, 0.22, 0.32))
                        hy -= hl_lh
                    hy -= 5.0
                cy_cov -= box_h + 24.0
            meta_lines = blk.get("meta") or []
            wrapped_metas: list[str] = []
            for ml in meta_lines:
                wrapped_metas.extend(_wrap_text(str(ml), (content_w - 16.0) / 10.0))
            meta_need_h = len(wrapped_metas) * 17.0
            my = min(cy_cov - 12.0, max(m_bottom + 24.0 + meta_need_h, m_bottom + 76.0))
            for mln in wrapped_metas:
                tw = _text_visual_width(mln, 10.0)
                _draw_text(margin + max(0.0, (content_w - tw) / 2.0), my, mln, size=10.0, rgb=(0.38, 0.45, 0.56))
                my -= 17.0
            _new_page()
            continue
        if bt == "part_banner":
            # 独立大章横幅条（非空页自动换新页，深蓝底 + 白字自动折行，绝不超出右边框）
            if cur_cmds and y < top_y - 24:
                _new_page()
            p_title = str(blk.get("title") or "")
            p_sub = str(blk.get("subtitle") or "")
            t_lines = _wrap_text(p_title, (content_w - 28.0) / 14.2, bold=True) or [""]
            s_lines = _wrap_text(p_sub, (content_w - 28.0) / 9.2) if p_sub else []
            bh = max(44.0, len(t_lines) * 20.0 + len(s_lines) * 13.0 + 16.0)
            _ensure_space(bh + 24.0)
            _draw_rect(margin, y - bh, content_w, bh, fill=(0.10, 0.26, 0.62))
            _draw_rect(margin, y - bh, 5.0, bh, fill=(0.22, 0.74, 0.97))
            cy_pb = y - 21.0
            for tln in t_lines:
                _draw_text(margin + 16, cy_pb, tln, size=14.2, rgb=(1.0, 1.0, 1.0), bold=True)
                cy_pb -= 20.0
            for sln in s_lines:
                _draw_text(margin + 16, cy_pb + 4.0, sln, size=9.2, rgb=(0.82, 0.91, 1.0))
                cy_pb -= 13.0
            y -= bh + 16.0
            continue
        if bt == "cover_banner":
            cb_t_lines = _wrap_text(str(blk.get("title", "")), (content_w - 40.0) / 17.5, bold=True) or [""]
            cb_s_lines = _wrap_text(str(blk.get("subtitle", "")), (content_w - 40.0) / 10.5) if blk.get("subtitle") else []
            cb_d_txt = str(blk.get("date", "") or "")
            cb_h = max(96.0, 26.0 + len(cb_t_lines) * 24.0 + len(cb_s_lines) * 16.0 + (20.0 if cb_d_txt else 0.0) + 14.0)
            _ensure_space(cb_h + 16.0)
            _draw_rect(margin, y - cb_h, content_w, cb_h, fill=(0.97, 0.98, 1.0), stroke=(0.11, 0.31, 0.85), lw=1.4)
            cy_cb = y - 30.0
            for tln in cb_t_lines:
                _draw_text(margin + 20, cy_cb, tln, size=17.5, rgb=(0.06, 0.16, 0.26), bold=True)
                cy_cb -= 24.0
            for sln in cb_s_lines:
                _draw_text(margin + 20, cy_cb, sln, size=10.5, rgb=(0.39, 0.45, 0.55))
                cy_cb -= 16.0
            if cb_d_txt:
                _draw_text(margin + 20, cy_cb - 2.0, cb_d_txt, size=9.8, rgb=(0.11, 0.31, 0.85))
            y -= cb_h + 16.0
        elif bt == "toc_preview":
            items = blk.get("items") or []
            _ensure_space(48)
            _draw_text(margin, y - 16, str(blk.get("title") or "全书目录大纲"), size=14.5, rgb=(0.06, 0.16, 0.28), bold=True)
            _draw_line(margin, y - 24, margin + content_w, y - 24, rgb=(0.11, 0.31, 0.85), lw=1.2)
            y -= 36
            for it in items:
                if isinstance(it, dict):
                    s_it = f"{it.get('text', '')}  p.{it.get('page')}" if it.get("page") else str(it.get("text", ""))
                else:
                    s_it = str(it)
                is_part = not s_it.startswith("  ")
                sz_toc = 10.6 if is_part else 9.6
                x_off = 6.0 if is_part else 20.0
                avail_toc_w = max(80.0, content_w - x_off - 14.0)
                toc_lns = _wrap_text(s_it.strip(), avail_toc_w / sz_toc, bold=is_part) or [""]
                step_toc = 17.5 if is_part else 15.0
                for ti_idx, tln in enumerate(toc_lns):
                    _ensure_space(step_toc + 4.0)
                    _draw_text(
                        margin + x_off + (0.0 if ti_idx == 0 else 10.0),
                        y - 12,
                        tln,
                        size=sz_toc,
                        rgb=(0.08, 0.20, 0.46) if is_part else (0.24, 0.30, 0.40),
                        bold=is_part,
                    )
                    y -= step_toc
                if is_part:
                    y -= 2.0
            y -= 10
        elif bt == "heading":
            lvl = int(blk.get("level", 2) or 2)
            sz = 20.0 if lvl == 1 else (14.2 if lvl == 2 else (11.8 if lvl == 3 else 11.0))
            lines = _wrap_text(blk.get("text", ""), (content_w - 16.0) / sz, bold=True)
            # 防孤行保护：二级/三级/四级标题（含组件标题）确保不落在页底孤立一行
            guard_need = len(lines) * (sz + 7) + (195.0 if lvl >= 4 else (58.0 if lvl == 3 else 72.0))
            _ensure_space(min(guard_need, top_y - bottom_y - 20.0))
            y -= 10 if lvl <= 2 else 8
            if lvl == 3:
                bh_h3 = len(lines) * (sz + 6) + 8
                _draw_rect(margin, y - bh_h3, content_w, bh_h3, fill=(0.95, 0.97, 1.0))
                _draw_rect(margin, y - bh_h3, 3.5, bh_h3, fill=(0.11, 0.31, 0.85))
                cy_h3 = y - sz - 3
                for ln in lines:
                    _draw_text(margin + 11, cy_h3, ln, size=sz, rgb=(0.08, 0.19, 0.42), bold=True)
                    cy_h3 -= sz + 6
                y -= bh_h3 + 8
            else:
                for ln in lines:
                    tw = _text_visual_width(ln, sz, bold=True)
                    tx = margin + (content_w - tw) / 2 if blk.get("align") == "center" else margin
                    _draw_text(max(margin, tx), y - sz, ln, size=sz, rgb=(0.06, 0.16, 0.26), bold=True)
                    y -= sz + 6
                if lvl == 2:
                    _draw_line(margin, y + 1, margin + content_w, y + 1, rgb=(0.11, 0.31, 0.85), lw=1.1)
                y -= 8
        elif bt == "paragraph":
            if blk.get("pageBreakBefore") and y < top_y - 12:
                _new_page()
            raw_fs = blk.get("fontSize")
            sz = max(7.5, min(28.0, float(raw_fs) * 0.75)) if raw_fs not in (None, "") else 11.0
            lh_mult = max(1.1, min(2.8, float(blk.get("lineHeight") or 1.65)))
            step_lh = max(sz * 1.25, sz * lh_mult)
            sb_pt = max(0.0, float(blk.get("spaceBefore") or 0) * 0.75)
            sa_pt = max(4.0, float(blk.get("spaceAfter") or 8) * 0.75)
            if sb_pt > 0:
                y -= sb_pt
            p_rgb = _hex6_to_pdf_rgb(blk.get("color")) or (0.12, 0.16, 0.23)
            p_bold = bool(blk.get("bold"))
            list_pfx = "• " if blk.get("listType") == "ul" else (f"{pdf_ol_counter}. " if blk.get("listType") == "ol" else (pdf_ml_pfx if blk.get("listType") == "ml" else ""))
            first_ind = "　" * int(round(float(blk.get("firstLineIndent") or 0)))
            indent_px = int(blk.get("indent") or 0) * 14.0
            avail_w = max(80.0, content_w - indent_px)
            lines = _wrap_text(first_ind + list_pfx + blk.get("text", ""), (avail_w - 2.0) / sz, bold=p_bold)
            p_align = str(blk.get("align") or "left")
            for ln in lines:
                _ensure_space(step_lh + 2)
                tw = _text_visual_width(ln, sz, bold=p_bold)
                base_x = margin + indent_px
                if p_align == "center":
                    tx = base_x + (avail_w - tw) / 2.0
                elif p_align == "right":
                    tx = base_x + avail_w - tw
                else:
                    tx = base_x
                _draw_text(max(base_x, tx), y - sz, ln, size=sz, rgb=p_rgb, bold=p_bold)
                y -= step_lh
            y -= sa_pt
        elif bt in ("callout", "ai_analysis"):
            sz = 10.4
            step_lh = 16.8
            variant = "ai" if bt == "ai_analysis" else str(blk.get("variant") or "info")
            c_title = str(blk.get("title") or ("AI 智能分析结论" if bt == "ai_analysis" else "")).strip()
            if variant == "review":
                bg_c, bar_c, ttl_c, txt_c = (0.93, 0.99, 0.96), (0.04, 0.56, 0.42), (0.04, 0.45, 0.34), (0.12, 0.22, 0.20)
            elif variant == "ai":
                bg_c, bar_c, ttl_c, txt_c = (0.95, 0.95, 1.00), (0.31, 0.27, 0.90), (0.26, 0.22, 0.79), (0.12, 0.11, 0.30)
            elif variant == "lead":
                bg_c, bar_c, ttl_c, txt_c = (0.94, 0.97, 1.0), (0.11, 0.31, 0.85), (0.10, 0.26, 0.64), (0.12, 0.20, 0.36)
            else:
                bg_c, bar_c, ttl_c, txt_c = (0.95, 0.97, 1.0), (0.11, 0.31, 0.85), (0.10, 0.24, 0.56), (0.12, 0.23, 0.46)
            all_lines = _wrap_text(blk.get("text", ""), (content_w - 26.0) / sz)
            c_title_lines = _wrap_text(c_title, (content_w - 26.0) / 10.8, bold=True) if c_title else []
            # 分段绘制防超长评述块跨页截断
            idx_ln = 0
            first_chunk = True
            while idx_ln < len(all_lines) or (first_chunk and c_title_lines):
                avail_h = y - bottom_y - 12.0
                title_h = (len(c_title_lines) * 17.5 + 4.0) if (first_chunk and c_title_lines) else 0.0
                max_fit = int((avail_h - title_h - 16.0) // step_lh)
                if max_fit < 2:
                    _new_page()
                    avail_h = y - bottom_y - 12.0
                    max_fit = max(2, int((avail_h - title_h - 16.0) // step_lh))
                chunk = all_lines[idx_ln : idx_ln + max_fit]
                bh = title_h + len(chunk) * step_lh + 16.0
                _draw_rect(margin, y - bh, content_w, bh, fill=bg_c, stroke=(0.82, 0.87, 0.92), lw=0.6)
                _draw_rect(margin, y - bh, 4.0, bh, fill=bar_c)
                cy = y - 16.0
                if first_chunk and c_title_lines:
                    for tln in c_title_lines:
                        _draw_text(margin + 13, cy, tln, size=10.8, rgb=ttl_c, bold=True)
                        cy -= 17.5
                    cy -= 4.0
                for ln in chunk:
                    _draw_text(margin + 13, cy, ln, size=sz, rgb=txt_c)
                    cy -= step_lh
                y -= bh + 10.0
                idx_ln += len(chunk)
                first_chunk = False
                if not chunk:
                    break
        elif bt == "kpi":
            items = blk.get("items") or []
            if items:
                _ensure_space(48)
                cw = content_w / len(items)
                for idx, it in enumerate(items):
                    kx = margin + idx * cw
                    _draw_rect(kx + 2, y - 40, cw - 4, 40, fill=(0.97, 0.98, 0.99), stroke=(0.8, 0.84, 0.88))
                    _draw_text(kx + 8, y - 14, str(it.get("label", ""))[:14], size=8.5, rgb=(0.39, 0.45, 0.55))
                    _draw_text(kx + 8, y - 32, str(it.get("value", ""))[:16], size=12, rgb=(0.11, 0.31, 0.85))
                y -= 50
        elif bt == "table":
            pdf_tbl_counter += 1
            raw_pt = str(blk.get("title") or "").strip()
            if blk.get("autoCaption"):
                eff_pt = raw_pt if (raw_pt and re.match(r"^\s*表\s*\d+", raw_pt)) else (f"表 {pdf_tbl_counter} · {raw_pt}" if raw_pt else f"表 {pdf_tbl_counter}")
            else:
                eff_pt = raw_pt
            if blk.get("reportGrid") and blk["reportGrid"].get("cells"):
                g = blk["reportGrid"]
                g_rows = max(1, int(g.get("rows") or 1))
                g_cols = max(1, int(g.get("cols") or 1))
                g_cells = g.get("cells") or {}
                tbl_st_pdf = str(g.get("tblStyle") or "grid")
                tbl_key_pdf = str(g.get("tblStyleKey") or tbl_st_pdf)
                s_opts_pdf = g.get("styleOpts") if isinstance(g.get("styleOpts"), dict) else {}
                raw_rh_pdf = g.get("rowHeights") if isinstance(g.get("rowHeights"), dict) else {}
                raw_cw_pdf = g.get("colWidths")
                if eff_pt:
                    _ensure_space(20)
                    _draw_text(margin, y - 12, eff_pt, size=11, rgb=(0.06, 0.16, 0.26))
                    y -= 18
                tw_px_pdf = int(g.get("tableWidthPx") or blk.get("w") or 0)
                eff_tbl_w = min(content_w, max(120.0, tw_px_pdf * 0.75)) if tw_px_pdf > 0 else content_w
                tal_pdf = str(g.get("tableAlign") or blk.get("align") or "left").lower()
                tbl_start_x = margin + (content_w - eff_tbl_w) / 2.0 if tal_pdf == "center" else (margin + (content_w - eff_tbl_w) if tal_pdf == "right" else margin)
                if isinstance(raw_cw_pdf, dict) and raw_cw_pdf:
                    raw_ws = [max(24.0, float(raw_cw_pdf.get(str(ci)) or 90)) for ci in range(g_cols)]
                    w_tot = sum(raw_ws) or 1.0
                    col_ws_pdf = [eff_tbl_w * (wv / w_tot) for wv in raw_ws]
                else:
                    col_ws_pdf = [eff_tbl_w / g_cols] * g_cols
                col_xs_pdf = [tbl_start_x]
                for wv in col_ws_pdf[:-1]:
                    col_xs_pdf.append(col_xs_pdf[-1] + wv)
                row_hs_pdf = [max(18.0, float(raw_rh_pdf.get(str(rr)) or 26.0) * 0.75) for rr in range(g_rows)]
                skip_m: set[tuple[int, int]] = set()
                span_m: dict[tuple[int, int], tuple[int, int]] = {}
                for mg in (g.get("merges") or []):
                    mr1, mc1 = int(mg["r1"]), int(mg["c1"])
                    mr2, mc2 = min(g_rows - 1, int(mg["r2"])), min(g_cols - 1, int(mg["c2"]))
                    rs, cs = max(1, mr2 - mr1 + 1), max(1, mc2 - mc1 + 1)
                    span_m[(mr1, mc1)] = (rs, cs)
                    for rr in range(mr1, mr1 + rs):
                        for cc in range(mc1, mc1 + cs):
                            if (rr, cc) != (mr1, mc1):
                                skip_m.add((rr, cc))
                # 预计算每个单元格的多行折行并动态撑高行高，避免长文本被截断丢字
                cell_lines_map: dict[tuple[int, int], list[str]] = {}
                for rr in range(g_rows):
                    for cc in range(g_cols):
                        if (rr, cc) in skip_m:
                            continue
                        rs, cs = span_m.get((rr, cc), (1, 1))
                        c_obj = g_cells.get(f"{rr},{cc}") or {}
                        raw_t = str(c_obj.get("display", "") or "")
                        rw = sum(col_ws_pdf[cc:cc + cs])
                        max_chars_line = max(4, int((rw - 8) / 5.4))
                        wrapped: list[str] = []
                        for seg in raw_t.replace("\r\n", "\n").split("\n"):
                            if not seg:
                                wrapped.append("")
                            else:
                                wrapped.extend(_wrap_text(seg, max_chars_line) or [""])
                        cell_lines_map[(rr, cc)] = wrapped[:20]
                        if rs == 1 and len(wrapped) > 1:
                            row_hs_pdf[rr] = max(row_hs_pdf[rr], len(wrapped[:20]) * 11.5 + 8.0)

                total_h = sum(row_hs_pdf)
                if total_h <= (top_y - bottom_y):
                    _ensure_space(total_h + 6)
                cur_y_pdf = y
                repeat_hdr_pdf = bool(g.get("repeatHeader") or s_opts_pdf.get("headerRow"))

                def _draw_pdf_grid_row(rr_draw: int, y_top_draw: float) -> None:
                    for cc in range(g_cols):
                        if (rr_draw, cc) in skip_m:
                            continue
                        rs, cs = span_m.get((rr_draw, cc), (1, 1))
                        c_obj = g_cells.get(f"{rr_draw},{cc}") or {}
                        c_st = c_obj.get("style") or {}
                        bg_rgb = _hex6_to_pdf_rgb(c_st.get("bg"))
                        fg_rgb = _hex6_to_pdf_rgb(c_st.get("color")) or (0.12, 0.16, 0.23)
                        if not bg_rgb:
                            if s_opts_pdf.get("headerRow") and rr_draw == 0:
                                bg_rgb = (0.12, 0.23, 0.54) if tbl_key_pdf == "zebra" else ((0.20, 0.25, 0.33) if tbl_key_pdf == "header_accent" else ((0.02, 0.59, 0.41) if tbl_key_pdf == "green_grid" else (0.93, 0.95, 1.0)))
                                if tbl_key_pdf in ("zebra", "header_accent", "green_grid"):
                                    fg_rgb = (1.0, 1.0, 1.0)
                            elif s_opts_pdf.get("totalRow") and rr_draw == g_rows - 1:
                                bg_rgb = (0.95, 0.96, 0.98)
                            elif s_opts_pdf.get("bandedRows") and rr_draw % 2 == 1:
                                bg_rgb = (0.93, 0.99, 0.96) if tbl_key_pdf == "green_grid" else (0.97, 0.98, 0.99)
                            elif (s_opts_pdf.get("firstCol") and cc == 0) or (s_opts_pdf.get("lastCol") and cc == g_cols - 1):
                                bg_rgb = (0.97, 0.98, 0.99)
                            else:
                                bg_rgb = (1.0, 1.0, 1.0)
                        rx = col_xs_pdf[cc]
                        rw = sum(col_ws_pdf[cc:cc + cs])
                        rh = sum(row_hs_pdf[rr_draw:min(g_rows, rr_draw + rs)])
                        ry = y_top_draw - rh
                        stroke_rgb = None if tbl_st_pdf in ("borderless", "three_line") else (_hex6_to_pdf_rgb(c_st.get("borderColor")) or (0.20, 0.25, 0.33))
                        _draw_rect(rx, ry, rw, rh, fill=bg_rgb, stroke=stroke_rgb)
                        if tbl_st_pdf == "three_line":
                            if rr_draw == 0:
                                _draw_line(rx, y_top_draw, rx + rw, y_top_draw, rgb=(0.06, 0.09, 0.16), lw=1.4)
                                _draw_line(rx, ry, rx + rw, ry, rgb=(0.06, 0.09, 0.16), lw=0.8)
                            if rr_draw + rs >= g_rows:
                                _draw_line(rx, ry, rx + rw, ry, rgb=(0.06, 0.09, 0.16), lw=1.4)
                        lns = cell_lines_map.get((rr_draw, cc)) or [""]
                        tot_txt_h = len(lns) * 11.2
                        base_y = ry + (rh + tot_txt_h) / 2.0 - 9.0
                        c_al = str(c_st.get("align") or "left")
                        c_bold = bool(c_st.get("bold"))
                        for li, ltxt in enumerate(lns):
                            tw_l = _text_visual_width(ltxt, 8.8, bold=c_bold)
                            if c_al == "center":
                                lx = rx + max(2.0, (rw - tw_l) / 2.0)
                            elif c_al == "right":
                                lx = rx + max(2.0, rw - tw_l - 4.0)
                            else:
                                lx = rx + 4.0
                            _draw_text(lx, base_y - li * 11.2, ltxt, size=8.8, rgb=fg_rgb, bold=c_bold)

                for rr in range(g_rows):
                    rh_cur = row_hs_pdf[rr]
                    if cur_y_pdf - rh_cur < bottom_y:
                        _new_page()
                        cur_y_pdf = y
                        if repeat_hdr_pdf and rr > 0 and g_rows > 1:
                            _draw_pdf_grid_row(0, cur_y_pdf)
                            cur_y_pdf -= row_hs_pdf[0]
                    _draw_pdf_grid_row(rr, cur_y_pdf)
                    cur_y_pdf -= rh_cur
                y = cur_y_pdf - 10
            else:
                cols = blk.get("columns") or []
                rows = blk.get("rows") or []
                if cols:
                    if blk.get("title"):
                        _ensure_space(20)
                        _draw_text(margin, y - 12, blk["title"], size=10.8, rgb=(0.06, 0.16, 0.26), bold=True)
                        y -= 18
                    # 智能列宽权重计算（按列内容典型宽度分配，杜绝窄列挤压或文字截断）
                    ncols = len(cols)
                    weights: list[float] = []
                    for ci in range(ncols):
                        sample_w = [_text_visual_width(str(cols[ci]), 8.8, bold=True)]
                        for r in rows[:20]:
                            if ci < len(r):
                                sample_w.append(_text_visual_width(str(r[ci]), 8.6))
                        avg_w = sum(sample_w) / max(1, len(sample_w))
                        weights.append(max(42.0, min(240.0, avg_w)))
                    w_sum = sum(weights) or 1.0
                    col_ws = [content_w * (wt / w_sum) for wt in weights]
                    # 保证任意列不低于最小宽度
                    min_cw = max(46.0, content_w * 0.12)
                    if ncols * min_cw <= content_w:
                        col_ws = [max(min_cw, w_i) for w_i in col_ws]
                        scale_w = content_w / sum(col_ws)
                        col_ws = [w_i * scale_w for w_i in col_ws]

                    cell_sz = 9.3
                    hdr_sz = 9.5
                    line_step = 13.6

                    def _draw_tbl_header() -> None:
                        nonlocal y
                        h_wrapped = [
                            _wrap_text(str(cols[ci]), max(2.0, (col_ws[ci] - 10.0) / hdr_sz), bold=True)
                            for ci in range(ncols)
                        ]
                        hdr_h = max(23.0, max(len(ls) for ls in h_wrapped) * line_step + 9.5)
                        _ensure_space(hdr_h + 22.0)
                        cx_cur = margin
                        for ci in range(ncols):
                            cw_i = col_ws[ci]
                            _draw_rect(cx_cur, y - hdr_h, cw_i, hdr_h, fill=(0.93, 0.96, 1.0), stroke=(0.78, 0.83, 0.90))
                            ls = h_wrapped[ci]
                            block_h = len(ls) * line_step
                            start_ty = y - (hdr_h - block_h) / 2.0 - hdr_sz * 0.85
                            for li, ln in enumerate(ls):
                                _draw_text(cx_cur + 4.0, start_ty - li * line_step, ln, size=hdr_sz, rgb=(0.10, 0.22, 0.50), bold=True)
                            cx_cur += cw_i
                        y -= hdr_h

                    _draw_tbl_header()
                    for ri, row in enumerate(rows):
                        r_wrapped = [
                            _wrap_text(str(row[ci] if ci < len(row) else ""), max(2.0, (col_ws[ci] - 10.0) / cell_sz))
                            for ci in range(ncols)
                        ]
                        row_h = max(22.0, max(len(ls) for ls in r_wrapped) * line_step + 9.0)
                        if y - row_h < bottom_y:
                            _new_page()
                            _draw_tbl_header()
                        bg = (0.98, 0.99, 1.0) if ri % 2 else (1.0, 1.0, 1.0)
                        cx_cur = margin
                        for ci in range(ncols):
                            cw_i = col_ws[ci]
                            _draw_rect(cx_cur, y - row_h, cw_i, row_h, fill=bg, stroke=(0.84, 0.87, 0.91))
                            ls = r_wrapped[ci]
                            block_h = len(ls) * line_step
                            start_ty = y - (row_h - block_h) / 2.0 - cell_sz * 0.85
                            for li, ln in enumerate(ls):
                                _draw_text(cx_cur + 4.0, start_ty - li * line_step, ln, size=cell_sz)
                            cx_cur += cw_i
                        y -= row_h
                    y -= 9
        elif bt in ("chart", "image"):
            img_url = resolve_upload_img_to_data_url(
                str(blk.get("imageDataUrl") or blk.get("url") or blk.get("src") or (blk.get("style") or {}).get("url") or "")
            )
            is_jpeg = img_url.startswith("data:image/jpeg;base64,") or img_url.startswith("data:image/jpg;base64,")
            is_png = img_url.startswith("data:image/png;base64,")
            if (bt == "image" or (blk.get("chartType") or "").lower() == "image" or blk.get("imageDataUrl")) and (is_jpeg or is_png):
                import base64 as _b64
                import struct as _st
                try:
                    raw_img_bytes = _b64.b64decode(img_url.split(",", 1)[1])
                    pdf_filter = "/DCTDecode"
                    stream_bytes = raw_img_bytes
                    jw, jh = 1100, 688
                    if is_png:
                        dec = _decode_png_to_rgb_flate(raw_img_bytes)
                        if not dec:
                            raise ValueError("unsupported png")
                        jw, jh, stream_bytes = dec
                        pdf_filter = "/FlateDecode"
                    else:
                        pos = 2
                        nlen = len(raw_img_bytes)
                        while pos + 9 < nlen:
                            if raw_img_bytes[pos] != 0xFF:
                                break
                            marker = raw_img_bytes[pos + 1]
                            pos += 2
                            if marker in (0xC0, 0xC1, 0xC2):
                                jh, jw = _st.unpack(">HH", raw_img_bytes[pos + 3 : pos + 7])
                                break
                            if pos + 2 > nlen:
                                break
                            seg_len = _st.unpack(">H", raw_img_bytes[pos : pos + 2])[0]
                            if seg_len < 2:
                                break
                            pos += seg_len
                    ratio = float((blk.get("style") or {}).get("maxWidthRatio") or 0.92)
                    ratio = max(0.35, min(1.0, ratio))
                    max_img_h = float((blk.get("style") or {}).get("maxHeightPt") or 270.0)
                    user_w_pt = float(blk.get("w") or 0) * 0.75
                    draw_w = min(content_w * ratio, user_w_pt if user_w_pt >= 40.0 else 470.0)
                    draw_h = min(max_img_h, draw_w * (jh / max(1.0, float(jw))))
                    draw_w = draw_h * (jw / max(1.0, float(jh)))
                    raw_cap = str(blk.get("caption") or blk.get("title") or "").replace("（点击图片可放大查看细节）", "").strip()
                    if blk.get("autoCaption"):
                        pdf_fig_counter += 1
                        cap_txt = f"图 {pdf_fig_counter} · {raw_cap}" if raw_cap else f"图 {pdf_fig_counter}"
                    else:
                        cap_txt = raw_cap
                    need_h = draw_h + (20.0 if cap_txt else 8.0)
                    _ensure_space(need_h + 6.0)
                    img_name = f"Im{len(pdf_images) + 1}"
                    pdf_images.append((img_name, jw, jh, stream_bytes, pdf_filter))
                    img_al = str(blk.get("align") or "center")
                    if img_al == "left":
                        ix = margin
                    elif img_al == "right":
                        ix = margin + max(0.0, content_w - draw_w)
                    else:
                        ix = margin + max(0.0, (content_w - draw_w) / 2.0)
                    iy = y - draw_h
                    cur_cmds.append(f"q {draw_w:.2f} 0 0 {draw_h:.2f} {ix:.2f} {iy:.2f} cm /{img_name} Do Q")
                    _draw_rect(ix, iy, draw_w, draw_h, stroke=(0.82, 0.85, 0.90), lw=0.6)
                    y = iy - 4.0
                    if cap_txt:
                        cap_lines = _wrap_text(cap_txt, (content_w - 8.0) / 8.4)
                        for cln in cap_lines[:2]:
                            tw_c = _text_visual_width(cln, 8.4)
                            cx = margin + max(0.0, (content_w - tw_c) / 2.0)
                            _draw_text(cx, y - 9.5, cln, size=8.4, rgb=(0.39, 0.45, 0.55))
                            y -= 13.0
                        y -= 3.0
                    y -= 6.0
                    continue
                except Exception:
                    pass
            ch_h = 155.0
            _ensure_space(ch_h + 12)
            _draw_rect(margin, y - ch_h, content_w, ch_h, fill=(0.99, 0.99, 1.0), stroke=(0.85, 0.88, 0.91))
            _draw_text(margin + 10, y - 16, blk.get("title", "图表"), size=10.0, rgb=(0.06, 0.16, 0.26))
            vals1 = [float(v) for v in (blk.get("values") or [])]
            vals2 = [float(v) for v in (blk.get("values2") or [])]
            labels = blk.get("labels") or []
            if vals1:
                px0, py0, pw_c, ph_c = margin + 42, y - ch_h + 24, content_w - 58, ch_h - 52
                max_v = max(max(vals1 + vals2), 1.0) * 1.12
                _draw_line(px0, py0, px0, py0 + ph_c, rgb=(0.6, 0.65, 0.72), lw=0.7)
                _draw_line(px0, py0, px0 + pw_c, py0, rgb=(0.6, 0.65, 0.72), lw=0.7)
                n = len(vals1)
                if (blk.get("chartType") or "bar").lower() == "line":
                    pts = [
                        (px0 + (pw_c * i / max(1, n - 1) if n > 1 else pw_c / 2), py0 + (max(0.0, vals1[i]) / max_v) * ph_c)
                        for i in range(n)
                    ]
                    for i in range(len(pts) - 1):
                        _draw_line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], rgb=(0.11, 0.31, 0.85), lw=1.6)
                    for i, (px, py) in enumerate(pts):
                        _draw_rect(px - 2, py - 2, 4, 4, fill=(0.11, 0.31, 0.85))
                        if n <= 10 or i % max(1, n // 6) == 0:
                            _draw_text(px - 10, py0 - 12, (labels[i] if i < len(labels) else "")[:6], size=7.5, rgb=(0.4, 0.45, 0.55))
                else:
                    slot = pw_c / max(1, n)
                    bw = max(8.0, slot * 0.52)
                    for i, v in enumerate(vals1):
                        cx = px0 + slot * (i + 0.5)
                        bh = (max(0.0, v) / max_v) * ph_c
                        rgb_i = tuple(c / 255.0 for c in _PALETTE_RGB[i % len(_PALETTE_RGB)])
                        _draw_rect(cx - bw / 2, py0, bw, bh, fill=rgb_i)
                        _draw_text(cx - 12, py0 - 12, (labels[i] if i < len(labels) else "")[:6], size=7.5, rgb=(0.4, 0.45, 0.55))
            pdf_fig_counter += 1
            if blk.get("autoCaption"):
                _draw_text(margin + content_w * 0.32, y - ch_h - 11, f"图 {pdf_fig_counter} · {blk.get('title', '')}", size=8.5, rgb=(0.39, 0.45, 0.55))
                y -= ch_h + 22
            else:
                y -= ch_h + 12
        elif bt == "textbox":
            sz = 10.0
            box_w = min(content_w, max(120.0, float(blk.get("w") or 320) * 0.75))
            lines = _wrap_text(str(blk.get("text") or ""), (box_w - 18) / sz)
            bh = max(float(blk.get("height") or 64) * 0.72, len(lines) * 15 + 16)
            _ensure_space(bh + 10)
            al = blk.get("align", "left")
            bx = margin + (content_w - box_w) / 2.0 if al == "center" else (margin + content_w - box_w if al == "right" else margin)
            bg_c = _hex6_to_pdf_rgb(blk.get("bg")) or (0.97, 0.98, 0.99)
            bd_c = _hex6_to_pdf_rgb(blk.get("borderColor")) or (0.15, 0.39, 0.92)
            fg_c = _hex6_to_pdf_rgb(blk.get("color")) or (0.06, 0.09, 0.16)
            _draw_rect(bx, y - bh, box_w, bh, fill=bg_c, stroke=bd_c, lw=max(0.6, float(blk.get("borderWidth") or 1.2)))
            cy = y - 16
            for ln in lines:
                _draw_text(bx + 10, cy, ln, size=sz, rgb=fg_c)
                cy -= 15
            y -= bh + 10
        elif bt == "shape":
            stp = str(blk.get("shapeType") or "rect")
            s_spec = get_shape_spec(stp)
            sw_pt = min(content_w, max(60.0, float(blk.get("w") or s_spec.get("defW") or 180) * 0.75))
            sh_pt = max(18.0, min(260.0, float(blk.get("height") or s_spec.get("defH") or 76) * 0.75))
            _ensure_space(sh_pt + 10)
            al = blk.get("align", "center")
            sx = margin + (content_w - sw_pt) / 2.0 if al == "center" else (margin + content_w - sw_pt if al == "right" else margin)
            raw_bg = blk.get("bg")
            no_fill = bool(s_spec.get("lineOnly")) or (raw_bg is not None and str(raw_bg).strip().lower() in ("none", "transparent", ""))
            bg_c = None if no_fill else (_hex6_to_pdf_rgb(raw_bg) or (0.94, 0.96, 1.0))
            bd_c = _hex6_to_pdf_rgb(blk.get("borderColor")) or (0.15, 0.39, 0.92)
            fg_c = _hex6_to_pdf_rgb(blk.get("color")) or (0.12, 0.23, 0.54)
            lw_pt = max(0.8, float(blk.get("borderWidth") or 1.4))
            pdf_paths = get_shape_pdf_paths(stp)
            if pdf_paths:
                for pth in pdf_paths:
                    poly = pth.get("poly") or []
                    if len(poly) < 2:
                        continue
                    ops: list[str] = [f"{lw_pt:.2f} w"]
                    do_fill = bool(pth.get("fill") and bg_c and pth.get("closed", True))
                    if do_fill and bg_c:
                        ops.append(f"{bg_c[0]:.3f} {bg_c[1]:.3f} {bg_c[2]:.3f} rg")
                    ops.append(f"{bd_c[0]:.3f} {bd_c[1]:.3f} {bd_c[2]:.3f} RG")
                    x0 = sx + (poly[0][0] / 100.0) * sw_pt
                    y0 = y - (poly[0][1] / 100.0) * sh_pt
                    ops.append(f"{x0:.2f} {y0:.2f} m")
                    for px, py in poly[1:]:
                        ops.append(f"{sx + (px / 100.0) * sw_pt:.2f} {y - (py / 100.0) * sh_pt:.2f} l")
                    if pth.get("closed", True):
                        ops.append("h")
                        ops.append("B" if do_fill else "S")
                    else:
                        ops.append("S")
                    cur_cmds.append(" ".join(ops))
            else:
                _draw_rect(sx, y - sh_pt, sw_pt, sh_pt, fill=bg_c, stroke=bd_c, lw=lw_pt)
            if not s_spec.get("lineOnly"):
                lbl_s = str(blk.get("text") or "").strip()
                if lbl_s:
                    tw = sum(_char_visual_width(c) for c in lbl_s) * 9.5
                    _draw_text(sx + max(6.0, (sw_pt - tw) / 2.0), y - sh_pt / 2.0 - 3.5, lbl_s, size=9.5, rgb=fg_c)
            y -= sh_pt + 10
        elif bt == "wordart":
            _ensure_space(34)
            wa_txt = str(blk.get("text") or "艺术字标题")
            _draw_text(margin + max(0.0, (content_w - len(wa_txt) * 14) / 2.0), y - 22, wa_txt, size=18.0, rgb=(0.11, 0.31, 0.85))
            y -= 34
        elif bt in ("footnote", "endnote"):
            _ensure_space(20)
            n_tag = "尾注" if bt == "endnote" else "脚注"
            _draw_text(margin, y - 12, f"[{n_tag} {blk.get('marker') or ''}] {blk.get('text') or ''}", size=8.5, rgb=(0.39, 0.45, 0.55))
            y -= 18
        elif bt == "attachment":
            _ensure_space(26)
            kb = round(int(blk.get("sizeBytes") or 0) / 1024, 1)
            _draw_rect(margin, y - 22, content_w, 20, fill=(0.95, 0.96, 0.98), stroke=(0.8, 0.84, 0.88))
            _draw_text(margin + 8, y - 15, f"[附件] {blk.get('filename', '文件')} ({kb} KB)", size=9.0, rgb=(0.12, 0.23, 0.54))
            y -= 26
        elif bt == "math":
            _ensure_space(28)
            _draw_rect(margin, y - 24, content_w, 22, fill=(0.97, 0.98, 0.99), stroke=(0.88, 0.91, 0.94))
            _draw_text(margin + 12, y - 16, f"{blk.get('expr', '')}    {blk.get('label', '')}".strip(), size=10.0, rgb=(0.06, 0.09, 0.16))
            y -= 28
        elif bt == "code":
            c_sz = 8.2
            c_lines = _wrap_text(str(blk.get("code") or ""), (content_w - 18.0) / c_sz, mono=True) or [""]
            shown = c_lines[:120]
            box_h = 18.0 + len(shown) * 12.2 + 4.0
            _ensure_space(box_h + 6)
            _draw_rect(margin, y - box_h, content_w, box_h, fill=(0.95, 0.96, 0.98), stroke=(0.8, 0.84, 0.88))
            _draw_text(margin + 6, y - 12, f"[{str(blk.get('lang') or 'CODE').upper()}]", size=7.8, rgb=(0.24, 0.30, 0.40), bold=True)
            cy = y - 24
            for ln in shown:
                _draw_text(margin + 8, cy, ln, size=c_sz, rgb=(0.06, 0.09, 0.16), mono=True)
                cy -= 12.2
            y -= box_h + 6
        elif bt == "barcode":
            _ensure_space(34)
            _draw_rect(margin + content_w * 0.2, y - 28, content_w * 0.6, 26, fill=(0.95, 0.96, 0.98), stroke=(0.8, 0.84, 0.88))
            _draw_text(margin + content_w * 0.24, y - 19, f"[{blk.get('codeType', 'BARCODE').upper()}] {blk.get('text', '')}", size=9.5)
            y -= 36
        elif bt == "divider":
            _ensure_space(12)
            d_h_pt = max(0.6, min(6.0, float(blk.get("height") or 1) * 0.75))
            d_hex = re.sub(r"[^0-9A-Fa-f]", "", str(blk.get("color") or ""))
            if len(d_hex) == 6:
                d_col_rgb = (int(d_hex[0:2], 16) / 255.0, int(d_hex[2:4], 16) / 255.0, int(d_hex[4:6], 16) / 255.0)
            else:
                d_col_rgb = (0.8, 0.84, 0.88)
            _draw_line(margin, y - 4, margin + content_w, y - 4, rgb=d_col_rgb, lw=d_h_pt)
            y -= 12
        elif bt == "signature":
            _ensure_space(28)
            _draw_text(margin, y - 16, blk.get("left", ""), size=9.5)
            _draw_text(margin + content_w * 0.36, y - 16, blk.get("center", ""), size=9.5)
            _draw_text(margin + content_w * 0.7, y - 16, blk.get("right", ""), size=9.5)
            y -= 26

    if cur_cmds or not pages:
        pages.append((cur_cmds, pw, ph))

    # 附加统一三栏页眉、页脚（带真实总页数、显隐控制、首页不同、奇偶页不同与分节独立尺寸）与水印
    total_pages = len(pages)
    page_num_start = max(1, int(page_cfg.get("pageNumberStart", 1) or 1))
    diff_first = bool(page_cfg.get("differentFirstPage", False))
    diff_odd_even = bool(page_cfg.get("differentOddEven") or page_cfg.get("oddAndEvenPages"))
    hdr_bdr = bool(page_cfg.get("headerBorder", True))
    ftr_bdr = bool(page_cfg.get("footerBorder", True))
    h_left, h_center, h_right = _extract_hf_slots(page_cfg, "header", fallback=title)
    f_left, f_center, f_right = _extract_hf_slots(page_cfg, "footer", fallback="第 &P 页 / 共 &N 页")
    eh_left = str(page_cfg.get("evenHeaderLeft") or "")
    eh_center = str(page_cfg.get("evenHeaderCenter") or "")
    eh_right = str(page_cfg.get("evenHeaderRight") or "")
    if not (eh_left or eh_center or eh_right):
        eh_left, eh_center, eh_right = h_right, h_center, h_left
    ef_left = str(page_cfg.get("evenFooterLeft") or "")
    ef_center = str(page_cfg.get("evenFooterCenter") or "")
    ef_right = str(page_cfg.get("evenFooterRight") or "")
    if not (ef_left or ef_center or ef_right):
        ef_left, ef_center, ef_right = f_right, f_center, f_left
    wm_txt = page_cfg.get("watermarkText") or ""
    pdf_page_bg = _hex6_to_pdf_rgb(page_cfg.get("pageBg"))
    pdf_show_bdr = bool(page_cfg.get("showPageBorder", False))
    final_streams: list[tuple[bytes, float, float]] = []

    def _pdf_draw_slot_line(cmds_out: list[str], y_pos: float, left_s: str, center_s: str, right_s: str, pg_w_cur: float, font_sz: float = 8.4) -> None:
        cw_cur = max(120.0, pg_w_cur - m_left - m_right)
        if left_s:
            ops = _pdf_mixed_text_ops(left_s, font_sz)
            if ops:
                cmds_out.append(f"BT 0.45 0.50 0.58 rg 1 0 0 1 {m_left:.2f} {y_pos:.2f} Tm {ops} ET")
        if center_s:
            est_w = _text_visual_width(center_s, font_sz)
            cx = max(m_left, m_left + (cw_cur - est_w) / 2.0)
            ops = _pdf_mixed_text_ops(center_s, font_sz)
            if ops:
                cmds_out.append(f"BT 0.45 0.50 0.58 rg 1 0 0 1 {cx:.2f} {y_pos:.2f} Tm {ops} ET")
        if right_s:
            est_w = _text_visual_width(right_s, font_sz)
            rx = max(m_left, pg_w_cur - m_right - est_w)
            ops = _pdf_mixed_text_ops(right_s, font_sz)
            if ops:
                cmds_out.append(f"BT 0.45 0.50 0.58 rg 1 0 0 1 {rx:.2f} {y_pos:.2f} Tm {ops} ET")

    pn_fmt_pdf = str(page_cfg.get("pageNumFormat") or "arabic")
    for idx, (cmds, pg_w_i, pg_h_i) in enumerate(pages, start=1):
        cur_pnum = format_page_num(page_num_start + idx - 1, pn_fmt_pdf)
        tot_pnum = format_page_num(total_pages, pn_fmt_pdf)
        sub_pn = lambda s: s.replace("&P", cur_pnum).replace("&N", tot_pnum)
        hdr_cmds: list[str] = []
        if pdf_page_bg and pdf_page_bg != (1.0, 1.0, 1.0):
            hdr_cmds.append(f"{pdf_page_bg[0]:.3f} {pdf_page_bg[1]:.3f} {pdf_page_bg[2]:.3f} rg 0 0 {pg_w_i:.2f} {pg_h_i:.2f} re f")
        if pdf_show_bdr:
            hdr_cmds.append(f"0.8 w 0.58 0.64 0.72 RG 18 18 {pg_w_i - 36:.2f} {pg_h_i - 36:.2f} re S")
        if wm_txt:
            hdr_cmds.append(
                f"q BT /F1 36 Tf 0.90 0.92 0.95 rg 0.866 0.5 -0.5 0.866 {pg_w_i * 0.22:.1f} {pg_h_i * 0.42:.1f} Tm {_pdf_hex_utf16be(wm_txt)} Tj ET Q"
            )
        skip_hf = diff_first and idx == 1
        is_even_pg = diff_odd_even and ((page_num_start + idx - 1) % 2 == 0)
        hl_u, hc_u, hr_u = (eh_left, eh_center, eh_right) if is_even_pg else (h_left, h_center, h_right)
        fl_u, fc_u, fr_u = (ef_left, ef_center, ef_right) if is_even_pg else (f_left, f_center, f_right)
        if show_hdr and not skip_hf:
            if hdr_bdr:
                hdr_cmds.append(f"0.5 w 0.85 0.88 0.91 RG {m_left:.2f} {pg_h_i - m_top - 6:.2f} m {pg_w_i - m_right:.2f} {pg_h_i - m_top - 6:.2f} l S")
            _pdf_draw_slot_line(hdr_cmds, pg_h_i - m_top + 2.0, sub_pn(hl_u), sub_pn(hc_u), sub_pn(hr_u), pg_w_i)
        if show_ftr and not skip_hf:
            if ftr_bdr:
                hdr_cmds.append(f"0.5 w 0.85 0.88 0.91 RG {m_left:.2f} {m_bottom + 14:.2f} m {pg_w_i - m_right:.2f} {m_bottom + 14:.2f} l S")
            _pdf_draw_slot_line(hdr_cmds, m_bottom + 2.0, sub_pn(fl_u), sub_pn(fc_u), sub_pn(fr_u), pg_w_i)
        stream_str = "\n".join(hdr_cmds + cmds)
        final_streams.append((stream_str.encode("ascii"), pg_w_i, pg_h_i))

    # 组装标准 PDF 1.4 对象表
    objects: list[bytes] = []

    def _add_obj(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    # 1: Catalog, 2: Pages, 3: Type0 CJK Font (/F1), 4: CIDFont, 5: FontDescriptor
    # 6: Type1 Helvetica (/F2), 7: Type1 Helvetica-Bold (/F3), 8: Type1 Courier (/F4)
    _add_obj(b"<< /Type /Catalog /Pages 2 0 R >>")
    _add_obj(b"")  # 占位，稍后回填 Pages
    _add_obj(b"<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>")
    _add_obj(
        b"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light "
        b"/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> "
        b"/FontDescriptor 5 0 R /DW 1000 >>"
    )
    _add_obj(
        b"<< /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [-250 -250 1000 1000] "
        b"/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>"
    )
    f2_id = _add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    f3_id = _add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
    f4_id = _add_obj(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>")

    img_xobj_refs: list[str] = []
    for item in pdf_images:
        img_name, jw, jh, img_stream = item[0], item[1], item[2], item[3]
        pdf_flt = item[4] if len(item) > 4 else "/DCTDecode"
        img_obj_id = _add_obj(
            f"<< /Type /XObject /Subtype /Image /Width {jw} /Height {jh} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter {pdf_flt} /Length {len(img_stream)} >>\nstream\n".encode("ascii")
            + img_stream
            + b"\nendstream"
        )
        img_xobj_refs.append(f"/{img_name} {img_obj_id} 0 R")
    xobj_dict = f" /XObject << {' '.join(img_xobj_refs)} >>" if img_xobj_refs else ""

    page_obj_ids: list[int] = []
    for raw_stream, pg_w_i, pg_h_i in final_streams:
        comp = zlib.compress(raw_stream, level=6)
        s_id = _add_obj(f"<< /Length {len(comp)} /Filter /FlateDecode >>\nstream\n".encode("ascii") + comp + b"\nendstream")
        p_id = _add_obj(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pg_w_i:.2f} {pg_h_i:.2f}] "
            f"/Resources << /Font << /F1 3 0 R /F2 {f2_id} 0 R /F3 {f3_id} 0 R /F4 {f4_id} 0 R >>{xobj_dict} >> /Contents {s_id} 0 R >>".encode("ascii")
        )
        page_obj_ids.append(p_id)

    kids_str = " ".join(f"{pid} 0 R" for pid in page_obj_ids)
    objects[1] = f"<< /Type /Pages /Kids [{kids_str}] /Count {len(page_obj_ids)} >>".encode("ascii")

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = [0]
    for idx, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{idx} 0 obj\n".encode("ascii"))
        out.extend(obj)
        out.extend(b"\nendobj\n")

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)
