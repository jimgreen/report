"""文档设计器动态渲染引擎、Word/WPS 标准母版扫描器与官方示范母版生成器。"""

from __future__ import annotations

import io
import re
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from backend.db import get_doc_templates_dir
from backend.services.barcode_svg import generate_code128_svg, generate_qr_svg
from backend.services.datasource_service import execute_dataset_by_code, execute_datasets_parallel
from backend.services.formula_engine import number_to_rmb_upper, to_number

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W_PREFIX = f"{{{W_NS}}}"

EXPR_RE = re.compile(r"#\{([^}]+)\}")
RMB_RE = re.compile(r"=RMBUPPER\(([^)]+)\)", re.IGNORECASE)
MUSTACHE_RE = re.compile(r"\{\{\s*([^{}\s][^{}]*?)\s*\}\}")


def _fmt_num(val: float) -> str:
    """将数值格式化为千分位或紧凑小数，避免浮噪。"""
    if abs(val - round(val)) < 1e-6:
        return f"{int(round(val)):,}"
    return f"{val:,.2f}"


class _DatasetCache:
    """单次文档渲染周期内的数据集结果缓存，避免同数据集重复查库。"""

    def __init__(self, runtime_params: dict[str, Any] | None = None):
        self.runtime_params = runtime_params or {}
        self._cache: dict[str, dict[str, Any]] = {}

    def preload(self, codes: list[str], limit: int = 2000) -> None:
        missing = [str(c).strip() for c in codes if str(c or "").strip() and str(c).strip() not in self._cache]
        if not missing:
            return
        loaded, _ = execute_datasets_parallel(missing, runtime_params=self.runtime_params, limit=limit)
        self._cache.update(loaded)

    def get(self, code: str, limit: int = 2000) -> dict[str, Any]:
        c = (code or "").strip()
        if not c:
            return {"fields": [], "rows": []}
        if c not in self._cache:
            try:
                self._cache[c] = execute_dataset_by_code(
                    c, runtime_params=self.runtime_params, limit=limit, use_cache=True
                )
            except Exception as exc:
                from backend.services.runtime_log import get_runtime_logger
                get_runtime_logger().log_throttled(f"report:doc_ds:{c}", "WARNING", "document", "dataset_fetch_failed", f"文档渲染取数失败 dataset={c}，已降级为空集", cooldown_sec=60.0, exc=exc)
                self._cache[c] = {"fields": [], "rows": []}
        return self._cache[c]


def eval_doc_expression(expr: str, ds_cache: _DatasetCache) -> str:
    """求值单个文档动态表达式，例如 kpi_monthly.sum(revenue) / _today / param.region。"""
    token = (expr or "").strip()
    now_dt = datetime.now(timezone.utc).astimezone()
    if token == "_today":
        return now_dt.strftime("%Y-%m-%d")
    if token == "_now":
        return now_dt.strftime("%Y-%m-%d %H:%M:%S")
    if token == "_year":
        return now_dt.strftime("%Y")
    if token == "_month":
        return now_dt.strftime("%Y-%m")
    if token.startswith("param."):
        pname = token[6:].strip()
        return str(ds_cache.runtime_params.get(pname, ""))

    # 匹配 ds.func(field) 例如 kpi_monthly.sum(revenue) 或 equip_metrics.count()
    m_fn = re.fullmatch(r"([a-zA-Z_][a-zA-Z0-9_]*)\.(sum|avg|max|min|count|first|last)\(([^)]*)\)", token, re.IGNORECASE)
    if m_fn:
        ds_code, fn_name, field = m_fn.group(1), m_fn.group(2).lower(), m_fn.group(3).strip()
        rows = ds_cache.get(ds_code).get("rows", [])
        if fn_name == "count":
            return str(len(rows))
        if not rows:
            return "0"
        if fn_name == "first":
            v = rows[0].get(field, "")
            return "" if v is None else str(v)
        if fn_name == "last":
            v = rows[-1].get(field, "")
            return "" if v is None else str(v)
        nums = [n for r in rows if (n := to_number(r.get(field))) is not None]
        if not nums:
            return "0"
        if fn_name == "sum":
            return _fmt_num(sum(nums))
        if fn_name == "avg":
            return _fmt_num(sum(nums) / len(nums))
        if fn_name == "max":
            return _fmt_num(max(nums))
        if fn_name == "min":
            return _fmt_num(min(nums))

    # 匹配 ds.field（默认取首行）
    m_field = re.fullmatch(r"([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)", token)
    if m_field:
        ds_code, field = m_field.group(1), m_field.group(2)
        rows = ds_cache.get(ds_code).get("rows", [])
        if not rows:
            return ""
        v = rows[0].get(field, "")
        return "" if v is None else str(v)

    return f"#{{{token}}}"


def resolve_doc_text(text: str, ds_cache: _DatasetCache) -> str:
    """替换文档文本中的所有 #{...} 动态表达式与 =RMBUPPER(...) 财务大写函数。"""
    if not text:
        return ""
    resolved = EXPR_RE.sub(lambda m: eval_doc_expression(m.group(1), ds_cache), str(text))

    def _replace_rmb(match: re.Match[str]) -> str:
        inner = match.group(1).strip()
        num = to_number(inner)
        if num is None:
            return inner
        return number_to_rmb_upper(num)

    return RMB_RE.sub(_replace_rmb, resolved)


def _extract_chart_series(cfg: dict[str, Any], ds_cache: _DatasetCache) -> dict[str, Any]:
    """根据图表配置从数据集提取标准化绘图序列。"""
    ds_code = cfg.get("datasetCode", "")
    x_field = cfg.get("xField", "")
    y_field = cfg.get("yField", "")
    y_field2 = cfg.get("yField2", "")
    chart_type = cfg.get("chartType", "bar")
    max_points = int(cfg.get("maxPoints", 20) or 20)

    ds_res = ds_cache.get(ds_code)
    rows = ds_res.get("rows", [])[:max_points]
    fields = ds_res.get("fields", [])

    if not x_field and fields:
        x_field = fields[0]
    if not y_field and len(fields) > 1:
        y_field = fields[1]

    labels: list[str] = []
    values: list[float] = []
    values2: list[float] = []
    for r in rows:
        labels.append(str(r.get(x_field, "")))
        values.append(to_number(r.get(y_field)) or 0.0)
        if y_field2:
            values2.append(to_number(r.get(y_field2)) or 0.0)

    return {
        "chartType": chart_type,
        "title": cfg.get("title", ""),
        "datasetCode": ds_code,
        "xField": x_field,
        "yField": y_field,
        "yField2": y_field2,
        "valueField": cfg.get("valueField") or y_field,
        "columns": cfg.get("columns") or fields[:6],
        "fields": fields,
        "rows": rows[:100],
        "labels": labels,
        "values": values,
        "values2": values2,
        "style": cfg.get("style") if isinstance(cfg.get("style"), dict) else {},
        "layoutMode": cfg.get("layoutMode", "inline"),
        "align": cfg.get("align", "left"),
        "x": int(cfg.get("x", 24) or 24),
        "y": int(cfg.get("y", 24) or 24),
        "w": int(cfg.get("w", 0) or 0),
        "height": int(cfg.get("height", 220) or 220),
        "rotate": int(cfg.get("rotate", 0) or 0),
        "autoCaption": bool(cfg.get("autoCaption", False)),
    }


