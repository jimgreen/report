"""报表动态渲染引擎 V3.0：
支持二级分组、组内小计、套打固定行数补空行、单元格数据条/趋势图标集、
数据字典、钻取、条码/二维码/迷你图、内嵌图表浮层与 Web 数据填报元数据。
"""

from __future__ import annotations

import ast
import copy
import re
import textwrap
from collections import OrderedDict
from typing import Any

from backend.services.barcode_svg import generate_code128_svg, generate_qr_svg, generate_sparkline_svg
from backend.services.datasource_service import execute_dataset_by_code, execute_datasets_parallel, resolve_dictionary
from backend.services.formula_engine import (
    FormulaEvaluator,
    check_conditional_rule,
    format_a1,
    format_custom_excel_value,
    parse_range,
    to_number,
)

BIND_FIRST_RE = re.compile(r"#\{([a-zA-Z0-9_]+)\.first\(([a-zA-Z0-9_]+)\)\}")
BIND_GROUP_RE = re.compile(r"#\{([a-zA-Z0-9_]+)\.group\(([a-zA-Z0-9_]+)\)\}")
BIND_ACROSS_RE = re.compile(r"#\{([a-zA-Z0-9_]+)\.across\(([a-zA-Z0-9_]+)\)\}")
BIND_FIELD_RE = re.compile(r"#\{([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)\}")
BIND_MEDIA_RE = re.compile(r"#\{(barcode|qrcode|sparkline|image)\(([^)]+)\)\}")
DB_FN_RE = re.compile(r"\bDB(?:SUM|AVG|MAX|MIN|COUNT)\(\s*['\"]?([a-zA-Z_][a-zA-Z0-9_]*)['\"]?", re.IGNORECASE)


def format_display_value(value: Any, fmt: str | None, hide_zero: bool = False) -> str:
    if value is None:
        return ""
    num = to_number(value)
    if hide_zero and num is not None and abs(num) < 1e-12:
        return ""
    if not fmt or fmt == "general":
        return str(value)
    if fmt == "text":
        return str(value)
    if fmt == "date":
        s = str(value).strip()
        if len(s) >= 10 and s[4:5] in ("-", "/") and s[7:8] in ("-", "/"):
            return s[:10].replace("/", "-")
        return s
    if fmt == "time":
        s = str(value).strip()
        if " " in s:
            return s.split(" ")[-1][:8]
        return s
    if num is None:
        return str(value)
    if fmt in ("int", "number0"):
        return f"{int(round(num)):,}"
    if fmt == "number1":
        return f"{num:,.1f}"
    if fmt == "number2":
        return f"{num:,.2f}"
    if fmt == "number3":
        return f"{num:,.3f}"
    if fmt == "number4":
        return f"{num:,.4f}"
    if fmt == "currency":
        return f"¥{num:,.2f}"
    if fmt == "accounting":
        return f"¥ {num:,.2f}"
    if fmt == "percent_ratio":
        return f"{num * 100:.2f}%"
    if fmt == "percent":
        return f"{num:.2f}%"
    if fmt == "scientific":
        return f"{num:.2E}"
    if fmt == "fraction":
        from fractions import Fraction
        fr = Fraction(num).limit_denominator(99)
        whole = int(num) if num >= 0 else -int(abs(num))
        rem = fr - whole
        if rem == 0:
            return str(whole)
        return f"{whole} {abs(rem.numerator)}/{rem.denominator}" if whole != 0 else f"{fr.numerator}/{fr.denominator}"
    if fmt == "special_rmb":
        from backend.services.formula_engine import number_to_rmb_upper
        return number_to_rmb_upper(num)
    if fmt == "special_zip":
        return f"{int(abs(round(num))):06d}"
    # 自定义 Excel 格式串（如 0.0"万元"、#,##0.00"元"）
    if any(ch in str(fmt) for ch in ("0", "#", "%", '"', "y", "m", "d", "E", "¥", "$", "€")):
        return format_custom_excel_value(value, str(fmt))
    return str(value)


_PY_FORMULA_HEAD_RE = re.compile(r"^=\s*(?:PY|PYTHON)\s*(?:\(|:)", re.IGNORECASE)
_PY_CALL_REF_RE = re.compile(
    r"""(\b(?:cell|raw|rng|nums)\s*\(\s*['"])([^'"!]+)(['"]\s*\))"""
)


def _is_py_formula(formula: str) -> bool:
    """判断公式是否为 =PY(...) / =PY: / =PYTHON(...) / =PYTHON: 沙箱公式。"""
    return isinstance(formula, str) and bool(_PY_FORMULA_HEAD_RE.match(formula.strip()))


def _rewrite_py_formula_rows(formula: str, row_map: dict[int, tuple[int, int]]) -> str:
    """针对 =PY() / =PY: 的安全行号改写：
    1) 仅重写 cell()/raw()/rng()/nums() 字符串参数中的非跨表坐标；
    2) 结合 AST 识别未赋值的大写单元格标识符（排除小写局部变量如 x1/c2），按 row_map 精确改写。
    """
    body_all = formula[1:].strip()
    m_call = re.match(r"^(?:PY|PYTHON)\s*\((.*)\)\s*$", body_all, re.IGNORECASE | re.DOTALL)
    m_colon = None if m_call else re.match(r"^(?:PY|PYTHON)\s*:\s*(.+)$", body_all, re.IGNORECASE | re.DOTALL)
    if m_call:
        prefix, inner, suffix = formula[: formula.find("(") + 1], m_call.group(1), ")"
    elif m_colon:
        colon_idx = formula.find(":")
        prefix, inner, suffix = formula[: colon_idx + 1], formula[colon_idx + 1 :], ""
    else:
        return formula

    def _map_range_str(ref_s: str) -> str:
        s = ref_s.strip()
        m_r = re.fullmatch(r"\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)", s)
        if m_r:
            c1, r1_s, c2, r2_s = m_r.groups()
            r1, r2 = int(r1_s) - 1, int(r2_s) - 1
            nr1 = row_map[r1][0] if r1 in row_map else r1
            nr2 = row_map[r2][1] if r2 in row_map else r2
            return f"{c1}{nr1 + 1}:{c2}{nr2 + 1}"
        m_c = re.fullmatch(r"\$?([A-Z]{1,3})\$?(\d+)", s)
        if m_c:
            col_l, r_s = m_c.groups()
            orig_r = int(r_s) - 1
            if orig_r in row_map and row_map[orig_r][0] == row_map[orig_r][1]:
                return f"{col_l}{row_map[orig_r][0] + 1}"
        return ref_s

    # 1. 重写 cell("B2") / raw("B2") / rng("B2:B10") / nums("B2:B10") 参数
    out_inner = _PY_CALL_REF_RE.sub(
        lambda m: f"{m.group(1)}{_map_range_str(m.group(2))}{m.group(3)}",
        inner,
    )

    # 2. 通过 AST 识别未作为局部变量赋值的纯大写裸坐标（如 B2、AA12），避免误改 x1/c2 等变量名
    try:
        tree = ast.parse(textwrap.dedent(out_inner), mode="exec")
    except SyntaxError:
        return f"{prefix}{out_inner}{suffix}"

    assigned: set[str] = set()
    bare_upper_refs: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef):
            assigned.add(node.name)
        elif isinstance(node, ast.arg):
            assigned.add(node.arg)
        elif isinstance(node, ast.Name):
            if isinstance(node.ctx, ast.Store):
                assigned.add(node.id)
            elif isinstance(node.ctx, ast.Load) and re.fullmatch(r"[A-Z]{1,3}\d+", node.id):
                bare_upper_refs.add(node.id)

    targets = bare_upper_refs - assigned
    if targets:
        # 跳过字符串字面量区域，只替换代码段中的目标大写裸坐标
        parts = re.split(r'("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\')', out_inner)
        for i in range(0, len(parts), 2):
            def _sub_bare(m: re.Match[str]) -> str:
                tok = m.group(0)
                if tok not in targets:
                    return tok
                m_c = re.fullmatch(r"([A-Z]{1,3})(\d+)", tok)
                if not m_c:
                    return tok
                orig_r = int(m_c.group(2)) - 1
                if orig_r in row_map and row_map[orig_r][0] == row_map[orig_r][1]:
                    return f"{m_c.group(1)}{row_map[orig_r][0] + 1}"
                return tok

            parts[i] = re.sub(r"\b[A-Z]{1,3}\d+\b", _sub_bare, parts[i])
        out_inner = "".join(parts)

    return f"{prefix}{out_inner}{suffix}"


