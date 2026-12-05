"""Excel 文件（.xlsx / .xlsm / .xls）多工作表解析与跨 Sheet SQL 查询引擎。

支持特性：
- .xlsx / .xlsm：使用内置 openpyxl 无损读取全部 Sheet 与单元格计算值
- .xls：
  1) 自动兼容国内业务系统常见的 HTML <table> 或 SpreadsheetML XML 伪装 .xls（纯 Python 零依赖解析）
  2) 标准旧版二进制 BIFF8 .xls 延迟调用 xlrd（未安装时给出清晰 pip install xlrd 提示）
- 支持自定义表头行号（默认第 1 行）与内存只读 SQLite 跨 Sheet SQL（SELECT / JOIN / GROUP BY）查询
"""

from __future__ import annotations

import importlib
import io
import re
import sqlite3
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter


def _sanitize_ident(raw: str, fallback: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\u4e00-\u9fff]+", "_", str(raw or "").strip()).strip("_")
    if not cleaned:
        return fallback
    if cleaned[0].isdigit():
        cleaned = f"c_{cleaned}"
    return cleaned


def _coerce_cell(val: Any) -> Any:
    if val is None:
        return ""
    if isinstance(val, (int, float, bool)):
        return val
    s = str(val).strip()
    if s == "":
        return ""
    if len(s) > 1 and s[0] == "0" and s[1].isdigit():
        return s
    if s.lstrip("-").isdigit() and len(s.lstrip("-")) >= 16:
        return s
    try:
        cleaned = s.replace(",", "")
        if "." in cleaned:
            return float(cleaned)
        return int(cleaned)
    except ValueError:
        return s


def _rows_matrix_to_table(name: str, matrix: list[list[Any]], header_row: int = 1) -> dict[str, Any]:
    """将二维单元格矩阵转为标准表结构（自动去空行、补唯一列名、推断数值类型）。"""
    non_empty = [r for r in matrix if any(c is not None and str(c).strip() != "" for c in r)]
    if not non_empty:
        return {"name": name, "sql_name": _sanitize_ident(name, "sheet1"), "fields": [], "rows": []}
    h_idx = max(0, min(int(header_row or 1) - 1, len(non_empty) - 1))
    raw_headers = non_empty[h_idx]
    data_rows = non_empty[h_idx + 1 :]
    col_cnt = max([len(raw_headers)] + [len(r) for r in data_rows[:200]])

    fields: list[str] = []
    seen: set[str] = set()
    for i in range(col_cnt):
        h = str(raw_headers[i]).strip() if i < len(raw_headers) and raw_headers[i] is not None else ""
        fname = h or f"col_{i + 1}"
        orig = fname
        n = 2
        while fname in seen:
            fname = f"{orig}_{n}"
            n += 1
        seen.add(fname)
        fields.append(fname)

    rows: list[dict[str, Any]] = []
    for r in data_rows:
        item = {fields[i]: _coerce_cell(r[i] if i < len(r) else None) for i in range(len(fields))}
        rows.append(item)
    return {
        "name": name,
        "sql_name": _sanitize_ident(name, "sheet1"),
        "fields": fields,
        "rows": rows,
    }


class _HtmlTableParser(HTMLParser):
    """零依赖解析国内业务系统导出的 HTML <table> 伪装 .xls 文件。"""

    def __init__(self) -> None:
        super().__init__()
        self.tables: list[list[list[str]]] = []
        self._in_table = False
        self._cur_table: list[list[str]] = []
        self._cur_row: list[str] | None = None
        self._in_cell = False
        self._buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t == "table":
            self._in_table = True
            self._cur_table = []
        elif t == "tr" and self._in_table:
            self._cur_row = []
        elif t in ("td", "th") and self._cur_row is not None:
            self._in_cell = True
            self._buf = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("td", "th") and self._in_cell and self._cur_row is not None:
            self._cur_row.append("".join(self._buf).strip())
            self._in_cell = False
        elif t == "tr" and self._cur_row is not None:
            if any(x != "" for x in self._cur_row):
                self._cur_table.append(self._cur_row)
            self._cur_row = None
        elif t == "table" and self._in_table:
            if self._cur_table:
                self.tables.append(self._cur_table)
            self._in_table = False

    def handle_data(self, data: str) -> None:
        if self._in_cell:
            self._buf.append(data)


def _parse_spreadsheetml_xml(raw_bytes: bytes, header_row: int = 1) -> list[dict[str, Any]]:
    """零依赖解析 Excel 2003 SpreadsheetML XML 格式 .xls 文件。"""
    root = ET.fromstring(raw_bytes)
    sheets: list[dict[str, Any]] = []
    for ws in root.iter():
        if ws.tag.endswith("Worksheet"):
            sname = next((v for k, v in ws.attrib.items() if k.endswith("Name")), f"Sheet{len(sheets) + 1}")
            matrix: list[list[Any]] = []
            for row_el in ws.iter():
                if row_el.tag.endswith("Row"):
                    row_vals: list[Any] = []
                    for cell_el in row_el:
                        if cell_el.tag.endswith("Cell"):
                            data_txt = ""
                            for ch in cell_el:
                                if ch.tag.endswith("Data"):
                                    data_txt = ch.text or ""
                                    break
                            row_vals.append(data_txt)
                    if row_vals:
                        matrix.append(row_vals)
            sheets.append(_rows_matrix_to_table(sname, matrix, header_row=header_row))
    return sheets