def _extract_table_data(cfg: dict[str, Any], ds_cache: _DatasetCache) -> dict[str, Any]:
    """根据表格配置从数据集提取列头与数据行，并兼容从 Word/Excel/表单粘贴进来的静态或动态表单网格 (staticGrid / staticRows)。"""
    static_grid = cfg.get("staticGrid")
    if isinstance(static_grid, dict) and static_grid.get("cells"):
        raw_cells = static_grid.get("cells") or {}
        has_dynamic_cell = bool(static_grid.get("dynamicSheet")) or any(
            isinstance(cv, dict)
            and (
                bool(re.search(r"#\{\s*[a-zA-Z_][a-zA-Z0-9_]*\.", str(cv.get("value", cv.get("display", "")) or "")))
                or str(cv.get("value", cv.get("display", "")) or "").strip().startswith("=")
            )
            for cv in raw_cells.values()
        )
        if has_dynamic_cell:
            from backend.services.report_engine import render_report

            def _col_letters(ci: int) -> str:
                n = ci + 1
                out = ""
                while n > 0:
                    n, rem = divmod(n - 1, 26)
                    out = chr(65 + rem) + out
                return out

            g_rows_lim = max(1, min(int(static_grid.get("rows") or 1), 200))
            g_cols_lim = max(1, min(int(static_grid.get("cols") or 1), 40))

            def _expand_word_dir_formula(expr: str, rr: int, cc: int) -> str:
                s = expr.strip()
                if not s.startswith("="):
                    return expr
                col_l = _col_letters(cc)
                row_num = rr + 1

                def _repl(m: re.Match[str]) -> str:
                    kw = m.group(1).upper()
                    if kw == "ABOVE":
                        return f"{col_l}1:{col_l}{rr}" if rr > 0 else "0"
                    if kw == "BELOW":
                        return f"{col_l}{row_num + 1}:{col_l}{g_rows_lim}" if row_num < g_rows_lim else "0"
                    if kw == "LEFT":
                        return f"A{row_num}:{_col_letters(cc - 1)}{row_num}" if cc > 0 else "0"
                    if kw == "RIGHT":
                        return f"{_col_letters(cc + 1)}{row_num}:{_col_letters(g_cols_lim - 1)}{row_num}" if (cc + 1) < g_cols_lim else "0"
                    return m.group(0)

                return re.sub(r"\b(ABOVE|BELOW|LEFT|RIGHT)\b", _repl, s, flags=re.IGNORECASE)

            rpt_cells: dict[str, Any] = {}
            for k, cv in raw_cells.items():
                if not isinstance(cv, dict):
                    continue
                v = cv.get("value", cv.get("display", ""))
                if isinstance(v, str) and v.strip().startswith("="):
                    try:
                        kr, kc = (int(p) for p in str(k).split(",")[:2])
                        v = _expand_word_dir_formula(v, kr, kc)
                    except Exception:
                        pass
                rpt_cells[k] = {
                    "value": v,
                    "style": cv.get("style") if isinstance(cv.get("style"), dict) else {},
                    **({"comment": cv["comment"]} if cv.get("comment") else {}),
                    **({"richHtml": cv["html"]} if cv.get("html") else {}),
                }
            norm_merges = [
                {
                    "r1": int(m.get("r1", m.get("dr1", 0))),
                    "c1": int(m.get("c1", m.get("dc1", 0))),
                    "r2": int(m.get("r2", m.get("dr2", 0))),
                    "c2": int(m.get("c2", m.get("dc2", 0))),
                }
                for m in (static_grid.get("merges") or [])
                if isinstance(m, dict)
            ]
            raw_cw_src = static_grid.get("colWidths")
            norm_col_widths = (
                dict(raw_cw_src)
                if isinstance(raw_cw_src, dict)
                else ({str(ci): float(wv) for ci, wv in enumerate(raw_cw_src) if wv} if isinstance(raw_cw_src, list) else {})
            )
            tmp_sheet: dict[str, Any] = {
                "name": cfg.get("title") or "Sheet1",
                "rows": max(1, min(int(static_grid.get("rows") or 1), 200)),
                "cols": max(1, min(int(static_grid.get("cols") or 1), 40)),
                "cells": rpt_cells,
                "merges": norm_merges,
                "colWidths": norm_col_widths,
                "rowHeights": static_grid.get("rowHeights") if isinstance(static_grid.get("rowHeights"), dict) else {},
                "conditionalFormats": list(static_grid.get("conditionalFormats") or static_grid.get("condFormats") or []),
                "condFormats": list(static_grid.get("condFormats") or static_grid.get("conditionalFormats") or []),
                "groupSubtotal": static_grid.get("groupSubtotal") if isinstance(static_grid.get("groupSubtotal"), dict) else {},
                "pageSubtotal": bool(static_grid.get("pageSubtotal")),
            }
            rendered_rpt = render_report({"sheets": [tmp_sheet]}, runtime_params=ds_cache.runtime_params)
            sh0 = (rendered_rpt.get("sheets") or [{}])[0]
            r_rows = max(1, min(int(sh0.get("rows") or 1), 200))
            r_cols = max(1, min(int(sh0.get("cols") or 1), 40))
            r_cells_raw = sh0.get("cells") or {}
            eval_cells: dict[str, Any] = {}
            for k, cv in r_cells_raw.items():
                if not isinstance(cv, dict):
                    continue
                disp_s = str(cv.get("display", ""))
                if "#{" in disp_s:
                    disp_s = resolve_doc_text(disp_s, ds_cache)
                safe_rich_h = _sanitize_doc_inline_html(str(cv["richHtml"])) if cv.get("richHtml") else ""
                eval_cells[k] = {
                    "display": disp_s,
                    "raw": cv.get("raw"),
                    **({"svg": cv["svg"]} if cv.get("svg") else {}),
                    **({"html": safe_rich_h} if safe_rich_h else {}),
                    "style": cv.get("style") if isinstance(cv.get("style"), dict) else {},
                }
            grid_matrix = [
                [str((eval_cells.get(f"{r},{c}") or {}).get("display", "")) for c in range(r_cols)]
                for r in range(r_rows)
            ]
            cols_h = grid_matrix[0] if grid_matrix else []
            body_r = grid_matrix[1:] if len(grid_matrix) > 1 else []
            return {
                "title": resolve_doc_text(cfg.get("title", ""), ds_cache),
                "autoCaption": bool(cfg.get("autoCaption", False)),
                "datasetCode": "",
                "isStatic": True,
                "isDynamicSheet": True,
                "columns": cols_h,
                "rows": body_r,
                "totalRows": len(body_r),
                "reportGrid": {
                    "rows": r_rows,
                    "cols": r_cols,
                    "cells": eval_cells,
                    "merges": list(sh0.get("merges") or []),
                    "colWidths": dict(sh0.get("colWidths") or {}),
                    "rowHeights": dict(sh0.get("rowHeights") or {}),
                    "repeatHeader": bool(static_grid.get("repeatHeader", False)),
                    **({"styleOpts": dict(static_grid["styleOpts"])} if isinstance(static_grid.get("styleOpts"), dict) else {}),
                    **({"tblStyle": str(static_grid["tblStyle"])} if static_grid.get("tblStyle") else {}),
                    **({"tblStyleKey": str(static_grid["tblStyleKey"])} if static_grid.get("tblStyleKey") else {}),
                    **({"tableWidthPx": int(cfg["w"])} if cfg.get("w") else {}),
                    **({"tableAlign": str(cfg["align"])} if cfg.get("align") else {}),
                },
            }

        g_rows = max(1, min(int(static_grid.get("rows") or 1), 200))
        g_cols = max(1, min(int(static_grid.get("cols") or 1), 40))
        eval_cells: dict[str, Any] = {}
        for k, cv in (static_grid.get("cells") or {}).items():
            if not isinstance(cv, dict):
                continue
            disp = resolve_doc_text(str(cv.get("display", cv.get("value", "")) or ""), ds_cache)
            raw_ch = str(cv.get("html") or "").strip()
            safe_ch = _sanitize_doc_inline_html(raw_ch) if raw_ch else ""
            eval_cells[k] = {
                "display": disp,
                **({"html": safe_ch} if safe_ch else {}),
                **({"widget": cv["widget"]} if isinstance(cv.get("widget"), dict) else {}),
                **({"diagonal": cv["diagonal"]} if isinstance(cv.get("diagonal"), dict) else {}),
                "style": cv.get("style") if isinstance(cv.get("style"), dict) else {},
            }
        grid_matrix = [
            [str((eval_cells.get(f"{r},{c}") or {}).get("display", "")) for c in range(g_cols)]
            for r in range(g_rows)
        ]
        cols_h = grid_matrix[0] if grid_matrix else []
        body_r = grid_matrix[1:] if len(grid_matrix) > 1 else []
        return {
            "title": resolve_doc_text(cfg.get("title", ""), ds_cache),
            "autoCaption": bool(cfg.get("autoCaption", False)),
            "datasetCode": "",
            "isStatic": True,
            "columns": cols_h,
            "rows": body_r,
            "totalRows": len(body_r),
            "reportGrid": {
                "rows": g_rows,
                "cols": g_cols,
                "cells": eval_cells,
                "merges": list(static_grid.get("merges") or []),
                **({"colWidths": dict(static_grid["colWidths"])} if isinstance(static_grid.get("colWidths"), dict) else ({"colWidths": list(static_grid["colWidths"])} if isinstance(static_grid.get("colWidths"), list) else {})),
                **({"rowHeights": dict(static_grid["rowHeights"])} if isinstance(static_grid.get("rowHeights"), dict) else {}),
                "repeatHeader": bool(static_grid.get("repeatHeader", False)),
                **({"styleOpts": dict(static_grid["styleOpts"])} if isinstance(static_grid.get("styleOpts"), dict) else {}),
                **({"tblStyle": str(static_grid["tblStyle"])} if static_grid.get("tblStyle") else {}),
                **({"tblStyleKey": str(static_grid["tblStyleKey"])} if static_grid.get("tblStyleKey") else {}),
                **({"tableWidthPx": int(cfg["w"])} if cfg.get("w") else {}),
                **({"tableAlign": str(cfg["align"])} if cfg.get("align") else {}),
            },
        }

    static_rows = cfg.get("staticRows")
    if isinstance(static_rows, list) and not cfg.get("datasetCode"):
        raw_cols = cfg.get("columns") or []
        cols_s = [
            resolve_doc_text(str(c.get("label") or c.get("field") or c), ds_cache) if isinstance(c, dict) else resolve_doc_text(str(c), ds_cache)
            for c in raw_cols
        ]
        col_keys = [
            str(c.get("field") or c.get("label") or f"c{idx}") if isinstance(c, dict) else str(c)
            for idx, c in enumerate(raw_cols)
        ]
        rows_s: list[list[str]] = []
        for row in static_rows:
            if isinstance(row, list):
                rows_s.append([resolve_doc_text(str(v), ds_cache) for v in row])
            elif isinstance(row, dict):
                rows_s.append([resolve_doc_text(str(row.get(k, "")), ds_cache) for k in col_keys])
        return {
            "title": resolve_doc_text(cfg.get("title", ""), ds_cache),
            "autoCaption": bool(cfg.get("autoCaption", False)),
            "datasetCode": "",
            "isStatic": True,
            "columns": cols_s,
            "rows": rows_s,
            "totalRows": len(rows_s),
        }

    ds_code = cfg.get("datasetCode", "")
    max_rows = max(1, min(int(cfg.get("maxRows", 30) or 30), 200))
    ds_res = ds_cache.get(ds_code, limit=max_rows)
    all_fields = ds_res.get("fields", [])
    raw_cols_dyn = [c for c in (cfg.get("columns") or []) if c]
    if not raw_cols_dyn:
        col_keys_dyn = list(all_fields[:8])
        col_labels_dyn = list(col_keys_dyn)
    else:
        col_keys_dyn = [str(c.get("field") or c.get("label") or "") if isinstance(c, dict) else str(c) for c in raw_cols_dyn]
        col_labels_dyn = [str(c.get("label") or c.get("field") or "") if isinstance(c, dict) else str(c) for c in raw_cols_dyn]
    rows_raw = ds_res.get("rows", [])[:max_rows]
    rows: list[list[str]] = []
    for r in rows_raw:
        row_vals = []
        for c in col_keys_dyn:
            v = r.get(c, "") if isinstance(r, dict) else ""
            if isinstance(v, float):
                row_vals.append(_fmt_num(v))
            elif v is None:
                row_vals.append("")
            else:
                row_vals.append(str(v))
        rows.append(row_vals)
    return {
        "title": cfg.get("title", ""),
        "autoCaption": bool(cfg.get("autoCaption", False)),
        "datasetCode": ds_code,
        "columns": col_labels_dyn,
        "rows": rows,
        "totalRows": len(rows),
    }


_SAFE_CSS_PROPS = frozenset({
    "color", "background-color", "font-size", "font-weight",
    "font-style", "text-decoration", "text-align",
})
_SAFE_CSS_VAL_RE = re.compile(r"^[#a-zA-Z0-9.,%\s\-()]+$")


def _sanitize_inline_css(raw_style: str) -> str:
    """严格白名单清洗行内 CSS，仅放行安全排版属性，彻底拦截 url()/expression/@import/引号逃逸。"""
    if not raw_style:
        return ""
    if re.search(r"(expression|javascript:|vbscript:|data:|url\s*\(|@import|behavior\s*:)", raw_style, flags=re.IGNORECASE):
        return ""
    kept: list[str] = []
    for decl in str(raw_style).split(";"):
        if ":" not in decl:
            continue
        prop, val = decl.split(":", 1)
        p_clean = prop.strip().lower()
        v_clean = val.strip()
        if p_clean in _SAFE_CSS_PROPS and v_clean and len(v_clean) <= 64 and _SAFE_CSS_VAL_RE.match(v_clean):
            kept.append(f"{p_clean}:{v_clean}")
    return ";".join(kept)