def _rewrite_formula_rows(formula: str, row_map: dict[int, tuple[int, int]]) -> str:
    if not isinstance(formula, str) or not formula.startswith("="):
        return formula
    if _is_py_formula(formula):
        return _rewrite_py_formula_rows(formula, row_map)

    def _sub_range(m: re.Match[str]) -> str:
        c1, r1_str, c2, r2_str = m.group(1), m.group(2), m.group(3), m.group(4)
        r1 = int(r1_str) - 1
        r2 = int(r2_str) - 1
        nr1 = row_map[r1][0] if r1 in row_map else r1
        nr2 = row_map[r2][1] if r2 in row_map else r2
        return f"{c1}{nr1 + 1}:{c2}{nr2 + 1}"

    # 跳过带 ! 前缀的跨 Sheet 引用（如 Sheet2!B2:B10），仅重写当前表内的行号映射
    rewritten = re.sub(r"(?<!\!)\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)", _sub_range, formula)

    def _sub_single(m: re.Match[str]) -> str:
        col_l, r_str = m.group(1), m.group(2)
        orig_r = int(r_str) - 1
        if orig_r in row_map and row_map[orig_r][0] == row_map[orig_r][1]:
            return f"{col_l}{row_map[orig_r][0] + 1}"
        return m.group(0)

    rewritten = re.sub(r"(?<![A-Z0-9:!])\$?([A-Z]{1,3})\$?(\d+)(?![0-9:])", _sub_single, rewritten)
    return rewritten


def _resolve_media_expr(
    raw_val: str,
    datasets_data: dict[str, list[dict[str, Any]]],
    current_rec: dict[str, Any] | None = None,
) -> tuple[str, str] | None:
    m = BIND_MEDIA_RE.fullmatch(raw_val.strip())
    if not m:
        return None
    kind, inner = m.group(1), m.group(2).strip()

    if kind == "sparkline":
        nums: list[float] = []
        if "." in inner and not inner.startswith(("'", '"')):
            ds_code, fld = inner.split(".", 1)
            for rec in datasets_data.get(ds_code.strip(), []):
                n = to_number(rec.get(fld.strip()))
                if n is not None:
                    nums.append(n)
        else:
            for part in inner.strip("'\"").split(","):
                n = to_number(part)
                if n is not None:
                    nums.append(n)
        return ("", generate_sparkline_svg(nums))

    text_val = inner.strip("'\"")
    if "." in inner and not inner.startswith(("'", '"')):
        ds_code, fld = inner.split(".", 1)
        if current_rec is not None and fld.strip() in current_rec:
            text_val = str(current_rec.get(fld.strip(), ""))
        else:
            recs = datasets_data.get(ds_code.strip(), [])
            text_val = str(recs[0].get(fld.strip(), "")) if recs else ""

    if kind == "image":
        u = str(text_val or "").strip()
        if not u or not re.match(r"^(https?://|data:image/(?:png|jpe?g|gif|webp);base64,|/(?!/))", u, re.IGNORECASE):
            return ("", "")
        import html as _html
        safe_url = _html.escape(u, quote=True)
        return (text_val, f'<img src="{safe_url}" alt="" style="max-height:48px;max-width:100%;object-fit:contain;vertical-align:middle;border-radius:3px;" />')

    return (text_val, generate_code128_svg(text_val) if kind == "barcode" else generate_qr_svg(text_val))


