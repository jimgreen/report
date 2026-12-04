"""Word / WPS 全量 8 大类 148 种标准预设矢量形状单一真源（Single Source of Truth）。

设计说明：
- 覆盖 Word / WPS「插入 -> 形状」面板 8 大分类（线条 10 / 矩形 9 / 基本形状 38 / 箭头总汇 27 /
  公式形状 6 / 流程图 28 / 星与旗帜 16 / 标注 14），合计 148 种标准预设形状；
- 100% 向下兼容既有 30 种 shapeType ID；
- 每个形状同时提供：
  1) 官方 OOXML DrawingML `a:prstGeom` 名称（`prst`），用于 DOCX 原生 `<wps:wsp>` 无损导出；
  2) `0..100` 归一化坐标系下的 SVG `paths`（`d` + `fill`），供前端 `doc_shapes.js` 与后端 HTML 导出 1:1 渲染；
  3) 归一化多边形/折线采样点 `poly`，供后端纯 Python 矢量 PDF 导出直接写入 PDF 路径指令。
"""

from __future__ import annotations

import html
import math
from typing import Any


def _fmt(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".")


def _poly_path(pts: list[tuple[float, float]], closed: bool = True, fill: bool = True) -> dict[str, Any]:
    if not pts:
        return {"d": "", "fill": fill, "poly": [], "closed": closed}
    head = f"M{_fmt(pts[0][0])},{_fmt(pts[0][1])}"
    body = " ".join(f"L{_fmt(x)},{_fmt(y)}" for x, y in pts[1:])
    d = f"{head} {body}" + (" Z" if closed else "")
    return {
        "d": d,
        "fill": fill if closed else False,
        "poly": [[round(x, 1), round(y, 1)] for x, y in pts],
        "closed": closed,
    }


def _regular_polygon(n: int, start_deg: float = -90.0, rx: float = 48.0, ry: float = 48.0, cx: float = 50.0, cy: float = 50.0) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(n):
        ang = math.radians(start_deg + i * 360.0 / n)
        pts.append((cx + rx * math.cos(ang), cy + ry * math.sin(ang)))
    return pts


def _star_polygon(n: int, inner_ratio: float = 0.44, rx: float = 48.0, ry: float = 48.0, cx: float = 50.0, cy: float = 50.0) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for k in range(n * 2):
        ang = -math.pi / 2.0 + k * math.pi / n
        r_x = rx if k % 2 == 0 else rx * inner_ratio
        r_y = ry if k % 2 == 0 else ry * inner_ratio
        pts.append((cx + r_x * math.cos(ang), cy + r_y * math.sin(ang)))
    return pts


def _arc_pts(cx: float, cy: float, rx: float, ry: float, deg0: float, deg1: float, steps: int = 16) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for i in range(steps + 1):
        ang = math.radians(deg0 + (deg1 - deg0) * (i / float(steps)))
        out.append((cx + rx * math.cos(ang), cy + ry * math.sin(ang)))
    return out


def _rect_corners(tl: str = "s", tr: str = "s", br: str = "s", bl: str = "s", c: float = 18.0) -> list[tuple[float, float]]:
    """生成 9 种 Word 矩形变体（s=直角, k=切角, r=圆角近似）。"""
    x0, y0, x1, y1 = 2.0, 2.0, 98.0, 98.0
    pts: list[tuple[float, float]] = []

    def add_corner(kind: str, cx: float, cy: float, a0: float, a1: float, p_sharp: tuple[float, float], p_in: tuple[float, float], p_out: tuple[float, float]) -> None:
        if kind == "s":
            pts.append(p_sharp)
        elif kind == "k":
            pts.append(p_in)
            pts.append(p_out)
        else:
            pts.extend(_arc_pts(cx, cy, c, c, a0, a1, 5))

    add_corner(tl, x0 + c, y0 + c, 180, 270, (x0, y0), (x0, y0 + c), (x0 + c, y0))
    add_corner(tr, x1 - c, y0 + c, 270, 360, (x1, y0), (x1 - c, y0), (x1, y0 + c))
    add_corner(br, x1 - c, y1 - c, 0, 90, (x1, y1), (x1, y1 - c), (x1 - c, y1))
    add_corner(bl, x0 + c, y1 - c, 90, 180, (x0, y1), (x0 + c, y1), (x0, y1 - c))
    return pts


def _rotate_pts(pts: list[tuple[float, float]], deg: float) -> list[tuple[float, float]]:
    rad = math.radians(deg)
    cs, sn = math.cos(rad), math.sin(rad)
    return [(50.0 + (x - 50.0) * cs - (y - 50.0) * sn, 50.0 + (x - 50.0) * sn + (y - 50.0) * cs) for x, y in pts]