def _sanitize_doc_inline_html(raw_html: str, text_eval_fn: Any = None) -> str:
    """基于 HTMLParser 的白名单行内富文本清洗器，彻底拦截 script/svg/on*/属性双引号逃逸等 XSS 向量。"""
    import html as _html
    from html.parser import HTMLParser

    s = str(raw_html or "").strip()
    if not s:
        return ""
    allowed_tags = {"b", "strong", "i", "em", "u", "s", "strike", "span", "sub", "sup", "mark", "br", "a", "ins", "del", "font", "p", "div"}
    void_tags = {"br"}
    skip_content_tags = {"script", "style", "object", "embed", "iframe", "template", "noscript"}

    class _SafeInlineParser(HTMLParser):
        def __init__(self) -> None:
            super().__init__(convert_charrefs=True)
            self.out: list[str] = []
            self.skip_depth = 0

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            tl = tag.lower()
            if tl in skip_content_tags:
                self.skip_depth += 1
                return
            if self.skip_depth > 0 or tl not in allowed_tags:
                return
            attr_parts: list[str] = []
            for k, v in attrs:
                kl = str(k or "").lower().strip()
                vs = "" if v is None else str(v).strip()
                if not kl or kl.startswith("on"):
                    continue
                if kl == "href" and tl == "a":
                    if re.match(r"^(https?://|mailto:)", vs, flags=re.IGNORECASE):
                        attr_parts.append(f'href="{_html.escape(vs, quote=True)}" target="_blank" rel="noopener"')
                elif kl == "class":
                    safe_cls = re.sub(r"[^a-zA-Z0-9_\-\s]", "", vs)
                    if safe_cls:
                        attr_parts.append(f'class="{_html.escape(safe_cls, quote=True)}"')
                elif kl == "style":
                    safe_style = _sanitize_inline_css(vs)
                    if safe_style:
                        attr_parts.append(f'style="{_html.escape(safe_style, quote=True)}"')
                elif kl in ("data-author", "data-time", "data-rev-id", "title", "color"):
                    attr_parts.append(f'{kl}="{_html.escape(vs, quote=True)}"')
            a_str = (" " + " ".join(attr_parts)) if attr_parts else ""
            self.out.append(f"<{tl}{a_str}{'/' if tl in void_tags else ''}>")

        def handle_endtag(self, tag: str) -> None:
            tl = tag.lower()
            if tl in skip_content_tags:
                self.skip_depth = max(0, self.skip_depth - 1)
                return
            if self.skip_depth > 0 or tl not in allowed_tags or tl in void_tags:
                return
            self.out.append(f"</{tl}>")

        def handle_data(self, data: str) -> None:
            if self.skip_depth > 0:
                return
            txt = text_eval_fn(data) if callable(text_eval_fn) else data
            self.out.append(_html.escape(str(txt), quote=False))

    parser = _SafeInlineParser()
    try:
        parser.feed(s)
        parser.close()
        return "".join(parser.out)
    except Exception:
        return _html.escape(text_eval_fn(s) if callable(text_eval_fn) else s, quote=False)


def _extract_embedded_report_table(cfg: dict[str, Any], runtime_params: dict[str, Any] | None = None) -> dict[str, Any]:
    """加载并实时计算指定报表模板，输出既兼容标准文档表格导出、又保留原报表合并/样式的嵌入报表块数据。"""
    import json as _json
    from backend.db import get_meta_conn
    from backend.services.report_engine import render_report

    report_id = cfg.get("reportId")
    report_code = str(cfg.get("reportCode") or "").strip()
    sheet_idx = int(cfg.get("sheetIndex") or 0)
    max_rows = max(1, min(int(cfg.get("maxRows") or 40), 200))

    with get_meta_conn() as conn:
        row = None
        if report_id:
            row = conn.execute("SELECT * FROM reports WHERE id = ?", (int(report_id),)).fetchone()
        if not row and report_code:
            row = conn.execute("SELECT * FROM reports WHERE code = ?", (report_code,)).fetchone()
        if not row:
            return {
                "title": cfg.get("title") or report_code or "嵌入报表",
                "reportCode": report_code,
                "reportId": report_id,
                "columns": ["提示"],
                "rows": [["未找到关联的报表模板"]],
                "totalRows": 0,
                "isReport": True,
            }
        rpt_name = row["name"]
        rpt_code = row["code"]
        rpt_id = row["id"]
        rpt_cfg = _json.loads(row["config_json"] or "{}")

    rendered = render_report(rpt_cfg, runtime_params=runtime_params)
    sheets = rendered.get("sheets") or []
    if not sheets:
        return {
            "title": cfg.get("title") or rpt_name,
            "reportId": rpt_id,
            "reportCode": rpt_code,
            "columns": ["提示"],
            "rows": [["报表无工作表数据"]],
            "totalRows": 0,
            "isReport": True,
        }
    sheet = sheets[max(0, min(sheet_idx, len(sheets) - 1))]
    total_r = min(int(sheet.get("rows") or 0), max_rows)
    total_c = int(sheet.get("cols") or 0)
    cells = sheet.get("cells") or {}

    # 剪掉尾部的全空行与全空列，保持嵌入文档紧凑美观
    used_r = 0
    used_c = 0
    for r in range(total_r):
        for c in range(total_c):
            cell = cells.get(f"{r},{c}")
            if cell and str(cell.get("display", "")).strip() != "":
                used_r = max(used_r, r + 1)
                used_c = max(used_c, c + 1)
    used_r = max(used_r, 1)
    used_c = max(used_c, 1)

    grid_rows: list[list[str]] = []
    for r in range(used_r):
        grid_rows.append([str((cells.get(f"{r},{c}") or {}).get("display", "")) for c in range(used_c)])

    # 寻找首个非单列标题行作为导出 DOCX/PDF 的表头行
    hdr_idx = 0
    if len(grid_rows) > 1:
        non_empty_0 = sum(1 for x in grid_rows[0] if x.strip())
        non_empty_1 = sum(1 for x in grid_rows[1] if x.strip())
        if non_empty_0 == 1 and non_empty_1 > 1:
            hdr_idx = 1

    columns = grid_rows[hdr_idx] if grid_rows else []
    body_rows = grid_rows[hdr_idx + 1 :] if len(grid_rows) > hdr_idx + 1 else []
    if hdr_idx == 1 and grid_rows[0][0].strip() and not cfg.get("title"):
        auto_title = grid_rows[0][0].strip()
    else:
        auto_title = cfg.get("title") or f"{rpt_name} ({sheet.get('name', 'Sheet1')})"

    return {
        "title": auto_title,
        "reportId": rpt_id,
        "reportCode": rpt_code,
        "reportName": rpt_name,
        "sheetName": sheet.get("name", "Sheet1"),
        "columns": columns,
        "rows": body_rows,
        "totalRows": len(body_rows),
        "isReport": True,
        "layoutMode": cfg.get("layoutMode", "inline"),
        "align": cfg.get("align", "left"),
        "x": int(cfg.get("x", 36) or 36),
        "y": int(cfg.get("y", 80) or 80),
        "w": int(cfg.get("w", 0) or 0),
        "height": int(cfg.get("height", 0) or 0),
        "reportGrid": {
            "rows": used_r,
            "cols": used_c,
            "cells": {k: v for k, v in cells.items() if int(k.split(",")[0]) < used_r and int(k.split(",")[1]) < used_c},
            "merges": [m for m in (sheet.get("merges") or []) if m.get("r1", 0) < used_r and m.get("c1", 0) < used_c],
        },
    }


# ======================== Word/WPS 标准母版扫描与解析 ========================


def _paragraph_text(p_elem: ET.Element) -> str:
    """拼接一个 Word 段落 (<w:p>) 下所有 <w:t> 的完整文本。"""
    parts: list[str] = []
    for t in p_elem.iter(f"{W_PREFIX}t"):
        if t.text:
            parts.append(t.text)
    return "".join(parts)


def _paragraph_style(p_elem: ET.Element) -> str:
    ppr = p_elem.find(f"{W_PREFIX}pPr")
    if ppr is not None:
        ps = ppr.find(f"{W_PREFIX}pStyle")
        if ps is not None:
            return ps.attrib.get(f"{W_PREFIX}val", "")
    return ""


def _infer_placeholder_kind(key: str, in_table: bool = False) -> str:
    kl = key.lower().strip()
    if kl.startswith("chart:"):
        return "chart"
    if kl.startswith("report:"):
        return "report"
    if kl.startswith("table:") or kl.startswith("row."):
        return "table"
    return "text"


_DOCX_MAX_MEMBERS = 2000
_DOCX_MAX_MEMBER_BYTES = 20 * 1024 * 1024
_DOCX_MAX_TOTAL_BYTES = 80 * 1024 * 1024


def _safe_docx_zip_check(zf: zipfile.ZipFile) -> None:
    """校验 OOXML ZIP 成员数与总解压体积，阻断 Zip Bomb 内存放大攻击。"""
    infos = zf.infolist()
    if len(infos) > _DOCX_MAX_MEMBERS:
        raise ValueError(f"安全拦截：DOCX 压缩包成员数超出上限 ({_DOCX_MAX_MEMBERS})")
    total = 0
    for info in infos:
        if info.file_size > _DOCX_MAX_MEMBER_BYTES:
            raise ValueError(f"安全拦截：DOCX 内部文件 {info.filename} 体积超出上限")
        total += info.file_size
        if total > _DOCX_MAX_TOTAL_BYTES:
            raise ValueError(f"安全拦截：DOCX 解压总大小超出安全上限 ({_DOCX_MAX_TOTAL_BYTES // (1024 * 1024)} MB)")


def _safe_xml_fromstring(xml_bytes: bytes) -> ET.Element:
    """拒绝包含 DOCTYPE / ENTITY 的 XML，阻断 XXE / Billion Laughs 实体扩展攻击。"""
    head = xml_bytes[:4096]
    if b"<!DOCTYPE" in head.upper() or b"<!ENTITY" in head.upper():
        raise ValueError("安全拦截：DOCX XML 禁止包含 DOCTYPE 或 ENTITY 声明")
    return ET.fromstring(xml_bytes)