def parse_excel_bytes(raw_bytes: bytes, filename: str = "data.xlsx", header_row: int = 1) -> dict[str, Any]:
    """解析 .xlsx / .xlsm / .xls 字节流，返回全部工作表结构与来源格式标识。"""
    ext = Path(filename).suffix.lower()
    # 1. ZIP 容器（标准 .xlsx / .xlsm）
    if raw_bytes[:2] == b"PK" or ext in (".xlsx", ".xlsm"):
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=True, read_only=True)
        try:
            tables: list[dict[str, Any]] = []
            for sname in wb.sheetnames:
                ws = wb[sname]
                matrix = [list(r) for r in ws.iter_rows(values_only=True)]
                tables.append(_rows_matrix_to_table(sname, matrix, header_row=header_row))
            return {"format": "xlsx", "tables": tables}
        finally:
            wb.close()

    # 2. 兼容文本型伪装 .xls（HTML <table> 或 SpreadsheetML XML）
    head = raw_bytes[:512].lstrip()
    head_lower = head.lower()
    if head_lower.startswith(b"<?xml") or b"<workbook" in head_lower:
        try:
            tables = _parse_spreadsheetml_xml(raw_bytes, header_row=header_row)
            if tables:
                return {"format": "xls_xml", "tables": tables}
        except Exception:
            pass
    if b"<table" in raw_bytes[:4096].lower() or b"<html" in head_lower:
        text = None
        for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
            try:
                text = raw_bytes.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        text = text or raw_bytes.decode("utf-8", errors="replace")
        parser = _HtmlTableParser()
        parser.feed(text)
        if parser.tables:
            tables = [
                _rows_matrix_to_table(f"Sheet{i + 1}", tbl, header_row=header_row)
                for i, tbl in enumerate(parser.tables)
            ]
            return {"format": "xls_html", "tables": tables}

    # 3. 标准旧版二进制 BIFF8 .xls（使用可选 xlrd）
    try:
        xlrd = importlib.import_module("xlrd")
    except ImportError as exc:
        raise RuntimeError("读取旧版二进制 .xls 文件需要可选驱动，请先执行: pip install xlrd（或另存为 .xlsx）") from exc
    book = xlrd.open_workbook(file_contents=raw_bytes)
    tables = []
    for sname in book.sheet_names():
        sh = book.sheet_by_name(sname)
        matrix = [[sh.cell_value(r, c) for c in range(sh.ncols)] for r in range(sh.nrows)]
        tables.append(_rows_matrix_to_table(sname, matrix, header_row=header_row))
    return {"format": "xls_biff", "tables": tables}


def parse_excel_file(path: str | Path, header_row: int = 1) -> dict[str, Any]:
    """从磁盘路径解析 Excel 文件。"""
    p = Path(path)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f"Excel 文件不存在: {p}")
    return parse_excel_bytes(p.read_bytes(), filename=p.name, header_row=header_row)


def query_excel_with_sql(
    parsed: dict[str, Any],
    sql: str,
    bound_params: dict[str, Any],
    limit: int = 2000,
) -> tuple[list[str], list[dict[str, Any]]]:
    """将 Excel 全部工作表加载至内存只读 SQLite 并执行标准 SELECT / JOIN / GROUP BY 查询。"""
    tables = parsed.get("tables") or []
    if not tables:
        return [], []
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    try:
        used_names: set[str] = set()
        for idx, tbl in enumerate(tables):
            tname = tbl["sql_name"]
            if tname in used_names:
                tname = f"{tname}_{idx + 1}"
            used_names.add(tname)
            fields = tbl.get("fields") or []
            if not fields:
                continue
            safe_cols = []
            seen: set[str] = set()
            for ci, f in enumerate(fields):
                cf = _sanitize_ident(f, f"col_{ci + 1}")
                orig = cf
                n = 2
                while cf in seen:
                    cf = f"{orig}_{n}"
                    n += 1
                seen.add(cf)
                safe_cols.append((f, cf))
            col_defs = []
            for raw_f, cf in safe_cols:
                vals = [r.get(raw_f) for r in tbl["rows"][:100] if r.get(raw_f) not in ("", None)]
                is_num = bool(vals) and all(isinstance(v, (int, float)) for v in vals)
                col_defs.append(f'"{cf}" {"REAL" if is_num else "TEXT"}')
            conn.execute(f'CREATE TABLE "{tname}" ({", ".join(col_defs)})')
            if tbl["rows"]:
                ph = ", ".join("?" for _ in safe_cols)
                batch = [tuple(r.get(raw_f, "") for raw_f, _ in safe_cols) for r in tbl["rows"]]
                conn.executemany(f'INSERT INTO "{tname}" VALUES ({ph})', batch)
            raw_tname = tbl["name"]
            if raw_tname != tname and '"' not in raw_tname:
                try:
                    conn.execute(f'CREATE VIEW "{raw_tname}" AS SELECT * FROM "{tname}"')
                except sqlite3.OperationalError:
                    pass
        cur = conn.execute(sql, bound_params)
        out_fields = [d[0] for d in (cur.description or [])]
        raw_rows = cur.fetchmany(limit)
        return out_fields, [dict(r) for r in raw_rows]
    finally:
        conn.close()


