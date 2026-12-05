"""多格式报表导出服务 V3.0：Excel(.xlsx 精致/精简/分Sheet/冻结窗格)、CSV、JSON 与含水印/数据条/条码的离线 HTML。"""

from __future__ import annotations

import base64
import csv
import html
import io
import json
import re
from typing import Any

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, PieChart, RadarChart, Reference
from openpyxl.comments import Comment
from openpyxl.formatting.rule import DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Protection, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.pagebreak import Break

try:
    from openpyxl.cell.rich_text import CellRichText, TextBlock
    from openpyxl.cell.text import InlineFont
except Exception:  # pragma: no cover
    CellRichText = None
    TextBlock = None
    InlineFont = None

from backend.services.formula_engine import to_number


def _html_to_cell_richtext(rich_html: str, default_font_name: str = "Microsoft YaHei", default_size: int = 11) -> Any:
    """将安全内联 richHtml（b/i/u/s/span color/br）转为 openpyxl CellRichText（失败或不支持时返回纯文本）。"""
    if not rich_html:
        return ""
    plain_fallback = re.sub(r"<br\s*/?>", "\n", str(rich_html), flags=re.IGNORECASE)
    plain_fallback = html.unescape(re.sub(r"<[^>]+>", "", plain_fallback))
    if CellRichText is None or TextBlock is None or InlineFont is None:
        return plain_fallback
    try:
        tokens = re.split(r"(<[^>]+>)", str(rich_html))
        blocks: list[Any] = []
        bold_n, italic_n, ul_n, strike_n = 0, 0, 0, 0
        color_stack: list[str | None] = []
        tag_stack: list[str] = []
        for tok in tokens:
            if not tok:
                continue
            if tok.startswith("<") and tok.endswith(">"):
                low = tok.lower()
                if low.startswith("<br"):
                    blocks.append("\n")
                elif low.startswith("</"):
                    tname = re.sub(r"^<\s*/\s*([a-z0-9]+).*>$", r"\1", low)
                    if tag_stack:
                        tag_stack.pop()
                    if tname in ("b", "strong"):
                        bold_n = max(0, bold_n - 1)
                    elif tname in ("i", "em"):
                        italic_n = max(0, italic_n - 1)
                    elif tname == "u":
                        ul_n = max(0, ul_n - 1)
                    elif tname in ("s", "strike"):
                        strike_n = max(0, strike_n - 1)
                    if color_stack and tname in ("span", "font"):
                        color_stack.pop()
                else:
                    m_name = re.match(r"^<\s*([a-z0-9]+)", low)
                    tname = m_name.group(1) if m_name else ""
                    tag_stack.append(tname)
                    if tname in ("b", "strong"):
                        bold_n += 1
                    elif tname in ("i", "em"):
                        italic_n += 1
                    elif tname == "u":
                        ul_n += 1
                    elif tname in ("s", "strike"):
                        strike_n += 1
                    elif tname in ("span", "font"):
                        m_col = re.search(r"color\s*[:=]\s*['\"]?(#[0-9a-f]{3,6})", tok, re.IGNORECASE)
                        color_stack.append(_clean_hex(m_col.group(1)) if m_col else None)
            else:
                txt = html.unescape(tok)
                if not txt:
                    continue
                cur_col = next((c for c in reversed(color_stack) if c), None)
                if bold_n or italic_n or ul_n or strike_n or cur_col:
                    ifont = InlineFont(
                        rFont=default_font_name,
                        sz=default_size,
                        b=bool(bold_n),
                        i=bool(italic_n),
                        u="single" if ul_n else None,
                        strike=bool(strike_n),
                        color=cur_col or "0F172A",
                    )
                    blocks.append(TextBlock(ifont, txt))
                else:
                    blocks.append(txt)
        return CellRichText(*blocks) if blocks else plain_fallback
    except Exception:
        return plain_fallback


def _clean_hex(color: str | None) -> str | None:
    if not color or not isinstance(color, str):
        return None
    raw = color.strip()
    m_rgb = re.match(r"^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})", raw, re.IGNORECASE)
    if m_rgb:
        r, g, b = (max(0, min(255, int(m_rgb.group(i)))) for i in (1, 2, 3))
        return f"{r:02X}{g:02X}{b:02X}"
    s = raw.lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) == 6 and all(ch in "0123456789abcdefABCDEF" for ch in s):
        return s.upper()
    return None


_NON_EXCEL_PRIVATE_FN_RE = re.compile(
    r"\b(?:RMBUPPER|YOY|MOM|PREV|ROWCOLOR|COLOR|DBSUM|DBCOUNT|DBAVG|DBMAX|DBMIN|ROWNUM|PERCENT|PY|PYTHON)\s*\(",
    re.IGNORECASE,
)


def _excel_num_format(fmt: str | None) -> str:
    presets = {
        "int": "#,##0",
        "number0": "#,##0",
        "number1": "#,##0.0",
        "number2": "#,##0.00",
        "number3": "#,##0.000",
        "number4": "#,##0.0000",
        "currency": "¥#,##0.00",
        "accounting": '_ "¥"* #,##0.00_ ;_ "¥"* -#,##0.00_ ;_ "¥"* "-"??_ ;_ @_ ',
        "percent": '0.00"%"',
        "percent_ratio": "0.00%",
        "scientific": "0.00E+00",
        "date": "yyyy-mm-dd",
        "time": "hh:mm:ss",
        "text": "@",
        "special_zip": "000000",
    }
    if not fmt or fmt == "general":
        return "General"
    if fmt in presets:
        return presets[fmt]
    return str(fmt)