def inspect_docx_template(raw_bytes: bytes, filename: str = "template.docx") -> dict[str, Any]:
    """扫描上传的 Word (.docx) 或 WPS (.wps OOXML) 标准模板，识别封面、目录、页眉页脚与全部占位符。"""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes), "r")
    except zipfile.BadZipFile as exc:
        raise ValueError("仅支持标准 OOXML 格式的 .docx 或新版 .wps 模板文件（ZIP 容器）") from exc

    with zf:
        _safe_docx_zip_check(zf)
        names = set(zf.namelist())
        if "word/document.xml" not in names:
            raise ValueError("模板缺少 word/document.xml，请使用 Word 或 WPS 另存为标准 .docx 后上传")

        xml_parts = ["word/document.xml"]
        headers = sorted(n for n in names if re.fullmatch(r"word/header\d+\.xml", n))
        footers = sorted(n for n in names if re.fullmatch(r"word/footer\d+\.xml", n))
        media_files = sorted(n for n in names if n.startswith("word/media/"))
        xml_parts.extend(headers)
        xml_parts.extend(footers)

        placeholders_map: dict[str, dict[str, Any]] = {}
        outline: list[dict[str, Any]] = []
        has_toc = False
        has_cover = False
        page_break_count = 0
        page_info: dict[str, Any] = {}

        # 读取 document.xml.rels，建立 rId -> media 路径映射以便还原内嵌图片
        rid_media_map: dict[str, str] = {}
        if "word/_rels/document.xml.rels" in names:
            try:
                rels_root = _safe_xml_fromstring(zf.read("word/_rels/document.xml.rels"))
                for rel in rels_root:
                    rid = rel.attrib.get("Id", "")
                    tgt = rel.attrib.get("Target", "")
                    if rid and tgt and "media/" in tgt:
                        full_tgt = tgt if tgt.startswith("word/") else f"word/{tgt.lstrip('/')}"
                        if full_tgt in names:
                            rid_media_map[rid] = full_tgt
            except ET.ParseError:
                pass

        def _extract_p_style(p_el: ET.Element) -> dict[str, Any]:
            st: dict[str, Any] = {}
            ppr = p_el.find(f"{W_PREFIX}pPr")
            if ppr is not None:
                jc = ppr.find(f"{W_PREFIX}jc")
                if jc is not None:
                    jv = jc.attrib.get(f"{W_PREFIX}val", "").lower()
                    if jv in ("left", "center", "right"):
                        st["align"] = jv
                    elif jv == "both":
                        st["align"] = "justify"
                shd = ppr.find(f"{W_PREFIX}shd")
                if shd is not None:
                    fv = shd.attrib.get(f"{W_PREFIX}fill", "").strip().upper()
                    if len(fv) == 6 and fv not in ("AUTO", "FFFFFF"):
                        st["bg"] = f"#{fv}"
                ind = ppr.find(f"{W_PREFIX}ind")
                if ind is not None:
                    try:
                        fl_tw = int(ind.attrib.get(f"{W_PREFIX}firstLine", "0") or 0)
                        if fl_tw > 0:
                            st["firstLineIndent"] = round(fl_tw / 210.0, 1)
                        lf_tw = int(ind.attrib.get(f"{W_PREFIX}left", "0") or 0)
                        if lf_tw >= 360:
                            st["indent"] = min(6, max(1, int(round(lf_tw / 420.0))))
                    except ValueError:
                        pass
                spc = ppr.find(f"{W_PREFIX}spacing")
                if spc is not None:
                    try:
                        ln_v = int(spc.attrib.get(f"{W_PREFIX}line", "0") or 0)
                        if ln_v >= 240:
                            st["lineHeight"] = round(max(1.0, min(3.0, ln_v / 240.0)), 2)
                        bf_v = int(spc.attrib.get(f"{W_PREFIX}before", "0") or 0)
                        if bf_v > 0:
                            st["spaceBefore"] = round(bf_v / 15.0, 1)
                        af_v = int(spc.attrib.get(f"{W_PREFIX}after", "0") or 0)
                        if af_v > 0:
                            st["spaceAfter"] = round(af_v / 15.0, 1)
                    except ValueError:
                        pass
                if ppr.find(f"{W_PREFIX}numPr") is not None:
                    st["listType"] = "ul"
            # 读取首个有效 run 的字号/粗斜/颜色/字体作为段落主样式
            for r_el in p_el.findall(f"{W_PREFIX}r"):
                rpr = r_el.find(f"{W_PREFIX}rPr")
                if rpr is None:
                    continue
                if rpr.find(f"{W_PREFIX}b") is not None:
                    st["bold"] = True
                if rpr.find(f"{W_PREFIX}i") is not None:
                    st["italic"] = True
                if rpr.find(f"{W_PREFIX}u") is not None:
                    st["underline"] = True
                rfonts = rpr.find(f"{W_PREFIX}rFonts")
                if rfonts is not None:
                    fn_ea = (rfonts.attrib.get(f"{W_PREFIX}eastAsia") or rfonts.attrib.get(f"{W_PREFIX}ascii") or "").strip()
                    if fn_ea:
                        st["fontFamily"] = fn_ea
                col_el = rpr.find(f"{W_PREFIX}color")
                if col_el is not None:
                    cv = col_el.attrib.get(f"{W_PREFIX}val", "").strip().upper()
                    if len(cv) == 6 and cv not in ("AUTO", "000000", "1E293B"):
                        st["color"] = f"#{cv}"
                sz_el = rpr.find(f"{W_PREFIX}sz")
                if sz_el is not None:
                    try:
                        pt = int(sz_el.attrib.get(f"{W_PREFIX}val", "0")) / 2.0
                        if 8 <= pt <= 48:
                            st["fontSize"] = round(pt * 1.333, 1)
                    except ValueError:
                        pass
                break
            return st

        def _extract_tbl_static_grid(tbl_el: ET.Element) -> dict[str, Any] | None:
            trs = tbl_el.findall(f"{W_PREFIX}tr")
            if not trs:
                return None
            cells_out: dict[str, Any] = {}
            merges_out: list[dict[str, int]] = []
            vmerge_active: dict[int, dict[str, int]] = {}
            max_cols = 0
            for r_i, tr in enumerate(trs[:500]):
                c_i = 0
                for tc in tr.findall(f"{W_PREFIX}tc"):
                    tc_pr = tc.find(f"{W_PREFIX}tcPr")
                    cs = 1
                    vm_val = None
                    bg_hex = ""
                    if tc_pr is not None:
                        gs = tc_pr.find(f"{W_PREFIX}gridSpan")
                        if gs is not None:
                            try:
                                cs = max(1, int(gs.attrib.get(f"{W_PREFIX}val", "1")))
                            except ValueError:
                                cs = 1
                        vm = tc_pr.find(f"{W_PREFIX}vMerge")
                        if vm is not None:
                            vm_val = vm.attrib.get(f"{W_PREFIX}val", "continue")
                        shd = tc_pr.find(f"{W_PREFIX}shd")
                        if shd is not None:
                            fv = shd.attrib.get(f"{W_PREFIX}fill", "").strip().upper()
                            if len(fv) == 6 and fv not in ("AUTO", "FFFFFF"):
                                bg_hex = f"#{fv}"
                    if vm_val == "continue" and c_i in vmerge_active:
                        vmerge_active[c_i]["r2"] = r_i
                    else:
                        if c_i in vmerge_active:
                            m_done = vmerge_active.pop(c_i)
                            if m_done["r2"] > m_done["r1"] or m_done["c2"] > m_done["c1"]:
                                merges_out.append(m_done)
                        if vm_val == "restart":
                            vmerge_active[c_i] = {"r1": r_i, "c1": c_i, "r2": r_i, "c2": c_i + cs - 1}
                        elif cs > 1:
                            merges_out.append({"r1": r_i, "c1": c_i, "r2": r_i, "c2": c_i + cs - 1})
                        txt_lines = [_paragraph_text(p).strip() for p in tc.findall(f"{W_PREFIX}p")]
                        cell_txt = "\n".join(x for x in txt_lines if x)
                        c_st: dict[str, Any] = {"border": True}
                        if bg_hex:
                            c_st["bg"] = bg_hex
                        first_p = tc.find(f"{W_PREFIX}p")
                        if first_p is not None:
                            pst = _extract_p_style(first_p)
                            for sk in ("bold", "italic", "align", "color"):
                                if sk in pst:
                                    c_st[sk] = pst[sk]
                        cells_out[f"{r_i},{c_i}"] = {"display": cell_txt, "value": cell_txt, "style": c_st}
                    c_i += cs
                max_cols = max(max_cols, c_i)
            for m_rem in vmerge_active.values():
                if m_rem["r2"] > m_rem["r1"] or m_rem["c2"] > m_rem["c1"]:
                    merges_out.append(m_rem)
            if not max_cols:
                return None
            return {"rows": len(trs[:500]), "cols": max_cols, "cells": cells_out, "merges": merges_out}

        for part_name in xml_parts:
            try:
                root = _safe_xml_fromstring(zf.read(part_name))
            except ET.ParseError:
                continue

            if part_name in headers and not page_info.get("headerRight"):
                h_txt = " ".join(_paragraph_text(p).strip() for p in root.iter(f"{W_PREFIX}p") if _paragraph_text(p).strip())
                if h_txt:
                    page_info["headerRight"] = h_txt[:80]
            if part_name in footers and not page_info.get("footerCenter"):
                f_txt = " ".join(_paragraph_text(p).strip() for p in root.iter(f"{W_PREFIX}p") if _paragraph_text(p).strip())
                if f_txt:
                    page_info["footerCenter"] = f_txt[:80]

            # 检测自动目录 TOC 域
            if part_name == "word/document.xml":
                for instr in root.iter(f"{W_PREFIX}instrText"):
                    if instr.text and "TOC" in instr.text.upper():
                        has_toc = True
                for gal in root.iter(f"{W_PREFIX}docPartGallery"):
                    if "table of contents" in (gal.attrib.get(f"{W_PREFIX}val", "").lower()):
                        has_toc = True
                sect_el = root.find(f".//{W_PREFIX}sectPr")
                if sect_el is not None:
                    pg_sz = sect_el.find(f"{W_PREFIX}pgSz")
                    if pg_sz is not None:
                        if pg_sz.attrib.get(f"{W_PREFIX}orient") == "landscape":
                            page_info["orientation"] = "landscape"
                        pw_v = int(pg_sz.attrib.get(f"{W_PREFIX}w") or 0)
                        ph_v = int(pg_sz.attrib.get(f"{W_PREFIX}h") or 0)
                        long_side = max(pw_v, ph_v)
                        if long_side >= 20000:
                            page_info["paper"] = "A3"
                        elif 15500 <= long_side <= 16200:
                            page_info["paper"] = "Letter"
                        elif long_side > 0:
                            page_info["paper"] = "A4"
                    pg_mar = sect_el.find(f"{W_PREFIX}pgMar")
                    if pg_mar is not None:
                        for mk, pk in (("top", "marginTopMm"), ("bottom", "marginBottomMm"), ("left", "marginLeftMm"), ("right", "marginRightMm")):
                            mv = pg_mar.attrib.get(f"{W_PREFIX}{mk}")
                            if mv and mv.isdigit():
                                page_info[pk] = max(5, min(50, int(round(int(mv) / 56.6929))))

            # 遍历表格单元格中的占位符
            table_p_ids: set[int] = set()
            for tbl in root.iter(f"{W_PREFIX}tbl"):
                for p in tbl.iter(f"{W_PREFIX}p"):
                    table_p_ids.add(id(p))

            loc_label = "正文" if part_name == "word/document.xml" else ("页眉" if "header" in part_name else "页脚")
            body = root.find(f"{W_PREFIX}body") if part_name == "word/document.xml" else root
            if body is None:
                continue

            seen_first_page_text = False
            for idx, elem in enumerate(body):
                tag = elem.tag.split("}")[-1]
                if tag == "tbl" and part_name == "word/document.xml" and len(outline) < 1000:
                    sg = _extract_tbl_static_grid(elem)
                    if sg:
                        outline.append({"kind": "table", "level": 0, "text": "", "staticGrid": sg, "pIndex": idx})
                elif tag == "p":
                    txt = _paragraph_text(elem).strip()
                    style_id = _paragraph_style(elem)
                    has_br = any(
                        br.attrib.get(f"{W_PREFIX}type") == "page"
                        for br in elem.iter(f"{W_PREFIX}br")
                    )
                    if txt and page_break_count == 0:
                        seen_first_page_text = True
                    if has_br:
                        page_break_count += 1
                        if page_break_count == 1 and seen_first_page_text:
                            has_cover = True
                        if part_name == "word/document.xml" and not txt and len(outline) < 1000:
                            outline.append({"kind": "pagebreak", "level": 0, "text": "", "pIndex": idx})

                    # 提取段落中内嵌的真实图片 (word/media/*)
                    if part_name == "word/document.xml" and rid_media_map:
                        for blip in elem.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}blip"):
                            emb_rid = blip.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed", "")
                            mpath = rid_media_map.get(emb_rid)
                            if mpath and len(outline) < 1000:
                                try:
                                    import base64 as _b64
                                    raw_img = zf.read(mpath)
                                    if len(raw_img) <= 2_500_000:
                                        ext_l = Path(mpath).suffix.lower()
                                        mime = "image/jpeg" if ext_l in (".jpg", ".jpeg") else ("image/gif" if ext_l == ".gif" else "image/png")
                                        durl = f"data:{mime};base64,{_b64.b64encode(raw_img).decode('ascii')}"
                                        outline.append({"kind": "image", "level": 0, "text": Path(mpath).name, "imageUrl": durl, "pIndex": idx})
                                except Exception:
                                    pass

                    # 识别大纲（记录 body 段落索引 pIndex 与原段落样式，支持高保真拆块）
                    if part_name == "word/document.xml" and txt:
                        p_st = _extract_p_style(elem)
                        sl = style_id.lower()
                        if sl in ("heading1", "1", "标题1") or sl.startswith("heading1"):
                            outline.append({"kind": "heading", "level": 1, "text": txt, "style": p_st, "pIndex": idx})
                        elif sl in ("heading2", "2", "标题2") or sl.startswith("heading2"):
                            outline.append({"kind": "heading", "level": 2, "text": txt, "style": p_st, "pIndex": idx})
                        elif sl in ("heading3", "3", "标题3") or sl.startswith("heading3"):
                            outline.append({"kind": "heading", "level": 3, "text": txt, "style": p_st, "pIndex": idx})
                        elif sl in ("title", "covertitle"):
                            has_cover = True
                            outline.append({"kind": "cover", "level": 0, "text": txt, "style": p_st, "pIndex": idx})
                        elif MUSTACHE_RE.search(txt) or EXPR_RE.search(txt):
                            outline.append({"kind": "placeholder", "level": 0, "text": txt, "style": p_st, "pIndex": idx})
                        elif len(outline) < 1000:
                            outline.append({"kind": "paragraph", "level": 0, "text": txt, "style": p_st, "pIndex": idx})

                # 提取所有 {{key}} 与 #{expr} 占位符
                for p in elem.iter(f"{W_PREFIX}p"):
                    ptxt = _paragraph_text(p)
                    if not ptxt:
                        continue
                    in_tbl = id(p) in table_p_ids
                    for m in MUSTACHE_RE.finditer(ptxt):
                        key = m.group(1).strip()
                        if key and key not in placeholders_map:
                            placeholders_map[key] = {
                                "key": key,
                                "raw": m.group(0),
                                "kind": _infer_placeholder_kind(key, in_table=in_tbl),
                                "location": loc_label,
                                "inTable": in_tbl,
                            }
                    for m in EXPR_RE.finditer(ptxt):
                        key = m.group(1).strip()
                        raw_tok = m.group(0)
                        if key and raw_tok not in placeholders_map:
                            placeholders_map[raw_tok] = {
                                "key": raw_tok,
                                "raw": raw_tok,
                                "kind": "text",
                                "location": loc_label,
                                "inTable": in_tbl,
                                "autoExpr": True,
                            }

        return {
            "filename": filename,
            "sizeBytes": len(raw_bytes),
            "hasCover": has_cover,
            "hasToc": has_toc,
            "headerCount": len(headers),
            "footerCount": len(footers),
            "mediaCount": len(media_files),
            "pageBreaks": page_break_count,
            "pageInfo": page_info,
            "placeholders": list(placeholders_map.values()),
            "outline": outline[:1000],
        }