# ==================== V5.3 Excel (.xlsx / .xls) 选 Sheet 高保真导入为报表模板 ====================

_XL_THEME_FALLBACK = {
    0: "#FFFFFF",
    1: "#000000",
    2: "#E7E6E6",
    3: "#44546A",
    4: "#4472C4",
    5: "#ED7D31",
    6: "#A5A5A5",
    7: "#FFC000",
    8: "#5B9BD5",
    9: "#70AD47",
}


def _openpyxl_color_to_hex(col: Any) -> str:
    """提取 openpyxl Color 为标准 #RRGGBB；忽略默认透明/自动色。"""
    if col is None:
        return ""
    ctype = getattr(col, "type", None)
    if ctype == "rgb":
        rgb = str(getattr(col, "rgb", "") or "").strip()
        if len(rgb) == 8:
            if rgb == "00000000":
                return ""
            rgb = rgb[2:]
        if len(rgb) == 6 and all(ch in "0123456789abcdefABCDEF" for ch in rgb):
            return f"#{rgb.upper()}"
    elif ctype == "theme":
        theme_idx = getattr(col, "theme", None)
        base = _XL_THEME_FALLBACK.get(theme_idx, "")
        if not base:
            return ""
        tint = float(getattr(col, "tint", 0.0) or 0.0)
        if abs(tint) > 0.02:
            r, g, b = int(base[1:3], 16), int(base[3:5], 16), int(base[5:7], 16)
            if tint > 0:
                r = int(round(r + (255 - r) * tint))
                g = int(round(g + (255 - g) * tint))
                b = int(round(b + (255 - b) * tint))
            else:
                f = 1.0 + tint
                r, g, b = int(round(r * f)), int(round(g * f)), int(round(b * f))
            return f"#{max(0, min(255, r)):02X}{max(0, min(255, g)):02X}{max(0, min(255, b)):02X}"
        return base
    return ""


def _map_excel_num_fmt(nf: str | None) -> str:
    raw = str(nf or "").strip()
    s = raw.lower()
    if not s or s == "general" or s == "@":
        return ""
    if s in ('0.00"%"', '0.0"%"', '0"%"'):
        return "percent"
    if s in ("0.00%", "0.0%", "0%"):
        return "percent_ratio"
    # 含自定义引号文字（如 0.0"万元"、#,##0"件"）优先原样保留自定义格式串
    if '"' in raw:
        return raw
    if "%" in s:
        return "percent_ratio"
    if "¥" in s or "￥" in s or "$" in s or "cny" in s:
        return "currency"
    if any(k in s for k in ("yyyy", "yy-mm", "mm-dd", "yyyy/mm", "m/d")):
        return "date"
    if "0.0000" in s:
        return "number4"
    if "0.000" in s:
        return "number3"
    if "0.00" in s:
        return "number2"
    if "0.0" in s:
        return "number1"
    if "#,##0" in s or s == "0":
        return "number0"
    if any(ch in raw for ch in ("0", "#", "?")):
        return raw
    return ""


def _map_openpyxl_border_side(side: Any) -> tuple[str, str]:
    if not side or not getattr(side, "style", None):
        return "", ""
    st = str(side.style).lower()
    col = _openpyxl_color_to_hex(getattr(side, "color", None))
    if st == "double":
        return "double", col
    if st in ("medium", "thick"):
        return "thick", col
    if st in ("dashed", "dotted", "hair", "dashdot", "mediumdashed"):
        return "dashed", col
    return "thin", col