def _render_crosstab_sheet(
    sheet: dict[str, Any],
    datasets_data: dict[str, list[dict[str, Any]]],
    across_pos: tuple[int, int, str, str],
    dict_cache: dict[str, dict[str, Any]],
    get_other_sheet_cell: Any = None,
    named_ranges: dict[str, str] | None = None,
    py_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    across_r, across_c, ds_code, across_field = across_pos
    rows_data = datasets_data.get(ds_code, [])

    orig_cells: dict[str, dict[str, Any]] = sheet.get("cells", {})
    orig_merges: list[dict[str, int]] = sheet.get("merges", [])
    orig_col_widths = {str(k): int(v) for k, v in (sheet.get("colWidths") or {}).items()}
    orig_row_heights = {str(k): int(v) for k, v in (sheet.get("rowHeights") or {}).items()}

    group_r: int | None = None
    group_c: int | None = None
    group_field: str | None = None
    metric_field: str | None = None
    metric_style: dict[str, Any] = {}

    for key, cell in orig_cells.items():
        r, c = map(int, key.split(","))
        val = str(cell.get("value", ""))
        gm = BIND_GROUP_RE.search(val)
        if gm and gm.group(1) == ds_code:
            group_r, group_c, group_field = r, c, gm.group(2)
        fm = BIND_FIELD_RE.fullmatch(val.strip())
        if fm and fm.group(1) == ds_code and c == across_c:
            metric_field = fm.group(2)
            metric_style = copy.deepcopy(cell.get("style", {}))

    if group_r is None or group_field is None or metric_field is None:
        return _render_standard_sheet(sheet, datasets_data, dict_cache, 0)

    across_vals = list(OrderedDict.fromkeys(str(r.get(across_field, "")) for r in rows_data)) or ["—"]
    group_vals = list(OrderedDict.fromkeys(str(r.get(group_field, "")) for r in rows_data)) or ["—"]

    pivot: dict[tuple[str, str], float] = {}
    for rec in rows_data:
        gk = str(rec.get(group_field, ""))
        ak = str(rec.get(across_field, ""))
        pivot[(gk, ak)] = round(pivot.get((gk, ak), 0.0) + (to_number(rec.get(metric_field)) or 0.0), 6)

    col_delta = len(across_vals) - 1
    row_delta = len(group_vals) - 1
    new_cells: dict[str, dict[str, Any]] = {}
    new_col_widths: dict[str, int] = {}
    new_row_heights: dict[str, int] = {}
    new_merges: list[dict[str, int]] = []

    orig_max_r = max([int(k.split(",")[0]) for k in orig_cells] + [group_r + 1])
    orig_max_c = max([int(k.split(",")[1]) for k in orig_cells] + [across_c + 1])

    for c in range(orig_max_c + 1):
        w = orig_col_widths.get(str(c), 110)
        if c < across_c:
            new_col_widths[str(c)] = w
        elif c == across_c:
            for j in range(len(across_vals)):
                new_col_widths[str(across_c + j)] = w
        else:
            new_col_widths[str(c + col_delta)] = w

    for r in range(orig_max_r + 1):
        h = orig_row_heights.get(str(r), 26)
        if r < group_r:
            new_row_heights[str(r)] = h
        elif r == group_r:
            for i in range(len(group_vals)):
                new_row_heights[str(group_r + i)] = h
        else:
            new_row_heights[str(r + row_delta)] = h

    for m in orig_merges:
        r1, c1, r2, c2 = m["r1"], m["c1"], m["r2"], m["c2"]
        new_merges.append({
            "r1": r1 + row_delta if r1 > group_r else r1,
            "r2": r2 + row_delta if r2 >= group_r else r2,
            "c1": c1 + col_delta if c1 > across_c else c1,
            "c2": c2 + col_delta if c2 >= across_c else c2,
        })

    across_start_col = across_c
    across_end_col = across_c + len(across_vals) - 1
    group_start_row = group_r
    group_end_row = group_r + len(group_vals) - 1

    for key, cell in orig_cells.items():
        r, c = map(int, key.split(","))
        val = cell.get("value", "")
        style = copy.deepcopy(cell.get("style", {}))

        if r == across_r and c == across_c:
            for j, aval in enumerate(across_vals):
                new_cells[f"{r},{across_c + j}"] = {"value": aval, "style": copy.deepcopy(style)}
            continue

        if r == group_r:
            if c == group_c:
                for i, gval in enumerate(group_vals):
                    new_cells[f"{group_r + i},{c}"] = {"value": gval, "style": copy.deepcopy(style)}
            elif c == across_c:
                for i, gval in enumerate(group_vals):
                    for j, aval in enumerate(across_vals):
                        new_cells[f"{group_r + i},{across_c + j}"] = {
                            "value": pivot.get((gval, aval), 0.0),
                            "style": copy.deepcopy(metric_style),
                        }
            elif c > across_c:
                tc = c + col_delta
                for i in range(len(group_vals)):
                    tr = group_r + i
                    f_val = val
                    if isinstance(f_val, str) and f_val.startswith("="):
                        f_val = re.sub(
                            r"\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+",
                            f"{format_a1(tr, across_start_col)}:{format_a1(tr, across_end_col)}",
                            f_val,
                        )
                    new_cells[f"{tr},{tc}"] = {"value": f_val, "style": copy.deepcopy(style)}
            else:
                for i in range(len(group_vals)):
                    new_cells[f"{group_r + i},{c}"] = {"value": val, "style": copy.deepcopy(style)}
            continue

        tr = r + row_delta if r > group_r else r
        if r > group_r and c == across_c:
            for j in range(len(across_vals)):
                tc = across_c + j
                f_val = val
                if isinstance(f_val, str) and f_val.startswith("="):
                    f_val = re.sub(
                        r"\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+",
                        f"{format_a1(group_start_row, tc)}:{format_a1(group_end_row, tc)}",
                        f_val,
                    )
                new_cells[f"{tr},{tc}"] = {"value": f_val, "style": copy.deepcopy(style)}
            continue

        tc = c + col_delta if c > across_c else c
        f_val = val
        if r > group_r and c > across_c and isinstance(f_val, str) and f_val.startswith("="):
            f_val = re.sub(
                r"\$?[A-Z]{1,3}\$?\d+:\$?[A-Z]{1,3}\$?\d+",
                f"{format_a1(group_start_row, tc)}:{format_a1(group_end_row, tc)}",
                f_val,
            )
        new_cells[f"{tr},{tc}"] = {"value": f_val, "style": style}

    ct_row_map: dict[int, tuple[int, int]] = {}
    for r in range(orig_max_r + 1):
        if r < group_r:
            ct_row_map[r] = (r, r)
        elif r == group_r:
            ct_row_map[r] = (group_start_row, group_end_row)
        else:
            ct_row_map[r] = (r + row_delta, r + row_delta)

    return _finalize_sheet(
        sheet_name=sheet.get("name", "Sheet1"),
        total_rows=max(1, orig_max_r + row_delta + 1),
        total_cols=max(1, orig_max_c + col_delta + 1),
        cells=new_cells,
        merges=new_merges,
        col_widths=new_col_widths,
        row_heights=new_row_heights,
        freeze=sheet.get("freeze") or {"row": 0, "col": 0},
        cond_formats=sheet.get("conditionalFormats") or [],
        row_map=ct_row_map,
        subtotal_rows=set(),
        dict_cache=dict_cache,
        embedded_charts=sheet.get("charts") or [],
        datasets_data=datasets_data,
        writeback=sheet.get("writeback"),
        hidden_rows=sheet.get("hiddenRows") or [],
        hidden_cols=sheet.get("hiddenCols") or [],
        row_hide_rules=sheet.get("rowHideRules") or [],
        page_break_rows=sheet.get("pageBreakRows") or [],
        repeat_header_rows=int(sheet.get("repeatHeaderRows") or 0),
        tab_color=str(sheet.get("tabColor") or ""),
        print_area=str(sheet.get("printArea") or ""),
        row_groups=sheet.get("rowGroups") or [],
        get_other_sheet_cell=get_other_sheet_cell,
        named_ranges=named_ranges,
        py_params=py_params,
    )


def _render_standard_sheet(
    sheet: dict[str, Any],
    datasets_data: dict[str, list[dict[str, Any]]],
    dict_cache: dict[str, dict[str, Any]],
    fixed_rows_per_page: int = 0,
    get_other_sheet_cell: Any = None,
    named_ranges: dict[str, str] | None = None,
    py_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    orig_cells: dict[str, dict[str, Any]] = sheet.get("cells", {})
    orig_merges: list[dict[str, int]] = sheet.get("merges", [])
    orig_col_widths = {str(k): int(v) for k, v in (sheet.get("colWidths") or {}).items()}
    orig_row_heights = {str(k): int(v) for k, v in (sheet.get("rowHeights") or {}).items()}
    subtotal_cfg = sheet.get("groupSubtotal") or {}
    writeback_cfg = sheet.get("writeback") or {}

    max_r = 0
    max_c = 0
    for key in orig_cells:
        r, c = map(int, key.split(","))
        max_r = max(max_r, r)
        max_c = max(max_c, c)
    for m in orig_merges:
        max_r = max(max_r, m["r2"])
        max_c = max(max_c, m["c2"])
    for ch in (sheet.get("charts") or []):
        if ch.get("cellRow") is not None and ch.get("cellCol") is not None:
            try:
                max_r = max(max_r, int(ch["cellRow"]))
                max_c = max(max_c, int(ch["cellCol"]))
            except Exception:
                pass

    # 支持二级嵌套分组：记录该行所有 group 列 [(col, field), ...]
    row_bindings: dict[int, tuple[str, list[tuple[int, str]]]] = {}
    for r in range(max_r + 1):
        ds_found: str | None = None
        group_cols: list[tuple[int, str]] = []
        for c in range(max_c + 1):
            cell = orig_cells.get(f"{r},{c}")
            if not cell:
                continue
            val = str(cell.get("value", ""))
            if BIND_FIRST_RE.search(val) or BIND_MEDIA_RE.search(val):
                continue
            gm = BIND_GROUP_RE.search(val)
            if gm:
                ds_found = gm.group(1)
                group_cols.append((c, gm.group(2)))
            else:
                fm = BIND_FIELD_RE.search(val)
                if fm:
                    ds_found = ds_found or fm.group(1)
        if ds_found:
            row_bindings[r] = (ds_found, group_cols)

    # 支持主子表循环块 (loopBlocks): [{startRow, endRow, datasetCode}]
    loop_blocks: list[dict[str, Any]] = sorted(sheet.get("loopBlocks") or [], key=lambda x: int(x.get("startRow", 0)))
    loop_by_start: dict[int, dict[str, Any]] = {}
    loop_covered_rows: set[int] = set()
    for lb in loop_blocks:
        sr, er = int(lb.get("startRow", 0)), int(lb.get("endRow", 0))
        if er >= sr and lb.get("datasetCode"):
            loop_by_start[sr] = lb
            for rr in range(sr, er + 1):
                loop_covered_rows.add(rr)
            max_r = max(max_r, er)

    new_cells: dict[str, dict[str, Any]] = {}
    new_row_heights: dict[str, int] = {}
    new_merges: list[dict[str, int]] = []
    row_map: dict[int, tuple[int, int]] = {}
    subtotal_rows: set[int] = set()

    cur_row = 0
    r = 0
    while r <= max_r:
        rh = orig_row_heights.get(str(r), 26)
        # 1) 主子表循环块多行整体展开（支持 columns=1..4 横向分栏卡片循环打印并复制合并单元格）
        if r in loop_by_start:
            lb = loop_by_start[r]
            sr, er = int(lb["startRow"]), int(lb["endRow"])
            lb_ds = str(lb["datasetCode"])
            lb_recs = list(datasets_data.get(lb_ds, [])) or [{}]
            block_h = er - sr + 1
            card_cols = max(1, min(4, int(lb.get("columns") or 1)))
            c_start = int(lb.get("startCol", 0))
            c_end = int(lb.get("endCol", max_c))
            block_w = max(1, c_end - c_start + 1)
            block_start_out = cur_row

            for b_idx in range(0, len(lb_recs), card_cols):
                batch_recs = lb_recs[b_idx : b_idx + card_cols]
                base_r = cur_row
                for off in range(block_h):
                    new_row_heights[str(base_r + off)] = orig_row_heights.get(str(sr + off), 26)
                for slot_i, rec in enumerate(batch_recs):
                    col_shift = slot_i * block_w
                    for off in range(block_h):
                        orig_rr = sr + off
                        out_rr = base_r + off
                        for c in range(c_start, c_end + 1):
                            cell = orig_cells.get(f"{orig_rr},{c}")
                            if not cell:
                                continue
                            raw_val = cell.get("value", "")
                            val: Any = raw_val
                            svg_html = ""
                            if isinstance(raw_val, str):
                                media = _resolve_media_expr(raw_val, datasets_data, rec)
                                if media is not None:
                                    val, svg_html = media
                                else:
                                    fm = BIND_FIELD_RE.fullmatch(raw_val.strip())
                                    if fm and fm.group(1) == lb_ds:
                                        val = rec.get(fm.group(2), "")
                                    elif "#{" in raw_val:
                                        val = BIND_FIELD_RE.sub(
                                            lambda m: str(rec.get(m.group(2), "")) if m.group(1) == lb_ds else m.group(0),
                                            raw_val,
                                        )
                            out_c = c + col_shift
                            max_c = max(max_c, out_c)
                            new_cells[f"{out_rr},{out_c}"] = {"value": val, "svg": svg_html, "style": copy.deepcopy(cell.get("style", {}))}
                    for m in orig_merges:
                        if m["r1"] >= sr and m["r2"] <= er and m["c1"] >= c_start and m["c2"] <= c_end:
                            new_merges.append({
                                "r1": base_r + (m["r1"] - sr),
                                "c1": m["c1"] + col_shift,
                                "r2": base_r + (m["r2"] - sr),
                                "c2": m["c2"] + col_shift,
                            })
                cur_row += block_h
            for rr in range(sr, er + 1):
                row_map[rr] = (block_start_out, max(block_start_out, cur_row - 1))
            r = er + 1
            continue

        if r in row_bindings:
            ds_code, group_cols = row_bindings[r]
            records = list(datasets_data.get(ds_code, []))
            primary_gcol = group_cols[0][0] if group_cols else None
            primary_gfield = group_cols[0][1] if group_cols else None
            sub_gcol = group_cols[1][0] if len(group_cols) > 1 else None
            sub_gfield = group_cols[1][1] if len(group_cols) > 1 else None

            if not records:
                row_map[r] = (cur_row, cur_row)
                new_row_heights[str(cur_row)] = rh
                for c in range(max_c + 1):
                    cell = orig_cells.get(f"{r},{c}")
                    if cell:
                        new_cells[f"{cur_row},{c}"] = {"value": "", "style": copy.deepcopy(cell.get("style", {}))}
                cur_row += 1
                r += 1
                continue

            buckets: list[tuple[Any, list[dict[str, Any]]]] = []
            if primary_gfield:
                grouped: OrderedDict[Any, list[dict[str, Any]]] = OrderedDict()
                for rec in records:
                    grouped.setdefault(rec.get(primary_gfield, ""), []).append(rec)
                for gk, grp_recs in grouped.items():
                    if sub_gfield:
                        grp_recs.sort(key=lambda x: str(x.get(sub_gfield, "")))
                    buckets.append((gk, grp_recs))
            else:
                buckets = [(None, records)]

            start_r = cur_row
            enable_sub = bool(subtotal_cfg.get("enabled")) and primary_gcol is not None
            sub_aggs: dict[str, str] = subtotal_cfg.get("aggregations") or {}
            sub_bg = subtotal_cfg.get("bg") or "#F1F5F9"
            sub_label = subtotal_cfg.get("label") or "小计"
            sub_label_col = int(subtotal_cfg.get("labelCol", primary_gcol + 1 if primary_gcol is not None else 0))
            pk_field = writeback_cfg.get("pkField", "id")

            for gkey, bucket_recs in buckets:
                grp_start = cur_row
                for rec in bucket_recs:
                    new_row_heights[str(cur_row)] = rh
                    for c in range(max_c + 1):
                        cell = orig_cells.get(f"{r},{c}")
                        if not cell:
                            continue
                        raw_val = cell.get("value", "")
                        val: Any = raw_val
                        svg_html = ""
                        bound_field = ""
                        if isinstance(raw_val, str):
                            media = _resolve_media_expr(raw_val, datasets_data, rec)
                            if media is not None:
                                val, svg_html = media
                            else:
                                gm = BIND_GROUP_RE.fullmatch(raw_val.strip())
                                fm = BIND_FIELD_RE.fullmatch(raw_val.strip())
                                if gm:
                                    bound_field = gm.group(2)
                                    val = rec.get(bound_field, "")
                                elif fm:
                                    bound_field = fm.group(2)
                                    val = rec.get(bound_field, "")
                                elif "#{" in raw_val:
                                    val = BIND_GROUP_RE.sub(lambda m: str(rec.get(m.group(2), "")), raw_val)
                                    val = BIND_FIELD_RE.sub(lambda m: str(rec.get(m.group(2), "")), val)
                        c_obj: dict[str, Any] = {
                            "value": val,
                            "svg": svg_html,
                            "style": copy.deepcopy(cell.get("style", {})),
                        }
                        if cell.get("comment"):
                            c_obj["comment"] = str(cell["comment"])
                        if cell.get("validation"):
                            c_obj["validation"] = copy.deepcopy(cell["validation"])
                        # 若启用 Web 数据填报，标注主键、字段名、录入类型、字典与校验规则
                        if writeback_cfg.get("enabled") and bound_field and bound_field in (writeback_cfg.get("editableFields") or []):
                            f_rule = (writeback_cfg.get("fieldRules") or {}).get(bound_field) or {}
                            cell_dict = (cell.get("style") or {}).get("dictCode") or f_rule.get("dictCode") or ""
                            dict_opts = []
                            if cell_dict:
                                if cell_dict not in dict_cache:
                                    dict_cache[cell_dict] = resolve_dictionary(cell_dict)
                                dict_opts = [
                                    {"value": str(it.get("value", "")), "label": str(it.get("label", it.get("value", "")))}
                                    for it in (dict_cache[cell_dict].get("items") or [])
                                ]
                            c_obj["editable"] = {
                                "table": writeback_cfg.get("table", ""),
                                "pkField": pk_field,
                                "pkValue": rec.get(pk_field),
                                "field": bound_field,
                                "inputType": f_rule.get("type") or ("select" if dict_opts else ("date" if "date" in bound_field.lower() else "text")),
                                "required": bool(f_rule.get("required", False)),
                                "min": f_rule.get("min"),
                                "max": f_rule.get("max"),
                                "dictOptions": dict_opts,
                            }
                        new_cells[f"{cur_row},{c}"] = c_obj
                    cur_row += 1
                grp_end = cur_row - 1

                # 二级分组列纵向合并
                if sub_gcol is not None and grp_end > grp_start:
                    run_s = grp_start
                    prev_v = new_cells.get(f"{grp_start},{sub_gcol}", {}).get("value")
                    for rr in range(grp_start + 1, grp_end + 1):
                        vv = new_cells.get(f"{rr},{sub_gcol}", {}).get("value")
                        if vv != prev_v:
                            if rr - 1 > run_s:
                                new_merges.append({"r1": run_s, "c1": sub_gcol, "r2": rr - 1, "c2": sub_gcol})
                            run_s = rr
                            prev_v = vv
                    if grp_end > run_s:
                        new_merges.append({"r1": run_s, "c1": sub_gcol, "r2": grp_end, "c2": sub_gcol})

                merge_end = grp_end + 1 if enable_sub else grp_end
                if primary_gcol is not None and merge_end > grp_start:
                    new_merges.append({"r1": grp_start, "c1": primary_gcol, "r2": merge_end, "c2": primary_gcol})

                if enable_sub:
                    subtotal_rows.add(cur_row)
                    new_row_heights[str(cur_row)] = rh
                    for c in range(max_c + 1):
                        orig_cell = orig_cells.get(f"{r},{c}") or {}
                        base_st = copy.deepcopy(orig_cell.get("style") or {})
                        base_st.pop("dictCode", None)
                        base_st.pop("dataBar", None)
                        base_st["bold"] = True
                        base_st["bg"] = sub_bg
                        base_st["border"] = True

                        if c == primary_gcol:
                            new_cells[f"{cur_row},{c}"] = {"value": gkey, "style": base_st}
                        elif c == sub_label_col:
                            base_st["align"] = "center"
                            new_cells[f"{cur_row},{c}"] = {"value": f"{gkey} {sub_label}", "style": base_st}
                        elif str(c) in sub_aggs:
                            agg_fn = sub_aggs[str(c)].upper()
                            if agg_fn == "AVG":
                                agg_fn = "AVERAGE"
                            rng_expr = f"{format_a1(grp_start, c)}:{format_a1(grp_end, c)}"
                            new_cells[f"{cur_row},{c}"] = {"value": f"={agg_fn}({rng_expr})", "style": base_st}
                        else:
                            new_cells[f"{cur_row},{c}"] = {"value": "", "style": base_st}
                    cur_row += 1

            # 套打固定行数自动补空行（如每页固定 8 行，数据 5 行则自动补 3 行带边框空行）
            eff_fixed = int(fixed_rows_per_page or sheet.get("fixedRowsPerPage") or 0)
            if eff_fixed > 0:
                actual_cnt = cur_row - start_r
                rem = actual_cnt % eff_fixed
                if rem != 0:
                    pad_cnt = eff_fixed - rem
                    for _ in range(pad_cnt):
                        new_row_heights[str(cur_row)] = rh
                        for c in range(max_c + 1):
                            orig_cell = orig_cells.get(f"{r},{c}") or {}
                            st = copy.deepcopy(orig_cell.get("style") or {})
                            st.pop("dataBar", None)
                            st.pop("iconSet", None)
                            new_cells[f"{cur_row},{c}"] = {"value": "", "style": st}
                        cur_row += 1

                # 可选打印页小计：对每页数据块追加页内小计行
                if sheet.get("pageSubtotal"):
                    data_end_row = cur_row
                    pg_start = start_r
                    pg_idx = 0
                    while pg_start < data_end_row:
                        pg_end = min(pg_start + eff_fixed - 1, data_end_row - 1)
                        pg_idx += 1
                        new_row_heights[str(cur_row)] = rh
                        subtotal_rows.add(cur_row)
                        for c in range(max_c + 1):
                            if c == 0:
                                new_cells[f"{cur_row},{c}"] = {
                                    "value": f"第{pg_idx}页小计",
                                    "style": {"bold": True, "bg": "#FEF9C3", "align": "center", "border": True},
                                }
                            else:
                                nums = [
                                    to_number((new_cells.get(f"{rr},{c}") or {}).get("value"))
                                    for rr in range(pg_start, pg_end + 1)
                                ]
                                valid_nums = [x for x in nums if x is not None]
                                new_cells[f"{cur_row},{c}"] = {
                                    "value": round(sum(valid_nums), 2) if valid_nums else "",
                                    "style": {"bold": True, "bg": "#FEF9C3", "align": "right" if valid_nums else "center", "border": True},
                                }
                        cur_row += 1
                        pg_start = pg_end + 1

            row_map[r] = (start_r, cur_row - 1)
        else:
            row_map[r] = (cur_row, cur_row)
            new_row_heights[str(cur_row)] = rh
            for c in range(max_c + 1):
                cell = orig_cells.get(f"{r},{c}")
                if not cell:
                    continue
                raw_val = cell.get("value", "")
                val: Any = raw_val
                svg_html = ""
                if isinstance(raw_val, str) and "#{" in raw_val:
                    media = _resolve_media_expr(raw_val, datasets_data, None)
                    if media is not None:
                        val, svg_html = media
                    else:
                        def _replace_first(m: re.Match[str]) -> str:
                            recs = datasets_data.get(m.group(1), [])
                            return str(recs[0].get(m.group(2), "")) if recs else ""

                        val = BIND_FIRST_RE.sub(_replace_first, raw_val)
                new_cells[f"{cur_row},{c}"] = {
                    "value": val,
                    "svg": svg_html,
                    "style": copy.deepcopy(cell.get("style", {})),
                    **({"richHtml": str(cell["richHtml"])} if cell.get("richHtml") else {}),
                    **({"comment": str(cell["comment"])} if cell.get("comment") else {}),
                    **({"validation": copy.deepcopy(cell["validation"])} if cell.get("validation") else {}),
                }
            cur_row += 1
        r += 1

    loop_ranges = [(int(lb["startRow"]), int(lb["endRow"])) for lb in loop_blocks if "startRow" in lb and "endRow" in lb]
    for m in orig_merges:
        r1, c1, r2, c2 = m["r1"], m["c1"], m["r2"], m["c2"]
        if any(r1 >= sr and r2 <= er for sr, er in loop_ranges):
            continue
        if r1 in row_map and r2 in row_map:
            new_merges.append({"r1": row_map[r1][0], "c1": c1, "r2": row_map[r2][1], "c2": c2})

    for key, cell in new_cells.items():
        r_idx = int(key.split(",")[0])
        if r_idx in subtotal_rows:
            continue
        val = cell.get("value")
        if isinstance(val, str) and val.startswith("="):
            cell["value"] = _rewrite_formula_rows(val, row_map)

    return _finalize_sheet(
        sheet_name=sheet.get("name", "Sheet1"),
        total_rows=max(cur_row, 1),
        total_cols=max_c + 1,
        cells=new_cells,
        merges=new_merges,
        col_widths=orig_col_widths,
        row_heights=new_row_heights,
        freeze=sheet.get("freeze") or {"row": 0, "col": 0},
        cond_formats=sheet.get("conditionalFormats") or [],
        row_map=row_map,
        subtotal_rows=subtotal_rows,
        dict_cache=dict_cache,
        embedded_charts=sheet.get("charts") or [],
        datasets_data=datasets_data,
        writeback=writeback_cfg if writeback_cfg.get("enabled") else None,
        hidden_rows=sheet.get("hiddenRows") or [],
        hidden_cols=sheet.get("hiddenCols") or [],
        row_hide_rules=sheet.get("rowHideRules") or [],
        page_break_rows=sheet.get("pageBreakRows") or [],
        repeat_header_rows=int(sheet.get("repeatHeaderRows") or 0),
        tab_color=str(sheet.get("tabColor") or ""),
        print_area=str(sheet.get("printArea") or ""),
        row_groups=sheet.get("rowGroups") or [],
        get_other_sheet_cell=get_other_sheet_cell,
        named_ranges=named_ranges,
        protected=bool(sheet.get("protected", False)),
        auto_filter=sheet.get("autoFilter") if isinstance(sheet.get("autoFilter"), dict) else None,
        hidden=bool(sheet.get("hidden", False)),
        py_params={**(py_params or {}), **(sheet.get("pyVars") if isinstance(sheet.get("pyVars"), dict) else {})},
    )


def _finalize_sheet(
    *,
    sheet_name: str,
    total_rows: int,
    total_cols: int,
    cells: dict[str, dict[str, Any]],
    merges: list[dict[str, int]],
    col_widths: dict[str, int],
    row_heights: dict[str, int],
    freeze: dict[str, int],
    cond_formats: list[dict[str, Any]],
    row_map: dict[int, tuple[int, int]],
    subtotal_rows: set[int],
    dict_cache: dict[str, dict[str, Any]],
    embedded_charts: list[dict[str, Any]],
    datasets_data: dict[str, list[dict[str, Any]]],
    writeback: dict[str, Any] | None,
    hidden_rows: list[int] | None = None,
    hidden_cols: list[int] | None = None,
    row_hide_rules: list[dict[str, Any]] | None = None,
    page_break_rows: list[int] | None = None,
    repeat_header_rows: int = 0,
    tab_color: str = "",
    print_area: str = "",
    row_groups: list[dict[str, Any]] | None = None,
    get_other_sheet_cell: Any = None,
    named_ranges: dict[str, str] | None = None,
    protected: bool = False,
    auto_filter: dict[str, Any] | None = None,
    hidden: bool = False,
    py_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cache: dict[tuple[int, int], Any] = {}
    visiting: set[tuple[int, int]] = set()

    formula_errors: dict[tuple[int, int], str] = {}

    def _get_val(r: int, c: int) -> Any:
        coord = (r, c)
        if coord in cache:
            return cache[coord]
        if coord in visiting:
            return 0
        cell = cells.get(f"{r},{c}")
        if not cell:
            return ""
        raw = cell.get("value", "")
        if isinstance(raw, str) and raw.startswith("="):
            visiting.add(coord)
            res = evaluator.evaluate_formula(raw, cur_row=r)
            if evaluator.last_error:
                formula_errors[coord] = evaluator.last_error
            visiting.discard(coord)
            cache[coord] = res
            return res
        cache[coord] = raw
        return raw

    evaluator = FormulaEvaluator(
        _get_val,
        is_subtotal_row=lambda r: r in subtotal_rows,
        datasets_data=datasets_data,
        get_other_sheet_cell=get_other_sheet_cell,
        named_ranges=named_ranges,
        py_params=py_params,
    )

    # 先求值一遍并统计 dataBar / iconSet / colorScale 列的极值与均值
    col_stats: dict[int, list[float]] = {}
    for key, cell in cells.items():
        r, c = map(int, key.split(","))
        val = _get_val(r, c)
        st = cell.get("style") or {}
        if (st.get("dataBar") or st.get("iconSet") or st.get("colorScale")) and r not in subtotal_rows:
            n = to_number(val)
            if n is not None:
                col_stats.setdefault(c, []).append(n)

    col_bounds = {
        c: (min(vs), max(vs), sum(vs) / len(vs))
        for c, vs in col_stats.items()
        if vs
    }

    expanded_cf: list[tuple[int, int, int, int, dict[str, Any]]] = []
    mapped_cond_formats: list[dict[str, Any]] = []
    for cf in cond_formats:
        if not isinstance(cf, dict):
            continue
        rng = str(cf.get("range") or "").strip()
        try:
            if rng:
                r1, c1, r2, c2 = parse_range(rng)
            elif all(k in cf for k in ("r1", "c1", "r2", "c2")):
                r1, c1, r2, c2 = int(cf["r1"]), int(cf["c1"]), int(cf["r2"]), int(cf["c2"])
            else:
                continue
            nr1 = row_map[r1][0] if r1 in row_map else r1
            nr2 = row_map[r2][1] if r2 in row_map else r2
            expanded_cf.append((nr1, c1, nr2, c2, cf))
            mapped_cond_formats.append({
                **cf,
                "r1": nr1, "c1": c1, "r2": nr2, "c2": c2,
                "range": f"{format_a1(nr1, c1)}:{format_a1(nr2, c2)}",
            })
        except Exception:
            continue

    def _cf_target_val(cf_obj: dict[str, Any]) -> Any:
        op_s = str(cf_obj.get("operator") or cf_obj.get("op") or "").strip().lower()
        v1 = cf_obj.get("value", "")
        v2 = cf_obj.get("value2")
        if op_s == "between" and v2 not in (None, "") and "," not in str(v1):
            return f"{v1},{v2}"
        return v1

    rendered_cells: dict[str, dict[str, Any]] = {}
    row_color_overrides: dict[int, dict[str, str]] = {}
    whole_row_cf: dict[int, dict[str, str]] = {}
    dyn_hidden_rows: set[int] = set()

    # 映射静态隐藏行到展开后的实际行索引
    for hr in (hidden_rows or []):
        hr_i = int(hr)
        if hr_i in row_map:
            for rr in range(row_map[hr_i][0], row_map[hr_i][1] + 1):
                dyn_hidden_rows.add(rr)
        else:
            dyn_hidden_rows.add(hr_i)

    # 先求值全部单元格，解析 =COLOR / =ROWCOLOR / =HYPERLINK 以及整行条件格式与条件隐藏行
    raw_vals_map: dict[tuple[int, int], Any] = {}
    for key, cell in cells.items():
        r, c = map(int, key.split(","))
        val = _get_val(r, c)
        raw_vals_map[(r, c)] = val
        if isinstance(val, str) and val.startswith("__THROWCOLOR__|"):
            parts = val.split("|", 3)
            if len(parts) == 4:
                row_color_overrides[r] = {"color": parts[1], "bg": parts[2]}
        if r not in subtotal_rows:
            for nr1, nc1, nr2, nc2, cf in expanded_cf:
                if cf.get("wholeRow") and nr1 <= r <= nr2 and nc1 <= c <= nc2:
                    if check_conditional_rule(val, cf.get("operator") or cf.get("op") or "", _cf_target_val(cf)):
                        whole_row_cf[r] = {"color": cf.get("color", ""), "bg": cf.get("bg", "")}

    # 按条件动态隐藏行（rowHideRules: [{col, operator, value}]）
    for rule in (row_hide_rules or []):
        try:
            col_idx = int(rule.get("col", 0))
            op = str(rule.get("operator") or "eq")
            target_v = rule.get("value", "")
            for r in range(total_rows):
                if r in subtotal_rows:
                    continue
                if (r, col_idx) in raw_vals_map and check_conditional_rule(raw_vals_map[(r, col_idx)], op, target_v):
                    dyn_hidden_rows.add(r)
        except Exception:
            continue

    for key, cell in cells.items():
        r, c = map(int, key.split(","))
        val = raw_vals_map.get((r, c), "")
        style = copy.deepcopy(cell.get("style", {}))
        svg_html = cell.get("svg", "")
        link_url = ""

        # 先应用整行染色覆盖（=ROWCOLOR 或条件预警整行高亮），再让单元格级 =COLOR 精准覆盖
        for ov_map in (whole_row_cf, row_color_overrides):
            if r in ov_map:
                if ov_map[r].get("color"):
                    style["color"] = ov_map[r]["color"]
                if ov_map[r].get("bg"):
                    style["bg"] = ov_map[r]["bg"]

        # 解包公式生成的动态颜色 / 整行颜色 / 超链接标记
        if isinstance(val, str):
            if val.startswith("__THCOLOR__|") or val.startswith("__THROWCOLOR__|"):
                parts = val.split("|", 3)
                if len(parts) == 4:
                    if parts[1]:
                        style["color"] = parts[1]
                    if parts[2]:
                        style["bg"] = parts[2]
                    val = parts[3]
            elif val.startswith("__THLINK__|"):
                parts = val.split("|", 2)
                if len(parts) == 3:
                    link_url = parts[1]
                    val = parts[2]

        if r not in subtotal_rows:
            for nr1, nc1, nr2, nc2, cf in expanded_cf:
                if nr1 <= r <= nr2 and nc1 <= c <= nc2:
                    if check_conditional_rule(val, cf.get("operator") or cf.get("op") or "", _cf_target_val(cf)):
                        if cf.get("color"):
                            style["color"] = cf["color"]
                        if cf.get("bg"):
                            style["bg"] = cf["bg"]
                        style["bold"] = True

        dict_code = style.get("dictCode")
        display = format_display_value(val, style.get("format", "general"), bool(style.get("hideZero")))
        if dict_code and val not in (None, ""):
            if dict_code not in dict_cache:
                dict_cache[dict_code] = resolve_dictionary(dict_code)
            entry = dict_cache[dict_code].get("map", {}).get(str(val))
            if entry:
                display = str(entry.get("label", display))
                if entry.get("color") and not style.get("color"):
                    style["color"] = entry["color"]
                    style["bold"] = True

        drill_obj = None
        if style.get("drillReportCode") and val not in (None, ""):
            drill_obj = {
                "reportCode": style["drillReportCode"],
                "paramName": style.get("drillParamName") or "region",
                "paramValue": str(val),
            }

        cell_out: dict[str, Any] = {"raw": val, "display": display, "style": style}
        if svg_html:
            cell_out["svg"] = svg_html
        if link_url:
            cell_out["linkUrl"] = link_url
        if drill_obj:
            cell_out["drill"] = drill_obj
        if cell.get("editable"):
            cell_out["editable"] = cell["editable"]
        if cell.get("comment"):
            cell_out["comment"] = str(cell["comment"])
        if cell.get("validation"):
            cell_out["validation"] = cell["validation"]
        if cell.get("richHtml"):
            cell_out["richHtml"] = str(cell["richHtml"])
        if (r, c) in formula_errors:
            cell_out["formulaError"] = formula_errors[(r, c)]
        orig_cell_val = cell.get("value")
        if (
            isinstance(orig_cell_val, str)
            and orig_cell_val.startswith("=")
            and not orig_cell_val.startswith("=#{")
            and not _is_py_formula(orig_cell_val)
        ):
            cell_out["formula"] = orig_cell_val

        # 单元格数据条、三色阶热力图与趋势图标集计算
        if c in col_bounds and r not in subtotal_rows:
            num = to_number(val)
            if num is not None:
                lo, hi, avg_v = col_bounds[c]
                if style.get("dataBar") and hi > 0:
                    cell_out["dataBarPct"] = round(max(4.0, min(100.0, (max(0.0, num) / hi) * 100.0)), 1)
                if style.get("colorScale") and hi > lo:
                    ratio = max(0.0, min(1.0, (num - lo) / (hi - lo)))
                    # 红 (#FCA5A5) -> 黄 (#FEF08A) -> 绿 (#86EFAC) 柔和热力三色阶
                    if ratio <= 0.5:
                        t_r = ratio * 2.0
                        rr = round(252 + (254 - 252) * t_r)
                        gg = round(165 + (240 - 165) * t_r)
                        bb = round(165 + (138 - 165) * t_r)
                    else:
                        t_r = (ratio - 0.5) * 2.0
                        rr = round(254 + (134 - 254) * t_r)
                        gg = round(240 + (239 - 240) * t_r)
                        bb = round(138 + (172 - 138) * t_r)
                    st_out = dict(cell_out.get("style") or {})
                    if not st_out.get("bg"):
                        st_out["bg"] = f"rgb({rr},{gg},{bb})"
                        cell_out["style"] = st_out
                if style.get("iconSet"):
                    cell_out["iconTrend"] = "up" if num > avg_v * 1.05 else ("down" if num < avg_v * 0.95 else "flat")

        rendered_cells[key] = cell_out

    # 附带报表内嵌图表数据，并把设计态单元格行号 cellRow 经由 row_map 映射到展开后的实际行号 renderedRow
    resolved_charts = []
    for ch in embedded_charts:
        c_code = ch.get("datasetCode", "")
        item = {**ch, "rows": datasets_data.get(c_code, [])}
        if ch.get("cellRow") is not None and ch.get("cellCol") is not None:
            try:
                orig_r = int(ch["cellRow"])
                mapped_r = row_map[orig_r][0] if orig_r in row_map else orig_r
                item["renderedRow"] = mapped_r
                item["renderedCol"] = int(ch["cellCol"])
            except Exception:
                pass
        resolved_charts.append(item)

    mapped_page_breaks: set[int] = set()
    for pbr in (page_break_rows or []):
        try:
            orig_r = int(pbr)
            mapped_page_breaks.add(row_map[orig_r][1] if orig_r in row_map else orig_r)
        except Exception:
            continue

    mapped_row_groups: list[dict[str, Any]] = []
    for rg in (row_groups or []):
        try:
            r1_orig, r2_orig = int(rg.get("r1", 0)), int(rg.get("r2", 0))
            nr1 = row_map[r1_orig][0] if r1_orig in row_map else r1_orig
            nr2 = row_map[r2_orig][1] if r2_orig in row_map else r2_orig
            if nr2 >= nr1:
                mapped_row_groups.append({"r1": nr1, "r2": nr2, "collapsed": bool(rg.get("collapsed"))})
        except Exception:
            pass

    return {
        "name": sheet_name,
        "rows": total_rows,
        "cols": total_cols,
        "colWidths": {str(c): int(col_widths.get(str(c), 100)) for c in range(total_cols)},
        "rowHeights": {str(r): int(row_heights.get(str(r), 26)) for r in range(total_rows)},
        "freeze": freeze,
        "merges": merges,
        "conditionalFormats": mapped_cond_formats,
        "subtotalRows": sorted(subtotal_rows),
        "hiddenRows": sorted(dyn_hidden_rows),
        "hiddenCols": sorted({int(x) for x in (hidden_cols or [])}),
        "pageBreakRows": sorted(mapped_page_breaks),
        "repeatHeaderRows": max(0, int(repeat_header_rows or 0)),
        "tabColor": tab_color,
        "printArea": print_area,
        "rowGroups": mapped_row_groups,
        "charts": resolved_charts,
        "writeback": writeback,
        "protected": protected,
        "autoFilter": auto_filter,
        "hidden": hidden,
        "cells": rendered_cells,
    }


def _eval_hide_expr(expr: str, runtime_params: dict[str, Any] | None = None, row_vals: list[Any] | None = None) -> bool:
    """安全求值动态隐藏行/列条件表达式，支持 `param.key == '1'`、`!= ''`、`SUM == 0` 等常见规则。"""
    raw = str(expr or "").strip()
    if not raw:
        return False
    rp = runtime_params or {}
    # 替换 #{param.xxx} 或 param.xxx
    def _sub_param(m: re.Match[str]) -> str:
        val = str(rp.get(m.group(1), "")).replace("'", "")
        return f"'{val}'"

    norm = re.sub(r"#\{\s*param\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\}", _sub_param, raw)
    norm = re.sub(r"\bparam\.([a-zA-Z_][a-zA-Z0-9_]*)\b", _sub_param, norm)
    if row_vals is not None and "ROW_SUM" in norm.upper():
        rsum = sum(to_number(v) or 0.0 for v in row_vals)
        norm = re.sub(r"\bROW_SUM\b", str(rsum), norm, flags=re.IGNORECASE)
    m = re.match(r"^\s*('[^']*'|\"[^\"]*\"|-?\d+(?:\.\d+)?)\s*(==|!=|>=|<=|>|<)\s*('[^']*'|\"[^\"]*\"|-?\d+(?:\.\d+)?)\s*$", norm)
    if not m:
        return norm.lower() in ("true", "1")
    lhs_s, op, rhs_s = m.group(1), m.group(2), m.group(3)
    def _parse(tok: str) -> Any:
        if (tok.startswith("'") and tok.endswith("'")) or (tok.startswith('"') and tok.endswith('"')):
            return tok[1:-1]
        return float(tok)
    lv, rv = _parse(lhs_s), _parse(rhs_s)
    if isinstance(lv, float) and isinstance(rv, float):
        a, b = lv, rv
    else:
        a, b = str(lv), str(rv)
    if op == "==":
        return a == b
    if op == "!=":
        return a != b
    if op == ">":
        return a > b
    if op == ">=":
        return a >= b
    if op == "<":
        return a < b
    if op == "<=":
        return a <= b
    return False


def resolve_report_params(
    report_config: dict[str, Any],
    runtime_params: dict[str, Any] | None = None,
    dict_cache: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """解析报表查询参数选项（支持数据字典与基于父参数的级联数据集选项联动）。"""
    rp = runtime_params or {}
    dcache = dict_cache if dict_cache is not None else {}
    resolved = copy.deepcopy(report_config.get("params") or [])
    for p in resolved:
        dcode = p.get("dictCode")
        if dcode:
            if dcode not in dcache:
                dcache[dcode] = resolve_dictionary(dcode)
            d_items = dcache[dcode].get("items") or []
            if d_items:
                p["options"] = [{"value": "", "label": ""}] + [
                    {"value": str(it.get("value", "")), "label": str(it.get("label", it.get("value", "")))}
                    for it in d_items
                ]
        ds_code = str(p.get("datasetCode") or "").strip()
        if ds_code:
            parent_param = str(p.get("parentParam") or "").strip()
            parent_field = str(p.get("parentField") or parent_param).strip()
            val_field = str(p.get("valueField") or p.get("name") or "").strip()
            lbl_field = str(p.get("labelField") or val_field).strip()
            q_params: dict[str, Any] = {}
            if parent_param and rp.get(parent_param) not in (None, ""):
                q_params[parent_field] = rp.get(parent_param)
            try:
                res = execute_dataset_by_code(ds_code, runtime_params=q_params, limit=500)
                seen: set[str] = set()
                opts = [{"value": "", "label": ""}]
                for row in res.get("rows") or []:
                    v = str(row.get(val_field, "")).strip()
                    if not v or v in seen:
                        continue
                    seen.add(v)
                    opts.append({"value": v, "label": str(row.get(lbl_field, v))})
                p["options"] = opts
            except Exception:
                pass
    return resolved


def render_report(
    report_config: dict[str, Any],
    runtime_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sheets_cfg = report_config.get("sheets") or []
    dataset_codes: set[str] = set(report_config.get("datasetCodes") or [])
    print_cfg = report_config.get("printConfig") or {
        "paper": "A4",
        "orientation": "landscape",
        "marginMm": 10,
        "showPageBreak": True,
        "fixedRowsPerPage": 0,
        "headerText": "",
        "footerText": "",
        "watermarkText": "",
        "bgImageUrl": "",
        "bgOpacity": 0.18,
    }
    fixed_rows = int(print_cfg.get("fixedRowsPerPage") or 0)

    for sheet in sheets_cfg:
        for cell in (sheet.get("cells") or {}).values():
            val = str(cell.get("value", ""))
            for regex in (BIND_FIRST_RE, BIND_GROUP_RE, BIND_ACROSS_RE, BIND_FIELD_RE):
                for m in regex.finditer(val):
                    dataset_codes.add(m.group(1))
            for mm in BIND_MEDIA_RE.finditer(val):
                inner = mm.group(2).strip()
                if "." in inner and not inner.startswith(("'", '"')):
                    dataset_codes.add(inner.split(".", 1)[0].strip())
            for dm in DB_FN_RE.finditer(val):
                dataset_codes.add(dm.group(1).strip())
        for ch in sheet.get("charts") or []:
            if ch.get("datasetCode"):
                dataset_codes.add(str(ch["datasetCode"]))
        for lb in sheet.get("loopBlocks") or []:
            if lb.get("datasetCode"):
                dataset_codes.add(str(lb["datasetCode"]))

    ds_map, dataset_errors = execute_datasets_parallel(sorted(dataset_codes), runtime_params=runtime_params)
    if dataset_errors:
        from backend.services.runtime_log import get_runtime_logger
        rlog = get_runtime_logger()
        for ds_code, ds_err in dataset_errors.items():
            rlog.log_throttled(f"report:render_ds:{ds_code}", "WARNING", "report", "dataset_error", f"报表渲染数据集 {ds_code} 查询失败：{ds_err}", cooldown_sec=60.0)
    datasets_data: dict[str, list[dict[str, Any]]] = {
        c: (ds_map.get(c) or {}).get("rows", []) for c in sorted(dataset_codes)
    }
    truncated_datasets: list[str] = [
        c for c in sorted(dataset_codes) if (ds_map.get(c) or {}).get("truncated")
    ]

    dict_cache: dict[str, dict[str, Any]] = {}
    resolved_params = resolve_report_params(report_config, runtime_params=runtime_params, dict_cache=dict_cache)

    named_ranges = report_config.get("namedRanges") if isinstance(report_config.get("namedRanges"), dict) else {}

    def _apply_dynamic_hide_rules(sh_cfg: dict[str, Any], rsh: dict[str, Any]) -> None:
        h_rows = set(rsh.get("hiddenRows") or [])
        h_cols = set(rsh.get("hiddenCols") or [])
        cells_map = rsh.get("cells") or {}
        for rule in (sh_cfg.get("rowHideRules") or []):
            if not isinstance(rule, dict):
                continue
            expr = str(rule.get("expr") or "").strip()
            target_r = rule.get("row")
            if target_r is not None and str(target_r).isdigit():
                ri = int(target_r)
                rvals = [cells_map.get(f"{ri},{ci}", {}).get("raw") for ci in range(int(rsh.get("cols") or 0))]
                if _eval_hide_expr(expr, runtime_params, row_vals=rvals):
                    h_rows.add(ri)
            elif expr:
                for ri in range(int(rsh.get("rows") or 0)):
                    rvals = [cells_map.get(f"{ri},{ci}", {}).get("raw") for ci in range(int(rsh.get("cols") or 0))]
                    if _eval_hide_expr(expr, runtime_params, row_vals=rvals):
                        h_rows.add(ri)
        for rule in (sh_cfg.get("colHideRules") or []):
            if not isinstance(rule, dict):
                continue
            expr = str(rule.get("expr") or "").strip()
            target_c = rule.get("col")
            if target_c is not None and str(target_c).isdigit() and _eval_hide_expr(expr, runtime_params):
                h_cols.add(int(target_c))
        for k, orig_c in (sh_cfg.get("cells") or {}).items():
            hexpr = str((orig_c or {}).get("hideExpr") or "").strip()
            if hexpr and _eval_hide_expr(hexpr, runtime_params) and k in cells_map:
                cells_map[k]["display"] = ""
                cells_map[k]["hidden"] = True
        rsh["hiddenRows"] = sorted(h_rows)
        rsh["hiddenCols"] = sorted(h_cols)

    def _render_one(sh: dict[str, Any], other_getter: Any = None) -> dict[str, Any]:
        across_pos: tuple[int, int, str, str] | None = None
        for key, cell in (sh.get("cells") or {}).items():
            am = BIND_ACROSS_RE.search(str(cell.get("value", "")))
            if am:
                r, c = map(int, key.split(","))
                across_pos = (r, c, am.group(1), am.group(2))
                break
        if across_pos:
            out_sh = _render_crosstab_sheet(sh, datasets_data, across_pos, dict_cache, get_other_sheet_cell=other_getter, named_ranges=named_ranges, py_params=runtime_params)
        else:
            out_sh = _render_standard_sheet(sh, datasets_data, dict_cache, fixed_rows, get_other_sheet_cell=other_getter, named_ranges=named_ranges, py_params=runtime_params)
        _apply_dynamic_hide_rules(sh, out_sh)
        return out_sh

    rendered_sheets: list[dict[str, Any]] = [_render_one(sh, None) for sh in sheets_cfg]

    # 第二轮跨 Sheet 公式求值：若存在含 "!" 的跨工作表引用或含跨表命名区域，构建全表值索引并重算
    has_cross_named = any("!" in str(v) for v in named_ranges.values())
    has_cross_sheet = has_cross_named or any(
        isinstance(cell.get("value"), str) and cell["value"].startswith("=") and "!" in cell["value"]
        for sh in sheets_cfg
        for cell in (sh.get("cells") or {}).values()
    )
    if has_cross_sheet and len(rendered_sheets) > 1:
        sheet_val_map: dict[str, dict[tuple[int, int], Any]] = {}
        for rsh in rendered_sheets:
            sname = str(rsh.get("name") or "")
            smap: dict[tuple[int, int], Any] = {}
            for k, cv in (rsh.get("cells") or {}).items():
                rr, cc = map(int, k.split(","))
                smap[(rr, cc)] = cv.get("raw", "")
            sheet_val_map[sname] = smap
            sheet_val_map[sname.lower()] = smap

        def _get_other(sname: str, r: int, c: int) -> Any:
            smap = sheet_val_map.get(sname) or sheet_val_map.get(sname.lower())
            return smap.get((r, c), "") if smap else ""

        def _sync_sheet_val_map(rsh_item: dict[str, Any]) -> bool:
            sname = str(rsh_item.get("name") or "")
            old_map = sheet_val_map.get(sname) or {}
            smap: dict[tuple[int, int], Any] = {}
            for k, cv in (rsh_item.get("cells") or {}).items():
                rr, cc = map(int, k.split(","))
                smap[(rr, cc)] = cv.get("raw", "")
            changed = smap != old_map
            sheet_val_map[sname] = smap
            sheet_val_map[sname.lower()] = smap
            return changed

        for _round in range(4):
            any_changed = False
            for idx, sh in enumerate(sheets_cfg):
                if has_cross_named or any(isinstance(cell.get("value"), str) and cell["value"].startswith("=") and "!" in cell["value"] for cell in (sh.get("cells") or {}).values()):
                    rendered_sheets[idx] = _render_one(sh, _get_other)
                    if _sync_sheet_val_map(rendered_sheets[idx]):
                        any_changed = True
            if not any_changed:
                break

    def _inspect_cell_hierarchy(sh_cfg: dict[str, Any]) -> dict[str, Any]:
        """解析显式左父格/上父格（leftParent/topParent）依赖图并检测环依赖。"""
        relations: list[dict[str, str]] = []
        adj: dict[str, list[str]] = {}
        indeg: dict[str, int] = {}
        for k, cell in (sh_cfg.get("cells") or {}).items():
            if not isinstance(cell, dict):
                continue
            lp = str(cell.get("leftParent") or "").strip()
            tp = str(cell.get("topParent") or "").strip()
            for p_kind, p_ref in (("left", lp), ("top", tp)):
                if not p_ref:
                    continue
                relations.append({"cell": k, "parent": p_ref, "axis": p_kind})
                adj.setdefault(p_ref, []).append(k)
                indeg.setdefault(p_ref, 0)
                indeg[k] = indeg.get(k, 0) + 1
        q = [n for n, d in indeg.items() if d == 0]
        order: list[str] = []
        while q:
            u = q.pop(0)
            order.append(u)
            for v in adj.get(u, []):
                indeg[v] -= 1
                if indeg[v] == 0:
                    q.append(v)
        has_cycle = len(order) < len(indeg)
        return {"relations": relations, "order": order, "hasCycle": has_cycle}

    def _paginate_rendered_sheet(rsh: dict[str, Any], page: int, page_size: int, header_rows: int) -> dict[str, Any]:
        """服务端按页切片大表单元格，保留表头并重映射合并区间与行号，降低前端渲染压力。"""
        total_rows = int(rsh.get("rows") or 0)
        hdr = max(0, min(header_rows, total_rows))
        data_total = max(0, total_rows - hdr)
        total_pages = max(1, (data_total + page_size - 1) // page_size)
        cur_page = max(1, min(page, total_pages))
        start_r = hdr + (cur_page - 1) * page_size
        end_r = min(total_rows, start_r + page_size)

        keep_rows = list(range(0, hdr)) + list(range(start_r, end_r))
        row_remap = {orig_r: new_r for new_r, orig_r in enumerate(keep_rows)}
        old_cells = rsh.get("cells") or {}
        new_cells: dict[str, Any] = {}
        for k, val in old_cells.items():
            try:
                rr_s, cc_s = k.split(",", 1)
                rr = int(rr_s)
            except Exception:
                continue
            if rr in row_remap:
                new_cells[f"{row_remap[rr]},{cc_s}"] = val

        new_merges: list[dict[str, Any]] = []
        for m in (rsh.get("merges") or []):
            mr1, mr2 = int(m.get("r1", 0)), int(m.get("r2", 0))
            if mr1 in row_remap and mr2 in row_remap:
                new_merges.append({**m, "r1": row_remap[mr1], "r2": row_remap[mr2]})

        return {
            **rsh,
            "rows": len(keep_rows),
            "cells": new_cells,
            "merges": new_merges,
            "pagination": {
                "page": cur_page,
                "pageSize": page_size,
                "totalRows": data_total,
                "totalPages": total_pages,
                "headerRows": hdr,
                "fullRows": total_rows,
            },
        }

    for idx, sh in enumerate(sheets_cfg):
        hinfo = _inspect_cell_hierarchy(sh)
        if hinfo["relations"]:
            rendered_sheets[idx]["hierarchyInfo"] = hinfo

    # 可选服务端分页切片：通过运行时参数 __page / __page_size（可选 __header_rows）按页返回
    req_page_size = int(to_number((runtime_params or {}).get("__page_size")) or 0)
    if req_page_size > 0:
        req_page = max(1, int(to_number((runtime_params or {}).get("__page")) or 1))
        for idx, rsh in enumerate(rendered_sheets):
            sh_cfg = sheets_cfg[idx] if idx < len(sheets_cfg) else {}
            default_hdr = int((sh_cfg.get("freeze") or {}).get("row") or sh_cfg.get("repeatHeaderRows") or 2)
            req_hdr = int(to_number((runtime_params or {}).get("__header_rows")) or default_hdr)
            rendered_sheets[idx] = _paginate_rendered_sheet(rsh, req_page, req_page_size, req_hdr)

    return {
        "sheets": rendered_sheets,
        "params": resolved_params,
        "printConfig": print_cfg,
        "namedRanges": dict(report_config.get("namedRanges") or {}),
        "errors": dataset_errors,
        "truncatedDatasets": truncated_datasets,
    }