def resolve_template_bindings(
    template_placeholders: list[dict[str, Any]],
    template_bindings: dict[str, Any],
    ds_cache: _DatasetCache,
) -> dict[str, dict[str, Any]]:
    """根据用户配置的占位符映射关系，实时计算每个占位符的最终填充结果（文本 / 表格 / 图表）。"""
    resolved: dict[str, dict[str, Any]] = {}
    all_keys = [p.get("key", "") for p in template_placeholders if p.get("key")]
    for k in template_bindings.keys():
        if k not in all_keys:
            all_keys.append(k)

    for key in all_keys:
        bind = template_bindings.get(key) or {}
        # 自动 #{...} 表达式直接求值
        if not bind and key.startswith("#{") and key.endswith("}"):
            resolved[key] = {"kind": "text", "value": resolve_doc_text(key, ds_cache)}
            continue

        kind = bind.get("kind") or _infer_placeholder_kind(key)
        if kind == "table":
            tbl = _extract_table_data(
                {
                    "title": bind.get("title", key),
                    "datasetCode": bind.get("datasetCode", ""),
                    "columns": bind.get("columns", []),
                    "maxRows": bind.get("maxRows", 30),
                },
                ds_cache,
            )
            resolved[key] = {"kind": "table", "table": tbl}
        elif kind == "report":
            rpt_code = bind.get("reportCode") or (key.split(":", 1)[1].strip() if ":" in key else "")
            tbl = _extract_embedded_report_table(
                {
                    "title": bind.get("title", ""),
                    "reportId": bind.get("reportId"),
                    "reportCode": rpt_code,
                    "sheetIndex": bind.get("sheetIndex", 0),
                    "maxRows": bind.get("maxRows", 40),
                },
                runtime_params=ds_cache.runtime_params,
            )
            resolved[key] = {"kind": "table", "table": tbl}
        elif kind == "chart":
            ch = _extract_chart_series(
                {
                    "title": bind.get("title", key),
                    "chartType": bind.get("chartType", "bar"),
                    "datasetCode": bind.get("datasetCode", ""),
                    "xField": bind.get("xField", ""),
                    "yField": bind.get("yField", ""),
                    "yField2": bind.get("yField2", ""),
                    "height": bind.get("height", 230),
                },
                ds_cache,
            )
            resolved[key] = {"kind": "chart", "chart": ch}
        else:
            # 文本模式：支持直接数据集聚合下拉绑定，或自定义文本/动态表达式
            ds_code = bind.get("datasetCode", "")
            field = bind.get("field", "")
            agg = (bind.get("agg") or "").lower()
            raw_expr = bind.get("expr", "")
            if raw_expr:
                val = resolve_doc_text(raw_expr, ds_cache)
            elif ds_code and agg == "count":
                val = eval_doc_expression(f"{ds_code}.count()", ds_cache)
            elif ds_code and field:
                if agg in ("sum", "avg", "max", "min", "first", "last"):
                    val = eval_doc_expression(f"{ds_code}.{agg}({field})", ds_cache)
                else:
                    val = eval_doc_expression(f"{ds_code}.first({field})", ds_cache)
                if bind.get("rmbUpper"):
                    num = to_number(val)
                    if num is not None:
                        val = number_to_rmb_upper(num)
            elif key in ("report_date", "date", "_today"):
                val = eval_doc_expression("_today", ds_cache)
            else:
                val = str(bind.get("staticText", ""))
            resolved[key] = {"kind": "text", "value": val}

    return resolved


# ======================== 主文档渲染入口 ========================