def _parse_html_table_rich_sheets(raw_bytes: bytes) -> list[dict[str, Any]]:
    """解析 HTML <table> 伪装 .xls（保留 rowspan/colspan 与单元格文本）。"""
    text = None
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    text = text or raw_bytes.decode("utf-8", errors="replace")

    class _RichTblParser(HTMLParser):
        def __init__(self) -> None:
            super().__init__()
            self.tables: list[list[list[dict[str, Any]]]] = []
            self._cur_tbl: list[list[dict[str, Any]]] | None = None
            self._cur_row: list[dict[str, Any]] | None = None
            self._cur_cell: dict[str, Any] | None = None
            self._buf: list[str] = []

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            t = tag.lower()
            amap = {k.lower(): (v or "") for k, v in attrs}
            if t == "table":
                self._cur_tbl = []
            elif t == "tr" and self._cur_tbl is not None:
                self._cur_row = []
            elif t in ("td", "th") and self._cur_row is not None:
                def _clamp_span(raw_sp: Any) -> int:
                    try:
                        return max(1, min(200, int(str(raw_sp or "1").strip())))
                    except Exception:
                        return 1
                self._cur_cell = {
                    "rs": _clamp_span(amap.get("rowspan")),
                    "cs": _clamp_span(amap.get("colspan")),
                    "is_th": t == "th",
                    "style": amap.get("style", ""),
                    "fmla": amap.get("x:fmla", "") or amap.get("data-formula", ""),
                }
                self._buf = []

        def handle_endtag(self, tag: str) -> None:
            t = tag.lower()
            if t in ("td", "th") and self._cur_cell is not None and self._cur_row is not None:
                self._cur_cell["text"] = "".join(self._buf).strip()
                self._cur_row.append(self._cur_cell)
                self._cur_cell = None
            elif t == "tr" and self._cur_row is not None and self._cur_tbl is not None:
                if self._cur_row:
                    self._cur_tbl.append(self._cur_row)
                self._cur_row = None
            elif t == "table" and self._cur_tbl is not None:
                if self._cur_tbl:
                    self.tables.append(self._cur_tbl)
                self._cur_tbl = None

        def handle_data(self, data: str) -> None:
            if self._cur_cell is not None:
                self._buf.append(data)

    p = _RichTblParser()
    p.feed(text)
    out: list[dict[str, Any]] = []
    for idx, tbl in enumerate(p.tables):
        occupied: set[tuple[int, int]] = set()
        cells: dict[str, Any] = {}
        merges: list[dict[str, int]] = []
        max_c = 0
        for r_i, row in enumerate(tbl):
            c_i = 0
            for c_item in row:
                while (r_i, c_i) in occupied:
                    c_i += 1
                rs, cs = c_item["rs"], c_item["cs"]
                for rr in range(r_i, r_i + rs):
                    for cc in range(c_i, c_i + cs):
                        occupied.add((rr, cc))
                if rs > 1 or cs > 1:
                    merges.append({"r1": r_i, "c1": c_i, "r2": r_i + rs - 1, "c2": c_i + cs - 1})
                st: dict[str, Any] = {"border": True}
                if c_item["is_th"]:
                    st["bold"] = True
                    st["bg"] = "#EFF6FF"
                    st["align"] = "center"
                val = c_item["fmla"] or c_item["text"]
                cells[f"{r_i},{c_i}"] = {"value": val, "style": st}
                max_c = max(max_c, c_i + cs)
                c_i += cs
        out.append({
            "name": f"Sheet{idx + 1}",
            "rows": max(1, len(tbl)),
            "cols": max(1, max_c),
            "cells": cells,
            "merges": merges,
        })
    return out


def inspect_excel_sheets(raw_bytes: bytes, filename: str = "template.xlsx") -> dict[str, Any]:
    """预检 .xlsx / .xlsm / .xls 文件，列出全部工作表名、行列数、合并数与前 5 行预览。"""
    ext = Path(filename).suffix.lower()
    sheets_info: list[dict[str, Any]] = []

    if raw_bytes[:2] == b"PK" or ext in (".xlsx", ".xlsm"):
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=False)
        try:
            for sname in wb.sheetnames:
                ws = wb[sname]
                r_cnt = max(1, int(ws.max_row or 1))
                c_cnt = max(1, int(ws.max_column or 1))
                merges_cnt = len(ws.merged_cells.ranges)
                preview: list[list[str]] = []
                for rr in range(1, min(6, r_cnt + 1)):
                    row_vals = []
                    for cc in range(1, min(9, c_cnt + 1)):
                        v = ws.cell(row=rr, column=cc).value
                        row_vals.append("" if v is None else str(v)[:32])
                    preview.append(row_vals)
                sheets_info.append({
                    "name": sname,
                    "rows": r_cnt,
                    "cols": c_cnt,
                    "merges": merges_cnt,
                    "preview": preview,
                })
            return {"format": "xlsx", "sheets": sheets_info}
        finally:
            wb.close()

    # 兼容 HTML / XML 伪装 .xls
    head = raw_bytes[:512].lstrip().lower()
    if head.startswith(b"<?xml") or b"<workbook" in head:
        parsed_xml = _parse_spreadsheetml_xml(raw_bytes, header_row=1)
        if parsed_xml:
            for tb in parsed_xml:
                flds = tb.get("fields") or []
                rows = tb.get("rows") or []
                prev = [flds[:8]] + [[str(r.get(f, ""))[:32] for f in flds[:8]] for r in rows[:4]]
                sheets_info.append({
                    "name": tb["name"],
                    "rows": len(rows) + (1 if flds else 0),
                    "cols": max(1, len(flds)),
                    "merges": 0,
                    "preview": prev,
                })
            return {"format": "xls_xml", "sheets": sheets_info}

    if b"<table" in raw_bytes[:4096].lower() or b"<html" in head:
        rich_tbls = _parse_html_table_rich_sheets(raw_bytes)
        if rich_tbls:
            for tb in rich_tbls:
                prev = []
                for rr in range(min(5, tb["rows"])):
                    prev.append([str((tb["cells"].get(f"{rr},{cc}") or {}).get("value", ""))[:32] for cc in range(min(8, tb["cols"]))])
                sheets_info.append({
                    "name": tb["name"],
                    "rows": tb["rows"],
                    "cols": tb["cols"],
                    "merges": len(tb["merges"]),
                    "preview": prev,
                })
            return {"format": "xls_html", "sheets": sheets_info}

    # 旧版二进制 BIFF8 .xls（使用 xlrd）
    try:
        xlrd = importlib.import_module("xlrd")
    except ImportError as exc:
        raise RuntimeError("读取旧版二进制 .xls 需要安装 xlrd（pip install xlrd）或另存为 .xlsx") from exc
    book = xlrd.open_workbook(file_contents=raw_bytes, formatting_info=True)
    for sname in book.sheet_names():
        sh = book.sheet_by_name(sname)
        prev = []
        for rr in range(min(5, sh.nrows)):
            prev.append([str(sh.cell_value(rr, cc))[:32] for cc in range(min(8, sh.ncols))])
        sheets_info.append({
            "name": sname,
            "rows": max(1, sh.nrows),
            "cols": max(1, sh.ncols),
            "merges": len(getattr(sh, "merged_cells", []) or []),
            "preview": prev,
        })
    return {"format": "xls_biff", "sheets": sheets_info}