def _export_report_to_xlsx_stream(
    rendered: dict[str, Any],
    *,
    max_rows_per_sheet: int = 60000,
    keep_formulas: bool = False,
) -> bytes:
    """流式低内存 XLSX 导出（openpyxl write_only=True），面向十万级大表导出避免内存峰值飙升。"""
    wb = Workbook(write_only=True)
    sheets = rendered.get("sheets") or []
    if not sheets:
        ws = wb.create_sheet(title="Sheet1")
        ws.append([])
    for s_idx, sheet in enumerate(sheets):
        base_name = (sheet.get("name") or f"Sheet{s_idx + 1}")[:28]
        total_rows = int(sheet.get("rows", 1))
        total_cols = int(sheet.get("cols", 1))
        cells = sheet.get("cells") or {}
        chunk_size = max(100, int(max_rows_per_sheet))
        num_chunks = max(1, (total_rows + chunk_size - 1) // chunk_size)

        # 按行索引聚合非空单元格，避免 O(R*C) 反复哈希查询
        rows_bucket: dict[int, dict[int, Any]] = {}
        for k, cd in cells.items():
            try:
                rr_s, cc_s = k.split(",", 1)
                rr, cc = int(rr_s), int(cc_s)
            except Exception:
                continue
            rows_bucket.setdefault(rr, {})[cc] = cd

        for chunk_idx in range(num_chunks):
            r_start = chunk_idx * chunk_size
            r_end = min(total_rows, r_start + chunk_size)
            ws_title = base_name if chunk_idx == 0 else f"{base_name}_{chunk_idx + 1}"
            ws = wb.create_sheet(title=ws_title[:31])
            for r in range(r_start, r_end):
                row_cells = rows_bucket.get(r)
                if not row_cells:
                    ws.append([None])
                    continue
                max_c = max(row_cells.keys())
                limit_c = min(total_cols, max_c + 1)
                line_vals: list[Any] = [None] * limit_c
                for c, cd in row_cells.items():
                    if c < 0 or c >= limit_c:
                        continue
                    formula_str = str(cd.get("formula") or "").strip() if isinstance(cd, dict) else ""
                    if keep_formulas and formula_str.startswith("=") and not formula_str.startswith("=#{") and not _NON_EXCEL_PRIVATE_FN_RE.search(formula_str):
                        line_vals[c] = formula_str
                    else:
                        raw_v = cd.get("raw") if isinstance(cd, dict) else cd
                        disp_v = cd.get("display", "") if isinstance(cd, dict) else str(cd)
                        st_fmt = str(((cd.get("style") or {}).get("format") or "") if isinstance(cd, dict) else "").lower()
                        raw_str = str(raw_v).strip() if isinstance(raw_v, (str, int)) and not isinstance(raw_v, bool) else ""
                        keep_as_text = (
                            st_fmt == "text"
                            or (isinstance(raw_v, str) and raw_str.isdigit() and len(raw_str) > 1 and raw_str.startswith("0"))
                            or (raw_str.lstrip("-").isdigit() and len(raw_str.lstrip("-")) >= 16)
                        )
                        num = None if keep_as_text else to_number(raw_v)
                        cell_out = (raw_str if (keep_as_text and raw_str) else (num if (num is not None and raw_v not in ("", None)) else disp_v))
                        if not keep_formulas and isinstance(cell_out, str) and cell_out.startswith("="):
                            cell_out = "'" + cell_out
                        line_vals[c] = cell_out
                ws.append(line_vals)

    # 写入工作簿级命名区域（DefinedName）并开启打开时自动重算
    named_ranges_all: dict[str, str] = dict(rendered.get("namedRanges") or {})
    for sh in sheets:
        if isinstance(sh.get("namedRanges"), dict):
            named_ranges_all.update(sh["namedRanges"])
    if named_ranges_all:
        try:
            from openpyxl.workbook.defined_name import DefinedName
            first_sheet_title = wb.sheetnames[0] if wb.sheetnames else "Sheet1"
            for dn_key, dn_ref in named_ranges_all.items():
                dn_name = str(dn_key or "").strip()
                dn_val = str(dn_ref or "").strip()
                if not dn_name or not dn_val:
                    continue
                if "!" not in dn_val:
                    dn_val = f"'{first_sheet_title}'!{dn_val}"
                wb.defined_names[dn_name] = DefinedName(name=dn_name, attr_text=dn_val)
        except Exception:
            pass
    try:
        wb.calculation.fullCalcOnLoad = True
    except Exception:
        pass

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def export_report_to_xlsx(
    rendered: dict[str, Any],
    *,
    mode: str = "styled",
    max_rows_per_sheet: int = 60000,
    keep_formulas: bool = False,
) -> bytes:
    sheets = rendered.get("sheets") or []
    max_sheet_rows = max((int(s.get("rows", 0)) for s in sheets), default=0)
    if mode in ("stream", "fast") or (mode == "compact" and max_sheet_rows >= 5000):
        return _export_report_to_xlsx_stream(
            rendered,
            max_rows_per_sheet=max_rows_per_sheet,
            keep_formulas=keep_formulas,
        )

    wb = Workbook()
    wb.remove(wb.active)

    print_cfg = rendered.get("printConfig") or {}
    thin_side = Side(style="thin", color="CBD5E1")
    thin_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    if not sheets:
        wb.create_sheet(title="Sheet1")

    for s_idx, sheet in enumerate(sheets):
        base_name = (sheet.get("name") or f"Sheet{s_idx + 1}")[:28]
        total_rows = int(sheet.get("rows", 1))
        total_cols = int(sheet.get("cols", 1))
        cells = sheet.get("cells") or {}
        merges = sheet.get("merges") or []
        col_widths = sheet.get("colWidths") or {}
        row_heights = sheet.get("rowHeights") or {}
        freeze = sheet.get("freeze") or {}
        hidden_rows = {int(x) for x in (sheet.get("hiddenRows") or [])}
        hidden_cols = {int(x) for x in (sheet.get("hiddenCols") or [])}
        page_break_rows = {int(x) for x in (sheet.get("pageBreakRows") or [])}
        repeat_hdr = int(sheet.get("repeatHeaderRows") or 0)

        chunk_size = max(100, int(max_rows_per_sheet))
        num_chunks = max(1, (total_rows + chunk_size - 1) // chunk_size)

        for chunk_idx in range(num_chunks):
            r_start = chunk_idx * chunk_size
            r_end = min(total_rows, r_start + chunk_size)
            ws_title = base_name if chunk_idx == 0 else f"{base_name}_{chunk_idx + 1}"
            ws = wb.create_sheet(title=ws_title[:31])
            if sheet.get("hidden"):
                ws.sheet_state = "hidden"
            tab_hex = _clean_hex(sheet.get("tabColor"))
            if tab_hex:
                ws.sheet_properties.tabColor = tab_hex

            ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE if print_cfg.get("orientation") == "landscape" else ws.ORIENTATION_PORTRAIT
            ws.page_setup.paperSize = ws.PAPERSIZE_A3 if print_cfg.get("paper") == "A3" else ws.PAPERSIZE_A4
            if print_cfg.get("fitToWidth"):
                ws.sheet_properties.pageSetUpPr.fitToPage = True
                ws.page_setup.fitToWidth = 1
                ws.page_setup.fitToHeight = 0
            ws.sheet_view.showGridLines = True
            ws.print_options.gridLines = bool(print_cfg.get("printGridlines", False))
            ws.print_options.headings = bool(print_cfg.get("printHeadings", False))
            if chunk_idx == 0 and repeat_hdr > 0:
                ws.print_title_rows = f"1:{repeat_hdr}"
            if chunk_idx == 0 and sheet.get("printArea"):
                ws.print_area = str(sheet["printArea"]).strip()
            sh_print_cfg = {**print_cfg, **(sheet.get("printConfig") or {})}
            if sh_print_cfg.get("headerText"):
                ws.oddHeader.center.text = str(sh_print_cfg["headerText"])
            if sh_print_cfg.get("footerText"):
                ws.oddFooter.center.text = str(sh_print_cfg["footerText"])
            try:
                if sh_print_cfg.get("marginTop") is not None:
                    ws.page_margins.top = max(0.1, float(sh_print_cfg["marginTop"]) / 25.4)
                if sh_print_cfg.get("marginBottom") is not None:
                    ws.page_margins.bottom = max(0.1, float(sh_print_cfg["marginBottom"]) / 25.4)
                if sh_print_cfg.get("marginLeft") is not None:
                    ws.page_margins.left = max(0.1, float(sh_print_cfg["marginLeft"]) / 25.4)
                if sh_print_cfg.get("marginRight") is not None:
                    ws.page_margins.right = max(0.1, float(sh_print_cfg["marginRight"]) / 25.4)
            except Exception:
                pass

            # 构建行折叠分组映射（outlineLevel + collapsed）
            row_outline_map: dict[int, bool] = {}
            for rg in (sheet.get("rowGroups") or []):
                try:
                    gr1, gr2 = int(rg.get("r1", 0)), int(rg.get("r2", 0))
                    is_col = bool(rg.get("collapsed"))
                    for rr in range(gr1, gr2 + 1):
                        row_outline_map[rr] = row_outline_map.get(rr, False) or is_col
                except Exception:
                    pass

            fr = int(freeze.get("row") or 0)
            fc = int(freeze.get("col") or 0)
            if chunk_idx == 0 and (fr > 0 or fc > 0):
                ws.freeze_panes = f"{get_column_letter(fc + 1)}{fr + 1}"

            # 写入原生 Excel 自动筛选区与工作表保护开关
            af_cfg = sheet.get("autoFilter")
            if chunk_idx == 0 and isinstance(af_cfg, dict):
                try:
                    af_hr = int(af_cfg.get("headerRow", 0))
                    af_c1 = int(af_cfg.get("c1", 0))
                    af_c2 = int(af_cfg.get("c2", max(0, total_cols - 1)))
                    if 0 <= af_hr < total_rows and 0 <= af_c1 <= af_c2 < total_cols:
                        ws.auto_filter.ref = f"{get_column_letter(af_c1 + 1)}{af_hr + 1}:{get_column_letter(af_c2 + 1)}{total_rows}"
                except Exception:
                    pass
            is_sheet_protected = bool(sheet.get("protected"))
            if is_sheet_protected:
                ws.protection.sheet = True

            databar_cols: dict[int, list[int]] = {}
            dv_groups: dict[tuple[str, ...], list[str]] = {}
            for r in range(r_start, r_end):
                out_r = r - r_start + 1
                if r in hidden_rows:
                    ws.row_dimensions[out_r].hidden = True
                if r in row_outline_map:
                    ws.row_dimensions[out_r].outlineLevel = 1
                    if row_outline_map[r]:
                        ws.row_dimensions[out_r].hidden = True
                if r in page_break_rows:
                    ws.row_breaks.append(Break(id=out_r))
                if mode == "styled":
                    ws.row_dimensions[out_r].height = round(max(16.0, int(row_heights.get(str(r), 26)) * 0.75), 1)
                for c in range(total_cols):
                    cell_obj = cells.get(f"{r},{c}")
                    if not cell_obj:
                        continue
                    style = cell_obj.get("style") or {}
                    fmt = style.get("format", "general")
                    raw_str = str(cell_obj.get("raw", ""))
                    formula_str = str(cell_obj.get("formula") or raw_str)
                    keep_text_long = False
                    if keep_formulas and formula_str.startswith("=") and not formula_str.startswith("=#{") and not _NON_EXCEL_PRIVATE_FN_RE.search(formula_str):
                        val: Any = formula_str
                    elif _NON_EXCEL_PRIVATE_FN_RE.search(formula_str) and formula_str.startswith("="):
                        val = cell_obj.get("display", "") if str(cell_obj.get("raw", "")).startswith("=") else cell_obj.get("raw", "")
                    elif style.get("dictCode") or cell_obj.get("linkUrl"):
                        val = cell_obj.get("display", "")
                    elif mode == "styled" and cell_obj.get("richHtml") and not raw_str.startswith("="):
                        font_size_r = int(style.get("fontSize") or 11)
                        font_name_r = str(style.get("fontFamily") or "Microsoft YaHei").split(",")[0].strip().strip("'\"") or "Microsoft YaHei"
                        val = _html_to_cell_richtext(str(cell_obj["richHtml"]), font_name_r, max(9, min(font_size_r, 28)))
                    else:
                        val = cell_obj.get("raw", "")
                        val_s = str(val).strip() if isinstance(val, (str, int)) and not isinstance(val, bool) else ""
                        keep_text_long = (
                            str(fmt or "").lower() == "text"
                            or (isinstance(val, str) and val_s.isdigit() and len(val_s) > 1 and val_s.startswith("0"))
                            or (val_s.lstrip("-").isdigit() and len(val_s.lstrip("-")) >= 16)
                        )
                        if keep_text_long and val_s:
                            val = val_s
                        elif fmt in ("int", "number0", "number1", "number2", "number3", "number4", "currency", "percent", "percent_ratio") or (
                            isinstance(fmt, str) and fmt not in ("general", "date") and any(ch in fmt for ch in ("0", "#"))
                        ):
                            num = to_number(val)
                            if num is not None:
                                val = num

                    is_formula_val = keep_formulas and isinstance(val, str) and val.startswith("=") and not val.startswith("=#{") and not _NON_EXCEL_PRIVATE_FN_RE.search(val)
                    if not is_formula_val:
                        val = _sanitize_spreadsheet_formula_text(val)
                    xl_cell = ws.cell(row=out_r, column=c + 1, value=val)
                    if keep_text_long or (isinstance(val, str) and val.lstrip("-").isdigit() and len(val.lstrip("-")) >= 16):
                        xl_cell.number_format = "@"
                    if is_sheet_protected or style.get("locked") or style.get("unlocked"):
                        xl_cell.protection = Protection(
                            locked=bool(style.get("locked")) or (is_sheet_protected and not bool(style.get("unlocked"))),
                            hidden=bool(style.get("hiddenFormula")),
                        )
                    if cell_obj.get("linkUrl"):
                        _hl = str(cell_obj["linkUrl"]).strip()
                        if _hl.lower().startswith(("http://", "https://", "mailto:")):
                            xl_cell.hyperlink = _hl
                    if cell_obj.get("comment"):
                        xl_cell.comment = Comment(str(cell_obj["comment"]), "Report")
                    val_rule = cell_obj.get("validation")
                    if isinstance(val_rule, dict) and val_rule.get("options"):
                        opts_clean = tuple(str(x).strip() for x in val_rule["options"] if str(x).strip())
                        if opts_clean:
                            dv_groups.setdefault(opts_clean, []).append(f"{get_column_letter(c + 1)}{out_r}")
                    if mode == "styled":
                        if cell_obj.get("dataBarPct") is not None:
                            databar_cols.setdefault(c + 1, []).append(out_r)
                        trend_color = "047857" if cell_obj.get("iconTrend") == "up" else ("DC2626" if cell_obj.get("iconTrend") == "down" else None)
                        font_color = _clean_hex(style.get("color")) or trend_color or ("2563EB" if cell_obj.get("linkUrl") else "0F172A")
                        font_size = int(style.get("fontSize") or 11)
                        font_name = str(style.get("fontFamily") or "Microsoft YaHei").split(",")[0].strip().strip("'\"") or "Microsoft YaHei"
                        xl_cell.font = Font(
                            name=font_name,
                            size=max(9, min(font_size, 28)),
                            bold=bool(style.get("bold")),
                            italic=bool(style.get("italic")),
                            underline="single" if (style.get("underline") or cell_obj.get("linkUrl")) else None,
                            strike=bool(style.get("strike")),
                            color=font_color,
                        )
                        bg_hex = _clean_hex(style.get("bg"))
                        if bg_hex:
                            xl_cell.fill = PatternFill(start_color=bg_hex, end_color=bg_hex, fill_type="solid")
                        h_align = style.get("align", "left")
                        v_align = style.get("valign", "middle")
                        v_map = {"top": "top", "middle": "center", "bottom": "bottom"}
                        rot_raw = style.get("textRotate")
                        rot_xl = 255 if rot_raw == "vertical" else (90 if str(rot_raw) == "90" else (135 if str(rot_raw) == "-45" else (45 if str(rot_raw) == "45" else 0)))
                        xl_cell.alignment = Alignment(
                            horizontal=h_align if h_align in ("left", "center", "right") else "left",
                            vertical=v_map.get(v_align, "center"),
                            wrap_text=bool(style.get("wrap")),
                            indent=max(0, min(8, int(style.get("indent") or 0))),
                            text_rotation=rot_xl,
                        )
                        b_col = _clean_hex(style.get("borderColor")) or "CBD5E1"
                        b_dark = _clean_hex(style.get("borderColor")) or "334155"

                        def _mk_side(val_s: Any, default_all: bool) -> Side | None:
                            if val_s == "double":
                                return Side(style="double", color=b_dark)
                            if val_s == "thick":
                                return Side(style="medium", color=b_dark)
                            if val_s == "dashed":
                                return Side(style="dashed", color=b_col)
                            if val_s in ("thin", True):
                                return Side(style="thin", color=b_col)
                            return Side(style="thin", color=b_col) if default_all else None

                        has_side = any(style.get(k) for k in ("border", "borderTop", "borderBottom", "borderLeft", "borderRight", "diagonal"))
                        if has_side:
                            def_all = bool(style.get("border"))
                            has_diag = bool(style.get("diagonal"))
                            xl_cell.border = Border(
                                left=_mk_side(style.get("borderLeft"), def_all),
                                right=_mk_side(style.get("borderRight"), def_all),
                                top=_mk_side(style.get("borderTop"), def_all),
                                bottom=_mk_side(style.get("borderBottom"), def_all),
                                diagonal=Side(style="thin", color=b_dark) if has_diag else None,
                                diagonalDown=has_diag,
                            )
                        if style.get("wrap") and isinstance(val, str) and ("\n" in val or len(val) > 18):
                            est_lines = sum(max(1, (len(ln) + 15) // 16) for ln in val.split("\n"))
                            est_h = round(max(float(ws.row_dimensions[out_r].height or 19.5), est_lines * max(14.0, font_size * 1.45)), 1)
                            ws.row_dimensions[out_r].height = min(240.0, est_h)
                        if fmt and fmt != "general" and not style.get("dictCode") and not keep_text_long:
                            xl_cell.number_format = _excel_num_format(fmt)
                        if cell_obj.get("iconTrend") in ("up", "down"):
                            pfx = "▲ " if cell_obj["iconTrend"] == "up" else "▼ "
                            cur_nf = xl_cell.number_format if xl_cell.number_format != "General" else "#,##0.##"
                            xl_cell.number_format = f'"{pfx}"{cur_nf}'

            # 写入原生 Excel 条件格式数据条（DataBarRule）与规则条件格式（CellIsRule / ColorScaleRule / IconSetRule）
            if mode == "styled" and databar_cols:
                for col_idx, row_list in databar_cols.items():
                    if not row_list:
                        continue
                    col_l = get_column_letter(col_idx)
                    rng_ref = f"{col_l}{min(row_list)}:{col_l}{max(row_list)}"
                    ws.conditional_formatting.add(
                        rng_ref,
                        DataBarRule(start_type="min", end_type="max", color="2563EB", showValue=True),
                    )
            if mode == "styled" and chunk_idx == 0:
                try:
                    from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, IconSetRule
                    op_map = {
                        "gt": "greaterThan", ">": "greaterThan",
                        "gte": "greaterThanOrEqual", ">=": "greaterThanOrEqual",
                        "lt": "lessThan", "<": "lessThan",
                        "lte": "lessThanOrEqual", "<=": "lessThanOrEqual",
                        "eq": "equal", "=": "equal", "==": "equal",
                        "neq": "notEqual", "!=": "notEqual", "<>": "notEqual",
                        "between": "between",
                    }
                    for cf in (sheet.get("conditionalFormats") or []):
                        if not isinstance(cf, dict):
                            continue
                        cf_rng = str(cf.get("range") or "").strip()
                        if not cf_rng:
                            r1_cf = int(cf.get("r1", 0))
                            c1_cf = int(cf.get("c1", 0))
                            r2_cf = int(cf.get("r2", r1_cf))
                            c2_cf = int(cf.get("c2", c1_cf))
                            cf_rng = f"{get_column_letter(c1_cf + 1)}{r1_cf + 1}:{get_column_letter(c2_cf + 1)}{r2_cf + 1}"
                        cf_type = str(cf.get("type") or "cellIs").lower()
                        if cf_type == "colorscale":
                            ws.conditional_formatting.add(
                                cf_rng,
                                ColorScaleRule(
                                    start_type="min", start_color=_clean_hex(cf.get("minColor")) or "F87171",
                                    mid_type="percentile", mid_value=50, mid_color=_clean_hex(cf.get("midColor")) or "FDE047",
                                    end_type="max", end_color=_clean_hex(cf.get("maxColor")) or "34D399",
                                ),
                            )
                        elif cf_type == "iconset":
                            ws.conditional_formatting.add(
                                cf_rng,
                                IconSetRule(icon_style=str(cf.get("iconStyle") or "3Arrows"), type="percent", values=[0, 33, 67]),
                            )
                        else:
                            xl_op = op_map.get(str(cf.get("operator") or cf.get("op") or "gt").lower())
                            if not xl_op:
                                continue
                            f_vals = [str(cf.get("value", 0))]
                            if xl_op == "between":
                                if cf.get("value2") is not None and str(cf.get("value2")).strip() != "":
                                    f_vals.append(str(cf.get("value2")).strip())
                                elif "," in f_vals[0]:
                                    parts_b = [p.strip() for p in f_vals[0].split(",", 1)]
                                    f_vals = [parts_b[0], parts_b[1] if parts_b[1] != "" else parts_b[0]]
                                else:
                                    f_vals.append(f_vals[0])
                            if any(v == "" for v in f_vals):
                                continue
                            cf_fill_hex = _clean_hex((cf.get("style") or {}).get("bg") or cf.get("bg"))
                            cf_font_hex = _clean_hex((cf.get("style") or {}).get("color") or cf.get("color"))
                            ws.conditional_formatting.add(
                                cf_rng,
                                CellIsRule(
                                    operator=xl_op,
                                    formula=f_vals,
                                    fill=PatternFill(fill_type="solid", start_color=cf_fill_hex, end_color=cf_fill_hex) if cf_fill_hex else None,
                                    font=Font(color=cf_font_hex) if cf_font_hex else None,
                                ),
                            )
                except Exception:
                    pass

            # 写入原生 Excel 列表下拉数据有效性（DataValidation）
            if dv_groups:
                for opts_tuple, addrs in dv_groups.items():
                    f_str = '"' + ",".join(opts_tuple).replace('"', "'") + '"'
                    if len(f_str) > 255:
                        f_str = f_str[:254] + '"'
                    dv = DataValidation(type="list", formula1=f_str, allow_blank=True)
                    for addr in addrs:
                        dv.add(addr)
                    ws.add_data_validation(dv)

            for c in range(total_cols):
                col_ltr = get_column_letter(c + 1)
                ws.column_dimensions[col_ltr].width = round(max(8.0, int(col_widths.get(str(c), 100)) / 7.5), 1)
                if c in hidden_cols:
                    ws.column_dimensions[col_ltr].hidden = True

            if mode == "styled" and chunk_idx == 0:
                for m in merges:
                    mr1, mc1, mr2, mc2 = m["r1"], m["c1"], m["r2"], m["c2"]
                    if r_start <= mr1 and mr2 < r_end and (mr2 > mr1 or mc2 > mc1):
                        ws.merge_cells(start_row=mr1 - r_start + 1, start_column=mc1 + 1, end_row=mr2 - r_start + 1, end_column=mc2 + 1)
                        anchor_xl = ws.cell(row=mr1 - r_start + 1, column=mc1 + 1)
                        ab = anchor_xl.border
                        if ab and any((ab.left and ab.left.style, ab.right and ab.right.style, ab.top and ab.top.style, ab.bottom and ab.bottom.style)):
                            for rr in range(mr1 - r_start + 1, mr2 - r_start + 2):
                                for cc in range(mc1 + 1, mc2 + 2):
                                    if rr == mr1 - r_start + 1 and cc == mc1 + 1:
                                        continue
                                    ws.cell(row=rr, column=cc).border = Border(
                                        left=ab.left if cc == mc1 + 1 else None,
                                        right=ab.right if cc == mc2 + 1 else None,
                                        top=ab.top if rr == mr1 - r_start + 1 else None,
                                        bottom=ab.bottom if rr == mr2 - r_start + 1 else None,
                                    )

                # 将报表内嵌/浮层可视化图表作为原生 Excel 可编辑矢量图表写入工作表（零 Pillow 依赖，Excel/WPS 均可编辑）
                charts = sheet.get("charts") or []
                if charts:
                    data_ws = wb.create_sheet(title=f"_ch_{s_idx + 1}"[:31])
                    data_ws.sheet_state = "hidden"
                    next_anchor_r = total_rows + 2
                    col_cursor = 1
                    for ch in charts:
                        ch_rows = (ch.get("rows") or [])[:24]
                        if not ch_rows:
                            continue
                        xf = ch.get("xField") or ""
                        yf = ch.get("valueField") or ch.get("yField") or ""
                        if not xf:
                            xf = next(iter(ch_rows[0].keys()), "")
                        if not yf:
                            for k, v in ch_rows[0].items():
                                if k.lower() != "id" and to_number(v) is not None:
                                    yf = k
                                    break
                        if not yf:
                            continue
                        data_ws.cell(row=1, column=col_cursor, value=xf)
                        data_ws.cell(row=1, column=col_cursor + 1, value=ch.get("title") or yf)
                        for r_i, rec in enumerate(ch_rows, start=2):
                            data_ws.cell(row=r_i, column=col_cursor, value=str(rec.get(xf, r_i - 1)))
                            data_ws.cell(row=r_i, column=col_cursor + 1, value=to_number(rec.get(yf)) or 0.0)
                        max_dr = len(ch_rows) + 1
                        ct = str(ch.get("type") or "bar").lower()
                        if ct == "line":
                            xl_ch = LineChart()
                        elif ct in ("pie", "donut"):
                            xl_ch = PieChart()
                        elif ct == "radar":
                            xl_ch = RadarChart()
                        else:
                            xl_ch = BarChart()
                        xl_ch.title = str(ch.get("title") or yf)
                        xl_ch.style = 10
                        xl_ch.width = round(max(8.0, min(20.0, int(ch.get("w") or 420) / 28.0)), 1)
                        xl_ch.height = round(max(5.5, min(14.0, int(ch.get("height") or 220) / 24.0)), 1)
                        data_ref = Reference(data_ws, min_col=col_cursor + 1, min_row=1, max_row=max_dr)
                        cats_ref = Reference(data_ws, min_col=col_cursor, min_row=2, max_row=max_dr)
                        xl_ch.add_data(data_ref, titles_from_data=True)
                        xl_ch.set_categories(cats_ref)
                        if ch.get("renderedRow") is not None and ch.get("renderedCol") is not None and (ch.get("layoutMode") or "inline") == "inline":
                            anchor_ref = f"{get_column_letter(int(ch['renderedCol']) + 1)}{int(ch['renderedRow']) + 1}"
                        else:
                            anchor_ref = f"A{next_anchor_r}"
                            next_anchor_r += 14
                        ws.add_chart(xl_ch, anchor_ref)
                        col_cursor += 3

    # 写入工作簿级命名区域（DefinedName）并开启打开时自动重算
    named_ranges_all: dict[str, str] = dict(rendered.get("namedRanges") or {})
    for sh in sheets:
        if isinstance(sh.get("namedRanges"), dict):
            named_ranges_all.update(sh["namedRanges"])
    if named_ranges_all:
        try:
            from openpyxl.workbook.defined_name import DefinedName
            first_sheet_title = wb.sheetnames[0] if wb.sheetnames else "Sheet1"
            for dn_key, dn_ref in named_ranges_all.items():
                dn_name = str(dn_key or "").strip()
                dn_val = str(dn_ref or "").strip()
                if not dn_name or not dn_val:
                    continue
                if "!" not in dn_val:
                    dn_val = f"'{first_sheet_title}'!{dn_val}"
                wb.defined_names[dn_name] = DefinedName(name=dn_name, attr_text=dn_val)
        except Exception:
            pass
    try:
        wb.calculation.fullCalcOnLoad = True
    except Exception:
        pass

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _sanitize_spreadsheet_formula_text(val: Any) -> Any:
    """统一防御 CSV/XLSX 公式与 DDE 注入：剥离前导空白后对以 =/+/-/@/Tab/CR 开头的非纯数值文本前置单引号。"""
    if isinstance(val, str):
        if not val:
            return val
        stripped = val.lstrip(" \t\r\n")
        if stripped and stripped[0] in ("=", "+", "-", "@"):
            if stripped[0] in ("+", "-") and to_number(stripped) is not None and not val[0].isspace():
                return val
            return "'" + val
        if val[0] in ("\t", "\r"):
            return "'" + val
        return val
    if CellRichText is not None and isinstance(val, CellRichText):
        if len(val) > 0:
            first = val[0]
            if isinstance(first, str):
                san = _sanitize_spreadsheet_formula_text(first)
                if san != first:
                    val[0] = san
            elif hasattr(first, "text") and isinstance(first.text, str):
                san = _sanitize_spreadsheet_formula_text(first.text)
                if san != first.text:
                    first.text = san
    return val


def _sanitize_csv_cell(val: Any) -> str:
    """防御 CSV 公式/DDE 注入：对以 =/+/-/@/Tab/CR（含前导空白）开头的非纯数值文本前置单引号。"""
    s = "" if val is None else str(val)
    return str(_sanitize_spreadsheet_formula_text(s))


def export_report_to_csv(rendered: dict[str, Any], sheet_index: int = 0) -> bytes:
    sheets = rendered.get("sheets") or []
    if not sheets or sheet_index >= len(sheets):
        return b""
    sheet = sheets[sheet_index]
    cells = sheet.get("cells") or {}
    hidden_rows = {int(x) for x in (sheet.get("hiddenRows") or [])}
    hidden_cols = {int(x) for x in (sheet.get("hiddenCols") or [])}
    output = io.StringIO()
    writer = csv.writer(output)
    for r in range(int(sheet.get("rows", 0))):
        if r in hidden_rows:
            continue
        writer.writerow([
            _sanitize_csv_cell((cells.get(f"{r},{c}") or {}).get("display", ""))
            for c in range(int(sheet.get("cols", 0)))
            if c not in hidden_cols
        ])
    return ("\ufeff" + output.getvalue()).encode("utf-8")


def export_report_to_html(rendered: dict[str, Any], title: str = "Report") -> bytes:
    from backend.services.document_export import resolve_upload_img_to_data_url

    print_cfg = rendered.get("printConfig") or {}
    raw_paper = str(print_cfg.get("paper", "A4") or "A4").strip()
    if raw_paper.upper() in ("A3", "A4", "A5", "B4", "B5", "LETTER", "LEGAL") or re.fullmatch(r"\d+(?:\.\d+)?mm\s+\d+(?:\.\d+)?mm", raw_paper, re.IGNORECASE):
        paper = raw_paper
    else:
        paper = "A4"
    raw_orient = str(print_cfg.get("orientation", "landscape") or "landscape").strip().lower()
    orient = raw_orient if raw_orient in ("portrait", "landscape") else "landscape"
    margin_mm = int(print_cfg.get("marginMm", 10))
    offset_x_mm = float(print_cfg.get("offsetXmm") or 0.0)
    offset_y_mm = float(print_cfg.get("offsetYmm") or 0.0)
    raw_bg = resolve_upload_img_to_data_url(str(print_cfg.get("bgImageUrl") or "").strip())
    bg_url = html.escape(raw_bg) if raw_bg.startswith(("data:image/", "http://", "https://", "/")) else ""
    bg_opacity = float(print_cfg.get("bgOpacity") or 0.18)
    watermark = html.escape(str(print_cfg.get("watermarkText") or ""))
    header_txt = html.escape(str(print_cfg.get("headerText") or ""))
    footer_txt = html.escape(str(print_cfg.get("footerText") or "")).replace("&P", "1").replace("&N", "1")
    sheets = rendered.get("sheets") or []

    tables_html: list[str] = []
    for sheet in sheets:
        rows = int(sheet.get("rows", 0))
        cols = int(sheet.get("cols", 0))
        cells = sheet.get("cells") or {}
        merges = sheet.get("merges") or []
        col_widths = sheet.get("colWidths") or {}
        row_heights = sheet.get("rowHeights") or {}
        hidden_rows = {int(x) for x in (sheet.get("hiddenRows") or [])}
        hidden_cols = {int(x) for x in (sheet.get("hiddenCols") or [])}
        page_break_rows = {int(x) for x in (sheet.get("pageBreakRows") or [])}
        repeat_hdr = int(sheet.get("repeatHeaderRows") or 0)
        repeat_ftr = int(sheet.get("repeatFooterRows") or 0)
        if offset_x_mm == 0.0 and sheet.get("pageSetup"):
            offset_x_mm = float((sheet.get("pageSetup") or {}).get("offsetXmm") or 0.0)
            offset_y_mm = float((sheet.get("pageSetup") or {}).get("offsetYmm") or 0.0)

        merge_map: dict[tuple[int, int], tuple[int, int]] = {}
        anchor_fallback: dict[tuple[int, int], tuple[int, int]] = {}
        covered: set[tuple[int, int]] = set()
        for m in merges:
            r1, c1, r2, c2 = int(m["r1"]), int(m["c1"]), int(m["r2"]), int(m["c2"])
            vis_rs = [rr for rr in range(r1, r2 + 1) if rr not in hidden_rows]
            vis_cs = [cc for cc in range(c1, c2 + 1) if cc not in hidden_cols]
            if not vis_rs or not vis_cs:
                continue
            ar, ac = vis_rs[0], vis_cs[0]
            merge_map[(ar, ac)] = (len(vis_rs), len(vis_cs))
            if (ar, ac) != (r1, c1):
                anchor_fallback[(ar, ac)] = (r1, c1)
            for rr in vis_rs:
                for cc in vis_cs:
                    if (rr, cc) != (ar, ac):
                        covered.add((rr, cc))

        # 准备报表内嵌/表尾图表 Base64 PNG
        cell_chart_img: dict[tuple[int, int], str] = {}
        extra_charts_html: list[str] = []
        charts = sheet.get("charts") or []
        if charts:
            try:
                from backend.services.document_export import render_chart_png, resolve_upload_img_to_data_url

                for ch in charts:
                    ch_style = ch.get("style") or {}
                    ch_type = str(ch.get("type") or "bar").lower()
                    img_url = resolve_upload_img_to_data_url(str(ch_style.get("url") or "").strip())
                    if ch_type == "image" and (img_url.startswith("data:image/") or img_url.startswith("http://") or img_url.startswith("https://")):
                        img_tag = f'<img src="{html.escape(img_url)}" alt="{html.escape(str(ch.get("title", "")))}" style="width:100%;height:100%;object-fit:contain;display:block;"/>'
                        if ch.get("renderedRow") is not None and ch.get("renderedCol") is not None and (ch.get("layoutMode") or "inline") == "inline":
                            cell_chart_img[(int(ch["renderedRow"]), int(ch["renderedCol"]))] = img_tag
                        else:
                            extra_charts_html.append(f'<div style="margin-top:10px;max-width:{int(ch.get("w") or 560)}px;">{img_tag}</div>')
                        continue
                    ch_rows = ch.get("rows") or []
                    xf = ch.get("xField") or ""
                    yf = ch.get("valueField") or ch.get("yField") or ""
                    if not yf and ch_rows:
                        for k, v in ch_rows[0].items():
                            if k.lower() != "id" and to_number(v) is not None:
                                yf = k
                                break
                    ch_payload = {
                        "chartType": ch.get("type", "bar"),
                        "title": ch.get("title", ""),
                        "xField": xf,
                        "yField": yf,
                        "valueField": yf,
                        "rows": ch_rows[:30],
                        "style": ch.get("style") or {},
                        "labels": [str(rr.get(xf, idx + 1)) for idx, rr in enumerate(ch_rows[:18])],
                        "values": [to_number(rr.get(yf)) or 0.0 for rr in ch_rows[:18]] if yf else [],
                        "values2": [],
                    }
                    b64 = base64.b64encode(
                        render_chart_png(ch_payload, width=max(260, int(ch.get("w") or 480)), height=max(140, int(ch.get("height") or 220)))
                    ).decode("ascii")
                    img_tag = f'<img src="data:image/png;base64,{b64}" alt="{html.escape(str(ch.get("title", "")))}" style="width:100%;height:100%;object-fit:contain;display:block;"/>'
                    if ch.get("renderedRow") is not None and ch.get("renderedCol") is not None and (ch.get("layoutMode") or "inline") == "inline":
                        cell_chart_img[(int(ch["renderedRow"]), int(ch["renderedCol"]))] = img_tag
                    else:
                        extra_charts_html.append(f'<div style="margin-top:10px;max-width:640px;">{img_tag}</div>')
            except Exception:
                pass

        visible_cols = [c for c in range(cols) if c not in hidden_cols]
        print_grid = bool(print_cfg.get("printGridlines", False))
        print_heads = bool(print_cfg.get("printHeadings", False))
        colgroup = ('<col style="width:34px">' if print_heads else "") + "".join(f'<col style="width:{int(col_widths.get(str(c), 100))}px">' for c in visible_cols)
        head_trs: list[str] = []
        if print_heads:
            hdr_ths = ['<th style="background:#F1F5F9;border:1px solid #CBD5E1;font-size:11px;color:#475569;text-align:center;"></th>'] + [
                f'<th style="background:#F1F5F9;border:1px solid #CBD5E1;font-size:11px;color:#475569;text-align:center;">{get_column_letter(c + 1)}</th>'
                for c in visible_cols
            ]
            head_trs.append(f'<tr>{"".join(hdr_ths)}</tr>')
        tr_list: list[str] = []
        for r in range(rows):
            if r in hidden_rows:
                continue
            rh = int(row_heights.get(str(r), 26))
            tds: list[str] = []
            if print_heads:
                tds.append(f'<th style="background:#F1F5F9;border:1px solid #CBD5E1;font-size:11px;color:#475569;text-align:center;">{r + 1}</th>')
            for c in visible_cols:
                if (r, c) in covered:
                    continue
                cell = cells.get(f"{r},{c}") or {}
                if (r, c) in anchor_fallback and not cell.get("display") and not cell.get("svg"):
                    orig_r, orig_c = anchor_fallback[(r, c)]
                    orig_cell = cells.get(f"{orig_r},{orig_c}")
                    if orig_cell:
                        cell = orig_cell
                style = cell.get("style") or {}
                safe_align = str(style.get("align", "left")).strip().lower()
                if safe_align not in ("left", "center", "right", "justify"):
                    safe_align = "left"
                css_parts = [f"text-align:{safe_align};"]
                if print_grid and not style.get("border"):
                    css_parts.append("border:1px solid #E2E8F0;")
                if style.get("valign"):
                    safe_valign = str(style["valign"]).strip().lower()
                    if safe_valign in ("top", "middle", "bottom"):
                        css_parts.append(f"vertical-align:{safe_valign};")
                if style.get("fontFamily"):
                    css_parts.append(f"font-family:{html.escape(str(style['fontFamily']))};")
                if style.get("bold"):
                    css_parts.append("font-weight:700;")
                if style.get("italic"):
                    css_parts.append("font-style:italic;")
                decos = []
                if style.get("underline"):
                    decos.append("underline")
                if style.get("strike"):
                    decos.append("line-through")
                if decos:
                    css_parts.append(f"text-decoration:{' '.join(decos)};")
                if style.get("fontSize"):
                    css_parts.append(f"font-size:{int(style['fontSize'])}px;")
                if style.get("color"):
                    css_parts.append(f"color:{html.escape(str(style['color']))};")
                if style.get("bg"):
                    css_parts.append(f"background:{html.escape(str(style['bg']))};")
                elif cell.get("dataBarPct"):
                    pct = float(cell["dataBarPct"])
                    css_parts.append(f"background:linear-gradient(90deg, rgba(37,99,235,0.16) {pct}%, transparent {pct}%);")
                b_col = html.escape(str(style.get("borderColor") or "#CBD5E1"))
                b_dark = html.escape(str(style.get("borderColor") or "#334155"))
                if style.get("border"):
                    css_parts.append(f"border:1px solid {b_col};")
                for side_k, side_css in (("borderTop", "border-top"), ("borderBottom", "border-bottom"), ("borderLeft", "border-left"), ("borderRight", "border-right")):
                    sv = style.get(side_k)
                    if sv == "double":
                        css_parts.append(f"{side_css}:3px double {b_dark};")
                    elif sv == "thick":
                        css_parts.append(f"{side_css}:2px solid {b_dark};")
                    elif sv == "dashed":
                        css_parts.append(f"{side_css}:1px dashed {b_col};")
                    elif sv:
                        css_parts.append(f"{side_css}:1px solid {b_col};")
                if style.get("wrap"):
                    css_parts.append("white-space:pre-wrap;word-break:break-word;")
                else:
                    css_parts.append("white-space:nowrap;")
                if style.get("indent"):
                    css_parts.append(f"padding-left:{8 + int(style['indent']) * 12}px;")
                rot_v = style.get("textRotate")
                if rot_v == "vertical":
                    css_parts.append("writing-mode:vertical-rl;text-orientation:upright;")
                elif str(rot_v) in ("90", "45", "-45"):
                    css_parts.append("position:relative;")
                cmt_attr = f' title="{html.escape(str(cell["comment"]))}"' if cell.get("comment") else ""

                span_attrs = ""
                if (r, c) in merge_map:
                    rs, cs = merge_map[(r, c)]
                    if rs > 1:
                        span_attrs += f' rowspan="{rs}"'
                    if cs > 1:
                        span_attrs += f' colspan="{cs}"'
                if (r, c) in cell_chart_img:
                    tds.append(f'<td{span_attrs}{cmt_attr} style="{"".join(css_parts)}padding:2px;">{cell_chart_img[(r, c)]}</td>')
                elif style.get("diagonal"):
                    parts_d = str(cell.get("display", "")).replace("\\", "/").split("/", 1)
                    top_d = html.escape(parts_d[0])
                    bot_d = html.escape(parts_d[1] if len(parts_d) > 1 else "")
                    tds.append(
                        f'<td{span_attrs}{cmt_attr} style="{"".join(css_parts)}background-image:linear-gradient(to top right,transparent calc(50% - 0.7px),#94A3B8 50%,transparent calc(50% + 0.7px));">'
                        f'<div style="text-align:right;font-size:10px">{top_d}</div><div style="text-align:left;font-size:10px">{bot_d}</div></td>'
                    )
                else:
                    icon = ""
                    if cell.get("iconTrend") == "up":
                        icon = '<span style="color:#047857;margin-right:3px;">▲</span>'
                    elif cell.get("iconTrend") == "down":
                        icon = '<span style="color:#DC2626;margin-right:3px;">▼</span>'
                    inner = cell.get("svg") or f"{icon}{html.escape(str(cell.get('display', '')))}"
                    if cell.get("linkUrl") and not cell.get("svg"):
                        lu = str(cell["linkUrl"]).strip()
                        if lu.startswith(("http://", "https://", "/", "#")):
                            inner = f'<a href="{html.escape(lu)}" target="_blank" rel="noopener noreferrer" style="color:#2563EB;text-decoration:underline;">{inner}</a>'
                    if str(rot_v) in ("90", "45", "-45") and not cell.get("svg"):
                        deg = -int(rot_v)
                        inner = f'<span style="display:inline-block;transform:rotate({deg}deg);">{inner}</span>'
                    tds.append(f'<td{span_attrs}{cmt_attr} style="{"".join(css_parts)}">{inner}</td>')
            pb_css = "page-break-after:always;break-after:page;" if r in page_break_rows else ""
            tr_html = f'<tr style="height:{rh}px;{pb_css}">{"".join(tds)}</tr>'
            if repeat_hdr > 0 and r < repeat_hdr:
                head_trs.append(tr_html)
            else:
                tr_list.append(tr_html)

        foot_trs: list[str] = []
        if repeat_ftr > 0 and len(tr_list) > repeat_ftr:
            foot_trs = tr_list[-repeat_ftr:]
            tr_list = tr_list[:-repeat_ftr]

        bg_layer = f'<img src="{bg_url}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:{bg_opacity};pointer-events:none;z-index:0;"/>' if bg_url else ""
        wm_layer = f'<div class="wm">{watermark}</div>' if watermark else ""
        thead_html = f'<thead>{"".join(head_trs)}</thead>' if head_trs else ""
        tfoot_html = f'<tfoot>{"".join(foot_trs)}</tfoot>' if foot_trs else ""
        tables_html.append(
            f'<section class="sheet">'
            f'{f"<div class=hdr>{header_txt}</div>" if header_txt else ""}'
            f'<div class="sheet-stage">{bg_layer}{wm_layer}<table><colgroup>{colgroup}</colgroup>{thead_html}<tbody>{"".join(tr_list)}</tbody>{tfoot_html}</table></div>'
            f'{"".join(extra_charts_html)}'
            f'{f"<div class=ftr>{footer_txt}</div>" if footer_txt else ""}</section>'
        )

    custom_font_css, custom_families = build_custom_fonts_css()
    fam_prefix = "".join(f'"{f}", ' for f in custom_families)
    offset_css = f".sheet-stage {{ transform: translate({offset_x_mm:.2f}mm, {offset_y_mm:.2f}mm); }}" if (offset_x_mm or offset_y_mm) else ""
    doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>{html.escape(title)}</title>
<style>
{custom_font_css}
@page {{ size: {paper} {orient}; margin: {margin_mm}mm; }}
body {{ font-family: {fam_prefix}"Microsoft YaHei", "Inter", system-ui, sans-serif; font-size: 12px; color: #0F172A; margin: 16px; background: #FFFFFF; }}
.hdr, .ftr {{ font-size: 11px; color: #64748B; margin: 4px 0; }}
.ftr {{ text-align: right; }}
.sheet-stage {{ position: relative; display: inline-block; overflow: hidden; }}
.wm {{ position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 42px; font-weight: 700; color: rgba(15,23,42,0.06); transform: rotate(-24deg); pointer-events: none; z-index: 2; letter-spacing: 8px; }}
table {{ position: relative; z-index: 1; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }}
td {{ padding: 4px 8px; vertical-align: middle; overflow: hidden; word-break: break-word; }}
.sheet {{ margin-bottom: 24px; }}
@media print {{ body {{ margin: 0; }} thead {{ display: table-header-group; }} tfoot {{ display: table-footer-group; }} {offset_css} }}
</style>
</head>
<body>{"".join(tables_html)}</body>
</html>"""
    return doc.encode("utf-8")


def build_custom_fonts_css() -> tuple[str, list[str]]:
    """扫描用户上传的自定义字体目录，生成可直接注入 HTML/打印导出的 @font-face CSS 与字体名列表。"""
    import base64 as _b64
    from backend.db import get_data_dir

    fdir = get_data_dir() / "fonts"
    if not fdir.exists():
        return "", []
    css_rules: list[str] = []
    families: list[str] = []
    fmt_map = {".ttf": ("font/ttf", "truetype"), ".otf": ("font/otf", "opentype"), ".woff2": ("font/woff2", "woff2"), ".ttc": ("font/collection", "truetype")}
    for p in sorted(fdir.iterdir()):
        ext = p.suffix.lower()
        if not p.is_file() or ext not in fmt_map:
            continue
        fam = p.stem.replace("'", "").replace('"', "").strip()
        if not fam:
            continue
        mime, fmt = fmt_map[ext]
        try:
            raw = p.read_bytes()
            if len(raw) <= 4 * 1024 * 1024:
                src = f"url('data:{mime};base64,{_b64.b64encode(raw).decode('ascii')}') format('{fmt}')"
            else:
                src = f"url('/api/fonts/{p.name}') format('{fmt}')"
            css_rules.append(f"@font-face {{ font-family: '{fam}'; src: {src}; font-display: swap; }}")
            families.append(fam)
        except Exception:
            continue
    return "\n".join(css_rules), families


def export_report_to_json(rendered: dict[str, Any]) -> bytes:
    return json.dumps(rendered, ensure_ascii=False, indent=2).encode("utf-8")


def _report_to_doc_rendered(rendered: dict[str, Any], title: str) -> dict[str, Any]:
    """将渲染后的报表多 Sheet 转为统一文档块结构，复用原生 PDF / DOCX 导出引擎。"""
    pc = rendered.get("printConfig") or {}
    blocks: list[dict[str, Any]] = [
        {"type": "heading", "level": 1, "align": "center", "text": title},
    ]
    for s_idx, sheet in enumerate(rendered.get("sheets") or []):
        if s_idx > 0:
            blocks.append({"type": "pagebreak"})
        rows_cnt = int(sheet.get("rows", 0))
        cols_cnt = int(sheet.get("cols", 0))
        cells = sheet.get("cells") or {}
        hidden_rows = {int(x) for x in (sheet.get("hiddenRows") or [])}
        hidden_cols = {int(x) for x in (sheet.get("hiddenCols") or [])}
        if rows_cnt <= 0 or cols_cnt <= 0:
            continue
        non_empty_rows = [r for r in range(rows_cnt) if r not in hidden_rows and any(str((cells.get(f"{r},{c}") or {}).get("display", "")).strip() for c in range(cols_cnt) if c not in hidden_cols)]
        # 保留首末非空行之间的全部未隐藏行，避免跨空行的合并单元格被意外丢弃
        vis_rows = [r for r in range(min(non_empty_rows), max(non_empty_rows) + 1) if r not in hidden_rows] if non_empty_rows else []
        vis_cols = [c for c in range(cols_cnt) if c not in hidden_cols]
        if not vis_rows or not vis_cols:
            continue
        # 构建重索引后的高保真 reportGrid（保留合并单元格、底色、字体色、加粗与对齐）
        r_remap = {orig_r: ni for ni, orig_r in enumerate(vis_rows)}
        c_remap = {orig_c: nj for nj, orig_c in enumerate(vis_cols)}
        grid_cells: dict[str, Any] = {}
        for orig_r, ni in r_remap.items():
            for orig_c, nj in c_remap.items():
                c_obj = cells.get(f"{orig_r},{orig_c}")
                if c_obj:
                    grid_cells[f"{ni},{nj}"] = c_obj
        grid_merges = []
        for m in (sheet.get("merges") or []):
            r1, c1, r2, c2 = m["r1"], m["c1"], m["r2"], m["c2"]
            if r1 in r_remap and r2 in r_remap and c1 in c_remap and c2 in c_remap:
                grid_merges.append({"r1": r_remap[r1], "c1": c_remap[c1], "r2": r_remap[r2], "c2": c_remap[c2]})

        matrix = [[str((cells.get(f"{r},{c}") or {}).get("display", "")) for c in vis_cols] for r in vis_rows]
        non_empty_0 = [v for v in matrix[0] if v.strip()]
        if len(non_empty_0) == 1 and len(matrix) > 2:
            cols_hdr = matrix[1]
            data_rows = matrix[2:]
        else:
            cols_hdr = matrix[0]
            data_rows = matrix[1:]
        blocks.append({
            "type": "table",
            "title": sheet.get("name", ""),
            "columns": cols_hdr,
            "rows": data_rows,
            "reportGrid": {"rows": len(vis_rows), "cols": len(vis_cols), "cells": grid_cells, "merges": grid_merges},
        })

        for ch in sheet.get("charts") or []:
            ch_rows = ch.get("rows") or []
            xf = ch.get("xField") or ""
            yf = ch.get("valueField") or ch.get("yField") or ""
            if not yf and ch_rows:
                # 自动挑首个数值列，防止导出空白
                sample = ch_rows[0]
                for k, v in sample.items():
                    if k.lower() != "id" and to_number(v) is not None:
                        yf = k
                        break
            blocks.append({
                "type": "chart",
                "chartType": ch.get("type", "bar"),
                "title": ch.get("title", ""),
                "xField": xf,
                "yField": yf,
                "valueField": yf,
                "rows": ch_rows[:30],
                "style": ch.get("style") or {},
                "labels": [str(r.get(xf, idx + 1)) for idx, r in enumerate(ch_rows[:18])],
                "values": [to_number(r.get(yf)) or 0.0 for r in ch_rows[:18]] if yf else [],
                "values2": [],
            })

    return {
        "mode": "blocks",
        "page": {
            "paper": pc.get("paper", "A4"),
            "orientation": pc.get("orientation", "landscape"),
            "marginMm": int(pc.get("marginMm", 12) or 12),
            "headerText": pc.get("headerText") or title,
            "footerText": pc.get("footerText") or "第 &P 页 / 共 &N 页",
            "watermarkText": pc.get("watermarkText") or "",
        },
        "blocks": blocks,
    }


def export_report_to_pdf(rendered: dict[str, Any], title: str = "Report") -> bytes:
    """将报表导出为纯 Python 原生矢量中文 PDF。"""
    from backend.services.document_export import export_document_to_pdf

    return export_document_to_pdf(_report_to_doc_rendered(rendered, title), title=title)


def export_report_to_docx(rendered: dict[str, Any], title: str = "Report") -> bytes:
    """将报表导出为标准 Word (.docx) 文档。"""
    from backend.services.document_export import export_document_to_docx

    doc_rd = _report_to_doc_rendered(rendered, title)
    return export_document_to_docx({"mode": "blocks"}, doc_rd, title=title)


def batch_split_export_zip(
    target_type: str,
    cfg: dict[str, Any],
    title: str,
    split_param: str,
    values: list[str],
    fmt: str = "pdf",
    base_params: dict[str, Any] | None = None,
) -> bytes:
    """按指定查询参数值列表批量拆分渲染报表或文档，并打包为单个 ZIP 文件流。"""
    import re as _re
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )
    from backend.services.report_engine import render_report

    clean_vals = [str(v).strip() for v in (values or []) if str(v).strip()]
    if not split_param or not clean_vals:
        raise ValueError("拆分参数名与拆分值列表不能为空")
    fmt_l = str(fmt or "pdf").strip().lower()
    if fmt_l not in ("pdf", "xlsx", "docx", "html"):
        fmt_l = "pdf"

    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for idx, val in enumerate(clean_vals[:100]):
            run_params = dict(base_params or {})
            run_params[split_param] = val
            safe_val = _re.sub(r'[\\/:*?"<>|\s]+', "_", val)[:48] or f"item_{idx + 1}"
            safe_title = _re.sub(r'[\\/:*?"<>|]+', "_", str(title or "export"))[:40]
            sub_title = f"{title} - {val}"
            if target_type == "document":
                rendered = render_document(cfg, runtime_params=run_params)
                if fmt_l == "docx":
                    raw, ext = export_document_to_docx(cfg, rendered, title=sub_title), "docx"
                elif fmt_l == "html":
                    raw, ext = export_document_to_html(rendered, title=sub_title), "html"
                else:
                    raw, ext = export_document_to_pdf(rendered, title=sub_title), "pdf"
            else:
                rendered = render_report(cfg, runtime_params=run_params)
                if fmt_l == "xlsx":
                    raw, ext = export_report_to_xlsx(rendered, mode="styled"), "xlsx"
                elif fmt_l == "docx":
                    raw, ext = export_report_to_docx(rendered, title=sub_title), "docx"
                elif fmt_l == "html":
                    raw, ext = export_report_to_html(rendered, title=sub_title), "html"
                else:
                    raw, ext = export_report_to_pdf(rendered, title=sub_title), "pdf"
            fname = f"{safe_title}_{safe_val}.{ext}"
            if fname in used_names:
                fname = f"{safe_title}_{safe_val}_{idx + 1}.{ext}"
            used_names.add(fname)
            zf.writestr(fname, raw)
    return buf.getvalue()
