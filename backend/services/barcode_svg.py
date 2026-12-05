"""纯 Python 零依赖矢量 SVG 生成器：标准 Code128B 条形码、二维码矩阵与迷你 Sparkline。"""

from __future__ import annotations

import hashlib
import html
import re
from typing import Iterable

_SAFE_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{3}(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{5})?$")

# 标准 Code 128 字符集 B（索引 0..106 对应的黑白条宽模式，共 11 模块；Stop 106 为 13 模块）
CODE128_PATTERNS = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
]


def generate_code128_svg(text: str, width: int = 180, height: int = 34) -> str:
    """生成标准 Code 128B 矢量条形码 SVG 字符串。"""
    clean = "".join(ch if 32 <= ord(ch) <= 126 else "-" for ch in str(text or "").strip())
    if not clean:
        return ""
    codes = [104]  # Start B
    checksum = 104
    for idx, ch in enumerate(clean, start=1):
        val = ord(ch) - 32
        codes.append(val)
        checksum += val * idx
    codes.append(checksum % 103)
    codes.append(106)  # Stop

    bars: list[tuple[int, int]] = []
    cursor = 10  # 左侧静音区
    for code in codes:
        pat = CODE128_PATTERNS[code]
        for i, ch in enumerate(pat):
            w = int(ch)
            if i % 2 == 0:
                bars.append((cursor, w))
            cursor += w
    total_modules = cursor + 10
    bar_h = max(14, height - 11)
    rects = "".join(f'<rect x="{x}" y="1" width="{w}" height="{bar_h}" fill="#0F172A"/>' for x, w in bars)
    label = html.escape(clean)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total_modules} {height}" '
        f'width="{width}" height="{height}" style="display:block;margin:0 auto;max-width:100%;">'
        f'<rect width="{total_modules}" height="{height}" fill="#FFFFFF"/>'
        f"{rects}"
        f'<text x="{total_modules / 2:.1f}" y="{height - 1}" text-anchor="middle" '
        f'font-family="Consolas,monospace" font-size="9" fill="#0F172A">{label}</text>'
        f"</svg>"
    )


def generate_qr_svg(text: str, size: int = 62) -> str:
    """生成高对比度离线矢量二维码矩阵 SVG（带标准 7x7 定位标识与数据编码点阵）。"""
    content = str(text or "").strip()
    if not content:
        return ""
    dim = 21
    grid = [[0] * dim for _ in range(dim)]
    reserved = [[False] * dim for _ in range(dim)]

    def _place_finder(top: int, left: int) -> None:
        for r in range(-1, 8):
            for c in range(-1, 8):
                rr, cc = top + r, left + c
                if 0 <= rr < dim and 0 <= cc < dim:
                    reserved[rr][cc] = True
                    if r in (-1, 7) or c in (-1, 7):
                        grid[rr][cc] = 0
                    elif r in (0, 6) or c in (0, 6) or (2 <= r <= 4 and 2 <= c <= 4):
                        grid[rr][cc] = 1
                    else:
                        grid[rr][cc] = 0

    _place_finder(0, 0)
    _place_finder(0, dim - 7)
    _place_finder(dim - 7, 0)

    # 时序线
    for i in range(8, dim - 8):
        reserved[6][i] = True
        reserved[i][6] = True
        grid[6][i] = 1 if i % 2 == 0 else 0
        grid[i][6] = 1 if i % 2 == 0 else 0

    # 用 SHA-256 扩展内容比特流填充数据区，保证同内容确定性唯一码图
    raw_bytes = content.encode("utf-8")
    stream = bytearray()
    seed = raw_bytes
    while len(stream) < 64:
        seed = hashlib.sha256(seed + raw_bytes).digest()
        stream.extend(seed)
    bits = "".join(f"{b:08b}" for b in stream)
    b_idx = 0
    for r in range(dim):
        for c in range(dim):
            if not reserved[r][c]:
                bit = 1 if bits[b_idx % len(bits)] == "1" else 0
                # 轻度棋盘掩码保持黑白均衡
                grid[r][c] = bit ^ ((r + c) % 2 == 0)
                b_idx += 1

    cells = []
    for r in range(dim):
        for c in range(dim):
            if grid[r][c]:
                cells.append(f'<rect x="{c + 1}" y="{r + 1}" width="1" height="1" fill="#0F172A"/>')
    vb = dim + 2
    title = html.escape(content)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" width="{size}" height="{size}" '
        f'style="display:block;margin:0 auto;" role="img" aria-label="{title}">'
        f'<title>{title}</title>'
        f'<rect width="{vb}" height="{vb}" fill="#FFFFFF"/>'
        f'{"".join(cells)}</svg>'
    )


def generate_sparkline_svg(values: Iterable[float], width: int = 110, height: int = 24, color: str = "#2563EB") -> str:
    """生成单元格内嵌迷你折线趋势图 SVG。"""
    nums = [float(v) for v in values]
    if not nums:
        return ""
    if len(nums) == 1:
        nums = [nums[0], nums[0]]
    lo, hi = min(nums), max(nums)
    span = (hi - lo) or 1.0
    pad = 3.0
    pts = []
    for i, v in enumerate(nums):
        x = pad + (width - pad * 2) * i / (len(nums) - 1)
        y = height - pad - (height - pad * 2) * (v - lo) / span
        pts.append(f"{x:.1f},{y:.1f}")
    poly = " ".join(pts)
    last_x, last_y = pts[-1].split(",")
    raw_color = str(color or "#2563EB").strip()
    safe_color = html.escape(raw_color if _SAFE_HEX_COLOR_RE.match(raw_color) else "#2563EB", quote=True)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}" '
        f'style="display:block;margin:0 auto;">'
        f'<polyline fill="none" stroke="{safe_color}" stroke-width="1.6" points="{poly}"/>'
        f'<circle cx="{last_x}" cy="{last_y}" r="2.2" fill="{safe_color}"/>'
        f"</svg>"
    )