def parse_excel_sheet_to_report_template(
    raw_bytes: bytes,
    filename: str = "template.xlsx",
    sheet_name: str | None = None,
    *,
    max_rows: int = 500,
    max_cols: int = 60,
) -> dict[str, Any]:
    """将 .xlsx / .xlsm / .xls 中指定工作表高保真转为 Report 可二次加工的报表 Sheet 结构（保留公式、样式、合并、四边边框、行列宽高、冻结与打印设置）。"""
    ext = Path(filename).suffix.lower()

    # 1. 标准 .xlsx / .xlsm（最高保真）
    if raw_bytes[:2] == b"PK" or ext in (".xlsx", ".xlsm"):
        wb = load_workbook(io.BytesIO(raw_bytes), data_only=False)
        try:
            target_name = sheet_name if (sheet_name and sheet_name in wb.sheetnames) else wb.sheetnames[0]
            ws = wb[target_name]
            r_cnt = max(1, min(max_rows, int(ws.max_row or 1)))
            c_cnt = max(1, min(max_cols, int(ws.max_column or 1)))

            merges: list[dict[str, int]] = []
            for mr in ws.merged_cells.ranges:
                r1, c1, r2, c2 = mr.min_row - 1, mr.min_col - 1, mr.max_row - 1, mr.max_col - 1
                if r1 < r_cnt and c1 < c_cnt:
                    merges.append({"r1": r1, "c1": c1, "r2": min(r_cnt - 1, r2), "c2": min(c_cnt - 1, c2)})

            col_widths: dict[str, int] = {}
            hidden_cols: list[int] = []
            for c in range(c_cnt):
                col_ltr = get_column_letter(c + 1)
                cd = ws.column_dimensions.get(col_ltr)
                if cd is not None:
                    if getattr(cd, "hidden", False):
                        hidden_cols.append(c)
                    w_val = getattr(cd, "width", None)
                    if w_val and w_val > 0:
                        col_widths[str(c)] = max(42, min(420, int(round(float(w_val) * 7.6))))

            row_heights: dict[str, int] = {}
            hidden_rows: list[int] = []
            row_groups: list[dict[str, Any]] = []
            cur_grp_start: int | None = None
            cur_grp_col = False
            for r in range(r_cnt):
                rd = ws.row_dimensions.get(r + 1)
                ol_lvl = int(getattr(rd, "outlineLevel", 0) or 0) if rd is not None else 0
                is_hid = bool(getattr(rd, "hidden", False)) if rd is not None else False
                if rd is not None:
                    if is_hid and ol_lvl == 0:
                        hidden_rows.append(r)
                    h_val = getattr(rd, "height", None)
                    if h_val and h_val > 0:
                        row_heights[str(r)] = max(18, min(260, int(round(float(h_val) * 1.333))))
                if ol_lvl > 0:
                    if cur_grp_start is None:
                        cur_grp_start = r
                        cur_grp_col = is_hid
                    else:
                        cur_grp_col = cur_grp_col or is_hid
                elif cur_grp_start is not None:
                    row_groups.append({"r1": cur_grp_start, "r2": r - 1, "collapsed": cur_grp_col})
                    cur_grp_start = None
                    cur_grp_col = False
            if cur_grp_start is not None:
                row_groups.append({"r1": cur_grp_start, "r2": r_cnt - 1, "collapsed": cur_grp_col})

            cells: dict[str, Any] = {}
            for r in range(r_cnt):
                for c in range(c_cnt):
                    xl_c = ws.cell(row=r + 1, column=c + 1)
                    raw_v = xl_c.value
                    val: Any = ""
                    if raw_v is not None:
                        if hasattr(raw_v, "strftime"):
                            has_time = bool(getattr(raw_v, "hour", 0) or getattr(raw_v, "minute", 0) or getattr(raw_v, "second", 0))
                            val = raw_v.strftime("%Y-%m-%d %H:%M:%S" if has_time else "%Y-%m-%d")
                        elif isinstance(raw_v, bool):
                            val = "TRUE" if raw_v else "FALSE"
                        elif isinstance(raw_v, (int, float)):
                            val = raw_v
                        elif hasattr(raw_v, "text") and isinstance(getattr(raw_v, "text", None), str):
                            val = raw_v.text
                        else:
                            val = str(raw_v)

                    st: dict[str, Any] = {}
                    fnt = xl_c.font
                    if fnt is not None:
                        if fnt.bold:
                            st["bold"] = True
                        if fnt.italic:
                            st["italic"] = True
                        if fnt.underline and fnt.underline != "none":
                            st["underline"] = True
                        if fnt.strike:
                            st["strike"] = True
                        if fnt.size and int(round(float(fnt.size))) != 11:
                            st["fontSize"] = max(9, min(32, int(round(float(fnt.size)))))
                        if fnt.name and fnt.name not in ("Calibri", "宋体", "SimSun", "等线"):
                            st["fontFamily"] = fnt.name
                        fc = _openpyxl_color_to_hex(fnt.color)
                        if fc and fc not in ("#000000", "#0F172A"):
                            st["color"] = fc

                    fill = xl_c.fill
                    if fill is not None and getattr(fill, "fill_type", None) == "solid":
                        bg_c = _openpyxl_color_to_hex(getattr(fill, "start_color", None) or getattr(fill, "fgColor", None))
                        if bg_c and bg_c != "#FFFFFF":
                            st["bg"] = bg_c

                    al = xl_c.alignment
                    if al is not None:
                        if al.horizontal in ("left", "center", "right"):
                            st["align"] = al.horizontal
                        if al.vertical in ("top", "bottom"):
                            st["valign"] = al.vertical
                        elif al.vertical == "center":
                            st["valign"] = "middle"
                        if al.wrap_text:
                            st["wrap"] = True
                        ind = int(getattr(al, "indent", 0) or 0)
                        if ind > 0:
                            st["indent"] = min(8, ind)
                        rot = getattr(al, "text_rotation", None)
                        if rot == 255:
                            st["textRotate"] = "vertical"
                        elif rot == 90:
                            st["textRotate"] = "90"
                        elif rot == 45:
                            st["textRotate"] = "45"
                        elif rot == 135:
                            st["textRotate"] = "-45"

                    bdr = xl_c.border
                    if bdr is not None:
                        b_top, c_t = _map_openpyxl_border_side(bdr.top)
                        b_bot, c_b = _map_openpyxl_border_side(bdr.bottom)
                        b_lft, c_l = _map_openpyxl_border_side(bdr.left)
                        b_rgt, c_r = _map_openpyxl_border_side(bdr.right)
                        b_color = c_t or c_b or c_l or c_r
                        if b_color and b_color != "#000000":
                            st["borderColor"] = b_color
                        if b_top == "thin" and b_bot == "thin" and b_lft == "thin" and b_rgt == "thin":
                            st["border"] = True
                        else:
                            if b_top:
                                st["borderTop"] = b_top
                            if b_bot:
                                st["borderBottom"] = b_bot
                            if b_lft:
                                st["borderLeft"] = b_lft
                            if b_rgt:
                                st["borderRight"] = b_rgt

                    nf_mapped = _map_excel_num_fmt(xl_c.number_format)
                    if nf_mapped:
                        st["format"] = nf_mapped

                    cmt_text = str(xl_c.comment.text).strip() if getattr(xl_c, "comment", None) and xl_c.comment.text else ""
                    hl_target = str(getattr(getattr(xl_c, "hyperlink", None), "target", "") or "").strip()
                    if val != "" or st or cmt_text or hl_target:
                        cell_entry: dict[str, Any] = {"value": val, "style": st}
                        if cmt_text:
                            cell_entry["comment"] = cmt_text
                        if hl_target:
                            cell_entry["hyperlink"] = hl_target
                        cells[f"{r},{c}"] = cell_entry

            # 提取列表型数据有效性（DataValidation type="list"，支持字面列表与单元格区域引用）
            dvs = getattr(getattr(ws, "data_validations", None), "dataValidation", None) or []
            for dv in dvs:
                if str(getattr(dv, "type", "") or "").lower() != "list":
                    continue
                f1 = str(getattr(dv, "formula1", "") or "").strip()
                if not f1:
                    continue
                if f1.startswith('"') and f1.endswith('"') and len(f1) >= 2:
                    opts = [x.strip() for x in f1[1:-1].split(",") if x.strip()]
                elif not f1.startswith("="):
                    opts = [x.strip() for x in f1.split(",") if x.strip()]
                else:
                    opts = []
                    ref_body = f1[1:].strip()
                    ref_ws = ws
                    if "!" in ref_body:
                        sh_part, ref_body = ref_body.split("!", 1)
                        sh_clean = sh_part.strip().strip("'")
                        if sh_clean in wb.sheetnames:
                            ref_ws = wb[sh_clean]
                    ref_clean = ref_body.replace("$", "").strip()
                    try:
                        ref_cells = ref_ws[ref_clean]
                        flat_cells = []
                        if isinstance(ref_cells, tuple):
                            for row_or_c in ref_cells:
                                if isinstance(row_or_c, tuple):
                                    flat_cells.extend(row_or_c)
                                else:
                                    flat_cells.append(row_or_c)
                        else:
                            flat_cells.append(ref_cells)
                        for rc_obj in flat_cells:
                            rv = getattr(rc_obj, "value", None)
                            if rv is not None and str(rv).strip():
                                opts.append(str(rv).strip())
                            if len(opts) >= 100:
                                break
                    except Exception:
                        opts = []
                if not opts:
                    continue
                sqref = getattr(dv, "sqref", None)
                ranges = getattr(sqref, "ranges", None) or []
                for rng in ranges:
                    r1_v = max(0, int(rng.min_row) - 1)
                    r2_v = min(r_cnt - 1, int(rng.max_row) - 1)
                    c1_v = max(0, int(rng.min_col) - 1)
                    c2_v = min(c_cnt - 1, int(rng.max_col) - 1)
                    for rr in range(r1_v, r2_v + 1):
                        for cc in range(c1_v, c2_v + 1):
                            k_v = f"{rr},{cc}"
                            if k_v not in cells:
                                cells[k_v] = {"value": "", "style": {}}
                            cells[k_v]["validation"] = {"type": "list", "options": list(opts)}

            freeze = {"row": 0, "col": 0}
            if ws.freeze_panes and isinstance(ws.freeze_panes, str):
                m_fp = re.match(r"^([A-Z]+)(\d+)$", ws.freeze_panes.upper())
                if m_fp:
                    col_i = 0
                    for ch in m_fp.group(1):
                        col_i = col_i * 26 + (ord(ch) - 64)
                    freeze = {"row": max(0, int(m_fp.group(2)) - 1), "col": max(0, col_i - 1)}

            # 提取工作表标签颜色与打印区域
            tab_color = _openpyxl_color_to_hex(getattr(getattr(ws, "sheet_properties", None), "tabColor", None))
            raw_pa = getattr(ws, "print_area", None)
            print_area = ""
            if raw_pa:
                pa_first = raw_pa[0] if isinstance(raw_pa, (list, tuple)) else str(raw_pa)
                pa_s = str(pa_first or "").strip()
                if pa_s and pa_s != "[]":
                    if "!" in pa_s:
                        pa_s = pa_s.split("!", 1)[1]
                    print_area = pa_s.replace("$", "").strip()

            orient = "landscape" if getattr(ws.page_setup, "orientation", "") == "landscape" else "portrait"
            paper_size = getattr(ws.page_setup, "paperSize", None)
            paper = "A3" if paper_size == ws.PAPERSIZE_A3 else "A4"

            sheet_obj = {
                "name": target_name[:28],
                "rows": max(r_cnt + 2, 12),
                "cols": max(c_cnt, 8),
                "colWidths": col_widths,
                "rowHeights": row_heights,
                "freeze": freeze,
                "hiddenRows": hidden_rows,
                "hiddenCols": hidden_cols,
                "merges": merges,
                "conditionalFormats": [],
                "cells": cells,
            }
            if tab_color:
                sheet_obj["tabColor"] = tab_color
            if print_area:
                sheet_obj["printArea"] = print_area
            if row_groups:
                sheet_obj["rowGroups"] = row_groups
            af_ref = str(getattr(getattr(ws, "auto_filter", None), "ref", "") or "").strip()
            if af_ref:
                sheet_obj["autoFilter"] = af_ref
            if getattr(ws, "sheet_state", "visible") == "hidden":
                sheet_obj["hidden"] = True
            if bool(getattr(getattr(ws, "protection", None), "sheet", False)):
                sheet_obj["protected"] = True

            named_ranges: dict[str, str] = {}
            try:
                for dn_name, dn_obj in (getattr(wb, "defined_names", None) or {}).items():
                    attr_txt = str(getattr(dn_obj, "attr_text", "") or "").strip()
                    if dn_name and attr_txt and not str(dn_name).startswith("_xlnm."):
                        named_ranges[str(dn_name)] = attr_txt.replace("$", "")
            except Exception:
                pass
            if named_ranges:
                sheet_obj["namedRanges"] = named_ranges
            return {
                "sourceFormat": "xlsx",
                "sheetName": target_name,
                "sheet": sheet_obj,
                "namedRanges": named_ranges,
                "printConfig": {"paper": paper, "orientation": orient, "marginMm": 12},
            }
        finally:
            wb.close()

    # 2. 兼容 HTML / XML 伪装 .xls
    head = raw_bytes[:512].lstrip().lower()
    if head.startswith(b"<?xml") or b"<workbook" in head:
        parsed_xml = _parse_spreadsheetml_xml(raw_bytes, header_row=1)
        if parsed_xml:
            target = next((t for t in parsed_xml if t["name"] == sheet_name), parsed_xml[0])
            flds = target.get("fields") or []
            rows_d = target.get("rows") or []
            cells = {}
            for ci, f in enumerate(flds[:max_cols]):
                cells[f"0,{ci}"] = {"value": f, "style": {"bold": True, "bg": "#EFF6FF", "border": True, "align": "center"}}
            for ri, r_obj in enumerate(rows_d[: max_rows - 1], start=1):
                for ci, f in enumerate(flds[:max_cols]):
                    cells[f"{ri},{ci}"] = {"value": r_obj.get(f, ""), "style": {"border": True}}
            return {
                "sourceFormat": "xls_xml",
                "sheetName": target["name"],
                "sheet": {
                    "name": target["name"][:28],
                    "rows": max(12, min(max_rows, len(rows_d) + 3)),
                    "cols": max(8, min(max_cols, len(flds))),
                    "colWidths": {},
                    "rowHeights": {},
                    "freeze": {"row": 0, "col": 0},
                    "merges": [],
                    "conditionalFormats": [],
                    "cells": cells,
                },
                "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 12},
            }

    if b"<table" in raw_bytes[:4096].lower() or b"<html" in head:
        rich_tbls = _parse_html_table_rich_sheets(raw_bytes)
        if rich_tbls:
            target = next((t for t in rich_tbls if t["name"] == sheet_name), rich_tbls[0])
            return {
                "sourceFormat": "xls_html",
                "sheetName": target["name"],
                "sheet": {
                    "name": target["name"][:28],
                    "rows": max(12, min(max_rows, target["rows"] + 2)),
                    "cols": max(8, min(max_cols, target["cols"])),
                    "colWidths": {},
                    "rowHeights": {},
                    "freeze": {"row": 0, "col": 0},
                    "merges": target["merges"],
                    "conditionalFormats": [],
                    "cells": target["cells"],
                },
                "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 12},
            }

    # 3. 标准旧版二进制 BIFF8 .xls（使用 xlrd formatting_info=True 提取合并、对齐、字号、底色、边框与列宽）
    try:
        xlrd = importlib.import_module("xlrd")
    except ImportError as exc:
        raise RuntimeError("读取旧版二进制 .xls 需要安装 xlrd（pip install xlrd）或另存为 .xlsx") from exc

    book = xlrd.open_workbook(file_contents=raw_bytes, formatting_info=True)
    target_name = sheet_name if (sheet_name and sheet_name in book.sheet_names()) else book.sheet_names()[0]
    sh = book.sheet_by_name(target_name)
    r_cnt = max(1, min(max_rows, sh.nrows))
    c_cnt = max(1, min(max_cols, sh.ncols))
    cmap = getattr(book, "colour_map", {}) or {}

    def _xlrd_rgb(idx: int) -> str:
        rgb = cmap.get(idx)
        if rgb and len(rgb) == 3:
            return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"
        return ""

    merges = []
    for rlo, rhi, clo, chi in (getattr(sh, "merged_cells", []) or []):
        if rlo < r_cnt and clo < c_cnt:
            merges.append({"r1": rlo, "c1": clo, "r2": min(r_cnt - 1, rhi - 1), "c2": min(c_cnt - 1, chi - 1)})

    col_widths = {}
    for c in range(c_cnt):
        ci = sh.colinfo_map.get(c)
        if ci and getattr(ci, "width", 0) > 0:
            col_widths[str(c)] = max(42, min(420, int(round(ci.width / 256.0 * 8.2))))

    h_align_map = {1: "left", 2: "center", 3: "right"}
    v_align_map = {0: "top", 1: "middle", 2: "bottom"}
    cells = {}
    for r in range(r_cnt):
        for c in range(c_cnt):
            cell = sh.cell(r, c)
            v = cell.value
            if cell.ctype == xlrd.XL_CELL_DATE:
                try:
                    dt_t = xlrd.xldate_as_tuple(v, book.datemode)
                    v = f"{dt_t[0]:04d}-{dt_t[1]:02d}-{dt_t[2]:02d}"
                except Exception:
                    v = str(v)
            elif isinstance(v, float) and v.is_integer():
                v = int(v)
            elif v is None:
                v = ""

            st: dict[str, Any] = {}
            xf_idx = getattr(cell, "xf_index", None)
            if xf_idx is not None and 0 <= xf_idx < len(book.xf_list):
                xf = book.xf_list[xf_idx]
                fnt = book.font_list[xf.font_index] if xf.font_index < len(book.font_list) else None
                if fnt:
                    if fnt.bold:
                        st["bold"] = True
                    if fnt.italic:
                        st["italic"] = True
                    if fnt.underlined:
                        st["underline"] = True
                    if fnt.struck_out:
                        st["strike"] = True
                    if fnt.height:
                        pt = fnt.height / 20.0
                        if int(round(pt)) != 11:
                            st["fontSize"] = max(9, min(32, int(round(pt * 1.1))))
                    fc = _xlrd_rgb(fnt.colour_index)
                    if fc and fc not in ("#000000", "#FFFFFF"):
                        st["color"] = fc
                if xf.alignment.hor_align in h_align_map:
                    st["align"] = h_align_map[xf.alignment.hor_align]
                if xf.alignment.vert_align in v_align_map:
                    st["valign"] = v_align_map[xf.alignment.vert_align]
                if xf.alignment.text_wrapped:
                    st["wrap"] = True
                if xf.background.fill_pattern > 0:
                    bgc = _xlrd_rgb(xf.background.pattern_colour_index)
                    if bgc and bgc != "#FFFFFF":
                        st["bg"] = bgc
                bd = xf.border
                if bd.top_line_style and bd.bottom_line_style and bd.left_line_style and bd.right_line_style:
                    st["border"] = True
                else:
                    if bd.top_line_style:
                        st["borderTop"] = "double" if bd.top_line_style == 6 else ("thick" if bd.top_line_style in (2, 5) else "thin")
                    if bd.bottom_line_style:
                        st["borderBottom"] = "double" if bd.bottom_line_style == 6 else ("thick" if bd.bottom_line_style in (2, 5) else "thin")
                    if bd.left_line_style:
                        st["borderLeft"] = "thick" if bd.left_line_style in (2, 5) else "thin"
                    if bd.right_line_style:
                        st["borderRight"] = "thick" if bd.right_line_style in (2, 5) else "thin"

            if v != "" or st:
                cells[f"{r},{c}"] = {"value": v, "style": st}

    return {
        "sourceFormat": "xls_biff",
        "sheetName": target_name,
        "sheet": {
            "name": target_name[:28],
            "rows": max(12, r_cnt + 2),
            "cols": max(8, c_cnt),
            "colWidths": col_widths,
            "rowHeights": {},
            "freeze": {"row": 0, "col": 0},
            "merges": merges,
            "conditionalFormats": [],
            "cells": cells,
        },
        "printConfig": {"paper": "A4", "orientation": "landscape", "marginMm": 12},
    }