def docx_meta_to_blocks(meta: dict[str, Any], bindings: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """将上传的 Word/WPS 文档结构直接转换为统一可自由编辑的文档块列表（blocks）。"""
    bindings = bindings or {}
    blocks: list[dict[str, Any]] = []
    seq = 0

    def _next_id(prefix: str) -> str:
        nonlocal seq
        seq += 1
        return f"imp_{prefix}_{seq}"

    if meta.get("hasCover"):
        b_title = bindings.get("report_title") or {}
        b_date = bindings.get("report_date") or {}
        b_dept = bindings.get("dept_name") or {}
        blocks.append({
            "id": _next_id("cover"),
            "type": "cover_banner",
            "title": b_title.get("expr") or meta.get("filename") or "标准分析报告",
            "subtitle": b_dept.get("expr") or meta.get("filename") or "",
            "date": b_date.get("expr") or "#{_today}",
        })

    if meta.get("hasToc"):
        toc_items = [o.get("text", "") for o in (meta.get("outline") or []) if o.get("kind") == "heading"]
        blocks.append({
            "id": _next_id("toc"),
            "type": "toc_preview",
            "title": "目    录",
            "items": toc_items or ["一、核心摘要", "二、趋势与分析", "三、明细清单"],
        })

    for item in meta.get("outline") or []:
        kind = item.get("kind", "paragraph")
        if kind == "cover":
            continue
        p_idx = item.get("pIndex")
        if kind == "table" and isinstance(item.get("staticGrid"), dict):
            sg = item["staticGrid"]
            cols_h = [str((sg.get("cells") or {}).get(f"0,{ci}", {}).get("display") or "") for ci in range(int(sg.get("cols") or 1))]
            blocks.append({
                "id": _next_id("stbl"),
                "type": "table",
                "title": "",
                "datasetCode": "",
                "columns": cols_h,
                "staticGrid": sg,
                "maxRows": int(sg.get("rows") or 1),
                "pIndex": p_idx,
            })
            continue
        if kind == "pagebreak":
            blocks.append({"id": _next_id("pb"), "type": "pagebreak", "pIndex": p_idx})
            continue
        if kind == "image" and item.get("imageUrl"):
            blocks.append({
                "id": _next_id("img"),
                "type": "chart",
                "chartType": "image",
                "title": item.get("text") or "导入图片",
                "datasetCode": "",
                "style": {"url": item["imageUrl"]},
                "layoutMode": "inline",
                "align": "center",
                "height": 220,
                "pIndex": p_idx,
            })
            continue
        txt = (item.get("text") or "").strip()
        if not txt:
            continue
        item_st = item.get("style") if isinstance(item.get("style"), dict) else {}
        if kind == "heading":
            blocks.append({
                "id": _next_id("h"),
                "type": "heading",
                "level": int(item.get("level") or 1),
                "align": item_st.get("align", "left"),
                "text": txt,
                **{k: v for k, v in item_st.items() if k != "align"},
                "pIndex": p_idx,
            })
            continue

        # 检查是否为独立表格/图表/报表占位符段落
        m_only = re.fullmatch(r"\{\{\s*([^{}\s][^{}]*?)\s*\}\}", txt)
        if m_only:
            k = m_only.group(1).strip()
            b = bindings.get(k) or {}
            bkind = b.get("kind") or _infer_placeholder_kind(k)
            if bkind == "chart":
                blocks.append({
                    "id": _next_id("ch"),
                    "type": "chart",
                    "chartType": b.get("chartType") or "bar",
                    "title": b.get("title") or k,
                    "datasetCode": b.get("datasetCode") or "",
                    "xField": b.get("xField") or "",
                    "yField": b.get("yField") or "",
                    "yField2": b.get("yField2") or "",
                    "valueField": b.get("valueField") or b.get("yField") or "",
                    "height": int(b.get("height") or 220),
                    "style": b.get("style") or {},
                    "pIndex": p_idx,
                })
                continue
            if bkind == "report":
                blocks.append({
                    "id": _next_id("rpt"),
                    "type": "report",
                    "title": b.get("title") or k,
                    "reportId": b.get("reportId"),
                    "reportCode": b.get("reportCode") or (k.split(":", 1)[1].strip() if ":" in k else ""),
                    "sheetIndex": int(b.get("sheetIndex") or 0),
                    "maxRows": int(b.get("maxRows") or 35),
                    "pIndex": p_idx,
                })
                continue
            if bkind == "table":
                blocks.append({
                    "id": _next_id("tbl"),
                    "type": "table",
                    "title": b.get("title") or k,
                    "datasetCode": b.get("datasetCode") or "",
                    "columns": b.get("columns") or [],
                    "maxRows": int(b.get("maxRows") or 25),
                    "pIndex": p_idx,
                })
                continue

        # 其余段落直接转为可自由编辑正文段落（若内含 {{summary_text}} 等纯表达式绑定则展开成可读表达式）
        def _expand_text_bind(m: re.Match[str]) -> str:
            key = m.group(1).strip()
            bd = bindings.get(key) or {}
            if bd.get("kind", "text") == "text":
                if bd.get("expr"):
                    return str(bd["expr"])
                if bd.get("datasetCode") and bd.get("field"):
                    agg = bd.get("agg") or "first"
                    expr = f"#{{{bd['datasetCode']}.{agg}({bd['field']})}}"
                    return f"=RMBUPPER({expr})" if bd.get("rmbUpper") else expr
            return m.group(0)

        expanded = MUSTACHE_RE.sub(_expand_text_bind, txt)
        blocks.append({
            "id": _next_id("p"),
            "type": "paragraph",
            "align": item_st.get("align", "left"),
            "text": expanded,
            **{k: v for k, v in item_st.items() if k != "align"},
            "pIndex": p_idx,
        })

    if not blocks:
        blocks.append({"id": _next_id("p"), "type": "paragraph", "align": "left", "text": ""})
    return blocks


def _render_single_block(
    blk: dict[str, Any],
    ds_cache: _DatasetCache,
    runtime_params: dict[str, Any] | None,
    idx_hint: int = 0,
    resolved_bindings: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """将单个自由块（封面/目录/标题/段落/摘要/KPI/表格/嵌入报表/可视化控件/条码/签字/分割/分页）渲染为统一输出结构。"""
    btype = blk.get("type", "paragraph")
    bid = blk.get("id", f"blk_{idx_hint}")
    style_extra = {
        k: blk[k]
        for k in (
            "bold", "italic", "underline", "underlineStyle", "strike", "doubleStrike",
            "textTransform", "textShadow", "fontSize", "fontFamily", "bg",
            "lineHeight", "lineHeightMode", "lineHeightPt",
            "indent", "indentRight", "listType", "olReset", "olStart",
            "firstLineIndent", "hangingIndent", "letterSpacing",
            "spaceBefore", "spaceAfter", "paraBg", "paraBorder", "paraBorderColor",
            "pageBreakBefore", "dropCap", "bookmark", "comments",
        )
        if k in blk and blk[k] not in (None, "", False, [])
    }
    for sp_k in ("spaceBefore", "spaceAfter"):
        if sp_k in blk and blk[sp_k] == 0:
            style_extra[sp_k] = 0
    if not style_extra.get("paraBg") and not style_extra.get("bg"):
        _blk_st = blk.get("style")
        if isinstance(_blk_st, dict) and _blk_st.get("bg"):
            style_extra["paraBg"] = _blk_st["bg"]

    def _eval_txt(raw: str) -> str:
        t = _apply_resolved_text(raw, resolved_bindings) if resolved_bindings else raw
        return resolve_doc_text(t, ds_cache)

    if btype == "cover_banner":
        return {
            "id": bid,
            "type": "cover_banner",
            "title": _eval_txt(blk.get("title", "")),
            "subtitle": _eval_txt(blk.get("subtitle", "")),
            "date": _eval_txt(blk.get("date", "#{_today}")),
        }
    if btype == "toc_preview":
        return {
            "id": bid,
            "type": "toc_preview",
            "title": blk.get("title", "目    录"),
            "maxLevel": max(1, min(4, int(blk.get("maxLevel", 3) or 3))),
            "items": list(blk.get("items") or []),
        }
    def _eval_rich_html(raw_html: Any) -> str:
        s = str(raw_html or "").strip()
        if not s:
            return ""
        return _sanitize_doc_inline_html(s, text_eval_fn=_eval_txt)

    if btype == "heading":
        rich_h = _eval_rich_html(blk.get("html", ""))
        return {
            "id": bid,
            "type": "heading",
            "level": int(blk.get("level", 2) or 2),
            "align": blk.get("align", "left"),
            "color": blk.get("color", ""),
            "text": _eval_txt(blk.get("text", "")),
            **({"html": rich_h} if rich_h else {}),
            **style_extra,
        }
    if btype == "paragraph":
        rich_h = _eval_rich_html(blk.get("html", ""))
        return {
            "id": bid,
            "type": "paragraph",
            "align": blk.get("align", "left"),
            "color": blk.get("color", ""),
            "text": _eval_txt(blk.get("text", "")),
            **({"html": rich_h} if rich_h else {}),
            **style_extra,
        }
    if btype == "callout":
        rich_h = _eval_rich_html(blk.get("html", ""))
        return {
            "id": bid,
            "type": "callout",
            "align": blk.get("align", "left"),
            "color": blk.get("color", ""),
            "text": _eval_txt(blk.get("text", "")),
            **({"html": rich_h} if rich_h else {}),
            **style_extra,
        }
    if btype == "kpi":
        items = [{"label": it.get("label", ""), "value": _eval_txt(it.get("expr", ""))} for it in (blk.get("items") or [])]
        return {"id": bid, "type": "kpi", "items": items}
    if btype == "table":
        return {"id": bid, "type": "table", **_extract_table_data(blk, ds_cache)}
    if btype == "report":
        return {"id": bid, "type": "table", **_extract_embedded_report_table(blk, runtime_params=runtime_params)}
    if btype in ("chart", "widget"):
        return {"id": bid, "type": "chart", **_extract_chart_series(blk, ds_cache)}
    if btype == "barcode":
        code_val = _eval_txt(blk.get("text", "")) or "REPORT"
        code_type = blk.get("codeType", "barcode")
        svg = generate_qr_svg(code_val, size=108) if code_type == "qrcode" else generate_code128_svg(code_val, width=220, height=56)
        return {"id": bid, "type": "barcode", "codeType": code_type, "text": code_val, "svg": svg}
    if btype == "signature":
        return {
            "id": bid,
            "type": "signature",
            "left": _eval_txt(blk.get("left", "")),
            "center": _eval_txt(blk.get("center", "")),
            "right": _eval_txt(blk.get("right", "")),
        }
    if btype == "textbox":
        return {
            "id": bid,
            "type": "textbox",
            "text": _eval_txt(blk.get("text", "")),
            "align": blk.get("align", "left"),
            "layoutMode": blk.get("layoutMode", "inline"),
            "x": int(blk.get("x", 36) or 36),
            "y": int(blk.get("y", 80) or 80),
            "w": int(blk.get("w", 320) or 320),
            "height": int(blk.get("height", 84) or 84),
            "bg": str(blk.get("bg") or "#F8FAFC"),
            "color": str(blk.get("color") or "#0F172A"),
            "borderColor": str(blk.get("borderColor") or "#2563EB"),
            "borderWidth": float(blk.get("borderWidth", 1.5) if blk.get("borderWidth") is not None else 1.5),
            "borderStyle": str(blk.get("borderStyle") or "solid"),
            **({"comments": blk["comments"]} if blk.get("comments") else {}),
        }
    if btype == "shape":
        return {
            "id": bid,
            "type": "shape",
            "shapeType": str(blk.get("shapeType") or "rect"),
            "text": _eval_txt(blk.get("text", "")),
            "align": blk.get("align", "center"),
            "layoutMode": blk.get("layoutMode", "inline"),
            "x": int(blk.get("x", 36) or 36),
            "y": int(blk.get("y", 80) or 80),
            "w": int(blk.get("w", 220) or 220),
            "height": int(blk.get("height", 76) or 76),
            "bg": str(blk.get("bg") or "#EFF6FF"),
            "color": str(blk.get("color") or "#1E3A8A"),
            "borderColor": str(blk.get("borderColor") or "#2563EB"),
            "borderWidth": float(blk.get("borderWidth", 2) if blk.get("borderWidth") is not None else 2),
            "borderStyle": str(blk.get("borderStyle") or "solid"),
            "rotate": int(blk.get("rotate", 0) or 0),
            "fontSize": float(blk.get("fontSize", 13) or 13),
            **({"comments": blk["comments"]} if blk.get("comments") else {}),
        }
    if btype == "wordart":
        return {
            "id": bid,
            "type": "wordart",
            "text": _eval_txt(blk.get("text", "艺术字标题")),
            "preset": str(blk.get("preset") or "gradient_blue"),
            "fontSize": float(blk.get("fontSize", 30) or 30),
            "align": blk.get("align", "center"),
        }
    if btype in ("footnote", "endnote"):
        return {
            "id": bid,
            "type": btype,
            "marker": str(blk.get("marker") or ""),
            "text": _eval_txt(blk.get("text", "")),
        }
    if btype == "attachment":
        return {
            "id": bid,
            "type": "attachment",
            "filename": str(blk.get("filename") or "附件文件"),
            "mime": str(blk.get("mime") or "application/octet-stream"),
            "sizeBytes": int(blk.get("sizeBytes") or 0),
            "dataUrl": str(blk.get("dataUrl") or ""),
        }
    if btype == "math":
        return {
            "id": bid,
            "type": "math",
            "expr": _eval_txt(blk.get("expr", "")),
            "label": str(blk.get("label") or ""),
        }
    if btype == "code":
        return {
            "id": bid,
            "type": "code",
            "lang": str(blk.get("lang") or "python"),
            "code": str(blk.get("code") or ""),
        }
    if btype == "section_break":
        return {
            "id": bid,
            "type": "section_break",
            "orientation": "landscape" if blk.get("orientation") == "landscape" else "portrait",
        }
    if btype == "image":
        return {
            "id": bid,
            "type": "image",
            "src": str(blk.get("src") or blk.get("dataUrl") or ""),
            "dataUrl": str(blk.get("dataUrl") or blk.get("src") or ""),
            "caption": _eval_txt(blk.get("caption", "")),
            "heightMm": float(blk.get("heightMm") or 56.0),
            "align": str(blk.get("align") or "center"),
            **({"w": int(blk["w"])} if blk.get("w") else {}),
        }
    if btype == "divider":
        st = blk.get("style") if isinstance(blk.get("style"), dict) else {}
        return {
            "id": bid,
            "type": "divider",
            "color": str(blk.get("color") or st.get("color") or ""),
            "height": float(blk.get("height") or st.get("height") or 0) or None,
        }
    if btype == "pagebreak":
        return {"id": bid, "type": btype}
    return None


def normalize_doc_page(page_raw: dict[str, Any] | None, ds_cache: _DatasetCache | None = None) -> dict[str, Any]:
    """标准化文档页面设置、页眉与页脚配置，兼容历史仅含 marginMm/headerText/footerText 的文档。"""
    raw = page_raw or {}
    eval_fn = (lambda s: resolve_doc_text(s, ds_cache)) if ds_cache is not None else (lambda s: str(s or ""))

    base_margin = max(5, min(60, int(raw.get("marginMm", 18) or 18)))
    m_top = max(5, min(60, int(raw.get("marginTopMm", base_margin) if raw.get("marginTopMm") is not None else base_margin)))
    m_bottom = max(5, min(60, int(raw.get("marginBottomMm", base_margin) if raw.get("marginBottomMm") is not None else base_margin)))
    m_left = max(5, min(60, int(raw.get("marginLeftMm", base_margin) if raw.get("marginLeftMm") is not None else base_margin)))
    m_right = max(5, min(60, int(raw.get("marginRightMm", base_margin) if raw.get("marginRightMm") is not None else base_margin)))

    # 兼容旧单栏 headerText / footerText -> 自动映射到三栏结构
    has_h_slots = any(k in raw for k in ("headerLeft", "headerCenter", "headerRight"))
    old_hdr = str(raw.get("headerText", "") or "")
    h_left = eval_fn(raw.get("headerLeft", "")) if has_h_slots else ""
    h_center = eval_fn(raw.get("headerCenter", "")) if has_h_slots else ""
    h_right = eval_fn(raw.get("headerRight", "")) if has_h_slots else eval_fn(old_hdr)

    has_f_slots = any(k in raw for k in ("footerLeft", "footerCenter", "footerRight"))
    old_ftr = str(raw.get("footerText", "") or "")
    f_left = eval_fn(raw.get("footerLeft", "")) if has_f_slots else ""
    f_center = eval_fn(raw.get("footerCenter", "")) if has_f_slots else eval_fn(old_ftr)
    f_right = eval_fn(raw.get("footerRight", "")) if has_f_slots else ""

    header_joined = " · ".join(x for x in (h_left, h_center, h_right) if x)
    footer_joined = " · ".join(x for x in (f_left, f_center, f_right) if x)

    paper = str(raw.get("paper") or "A4")
    orient = "landscape" if raw.get("orientation") == "landscape" else "portrait"
    custom_w = max(80, min(600, int(raw.get("customWidthMm", 210) or 210)))
    custom_h = max(80, min(600, int(raw.get("customHeightMm", 297) or 297)))

    return {
        "paper": paper,
        "orientation": orient,
        "customWidthMm": custom_w,
        "customHeightMm": custom_h,
        "marginMm": base_margin,
        "marginTopMm": m_top,
        "marginBottomMm": m_bottom,
        "marginLeftMm": m_left,
        "marginRightMm": m_right,
        "headerDistanceMm": max(4, min(40, int(raw.get("headerDistanceMm", 12) if raw.get("headerDistanceMm") is not None else 12))),
        "footerDistanceMm": max(4, min(40, int(raw.get("footerDistanceMm", 12) if raw.get("footerDistanceMm") is not None else 12))),
        "showHeader": bool(raw.get("showHeader", True)),
        "showFooter": bool(raw.get("showFooter", True)),
        "headerLeft": h_left,
        "headerCenter": h_center,
        "headerRight": h_right,
        "headerText": header_joined or eval_fn(old_hdr),
        "headerBorder": bool(raw.get("headerBorder", True)),
        "headerFontSize": float(raw.get("headerFontSize", 11) or 11),
        "headerColor": str(raw.get("headerColor") or "#64748B"),
        "headerCenterWidth": max(14, min(82, int(float(raw.get("headerCenterWidth", 34) or 34)))),
        "footerLeft": f_left,
        "footerCenter": f_center,
        "footerRight": f_right,
        "footerText": footer_joined or eval_fn(old_ftr),
        "footerBorder": bool(raw.get("footerBorder", True)),
        "footerFontSize": float(raw.get("footerFontSize", 11) or 11),
        "footerColor": str(raw.get("footerColor") or "#64748B"),
        "footerCenterWidth": max(14, min(82, int(float(raw.get("footerCenterWidth", 34) or 34)))),
        "differentFirstPage": bool(raw.get("differentFirstPage", False)),
        "differentOddEven": bool(raw.get("differentOddEven", False)),
        "evenHeaderLeft": eval_fn(raw.get("evenHeaderLeft", "")),
        "evenHeaderCenter": eval_fn(raw.get("evenHeaderCenter", "")),
        "evenHeaderRight": eval_fn(raw.get("evenHeaderRight", "")),
        "evenFooterLeft": eval_fn(raw.get("evenFooterLeft", "")),
        "evenFooterCenter": eval_fn(raw.get("evenFooterCenter", "")),
        "evenFooterRight": eval_fn(raw.get("evenFooterRight", "")),
        "pageNumberStart": max(1, int(raw.get("pageNumberStart", 1) or 1)),
        "pageNumFormat": raw.get("pageNumFormat") if raw.get("pageNumFormat") in ("arabic", "roman", "chinese", "upperRoman", "lowerRoman", "dash") else "arabic",
        "columns": max(1, min(3, int(raw.get("columns", 1) or 1))),
        "textDirection": "vertical" if raw.get("textDirection") == "vertical" else "horizontal",
        "showLineNumbers": bool(raw.get("showLineNumbers", False)),
        "gridPaper": bool(raw.get("gridPaper", False)),
        "pageBg": str(raw.get("pageBg") or ""),
        "showPageBorder": bool(raw.get("showPageBorder", False)),
        "watermarkText": eval_fn(raw.get("watermarkText", "")),
    }


def render_document(doc_config: dict[str, Any], runtime_params: dict[str, Any] | None = None) -> dict[str, Any]:
    """将文档模板配置（自由排版块模式 或 Word/WPS 原模板注入模式）渲染为统一可预览/可导出结构。"""
    ds_cache = _DatasetCache(runtime_params)
    try:
        from backend.services.realtime_service import _collect_datasets_in_document_cfg
        preload_codes = sorted(_collect_datasets_in_document_cfg(doc_config or {}))
        if preload_codes:
            ds_cache.preload(preload_codes)
    except Exception:
        pass
    mode = doc_config.get("mode", "blocks")
    page = normalize_doc_page(doc_config.get("page") or {}, ds_cache)

    if mode == "template":
        template_file = doc_config.get("templateFile", "")
        template_name = doc_config.get("templateName", template_file)
        placeholders = doc_config.get("templatePlaceholders") or []
        bindings = doc_config.get("templateBindings") or {}
        meta = doc_config.get("templateMeta") or {}

        # 若文件存在但缺少元信息则现场扫描一次
        tpl_path = get_doc_templates_dir() / Path(template_file).name if template_file else None
        if tpl_path and tpl_path.exists() and (not placeholders or not meta.get("outline")):
            scanned = inspect_docx_template(tpl_path.read_bytes(), filename=template_name)
            if not placeholders:
                placeholders = scanned["placeholders"]
            meta = scanned

        resolved_map = resolve_template_bindings(placeholders, bindings, ds_cache)

        # 生成可预览 & 可导出 PDF/HTML 的渲染块列表（忠实还原封面/目录/段落/注入表图）
        preview_blocks: list[dict[str, Any]] = []
        if meta.get("hasCover"):
            cover_title = resolved_map.get("report_title", {}).get("value") or template_name or "标准文档封面"
            cover_date = resolved_map.get("report_date", {}).get("value") or eval_doc_expression("_today", ds_cache)
            preview_blocks.append({
                "id": "tpl_cover",
                "type": "cover_banner",
                "title": cover_title,
                "subtitle": f"原模板：{template_name} · 保留原 Word/WPS 封面样式",
                "date": cover_date,
            })
        if meta.get("hasToc"):
            toc_items = [o["text"] for o in (meta.get("outline") or []) if o.get("kind") == "heading"]
            preview_blocks.append({
                "id": "tpl_toc",
                "type": "toc_preview",
                "items": toc_items or ["一、核心经营摘要", "二、趋势与对比图表", "三、数据明细清单"],
            })

        # 按模板大纲顺序渲染替换后的段落、动态表格与高清图表
        # 完整支持：templateEdits(改文本)、templateStyles(改样式)、templateDeleted(删段)、templateInserts(任意位置插入新块)
        tpl_edits: dict[str, str] = doc_config.get("templateEdits") or {}
        tpl_styles: dict[str, dict[str, Any]] = doc_config.get("templateStyles") or {}
        tpl_deleted: set[str] = {str(x) for x in (doc_config.get("templateDeleted") or [])}
        tpl_inserts_raw: dict[str, list[dict[str, Any]]] = doc_config.get("templateInserts") or {}
        resolved_inserts: dict[str, list[dict[str, Any]]] = {}

        def _emit_inserts(anchor_key: str) -> None:
            raw_list = tpl_inserts_raw.get(anchor_key) or []
            if not raw_list:
                return
            out_list: list[dict[str, Any]] = []
            for j, iblk in enumerate(raw_list):
                rb = _render_single_block(iblk, ds_cache, runtime_params, idx_hint=j)
                if rb:
                    out_list.append(rb)
                    preview_blocks.append(rb)
            if out_list:
                resolved_inserts[anchor_key] = out_list

        _emit_inserts("__start__")
        emitted_keys: set[str] = set()
        for idx, item in enumerate(meta.get("outline") or []):
            p_idx_key = str(item.get("pIndex", idx))
            if p_idx_key in tpl_deleted:
                _emit_inserts(p_idx_key)
                continue
            txt = tpl_edits[p_idx_key] if p_idx_key in tpl_edits else item.get("text", "")
            st_ov = tpl_styles.get(p_idx_key) or {}
            st_extra = {
                k: st_ov[k]
                for k in ("bold", "italic", "underline", "strike", "fontSize", "fontFamily", "color", "bg", "align", "lineHeight", "indent", "listType")
                if k in st_ov and st_ov[k] not in (None, "", False)
            }
            kind = st_ov.get("type") or item.get("kind", "paragraph")
            if kind == "cover":
                _emit_inserts(p_idx_key)
                continue
            if kind == "heading":
                replaced_txt = _apply_resolved_text(txt, resolved_map)
                preview_blocks.append({
                    "id": f"tpl_h_{idx}",
                    "pIndex": item.get("pIndex", idx),
                    "type": "heading",
                    "level": int(st_ov.get("level") or item.get("level", 1) or 1),
                    "align": st_ov.get("align", "left"),
                    "text": replaced_txt,
                    **st_extra,
                })
                _emit_inserts(p_idx_key)
                continue

            # 检查段落是否含表或图占位符
            found_block = False
            for m in MUSTACHE_RE.finditer(txt):
                k = m.group(1).strip()
                res = resolved_map.get(k)
                if not res:
                    continue
                if res["kind"] == "table":
                    emitted_keys.add(k)
                    preview_blocks.append({
                        "id": f"tpl_tbl_{idx}_{k}",
                        "pIndex": item.get("pIndex", idx),
                        "type": "table",
                        **res["table"],
                    })
                    found_block = True
                elif res["kind"] == "chart":
                    emitted_keys.add(k)
                    preview_blocks.append({
                        "id": f"tpl_ch_{idx}_{k}",
                        "pIndex": item.get("pIndex", idx),
                        "type": "chart",
                        **res["chart"],
                    })
                    found_block = True

            if not found_block:
                replaced_txt = _apply_resolved_text(txt, resolved_map)
                if replaced_txt.strip() or p_idx_key in tpl_edits:
                    preview_blocks.append({
                        "id": f"tpl_p_{idx}",
                        "pIndex": item.get("pIndex", idx),
                        "type": "callout" if kind == "callout" else "paragraph",
                        "align": st_ov.get("align", "left"),
                        "text": replaced_txt,
                        **st_extra,
                    })
            _emit_inserts(p_idx_key)

        _emit_inserts("__end__")

        # 兜底补充未被大纲捕获的表/图绑定
        for k, res in resolved_map.items():
            if k in emitted_keys:
                continue
            if res["kind"] == "table":
                preview_blocks.append({"id": f"tpl_extra_tbl_{k}", "type": "table", **res["table"]})
            elif res["kind"] == "chart":
                preview_blocks.append({"id": f"tpl_extra_ch_{k}", "type": "chart", **res["chart"]})

        return {
            "mode": "template",
            "page": page,
            "templateFile": template_file,
            "templateName": template_name,
            "templateMeta": meta,
            "templateEdits": tpl_edits,
            "templateStyles": tpl_styles,
            "templateDeleted": sorted(tpl_deleted),
            "resolvedInserts": resolved_inserts,
            "resolvedBindings": resolved_map,
            "blocks": preview_blocks,
        }

    # 统一自由编辑块模式（完整保留类 Word 富文本样式属性，同时兼容 {{key}} 占位符绑定）
    raw_bindings = doc_config.get("templateBindings") or {}
    resolved_b = resolve_template_bindings(doc_config.get("templatePlaceholders") or [], raw_bindings, ds_cache) if raw_bindings else None
    rendered_blocks: list[dict[str, Any]] = []
    # 动态刷新标题目录项（严格按 maxLevel 过滤，且绝不覆写图表目录）
    all_heading_blks = [b for b in (doc_config.get("blocks") or []) if b.get("type") == "heading" and b.get("text")]
    for idx, blk in enumerate(doc_config.get("blocks") or []):
        if blk.get("type") == "toc_preview" and all_heading_blks:
            is_fig_toc = str(blk.get("tocKind") or "").lower() == "figure" or ("图表目录" in re.sub(r"\s+", "", str(blk.get("title") or "")))
            if not is_fig_toc:
                max_lvl = max(1, min(4, int(blk.get("maxLevel") or 3)))
                filtered_h = [b.get("text", "") for b in all_heading_blks if int(b.get("level") or 2) <= max_lvl]
                if filtered_h:
                    blk = {**blk, "items": filtered_h}
        if blk.get("type") == "ai_analysis":
            from backend.services.smart_generator import ai_analyze_document_context

            ai_title = resolve_doc_text(str(blk.get("title") or "AI 智能分析结论"), ds_cache)
            ai_prompt = resolve_doc_text(str(blk.get("prompt") or ""), ds_cache)
            ai_style = str(blk.get("style") or "executive")
            ai_ds = str(blk.get("datasetCode") or "").strip()
            is_locked = bool(blk.get("locked"))
            locked_txt = str(blk.get("lockedText") or blk.get("previewText") or "").strip()
            if is_locked and locked_txt:
                rendered_blocks.append({
                    "id": blk.get("id", f"ai_{idx}"),
                    "type": "ai_analysis",
                    "title": ai_title,
                    "prompt": ai_prompt,
                    "style": ai_style,
                    "datasetCode": ai_ds,
                    "text": locked_txt,
                    "mode": "locked",
                    "locked": True,
                    "cached": True,
                    "contextBlocks": len(rendered_blocks),
                })
                continue

            extra_rows = None
            if ai_ds:
                try:
                    extra_rows = list((ds_cache.get(ai_ds) or {}).get("rows") or [])
                except Exception:
                    try:
                        extra_rows = list((execute_dataset_by_code(ai_ds, runtime_params=runtime_params) or {}).get("rows") or [])
                    except Exception:
                        extra_rows = None
            res_ai = ai_analyze_document_context(
                ai_prompt,
                rendered_blocks,
                title=ai_title,
                style=ai_style,
                extra_rows=extra_rows,
                dataset_code=ai_ds,
                force_refresh=bool(blk.get("forceRefresh", False)),
            )
            rendered_blocks.append({
                "id": blk.get("id", f"ai_{idx}"),
                "type": "ai_analysis",
                "title": res_ai["title"],
                "prompt": ai_prompt,
                "style": ai_style,
                "datasetCode": ai_ds,
                "text": res_ai["text"],
                "mode": res_ai["mode"],
                "locked": False,
                "cached": bool(res_ai.get("cached", False)),
                "contextBlocks": res_ai["context_blocks"],
            })
            continue
        rb = _render_single_block(blk, ds_cache, runtime_params, idx_hint=idx, resolved_bindings=resolved_b)
        if rb:
            rendered_blocks.append(rb)

    return {
        "mode": "blocks",
        "page": page,
        "params": doc_config.get("params") or [],
        "blocks": rendered_blocks,
    }


def _apply_resolved_text(text: str, resolved_map: dict[str, dict[str, Any]]) -> str:
    """将文本中的 {{key}} 与 #{expr} 替换为已求值的文本。"""
    def _rep_m(m: re.Match[str]) -> str:
        k = m.group(1).strip()
        item = resolved_map.get(k)
        if item and item["kind"] == "text":
            return str(item.get("value", ""))
        return m.group(0)

    out = MUSTACHE_RE.sub(_rep_m, text)
    for k, item in resolved_map.items():
        if k.startswith("#{") and item["kind"] == "text":
            out = out.replace(k, str(item.get("value", "")))
    return out


# ======================== 内置标准 Word/WPS 示范母版生成器 ========================


def build_sample_standard_docx() -> bytes:
    """生成内置标准企业报告 Word/WPS 母版 (.docx)，自带正式封面、自动目录(TOC)、页眉页脚与数据/表格/图表占位符。"""
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>"""

    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

    doc_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"""

    settings_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:updateFields w:val="true"/>
</w:settings>"""

    styles_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:eastAsia="微软雅黑" w:hAnsi="Calibri"/>
        <w:sz w:val="21"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="600" w:after="240"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="52"/><w:color w:val="0F2942"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="280" w:after="140"/><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="1D4ED8"/></w:pBdr></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1E3A8A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="1D4ED8"/></w:rPr>
  </w:style>
</w:styles>"""

    header_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t>Report 企业经营标准文档母版 · {{report_date}}</w:t></w:r>
  </w:p>
</w:hdr>"""

    footer_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t>第 </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t> 页 / 共 </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>3</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t> 页</w:t></w:r>
  </w:p>
</w:ftr>"""

    document_xml = r"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <!-- 封面页 -->
    <w:p>
      <w:pPr><w:jc w:val="center"/><w:spacing w:before="1200" w:after="200"/></w:pPr>
      <w:r><w:rPr><w:b/><w:sz w:val="24"/><w:color w:val="1D4ED8"/></w:rPr><w:t>REPORT ENTERPRISE ANALYTICS</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Title"/></w:pPr>
      <w:r><w:rPr><w:b/><w:sz w:val="56"/><w:color w:val="0F2942"/></w:rPr><w:t>{{report_title}}</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/><w:spacing w:after="1600"/></w:pPr>
      <w:r><w:rPr><w:sz w:val="26"/><w:color w:val="475569"/></w:rPr><w:t>标准 Word/WPS 母版自动填充输出报告</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="7000" w:type="dxa"/>
        <w:jc w:val="center"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:color="1D4ED8"/>
          <w:bottom w:val="single" w:sz="6" w:color="1D4ED8"/>
          <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>编制部门</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>{{dept_name}}</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>报告日期</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>{{report_date}}</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>累计营收规模</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:b/><w:color w:val="1D4ED8"/></w:rPr><w:t>¥{{total_revenue}} ({{total_revenue_upper}})</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>

    <!-- 自动目录页 -->
    <w:p>
      <w:pPr><w:jc w:val="center"/><w:spacing w:before="200" w:after="240"/></w:pPr>
      <w:r><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="0F2942"/></w:rPr><w:t>目    录</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> TOC \o "1-3" \h \z \u </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:color w:val="64748B"/></w:rPr><w:t>（在 Word / WPS 中打开时自动更新目录与页码）</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>

    <!-- 正文章节 -->
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、经营核心摘要</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:shd w:val="clear" w:fill="EFF6FF"/><w:ind w:left="180" w:right="180"/></w:pPr>
      <w:r><w:t>{{summary_text}}</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>本周期平均目标达成率为 {{avg_achieve_rate}}%，累计签约订单 {{total_orders}} 笔。</w:t></w:r></w:p>

    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>二、营收趋势与大区可视化图表</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>2.1 月度营收与目标走势</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{chart:monthly_trend}}</w:t></w:r></w:p>

    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>2.2 各大区业绩对比</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{chart:region_bar}}</w:t></w:r></w:p>

    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>三、大区经营明细汇总表</w:t></w:r></w:p>
    <w:p><w:r><w:t>{{table:region_summary}}</w:t></w:r></w:p>

    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId3"/>
      <w:footerReference w:type="default" r:id="rId4"/>
      <w:titlePg/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1260" w:bottom="1440" w:left="1260" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>"""

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        zf.writestr("word/settings.xml", settings_xml)
        zf.writestr("word/styles.xml", styles_xml)
        zf.writestr("word/header1.xml", header_xml)
        zf.writestr("word/footer1.xml", footer_xml)
        zf.writestr("word/document.xml", document_xml)
    return buf.getvalue()