def _flip_x(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return [(100.0 - x, y) for x, y in pts]


def _flip_y(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return [(x, 100.0 - y) for x, y in pts]


def _s(
    sid: str,
    name: str,
    prst: str,
    paths: list[dict[str, Any]],
    def_w: int = 150,
    def_h: int = 90,
    line_only: bool = False,
    arrow_start: bool = False,
    arrow_end: bool = False,
) -> dict[str, Any]:
    return {
        "id": sid,
        "name": name,
        "prst": prst,
        "defW": def_w,
        "defH": def_h,
        "lineOnly": line_only,
        "arrowStart": arrow_start,
        "arrowEnd": arrow_end,
        "paths": paths,
    }


def _build_catalog() -> list[dict[str, Any]]:
    # 基础复用顶点
    p_arrow_r = [(2, 28), (66, 28), (66, 4), (98, 50), (66, 96), (66, 72), (2, 72)]
    p_arrow_l = _flip_x(p_arrow_r)
    p_arrow_u = _rotate_pts(p_arrow_r, -90)
    p_arrow_d = _rotate_pts(p_arrow_r, 90)
    p_arrow_lr = [(2, 50), (24, 6), (24, 30), (76, 30), (76, 6), (98, 50), (76, 94), (76, 70), (24, 70), (24, 94)]
    p_arrow_ud = _rotate_pts(p_arrow_lr, 90)
    p_quad_arrow = [
        (50, 2), (66, 20), (58, 20), (58, 42), (80, 42), (80, 34), (98, 50), (80, 66), (80, 58),
        (58, 58), (58, 80), (66, 80), (50, 98), (34, 80), (42, 80), (42, 58), (20, 58), (20, 66),
        (2, 50), (20, 34), (20, 42), (42, 42), (42, 20), (34, 20),
    ]
    p_lru_arrow = [
        (50, 2), (68, 24), (58, 24), (58, 56), (78, 56), (78, 46), (98, 66), (78, 86), (78, 76),
        (22, 76), (22, 86), (2, 66), (22, 46), (22, 56), (42, 56), (42, 24), (32, 24),
    ]
    p_callout_r = [(2, 8), (66, 8), (66, 36), (82, 36), (82, 22), (98, 50), (82, 78), (82, 64), (66, 64), (66, 92), (2, 92)]
    p_callout_l = _flip_x(p_callout_r)
    p_callout_u = _rotate_pts(p_callout_r, -90)
    p_callout_d = _rotate_pts(p_callout_r, 90)
    p_callout_lr = [
        (22, 10), (78, 10), (78, 38), (86, 38), (86, 26), (98, 50), (86, 74), (86, 62), (78, 62), (78, 90),
        (22, 90), (22, 62), (14, 62), (14, 74), (2, 50), (14, 26), (14, 38), (22, 38),
    ]
    p_callout_quad = [
        (24, 24), (42, 24), (42, 14), (34, 14), (50, 2), (66, 14), (58, 14), (58, 24), (76, 24),
        (76, 42), (86, 42), (86, 34), (98, 50), (86, 66), (86, 58), (76, 58), (76, 76),
        (58, 76), (58, 86), (66, 86), (50, 98), (34, 86), (42, 86), (42, 76), (24, 76),
        (24, 58), (14, 58), (14, 66), (2, 50), (14, 34), (14, 42), (24, 42),
    ]

    ellipse_pts = _arc_pts(50, 50, 48, 48, 0, 360, 28)
    cloud_pts = [
        (24, 78), (12, 74), (6, 60), (10, 44), (22, 36), (26, 20), (42, 12), (58, 14),
        (68, 24), (82, 24), (92, 36), (94, 54), (88, 70), (76, 78), (62, 82), (42, 82),
    ]
    heart_pts = [
        (50, 92), (18, 64), (6, 42), (8, 24), (20, 12), (36, 12), (50, 26),
        (64, 12), (80, 12), (92, 24), (94, 42), (82, 64),
    ]
    wave_pts = [
        (2, 22), (18, 8), (34, 14), (50, 24), (66, 34), (82, 36), (98, 22),
        (98, 78), (82, 92), (66, 86), (50, 76), (34, 66), (18, 64), (2, 78),
    ]
    dwave_pts = [
        (2, 24), (14, 10), (26, 24), (38, 36), (50, 24), (62, 10), (74, 24), (86, 36), (98, 24),
        (98, 76), (86, 90), (74, 76), (62, 64), (50, 76), (38, 90), (26, 76), (14, 64), (2, 76),
    ]
    doc_pts = [(4, 6), (96, 6), (96, 78), (74, 70), (50, 84), (26, 94), (4, 84)]
    curved_r_arrow = [(8, 14), (32, 14), (52, 22), (68, 38), (74, 58), (88, 58), (64, 92), (36, 58), (50, 58), (44, 40), (28, 30), (8, 28)]
    curved_l_arrow = _flip_x(curved_r_arrow)
    curved_u_arrow = _rotate_pts(curved_r_arrow, -90)
    curved_d_arrow = _rotate_pts(curved_r_arrow, 90)

    # 1. 线条（10 种）
    g_lines = {
        "group": "线条",
        "items": [
            _s("line", "直线", "line", [_poly_path([(4, 50), (96, 50)], False, False)], 180, 24, True),
            _s("line_arrow", "箭头线", "line", [_poly_path([(4, 50), (92, 50)], False, False)], 180, 26, True, False, True),
            _s("line_arrow_both", "双向箭头线", "line", [_poly_path([(8, 50), (92, 50)], False, False)], 180, 26, True, True, True),
            _s("elbow", "肘形连接符", "bentConnector3", [_poly_path([(4, 14), (50, 14), (50, 86), (96, 86)], False, False)], 160, 80, True),
            _s("elbow_arrow", "肘形箭头连接符", "bentConnector3", [_poly_path([(4, 14), (50, 14), (50, 86), (92, 86)], False, False)], 160, 80, True, False, True),
            _s("elbow_arrow_both", "肘形双箭头连接符", "bentConnector3", [_poly_path([(8, 14), (50, 14), (50, 86), (92, 86)], False, False)], 160, 80, True, True, True),
            _s("curve", "曲线连接符", "curvedConnector3", [{"d": "M4,86 C52,86 48,14 96,14", "fill": False, "poly": [[4, 86], [28, 80], [50, 50], [72, 20], [96, 14]], "closed": False}], 160, 64, True),
            _s("curve_arrow", "曲线箭头连接符", "curvedConnector3", [{"d": "M4,86 C52,86 48,14 92,14", "fill": False, "poly": [[4, 86], [28, 80], [50, 50], [72, 20], [92, 14]], "closed": False}], 160, 64, True, False, True),
            _s("curve_arrow_both", "曲线双箭头连接符", "curvedConnector3", [{"d": "M8,86 C52,86 48,14 92,14", "fill": False, "poly": [[8, 86], [28, 80], [50, 50], [72, 20], [92, 14]], "closed": False}], 160, 64, True, True, True),
            _s("arc_line", "弧形线", "arc", [{"d": "M8,86 Q50,6 92,86", "fill": False, "poly": [[8, 86], [28, 42], [50, 26], [72, 42], [92, 86]], "closed": False}], 150, 64, True),
        ],
    }

    # 2. 矩形（9 种）
    g_rects = {
        "group": "矩形",
        "items": [
            _s("rect", "矩形", "rect", [_poly_path(_rect_corners("s", "s", "s", "s"))], 180, 84),
            _s("round_rect", "圆角矩形", "roundRect", [_poly_path(_rect_corners("r", "r", "r", "r"))], 180, 84),
            _s("snip1_rect", "剪去单角的矩形", "snip1Rect", [_poly_path(_rect_corners("s", "k", "s", "s"))], 180, 84),
            _s("snip2_same_rect", "剪去同侧角的矩形", "snip2SameRect", [_poly_path(_rect_corners("k", "k", "s", "s"))], 180, 84),
            _s("snip2_diag_rect", "剪去对角的矩形", "snip2DiagRect", [_poly_path(_rect_corners("k", "s", "k", "s"))], 180, 84),
            _s("snip_round_rect", "单剪单圆角矩形", "snipRoundRect", [_poly_path(_rect_corners("r", "k", "s", "s"))], 180, 84),
            _s("round1_rect", "单圆角矩形", "round1Rect", [_poly_path(_rect_corners("s", "r", "s", "s"))], 180, 84),
            _s("round2_same_rect", "同侧圆角矩形", "round2SameRect", [_poly_path(_rect_corners("r", "r", "s", "s"))], 180, 84),
            _s("round2_diag_rect", "对角圆角矩形", "round2DiagRect", [_poly_path(_rect_corners("r", "s", "r", "s"))], 180, 84),
        ],
    }

    # 3. 基本形状（38 种）
    g_basic = {
        "group": "基本形状",
        "items": [
            _s("text_box_shape", "文本框形状", "rect", [_poly_path([(2, 2), (98, 2), (98, 98), (2, 98)]), _poly_path([(16, 30), (84, 30)], False, False), _poly_path([(16, 52), (76, 52)], False, False), _poly_path([(16, 74), (62, 74)], False, False)], 180, 84),
            _s("ellipse", "椭圆 / 圆形", "ellipse", [_poly_path(ellipse_pts)], 150, 96),
            _s("triangle", "等腰三角形", "triangle", [_poly_path([(50, 4), (96, 96), (4, 96)])], 130, 104),
            _s("right_triangle", "直角三角形", "rtTriangle", [_poly_path([(4, 4), (96, 96), (4, 96)])], 130, 104),
            _s("parallelogram", "平行四边形", "parallelogram", [_poly_path([(20, 4), (96, 4), (80, 96), (4, 96)])], 170, 80),
            _s("trapezoid", "梯形", "trapezoid", [_poly_path([(18, 4), (82, 4), (96, 96), (4, 96)])], 170, 80),
            _s("diamond", "菱形", "diamond", [_poly_path([(50, 4), (96, 50), (50, 96), (4, 50)])], 140, 96),
            _s("pentagon", "正五边形", "pentagon", [_poly_path(_regular_polygon(5))], 130, 120),
            _s("hexagon", "六边形", "hexagon", [_poly_path([(22, 4), (78, 4), (96, 50), (78, 96), (22, 96), (4, 50)])], 150, 92),
            _s("heptagon", "七边形", "heptagon", [_poly_path(_regular_polygon(7))], 130, 120),
            _s("octagon", "八边形", "octagon", [_poly_path(_regular_polygon(8, -67.5))], 130, 120),
            _s("decagon", "十边形", "decagon", [_poly_path(_regular_polygon(10))], 130, 120),
            _s("dodecagon", "十二边形", "dodecagon", [_poly_path(_regular_polygon(12))], 130, 120),
            _s("pie", "饼形", "pie", [_poly_path([(50, 50), *_arc_pts(50, 50, 46, 46, 0, 270, 20)])], 120, 120),
            _s("chord", "弦形", "chord", [_poly_path(_arc_pts(50, 50, 46, 46, 20, 250, 20))], 120, 120),
            _s("teardrop", "泪滴形", "teardrop", [_poly_path([(94, 6), *_arc_pts(48, 52, 44, 44, 0, 270, 18)])], 120, 120),
            _s("frame", "空心框架", "frame", [_poly_path([(4, 4), (96, 4), (96, 96), (4, 96)]), _poly_path([(20, 20), (80, 20), (80, 80), (20, 80)], True, False)], 150, 96),
            _s("half_frame", "半闭框", "halfFrame", [_poly_path([(4, 4), (96, 4), (76, 24), (24, 24), (24, 76), (4, 96)])], 140, 100),
            _s("corner_l", "L 形", "corner", [_poly_path([(4, 4), (32, 4), (32, 68), (96, 68), (96, 96), (4, 96)])], 130, 110),
            _s("diag_stripe", "斜条纹", "diagStripe", [_poly_path([(4, 52), (52, 4), (96, 4), (4, 96)])], 140, 100),
            _s("cross", "十字形", "plus", [_poly_path([(33, 4), (67, 4), (67, 33), (96, 33), (96, 67), (67, 67), (67, 96), (33, 96), (33, 67), (4, 67), (4, 33), (33, 33)])], 100, 100),
            _s("donut", "同心圆 / 圆环", "donut", [_poly_path(ellipse_pts), _poly_path(_arc_pts(50, 50, 24, 24, 0, 360, 20), True, False)], 120, 120),
            _s("no_smoking", "禁止符", "noSmoking", [_poly_path(ellipse_pts), _poly_path(_arc_pts(50, 50, 32, 32, 0, 360, 20), True, False), _poly_path([(24, 24), (76, 76)], False, False)], 120, 120),
            _s("cube", "立方体", "cube", [_poly_path([(4, 24), (24, 4), (96, 4), (96, 76), (76, 96), (4, 96)]), _poly_path([(4, 24), (76, 24), (96, 4)], False, False), _poly_path([(76, 24), (76, 96)], False, False)], 130, 116),
            _s("cylinder", "圆柱形", "can", [_poly_path([(6, 18), *_arc_pts(50, 18, 44, 14, 180, 360, 12), (94, 82), *_arc_pts(50, 82, 44, 14, 0, 180, 12)]), _poly_path(_arc_pts(50, 18, 44, 14, 0, 360, 18), True, False)], 116, 116),
            _s("folded_corner", "折角形", "foldedCorner", [_poly_path([(4, 4), (96, 4), (96, 74), (74, 96), (4, 96)]), _poly_path([(74, 96), (74, 74), (96, 74)], False, False)], 150, 96),
            _s("smiley_face", "笑脸", "smileyFace", [_poly_path(ellipse_pts), _poly_path(_arc_pts(34, 38, 4, 4, 0, 360, 8), True, False), _poly_path(_arc_pts(66, 38, 4, 4, 0, 360, 8), True, False), _poly_path(_arc_pts(50, 54, 22, 18, 20, 160, 12), False, False)], 120, 120),
            _s("heart", "心形", "heart", [_poly_path(heart_pts)], 120, 114),
            _s("lightning_bolt", "闪电", "lightningBolt", [_poly_path([(38, 4), (74, 4), (54, 40), (78, 40), (26, 96), (42, 54), (20, 54)])], 110, 120),
            _s("sun", "太阳", "sun", [_poly_path(_star_polygon(12, 0.72, 46, 46)), _poly_path(_arc_pts(50, 50, 26, 26, 0, 360, 18), True, False)], 120, 120),
            _s("moon", "新月", "moon", [_poly_path([*_arc_pts(54, 50, 44, 46, 240, 120, 16), *_arc_pts(72, 50, 34, 40, 125, 235, 12)])], 110, 120),
            _s("cloud", "云形", "cloud", [_poly_path(cloud_pts)], 170, 100),
            _s("arc_basic", "弧形", "arc", [_poly_path(_arc_pts(50, 92, 46, 84, 180, 360, 18), False, False)], 150, 76, True),
            _s("bracket_pair", "双中括号", "bracketPair", [_poly_path([(24, 6), (8, 6), (8, 94), (24, 94)], False, False), _poly_path([(76, 6), (92, 6), (92, 94), (76, 94)], False, False)], 160, 90),
            _s("brace_pair", "双大括号", "bracePair", [_poly_path([(24, 6), (14, 12), (14, 44), (6, 50), (14, 56), (14, 88), (24, 94)], False, False), _poly_path([(76, 6), (86, 12), (86, 44), (94, 50), (86, 56), (86, 88), (76, 94)], False, False)], 160, 90),
            _s("left_bracket", "左中括号", "leftBracket", [_poly_path([(72, 6), (28, 6), (28, 94), (72, 94)], False, False)], 46, 110, True),
            _s("right_bracket", "右中括号", "rightBracket", [_poly_path([(28, 6), (72, 6), (72, 94), (28, 94)], False, False)], 46, 110, True),
            _s("left_brace", "左大括号", "leftBrace", [_poly_path([(72, 6), (48, 12), (48, 44), (24, 50), (48, 56), (48, 88), (72, 94)], False, False)], 46, 110, True),
            _s("right_brace", "右大括号", "rightBrace", [_poly_path([(28, 6), (52, 12), (52, 44), (76, 50), (52, 56), (52, 88), (28, 94)], False, False)], 46, 110, True),
        ],
    }

    # 4. 箭头总汇（27 种）
    g_arrows = {
        "group": "箭头总汇",
        "items": [
            _s("arrow_right", "右箭头", "rightArrow", [_poly_path(p_arrow_r)], 180, 68),
            _s("arrow_left", "左箭头", "leftArrow", [_poly_path(p_arrow_l)], 180, 68),
            _s("arrow_up", "上箭头", "upArrow", [_poly_path(p_arrow_u)], 84, 130),
            _s("arrow_down", "下箭头", "downArrow", [_poly_path(p_arrow_d)], 84, 130),
            _s("arrow_both", "左右双向箭头", "leftRightArrow", [_poly_path(p_arrow_lr)], 200, 68),
            _s("arrow_up_down", "上下双向箭头", "upDownArrow", [_poly_path(p_arrow_ud)], 84, 140),
            _s("arrow_quad", "十字箭头", "quadArrow", [_poly_path(p_quad_arrow)], 120, 120),
            _s("arrow_left_right_up", "左右上箭头", "leftRightUpArrow", [_poly_path(p_lru_arrow)], 150, 110),
            _s("arrow_bent_up", "直角上折箭头", "bentUpArrow", [_poly_path([(4, 70), (62, 70), (62, 30), (48, 30), (74, 4), (96, 30), (82, 30), (82, 90), (4, 90)])], 140, 110),
            _s("arrow_uturn", "U 形箭头", "uturnArrow", [_poly_path([(10, 94), (10, 34), (24, 10), (56, 10), (74, 34), (74, 62), (90, 62), (62, 94), (34, 62), (50, 62), (50, 36), (34, 36), (34, 94)])], 130, 110),
            _s("arrow_left_up", "直角双向箭头", "leftUpArrow", [_poly_path([(68, 4), (94, 28), (78, 28), (78, 78), (28, 78), (28, 94), (4, 68), (28, 42), (28, 58), (58, 58), (58, 28), (42, 28)])], 130, 120),
            _s("arrow_bent", "折弯右箭头", "bentArrow", [_poly_path([(8, 94), (8, 36), (62, 36), (62, 16), (96, 48), (62, 80), (62, 60), (32, 60), (32, 94)])], 140, 110),
            _s("arrow_curved_right", "弯曲右箭头", "curvedRightArrow", [_poly_path(curved_r_arrow)], 140, 100),
            _s("arrow_curved_left", "弯曲左箭头", "curvedLeftArrow", [_poly_path(curved_l_arrow)], 140, 100),
            _s("arrow_curved_up", "弯曲上箭头", "curvedUpArrow", [_poly_path(curved_u_arrow)], 110, 130),
            _s("arrow_curved_down", "弯曲下箭头", "curvedDownArrow", [_poly_path(curved_d_arrow)], 110, 130),
            _s("arrow_striped_right", "条纹右箭头", "stripedRightArrow", [_poly_path([(4, 28), (12, 28), (12, 72), (4, 72)]), _poly_path([(18, 28), (28, 28), (28, 72), (18, 72)]), _poly_path([(34, 28), (68, 28), (68, 6), (98, 50), (68, 94), (68, 72), (34, 72)])], 180, 68),
            _s("arrow_notched_right", "燕尾形右箭头", "notchedRightArrow", [_poly_path([(4, 26), (68, 26), (68, 6), (98, 50), (68, 94), (68, 74), (4, 74), (18, 50)])], 180, 68),
            _s("arrow_pentagon", "五边形箭头", "homePlate", [_poly_path([(4, 12), (76, 12), (98, 50), (76, 88), (4, 88)])], 180, 72),
            _s("chevron", "V 形燕尾箭头", "chevron", [_poly_path([(4, 10), (76, 10), (98, 50), (76, 90), (4, 90), (26, 50)])], 180, 68),
            _s("arrow_callout_right", "右箭头标注", "rightArrowCallout", [_poly_path(p_callout_r)], 180, 88),
            _s("arrow_callout_left", "左箭头标注", "leftArrowCallout", [_poly_path(p_callout_l)], 180, 88),
            _s("arrow_callout_up", "上箭头标注", "upArrowCallout", [_poly_path(p_callout_u)], 150, 110),
            _s("arrow_callout_down", "下箭头标注", "downArrowCallout", [_poly_path(p_callout_d)], 150, 110),
            _s("arrow_callout_lr", "左右箭头标注", "leftRightArrowCallout", [_poly_path(p_callout_lr)], 200, 88),
            _s("arrow_callout_quad", "十字箭头标注", "quadArrowCallout", [_poly_path(p_callout_quad)], 150, 130),
            _s("arrow_circular", "圆弧循环箭头", "circularArrow", [_poly_path([*_arc_pts(50, 50, 44, 44, 210, 20, 16), (96, 72), (76, 76), (78, 54), *_arc_pts(50, 50, 26, 26, 20, 210, 14)])], 120, 120),
        ],
    }

    # 5. 公式形状（6 种）
    g_math = {
        "group": "公式形状",
        "items": [
            _s("math_plus", "加号", "mathPlus", [_poly_path([(38, 8), (62, 8), (62, 38), (92, 38), (92, 62), (62, 62), (62, 92), (38, 92), (38, 62), (8, 62), (8, 38), (38, 38)])], 96, 96),
            _s("math_minus", "减号", "mathMinus", [_poly_path([(8, 38), (92, 38), (92, 62), (8, 62)])], 110, 72),
            _s("math_multiply", "乘号", "mathMultiply", [_poly_path(_rotate_pts([(38, 8), (62, 8), (62, 38), (92, 38), (92, 62), (62, 62), (62, 92), (38, 92), (38, 62), (8, 62), (8, 38), (38, 38)], 45))], 96, 96),
            _s("math_divide", "除号", "mathDivide", [_poly_path([(8, 40), (92, 40), (92, 60), (8, 60)]), _poly_path(_arc_pts(50, 20, 10, 10, 0, 360, 12)), _poly_path(_arc_pts(50, 80, 10, 10, 0, 360, 12))], 96, 96),
            _s("math_equal", "等号", "mathEqual", [_poly_path([(8, 22), (92, 22), (92, 42), (8, 42)]), _poly_path([(8, 58), (92, 58), (92, 78), (8, 78)])], 110, 80),
            _s("math_not_equal", "不等号", "mathNotEqual", [_poly_path([(8, 22), (92, 22), (92, 42), (8, 42)]), _poly_path([(8, 58), (92, 58), (92, 78), (8, 78)]), _poly_path([(66, 6), (80, 12), (34, 94), (20, 88)])], 110, 90),
        ],
    }

    # 6. 流程图（28 种 ISO 5807 全集）
    g_flow = {
        "group": "流程图",
        "items": [
            _s("flow_step", "流程：过程", "flowChartProcess", [_poly_path([(4, 8), (96, 8), (96, 92), (4, 92)])], 170, 76),
            _s("flow_alt_process", "流程：可选过程", "flowChartAlternateProcess", [_poly_path(_rect_corners("r", "r", "r", "r", 14.0))], 170, 76),
            _s("flow_decision", "流程：判断", "flowChartDecision", [_poly_path([(50, 4), (96, 50), (50, 96), (4, 50)])], 148, 96),
            _s("flow_data", "流程：数据", "flowChartInputOutput", [_poly_path([(20, 8), (96, 8), (80, 92), (4, 92)])], 170, 76),
            _s("flow_process", "流程：预定义过程", "flowChartPredefinedProcess", [_poly_path([(4, 8), (96, 8), (96, 92), (4, 92)]), _poly_path([(18, 8), (18, 92)], False, False), _poly_path([(82, 8), (82, 92)], False, False)], 170, 76),
            _s("flow_internal_storage", "流程：内部存储", "flowChartInternalStorage", [_poly_path([(4, 8), (96, 8), (96, 92), (4, 92)]), _poly_path([(20, 8), (20, 92)], False, False), _poly_path([(4, 26), (96, 26)], False, False)], 150, 90),
            _s("flow_document", "流程：文档", "flowChartDocument", [_poly_path(doc_pts)], 160, 90),
            _s("flow_multidocument", "流程：多文档", "flowChartMultidocument", [_poly_path([(14, 4), (96, 4), (96, 70), (84, 70), (84, 16), (14, 16)]), _poly_path([(4, 16), (84, 16), (84, 80), (64, 74), (44, 86), (24, 94), (4, 84)])], 164, 94),
            _s("flow_terminator", "流程：终止 / 起止端", "flowChartTerminator", [_poly_path(_rect_corners("r", "r", "r", "r", 42.0))], 160, 64),
            _s("flow_preparation", "流程：准备", "flowChartPreparation", [_poly_path([(20, 8), (80, 8), (96, 50), (80, 92), (20, 92), (4, 50)])], 160, 80),
            _s("flow_manual_input", "流程：手动输入", "flowChartManualInput", [_poly_path([(4, 28), (96, 8), (96, 92), (4, 92)])], 160, 84),
            _s("flow_manual_op", "流程：手动操作", "flowChartManualOperation", [_poly_path([(4, 8), (96, 8), (80, 92), (20, 92)])], 160, 84),
            _s("flow_connector", "流程：连接", "flowChartConnector", [_poly_path(ellipse_pts)], 76, 76),
            _s("flow_offpage", "流程：离页连接", "flowChartOffpageConnector", [_poly_path([(4, 4), (96, 4), (96, 62), (50, 96), (4, 62)])], 100, 100),
            _s("flow_punched_card", "流程：卡片", "flowChartPunchedCard", [_poly_path([(24, 4), (96, 4), (96, 96), (4, 96), (4, 24)])], 150, 90),
            _s("flow_punched_tape", "流程：穿孔带", "flowChartPunchedTape", [_poly_path(wave_pts)], 160, 84),
            _s("flow_summing", "流程：汇总连接", "flowChartSummingJunction", [_poly_path(ellipse_pts), _poly_path([(16, 16), (84, 84)], False, False), _poly_path([(84, 16), (16, 84)], False, False)], 90, 90),
            _s("flow_or", "流程：或者", "flowChartOr", [_poly_path(ellipse_pts), _poly_path([(50, 2), (50, 98)], False, False), _poly_path([(2, 50), (98, 50)], False, False)], 90, 90),
            _s("flow_collate", "流程：对照", "flowChartCollate", [_poly_path([(6, 6), (94, 6), (50, 50), (94, 94), (6, 94), (50, 50)])], 100, 110),
            _s("flow_sort", "流程：排序", "flowChartSort", [_poly_path([(50, 4), (96, 50), (50, 96), (4, 50)]), _poly_path([(4, 50), (96, 50)], False, False)], 110, 110),
            _s("flow_extract", "流程：摘录", "flowChartExtract", [_poly_path([(50, 6), (94, 94), (6, 94)])], 110, 100),
            _s("flow_merge", "流程：合并", "flowChartMerge", [_poly_path([(6, 6), (94, 6), (50, 94)])], 110, 100),
            _s("flow_online_storage", "流程：存储数据", "flowChartOnlineStorage", [_poly_path([*_arc_pts(24, 50, 20, 44, 90, 270, 12), (94, 6), *_arc_pts(94, 50, 16, 44, 270, 90, 12)])], 160, 84),
            _s("flow_delay", "流程：延期", "flowChartDelay", [_poly_path([(4, 6), (56, 6), *_arc_pts(56, 50, 40, 44, 270, 450, 14), (4, 94)])], 150, 84),
            _s("flow_mag_tape", "流程：顺序访问存储器", "flowChartMagneticTape", [_poly_path(ellipse_pts), _poly_path([(50, 96), (96, 96)], False, False)], 100, 100),
            _s("flow_mag_disk", "流程：磁盘数据库", "flowChartMagneticDisk", [_poly_path([(6, 18), *_arc_pts(50, 18, 44, 14, 180, 360, 12), (94, 82), *_arc_pts(50, 82, 44, 14, 0, 180, 12)]), _poly_path(_arc_pts(50, 18, 44, 14, 0, 180, 12), False, False), _poly_path(_arc_pts(50, 32, 44, 14, 0, 180, 12), False, False)], 116, 116),
            _s("flow_mag_drum", "流程：直接访问存储器", "flowChartMagneticDrum", [_poly_path([(18, 6), (82, 6), *_arc_pts(82, 50, 14, 44, 270, 450, 12), (18, 94), *_arc_pts(18, 50, 14, 44, 90, 270, 12)]), _poly_path(_arc_pts(82, 50, 14, 44, 90, 270, 12), False, False)], 160, 86),
            _s("flow_display", "流程：显示", "flowChartDisplay", [_poly_path([(24, 6), (76, 6), *_arc_pts(76, 50, 20, 44, 270, 450, 12), (24, 94), (4, 50)])], 160, 84),
        ],
    }

    # 7. 星与旗帜（16 种）
    g_stars = {
        "group": "星与旗帜",
        "items": [
            _s("explosion1", "爆炸形 1", "irregularSeal1", [_poly_path([(50, 4), (60, 26), (80, 10), (74, 34), (96, 36), (80, 52), (94, 72), (70, 70), (74, 94), (52, 76), (34, 96), (34, 72), (8, 78), (22, 56), (4, 38), (28, 36), (18, 12), (42, 26)])], 124, 116),
            _s("explosion2", "爆炸形 2", "irregularSeal2", [_poly_path(_star_polygon(14, 0.54))], 124, 116),
            _s("star4", "四角星", "star4", [_poly_path(_star_polygon(4, 0.34))], 110, 110),
            _s("star5", "五角星", "star5", [_poly_path(_star_polygon(5, 0.42))], 110, 110),
            _s("star6", "六角星", "star6", [_poly_path(_star_polygon(6, 0.52))], 110, 110),
            _s("star7", "七角星", "star7", [_poly_path(_star_polygon(7, 0.54))], 110, 110),
            _s("star8", "八角星", "star8", [_poly_path(_star_polygon(8, 0.58))], 110, 110),
            _s("star10", "十角星", "star10", [_poly_path(_star_polygon(10, 0.62))], 110, 110),
            _s("star12", "十二角星", "star12", [_poly_path(_star_polygon(12, 0.66))], 110, 110),
            _s("star16", "十六角星", "star16", [_poly_path(_star_polygon(16, 0.72))], 116, 116),
            _s("star24", "二十四角星", "star24", [_poly_path(_star_polygon(24, 0.78))], 116, 116),
            _s("star32", "三十二角星", "star32", [_poly_path(_star_polygon(32, 0.82))], 116, 116),
            _s("ribbon_up", "上卷形旗帜", "ribbon2", [_poly_path([(4, 24), (20, 24), (20, 8), (80, 8), (80, 24), (96, 24), (88, 56), (96, 88), (72, 88), (72, 72), (28, 72), (28, 88), (4, 88), (12, 56)])], 180, 74),
            _s("ribbon", "下卷形双燕尾旗帜", "ribbon", [_poly_path([(4, 12), (28, 12), (28, 28), (72, 28), (72, 12), (96, 12), (88, 44), (96, 76), (80, 76), (80, 92), (20, 92), (20, 76), (4, 76), (12, 44)])], 180, 74),
            _s("scroll_vert", "竖卷形", "verticalScroll", [_poly_path([(16, 4), (92, 4), (92, 84), (84, 96), (8, 96), (8, 16)]), _poly_path([(8, 16), (84, 16), (84, 96)], False, False)], 130, 110),
            _s("scroll_horiz", "横卷形", "horizontalScroll", [_poly_path([(4, 16), (16, 8), (96, 8), (96, 84), (84, 92), (4, 92)]), _poly_path([(16, 8), (16, 84), (96, 84)], False, False)], 160, 88),
            _s("wave", "波形旗帜", "wave", [_poly_path(wave_pts)], 170, 76),
            _s("double_wave", "双波形旗帜", "doubleWave", [_poly_path(dwave_pts)], 170, 76),
        ],
    }

    # 8. 标注（14 种）
    g_callouts = {
        "group": "标注",
        "items": [
            _s("callout_rect", "矩形标注", "wedgeRectCallout", [_poly_path([(4, 4), (96, 4), (96, 74), (42, 74), (18, 96), (26, 74), (4, 74)])], 186, 96),
            _s("callout_bubble", "圆角矩形标注", "wedgeRoundRectCallout", [_poly_path([(12, 4), (88, 4), (96, 12), (96, 66), (88, 74), (42, 74), (18, 96), (26, 74), (12, 74), (4, 66), (4, 12)])], 186, 96),
            _s("callout_ellipse", "椭圆形标注", "wedgeEllipseCallout", [_poly_path([*_arc_pts(50, 40, 46, 34, 145, 480, 22), (18, 96), (34, 70)])], 186, 96),
            _s("callout_cloud", "云形标注", "cloudCallout", [_poly_path([(x, y * 0.82) for x, y in cloud_pts]), _poly_path(_arc_pts(26, 80, 7, 6, 0, 360, 10)), _poly_path(_arc_pts(14, 92, 4, 4, 0, 360, 8))], 190, 104),
            _s("callout_line1", "线形标注 1", "borderCallout1", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_line2", "线形标注 2", "borderCallout2", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 38), (16, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_line3", "线形标注 3", "borderCallout3", [_poly_path([(32, 6), (96, 6), (96, 64), (32, 64)]), _poly_path([(32, 34), (18, 34), (18, 86), (6, 94)], False, False)], 186, 96),
            _s("callout_noborder1", "无边框线形标注 1", "callout1", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_noborder2", "无边框线形标注 2", "callout2", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 38), (16, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_noborder3", "无边框线形标注 3", "callout3", [_poly_path([(32, 6), (96, 6), (96, 64), (32, 64)]), _poly_path([(32, 34), (18, 34), (18, 86), (6, 94)], False, False)], 186, 96),
            _s("callout_accent1", "强调线标注 1", "accentCallout1", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 6), (28, 68)], False, False), _poly_path([(28, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_accent2", "强调线标注 2", "accentCallout2", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(28, 6), (28, 68)], False, False), _poly_path([(28, 38), (16, 38), (6, 92)], False, False)], 186, 96),
            _s("callout_accent3", "强调线标注 3", "accentCallout3", [_poly_path([(32, 6), (96, 6), (96, 64), (32, 64)]), _poly_path([(32, 6), (32, 64)], False, False), _poly_path([(32, 34), (18, 34), (18, 86), (6, 94)], False, False)], 186, 96),
            _s("callout_accent_border1", "双线强调框标注", "accentBorderCallout1", [_poly_path([(28, 6), (96, 6), (96, 68), (28, 68)]), _poly_path([(34, 6), (34, 68)], False, False), _poly_path([(28, 38), (6, 92)], False, False)], 186, 96),
        ],
    }

    return [g_lines, g_rects, g_basic, g_arrows, g_math, g_flow, g_stars, g_callouts]


DOC_SHAPES_GROUPS: list[dict[str, Any]] = _build_catalog()
DOC_SHAPES_FLAT: list[dict[str, Any]] = [item for grp in DOC_SHAPES_GROUPS for item in grp["items"]]
DOC_SHAPES_BY_ID: dict[str, dict[str, Any]] = {item["id"]: item for item in DOC_SHAPES_FLAT}


def get_shape_spec(shape_type: str) -> dict[str, Any]:
    return DOC_SHAPES_BY_ID.get(str(shape_type or "rect")) or DOC_SHAPES_BY_ID["rect"]


def get_shape_ooxml_prst(shape_type: str) -> str:
    return str(get_shape_spec(shape_type).get("prst") or "rect")


def get_shape_pdf_paths(shape_type: str) -> list[dict[str, Any]]:
    return list(get_shape_spec(shape_type).get("paths") or [])


def render_shape_svg_py(blk: dict[str, Any]) -> str:
    """将任意 148 种文档形状渲染为与前端 1:1 对齐的矢量 SVG（供 HTML 导出与打印预览）。"""
    spec = get_shape_spec(str(blk.get("shapeType") or "rect"))
    w = max(24.0, float(blk.get("w") or spec.get("defW") or 180))
    h = max(18.0, float(blk.get("height") or spec.get("defH") or 76))
    raw_bg = blk.get("bg")
    bg = "#EFF6FF" if raw_bg is None else str(raw_bg)
    fill = "none" if (not bg or bg in ("none", "transparent")) else html.escape(bg)
    bst = str(blk.get("borderStyle") or "solid")
    no_stroke = bst == "none" or (blk.get("borderWidth") is not None and float(blk.get("borderWidth") or 0) == 0)
    stroke = "none" if no_stroke else html.escape(str(blk.get("borderColor") or "#2563EB"))
    sw = 0.0 if no_stroke else max(1.0, float(blk.get("borderWidth") if blk.get("borderWidth") is not None else 2))
    dash = ' stroke-dasharray="6,4"' if (not no_stroke and bst == "dashed") else (' stroke-dasharray="2,3"' if (not no_stroke and bst == "dotted") else "")
    col = html.escape(str(blk.get("color") or "#1E3A8A"))
    fsz = float(blk.get("fontSize") or 13)
    rot = int(blk.get("rotate") or 0) % 360
    line_only = bool(spec.get("lineOnly"))

    mid = f"m_{spec['id']}_{abs(hash((w, h, stroke, rot))) % 100000}"
    defs = ""
    if spec.get("arrowStart") or spec.get("arrowEnd"):
        defs = (
            f'<defs>'
            f'<marker id="{mid}_e" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">'
            f'<path d="M0,0 L8,4 L0,8 z" fill="{stroke}"/></marker>'
            f'<marker id="{mid}_s" markerWidth="8" markerHeight="8" refX="1" refY="4" orient="auto" markerUnits="userSpaceOnUse">'
            f'<path d="M8,0 L0,4 L8,8 z" fill="{stroke}"/></marker>'
            f'</defs>'
        )

    parts: list[str] = []
    for idx, pth in enumerate(spec.get("paths") or []):
        d = pth.get("d") or ""
        if not d:
            continue
        p_fill = fill if (pth.get("fill") and not line_only) else "none"
        m_attr = ""
        if idx == 0:
            if spec.get("arrowStart"):
                m_attr += f' marker-start="url(#{mid}_s)"'
            if spec.get("arrowEnd"):
                m_attr += f' marker-end="url(#{mid}_e)"'
        parts.append(
            f'<path d="{d}" fill="{p_fill}" stroke="{stroke}" stroke-width="{max(1.5, sw * (100.0 / max(w, h, 40.0))):.2f}"'
            f' vector-effect="non-scaling-stroke"{dash}{m_attr}/>'
        )
    body = "".join(parts)
    if rot:
        body = f'<g transform="rotate({rot} 50 50)">{body}</g>'

    txt = str(blk.get("text") or "").strip()
    txt_svg = ""
    if txt and not line_only:
        txt_svg = (
            f'<text x="50" y="53" text-anchor="middle" font-size="{max(6.0, fsz * 100.0 / max(h, 40.0)):.1f}"'
            f' font-weight="600" fill="{col}">{html.escape(txt)}</text>'
        )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.0f}" height="{h:.0f}" viewBox="0 0 100 100" '
        f'preserveAspectRatio="none" style="display:inline-block;max-width:100%;vertical-align:middle;">'
        f'{defs}{body}{txt_svg}</svg>'
    )