def get_sample_template_default_bindings() -> dict[str, Any]:
    """返回内置标准 Word/WPS 示范母版的默认占位符数据/表格/图表映射配置。"""
    return {
        "report_title": {
            "kind": "text",
            "expr": "2026 年度企业经营分析标准报告",
        },
        "dept_name": {
            "kind": "text",
            "expr": "经营分析与数据管理中心",
        },
        "report_date": {
            "kind": "text",
            "expr": "#{_today}",
        },
        "total_revenue": {
            "kind": "text",
            "datasetCode": "kpi_monthly",
            "field": "revenue",
            "agg": "sum",
        },
        "total_revenue_upper": {
            "kind": "text",
            "datasetCode": "kpi_monthly",
            "field": "revenue",
            "agg": "sum",
            "rmbUpper": True,
        },
        "avg_achieve_rate": {
            "kind": "text",
            "datasetCode": "kpi_monthly",
            "field": "achieve_rate",
            "agg": "avg",
        },
        "total_orders": {
            "kind": "text",
            "datasetCode": "kpi_monthly",
            "field": "orders_count",
            "agg": "sum",
        },
        "summary_text": {
            "kind": "text",
            "expr": "本周期全国累计实现营收 ¥#{kpi_monthly.sum(revenue)}（大写：=RMBUPPER(#{kpi_monthly.sum(revenue)})），平均目标达成率 #{kpi_monthly.avg(achieve_rate)}%，平均准时交付率 #{kpi_monthly.avg(on_time_rate)}%。",
        },
        "chart:monthly_trend": {
            "kind": "chart",
            "title": "月度营收 vs 目标趋势 (元)",
            "chartType": "line",
            "datasetCode": "kpi_monthly",
            "xField": "month",
            "yField": "revenue",
            "yField2": "target",
            "height": 230,
        },
        "chart:region_bar": {
            "kind": "chart",
            "title": "各大区累计销售额对比 (元)",
            "chartType": "bar",
            "datasetCode": "region_summary",
            "xField": "region",
            "yField": "total_amount",
            "height": 220,
        },
        "table:region_summary": {
            "kind": "table",
            "title": "各大区经营业绩汇总表",
            "datasetCode": "region_summary",
            "columns": ["region", "total_amount", "total_profit", "order_cnt"],
            "maxRows": 20,
        },
    }
