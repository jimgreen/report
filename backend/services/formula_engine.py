"""纯 Python 类 Excel 公式与报表表达式计算引擎（V3.0：新增 RMBUPPER 财务大写、ROWNUM、PERCENT 等）。"""

from __future__ import annotations

import ast
import calendar
import copy
import fnmatch
import functools
import math
import operator
import re
import statistics
import textwrap
import time
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from typing import Any, Callable

CELL_REF_RE = re.compile(r"\$?([A-Z]{1,3})\$?(\d+)")
RANGE_REF_RE = re.compile(r"\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)")
CROSS_RANGE_RE = re.compile(r"(?:'([^']+)'|([A-Za-z0-9_\u4e00-\u9fff]+))!\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)")
CROSS_CELL_RE = re.compile(r"(?:'([^']+)'|([A-Za-z0-9_\u4e00-\u9fff]+))!\$?([A-Z]{1,3})\$?(\d+)")


def col_letters_to_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def index_to_col_letters(index: int) -> str:
    n = index + 1
    out = []
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out.append(chr(ord("A") + rem))
    return "".join(reversed(out))


def parse_a1(ref: str) -> tuple[int, int]:
    m = CELL_REF_RE.fullmatch(ref.strip().upper())
    if not m:
        raise ValueError(f"非法单元格坐标: {ref}")
    return int(m.group(2)) - 1, col_letters_to_index(m.group(1))


def format_a1(row: int, col: int) -> str:
    return f"{index_to_col_letters(col)}{row + 1}"


def parse_range(rng: str) -> tuple[int, int, int, int]:
    cleaned = rng.strip().upper()
    if ":" in cleaned:
        left, right = cleaned.split(":", 1)
        r1, c1 = parse_a1(left)
        r2, c2 = parse_a1(right)
        return min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2)
    r, c = parse_a1(cleaned)
    return r, c, r, c


def to_number(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val) if not math.isnan(float(val)) else None
    s = str(val).strip().replace(",", "").replace("¥", "").replace("$", "").replace("%", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def number_to_rmb_upper(amount: float) -> str:
    """将数值转为标准中国财务人民币大写（精确到分）。"""
    digits = "零壹贰叁肆伍陆柒捌玖"
    small_units = ["", "拾", "佰", "仟"]
    big_units = ["", "万", "亿", "兆"]

    if abs(amount) < 0.005:
        return "零元整"

    prefix = "负" if amount < 0 else ""
    cents_total = int(round(abs(amount) * 100))
    int_part, frac_part = divmod(cents_total, 100)
    jiao, fen = divmod(frac_part, 10)

    parts: list[str] = []
    if int_part > 0:
        groups: list[int] = []
        n = int_part
        while n > 0:
            groups.append(n % 10000)
            n //= 10000
        need_zero = False
        for g_idx in range(len(groups) - 1, -1, -1):
            g = groups[g_idx]
            if g == 0:
                if parts:
                    need_zero = True
                continue
            if need_zero or (parts and g < 1000):
                parts.append("零")
            need_zero = False
            g_str = ""
            zero_flag = False
            for pos in range(3, -1, -1):
                d = (g // (10**pos)) % 10
                if d == 0:
                    if g_str:
                        zero_flag = True
                else:
                    if zero_flag:
                        g_str += "零"
                        zero_flag = False
                    g_str += digits[d] + small_units[pos]
            parts.append(g_str + big_units[g_idx])
        parts.append("元")

    if jiao == 0 and fen == 0:
        parts.append("整")
    else:
        if jiao > 0:
            parts.append(digits[jiao] + "角")
        elif int_part > 0:
            parts.append("零")
        if fen > 0:
            parts.append(digits[fen] + "分")

    return prefix + "".join(parts)


def _parse_date(val: Any) -> date | None:
    s = str(val or "").strip()[:10]
    for fmt in ("%Y-%m-%d", "%Y/%m/%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _split_top_level_args(arg_str: str) -> list[str]:
    args: list[str] = []
    buf: list[str] = []
    depth = 0
    in_quote: str | None = None
    for ch in arg_str:
        if in_quote:
            buf.append(ch)
            if ch == in_quote:
                in_quote = None
        elif ch in ('"', "'"):
            in_quote = ch
            buf.append(ch)
        elif ch == "(":
            depth += 1
            buf.append(ch)
        elif ch == ")":
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == "," and depth == 0:
            args.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    tail = "".join(buf).strip()
    if tail or args:
        args.append(tail)
    return args


def _replace_outside_quotes(expr: str, old: str, new: str) -> str:
    """仅在引号字符串外部替换运算符，防止破坏文本常量。"""
    out: list[str] = []
    in_q: str | None = None
    i = 0
    n = len(expr)
    m = len(old)
    while i < n:
        ch = expr[i]
        if in_q:
            out.append(ch)
            if ch == in_q and (i == 0 or expr[i - 1] != "\\"):
                in_q = None
            i += 1
        elif ch in ('"', "'"):
            in_q = ch
            out.append(ch)
            i += 1
        elif expr[i : i + m] == old:
            out.append(new)
            i += m
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _safe_eval_arithmetic(expr: str) -> Any:
    ops: dict[type[ast.AST], Callable[..., Any]] = {
        ast.Add: operator.add,
        ast.Sub: operator.sub,
        ast.Mult: operator.mul,
        ast.Div: lambda a, b: a / b if b != 0 else 0.0,
        ast.Mod: lambda a, b: a % b if b != 0 else 0.0,
        ast.Pow: operator.pow,
        ast.BitAnd: lambda a, b: f"{a}{b}",
        ast.UAdd: operator.pos,
        ast.USub: operator.neg,
        ast.Eq: operator.eq,
        ast.NotEq: operator.ne,
        ast.Lt: operator.lt,
        ast.LtE: operator.le,
        ast.Gt: operator.gt,
        ast.GtE: operator.ge,
    }
    normalized = _replace_outside_quotes(expr, "<>", "!=")
    normalized = _replace_outside_quotes(normalized, "^", "**")
    segs = re.split(r'("[^"]*"|\'[^\']*\')', normalized)
    for i in range(0, len(segs), 2):
        segs[i] = re.sub(r"(?<![<>!=])=(?!=)", "==", segs[i])
    normalized = "".join(segs)
    tree = ast.parse(normalized, mode="eval")

    def _visit(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _visit(node.body)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Name):
            up = node.id.upper()
            if up == "TRUE":
                return True
            if up == "FALSE":
                return False
            raise ValueError(f"未知标识符: {node.id}")
        if isinstance(node, ast.UnaryOp) and type(node.op) in ops:
            return ops[type(node.op)](_visit(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in ops:
            left = _visit(node.left)
            right = _visit(node.right)
            if isinstance(node.op, ast.BitAnd):
                return f"{'' if left is None else left}{'' if right is None else right}"
            if isinstance(node.op, ast.Add) and (isinstance(left, str) or isinstance(right, str)):
                return f"{left}{right}"
            ln = to_number(left)
            rn = to_number(right)
            return ops[type(node.op)](ln if ln is not None else 0.0, rn if rn is not None else 0.0)
        if isinstance(node, ast.Compare) and len(node.ops) == 1 and len(node.comparators) == 1:
            op_type = type(node.ops[0])
            if op_type in ops:
                left = _visit(node.left)
                right = _visit(node.comparators[0])
                ln, rn = to_number(left), to_number(right)
                if ln is not None and rn is not None:
                    return ops[op_type](ln, rn)
                return ops[op_type](str(left), str(right))
        raise ValueError(f"不支持的表达式节点: {ast.dump(node)}")

    return _visit(tree)


class FormulaEvaluator:
    """基于二维网格值的类 Excel 公式求值器。"""

    def __init__(
        self,
        get_cell_value: Callable[[int, int], Any],
        is_subtotal_row: Callable[[int], bool] | None = None,
        datasets_data: dict[str, list[dict[str, Any]]] | None = None,
        get_other_sheet_cell: Callable[[str, int, int], Any] | None = None,
        named_ranges: dict[str, str] | None = None,
        py_params: dict[str, Any] | None = None,
    ) -> None:
        self._get_cell = get_cell_value
        self._is_subtotal_row = is_subtotal_row or (lambda _r: False)
        self._datasets_data = datasets_data or {}
        self._get_other_sheet_cell = get_other_sheet_cell
        self._named_ranges = {str(k).strip(): str(v).strip() for k, v in (named_ranges or {}).items() if str(k).strip() and str(v).strip()}
        self._py_params = dict(py_params or {})
        self._cur_row = 0
        self.last_error: str = ""

    def _split_sheet_ref(self, ref_expr: str) -> tuple[str | None, str]:
        """拆分可能带工作表前缀的引用（如 Sheet2!A1:B5 或 '月度汇总'!C3）。"""
        s = ref_expr.strip()
        m_cr = CROSS_RANGE_RE.fullmatch(s)
        if m_cr:
            sname = m_cr.group(1) or m_cr.group(2)
            return sname, f"{m_cr.group(3)}{m_cr.group(4)}:{m_cr.group(5)}{m_cr.group(6)}"
        m_cc = CROSS_CELL_RE.fullmatch(s)
        if m_cc:
            sname = m_cc.group(1) or m_cc.group(2)
            return sname, f"{m_cc.group(3)}{m_cc.group(4)}"
        return None, s

    def _is_range_token(self, token: str) -> bool:
        s = token.strip()
        return bool(CROSS_RANGE_RE.fullmatch(s) or RANGE_REF_RE.fullmatch(s.upper()))

    def _read_cell(self, sheet_name: str | None, r: int, c: int) -> Any:
        if sheet_name and self._get_other_sheet_cell:
            return self._get_other_sheet_cell(sheet_name, r, c)
        return self._get_cell(r, c)

    def _iter_range_values(self, range_expr: str, skip_subtotals: bool = True) -> list[Any]:
        sname, pure_rng = self._split_sheet_ref(range_expr)
        r1, c1, r2, c2 = parse_range(pure_rng)
        if (r2 - r1 + 1) * (c2 - c1 + 1) > 200000:
            raise ValueError("公式引用区域单元格数量超出安全上限 (200000)")
        vals: list[Any] = []
        for r in range(r1, r2 + 1):
            if not sname and skip_subtotals and r2 > r1 and self._is_subtotal_row(r):
                continue
            for c in range(c1, c2 + 1):
                vals.append(self._read_cell(sname, r, c))
        return vals

    def _iter_range_matrix(self, range_expr: str) -> list[list[Any]]:
        """将区域引用（如 A1:C5 或 Sheet2!A1:C5）解析为按行组织的二维矩阵，供 HLOOKUP/INDEX 等函数使用。"""
        sname, pure_rng = self._split_sheet_ref(range_expr)
        if ":" not in pure_rng:
            r, c = parse_a1(pure_rng)
            return [[self._read_cell(sname, r, c)]]
        r1, c1, r2, c2 = parse_range(pure_rng)
        if (r2 - r1 + 1) * (c2 - c1 + 1) > 200000:
            raise ValueError("公式矩阵引用单元格数量超出安全上限 (200000)")
        return [[self._read_cell(sname, r, c) for c in range(c1, c2 + 1)] for r in range(r1, r2 + 1)]

    def _collect_numbers(self, args: list[str]) -> list[float]:
        nums: list[float] = []
        for a in args:
            a_clean = a.strip()
            if self._is_range_token(a_clean):
                for v in self._iter_range_values(a_clean):
                    n = to_number(v)
                    if n is not None:
                        nums.append(n)
            else:
                val = self.evaluate_expr(a_clean)
                n = to_number(val)
                if n is not None:
                    nums.append(n)
        return nums

    def _match_criteria(self, value: Any, criteria: Any) -> bool:
        crit_s = str(criteria).strip()
        for prefix, fn in (
            (">=", operator.ge),
            ("<=", operator.le),
            ("<>", operator.ne),
            ("!=", operator.ne),
            (">", operator.gt),
            ("<", operator.lt),
            ("=", operator.eq),
        ):
            if crit_s.startswith(prefix):
                target = crit_s[len(prefix) :].strip()
                vn, tn = to_number(value), to_number(target)
                if vn is not None and tn is not None:
                    return fn(vn, tn)
                return fn(str(value), target)
        vn, cn = to_number(value), to_number(criteria)
        if vn is not None and cn is not None:
            return vn == cn
        if "*" in crit_s or "?" in crit_s:
            return fnmatch.fnmatchcase(str(value or "").lower(), crit_s.lower())
        return str(value) == crit_s

    def _eval_function(self, name: str, raw_args: str) -> Any:
        fn = name.upper()
        args = _split_top_level_args(raw_args) if raw_args.strip() else []

        if fn == "SUM":
            return round(sum(self._collect_numbers(args)), 6)
        if fn in ("AVG", "AVERAGE"):
            nums = self._collect_numbers(args)
            return round(sum(nums) / len(nums), 6) if nums else 0.0
        if fn == "MAX":
            nums = self._collect_numbers(args)
            return max(nums) if nums else 0.0
        if fn == "MIN":
            nums = self._collect_numbers(args)
            return min(nums) if nums else 0.0
        if fn in ("STDEV", "STDEV.S", "STDEVS"):
            nums = self._collect_numbers(args)
            return round(statistics.stdev(nums), 6) if len(nums) >= 2 else 0.0
        if fn in ("STDEVP", "STDEV.P"):
            nums = self._collect_numbers(args)
            return round(statistics.pstdev(nums), 6) if len(nums) >= 1 else 0.0
        if fn == "COUNT":
            return len(self._collect_numbers(args))
        if fn == "COUNTA":
            cnt = 0
            for a in args:
                a_clean = a.strip()
                if self._is_range_token(a_clean):
                    for v in self._iter_range_values(a_clean):
                        if v is not None and str(v).strip() != "":
                            cnt += 1
                else:
                    v = self.evaluate_expr(a_clean)
                    if v is not None and str(v).strip() != "":
                        cnt += 1
            return cnt
        if fn == "COUNTBLANK":
            cnt = 0
            for a in args:
                a_clean = a.strip()
                if self._is_range_token(a_clean):
                    for v in self._iter_range_values(a_clean):
                        if v is None or str(v).strip() == "":
                            cnt += 1
                else:
                    v = self.evaluate_expr(a_clean)
                    if v is None or str(v).strip() == "":
                        cnt += 1
            return cnt
        if fn == "COUNTIF":
            if len(args) < 2:
                return 0
            vals = self._iter_range_values(args[0])
            crit = self.evaluate_expr(args[1])
            return sum(1 for v in vals if self._match_criteria(v, crit))
        if fn == "COUNTIFS":
            if len(args) < 2 or len(args) % 2 != 0:
                return 0
            pairs = [(self._iter_range_values(args[i]), self.evaluate_expr(args[i + 1])) for i in range(0, len(args), 2)]
            n_len = len(pairs[0][0]) if pairs else 0
            return sum(1 for idx in range(n_len) if all(idx < len(cv) and self._match_criteria(cv[idx], cr) for cv, cr in pairs))
        if fn == "AVERAGEIF":
            if len(args) < 2:
                return 0.0
            crit_vals = self._iter_range_values(args[0])
            criteria = self.evaluate_expr(args[1])
            avg_vals = self._iter_range_values(args[2]) if len(args) > 2 else crit_vals
            matched = [n for cv, av in zip(crit_vals, avg_vals) if self._match_criteria(cv, criteria) and (n := to_number(av)) is not None]
            return round(sum(matched) / len(matched), 6) if matched else 0.0
        if fn in ("AVERAGEIFS", "MAXIFS", "MINIFS"):
            if len(args) < 3 or (len(args) - 1) % 2 != 0:
                return 0.0
            target_vals = self._iter_range_values(args[0])
            pairs = [(self._iter_range_values(args[i]), self.evaluate_expr(args[i + 1])) for i in range(1, len(args), 2)]
            matched: list[float] = []
            for idx, tv in enumerate(target_vals):
                if all(idx < len(cv) and self._match_criteria(cv[idx], cr) for cv, cr in pairs):
                    nv = to_number(tv)
                    if nv is not None:
                        matched.append(nv)
            if not matched:
                return 0.0
            if fn == "AVERAGEIFS":
                return round(sum(matched) / len(matched), 6)
            return max(matched) if fn == "MAXIFS" else min(matched)
        if fn == "IFS":
            for i in range(0, len(args) - 1, 2):
                if bool(self.evaluate_expr(args[i])):
                    return self.evaluate_expr(args[i + 1])
            return "#N/A"
        if fn == "SWITCH":
            if len(args) < 3:
                return "#N/A"
            expr_v = self.evaluate_expr(args[0])
            i = 1
            while i + 1 < len(args):
                cand = self.evaluate_expr(args[i])
                if str(expr_v) == str(cand) or (to_number(expr_v) is not None and to_number(expr_v) == to_number(cand)):
                    return self.evaluate_expr(args[i + 1])
                i += 2
            return self.evaluate_expr(args[-1]) if len(args) % 2 == 0 else "#N/A"
        if fn == "POWER":
            a = to_number(self.evaluate_expr(args[0])) if args else 0.0
            b = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else 1.0
            return round((a or 0.0) ** (b or 0.0), 10)
        if fn == "SQRT":
            a = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return round(math.sqrt(a), 10) if (a is not None and a >= 0) else "#NUM!"
        if fn in ("ISERROR", "ISNA", "ISTEXT"):
            try:
                v = self.evaluate_expr(args[0]) if args else ""
            except Exception:
                return fn == "ISERROR"
            sv = str(v) if v is not None else ""
            if fn == "ISNA":
                return sv == "#N/A"
            if fn == "ISERROR":
                return sv.startswith("#") or v is None
            return isinstance(v, str) and not sv.startswith("#") and to_number(v) is None
        if fn == "CONCATENATE":
            return "".join(str(self.evaluate_expr(a) or "") for a in args)
        if fn == "PROPER":
            return str(self.evaluate_expr(args[0]) or "").title() if args else ""
        if fn == "REPT":
            s = str(self.evaluate_expr(args[0]) or "") if args else ""
            n_rep = max(0, min(500, int(to_number(self.evaluate_expr(args[1])) or 0))) if len(args) > 1 else 0
            return s * n_rep
        if fn == "VALUE":
            nv = to_number(self.evaluate_expr(args[0])) if args else None
            return nv if nv is not None else "#VALUE!"
        if fn == "DATE":
            from datetime import date as _date
            y = int(to_number(self.evaluate_expr(args[0])) or 2000) if args else 2000
            m = int(to_number(self.evaluate_expr(args[1])) or 1) if len(args) > 1 else 1
            d = int(to_number(self.evaluate_expr(args[2])) or 1) if len(args) > 2 else 1
            try:
                return _date(y, max(1, min(12, m)), max(1, min(28, d) if m == 2 else min(31, d))).strftime("%Y-%m-%d")
            except Exception:
                return "#VALUE!"
        if fn == "WEEKDAY":
            d = _parse_date(self.evaluate_expr(args[0])) if args else None
            if not d:
                return 0
            rtype = int(to_number(self.evaluate_expr(args[1])) or 1) if len(args) > 1 else 1
            return d.isoweekday() if rtype == 2 else ((d.weekday() + 1) % 7 + 1)
        if fn == "NETWORKDAYS":
            from datetime import timedelta as _td
            d1 = _parse_date(self.evaluate_expr(args[0])) if args else None
            d2 = _parse_date(self.evaluate_expr(args[1])) if len(args) > 1 else None
            if not d1 or not d2:
                return 0
            sign = 1 if d2 >= d1 else -1
            lo, hi = (d1, d2) if d2 >= d1 else (d2, d1)
            days = (hi - lo).days + 1
            if days > 36600:
                raise ValueError("NETWORKDAYS 日期跨度超出安全上限 (36600 天)")
            wd = sum(1 for k in range(days) if (lo + _td(days=k)).weekday() < 5)
            return wd * sign
        if fn == "WORKDAY":
            from datetime import timedelta as _td
            d0 = _parse_date(self.evaluate_expr(args[0])) if args else None
            step = int(to_number(self.evaluate_expr(args[1])) or 0) if len(args) > 1 else 0
            if not d0:
                return ""
            if abs(step) > 36600:
                raise ValueError("WORKDAY 工作日偏移量超出安全上限 (36600)")
            cur = d0
            rem = abs(step)
            delta = 1 if step >= 0 else -1
            while rem > 0:
                cur = cur + _td(days=delta)
                if cur.weekday() < 5:
                    rem -= 1
            return cur.strftime("%Y-%m-%d")
        if fn == "HLOOKUP":
            if len(args) < 3:
                return ""
            key = self.evaluate_expr(args[0])
            row_idx = int(to_number(self.evaluate_expr(args[2])) or 1) - 1
            matrix = self._iter_range_matrix(args[1]) if hasattr(self, "_iter_range_matrix") else []
            if not matrix or row_idx < 0 or row_idx >= len(matrix):
                return ""
            for ci, cell_v in enumerate(matrix[0]):
                if str(cell_v) == str(key) or (to_number(cell_v) is not None and to_number(cell_v) == to_number(key)):
                    return matrix[row_idx][ci] if ci < len(matrix[row_idx]) else ""
            return ""
        if fn in ("YOY", "MOM"):
            # 同比 / 环比增长率（返回百分比数值，如 12.5 表示 +12.5%）
            cur_v = to_number(self.evaluate_expr(args[0])) if args else None
            base_v = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else None
            if cur_v is None or base_v is None or base_v == 0:
                return 0.0
            return round(((cur_v - base_v) / abs(base_v)) * 100.0, 2)
        if fn == "RANK":
            if len(args) < 2:
                return 0
            target = to_number(self.evaluate_expr(args[0]))
            if target is None:
                return 0
            order = int(to_number(self.evaluate_expr(args[2])) or 0) if len(args) > 2 else 0
            nums = [n for v in self._iter_range_values(args[1]) if (n := to_number(v)) is not None]
            if not nums:
                return 0
            return (sum(1 for n in nums if n < target) if order else sum(1 for n in nums if n > target)) + 1
        if fn == "MOD":
            a = to_number(self.evaluate_expr(args[0])) if args else 0.0
            b = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else 1.0
            return round((a or 0.0) % b, 6) if b else 0.0
        if fn in ("CEIL", "CEILING"):
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return int(math.ceil(val or 0.0))
        if fn == "FLOOR":
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return int(math.floor(val or 0.0))
        if fn == "UPPER":
            return str(self.evaluate_expr(args[0])).upper() if args else ""
        if fn == "LOWER":
            return str(self.evaluate_expr(args[0])).lower() if args else ""
        if fn == "TRIM":
            return str(self.evaluate_expr(args[0])).strip() if args else ""
        if fn == "REPLACE":
            if len(args) < 3:
                return str(self.evaluate_expr(args[0])) if args else ""
            s = str(self.evaluate_expr(args[0]))
            if len(args) >= 4:
                # 标准 Excel 4 参数按位置替换：REPLACE(old_text, start_num, num_chars, new_text)
                start_idx = max(0, int(to_number(self.evaluate_expr(args[1])) or 1) - 1)
                num_chars = max(0, int(to_number(self.evaluate_expr(args[2])) or 0))
                new_txt = str(self.evaluate_expr(args[3]))
                return s[:start_idx] + new_txt + s[start_idx + num_chars :]
            # 向后兼容 3 参数字符串替换：REPLACE(text, old, new)
            old = str(self.evaluate_expr(args[1]))
            new = str(self.evaluate_expr(args[2]))
            return s.replace(old, new)
        if fn in ("YEAR", "MONTH", "DAY"):
            d = _parse_date(self.evaluate_expr(args[0])) if args else None
            if not d:
                return 0
            return d.year if fn == "YEAR" else (d.month if fn == "MONTH" else d.day)
        if fn == "RMBUPPER":
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return number_to_rmb_upper(val or 0.0)
        if fn == "ROWNUM":
            return self._cur_row + 1
        if fn == "PERCENT":
            a = to_number(self.evaluate_expr(args[0])) if args else 0.0
            b = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else 1.0
            return round(((a or 0.0) / b) * 100.0, 2) if b else 0.0
        if fn == "ROUND":
            from decimal import Decimal, ROUND_HALF_UP
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            digits = int(to_number(self.evaluate_expr(args[1])) or 0) if len(args) > 1 else 0
            try:
                d = Decimal(str(val or 0.0))
                if digits >= 0:
                    q = Decimal("1") if digits == 0 else Decimal("1." + "0" * digits)
                    res = d.quantize(q, rounding=ROUND_HALF_UP)
                    return int(res) if digits == 0 else float(res)
                factor = Decimal(10) ** (-digits)
                return float((d / factor).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * factor)
            except Exception:
                return round(val or 0.0, digits)
        if fn == "ABS":
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return abs(val or 0.0)
        if fn == "INT":
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            return int(math.floor(val or 0.0))
        if fn == "IF":
            if len(args) < 2:
                return ""
            cond = bool(self.evaluate_expr(args[0]))
            return self.evaluate_expr(args[1]) if cond else (self.evaluate_expr(args[2]) if len(args) > 2 else "")
        if fn == "IFERROR":
            if len(args) < 2:
                return ""
            try:
                v = self.evaluate_expr(args[0])
                if v is None or (isinstance(v, str) and v in ("#ERR", "#N/A", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#NAME?")):
                    return self.evaluate_expr(args[1])
                return v
            except Exception:
                return self.evaluate_expr(args[1])
        if fn == "CONCAT":
            return "".join(str(self.evaluate_expr(a)) for a in args)
        if fn == "LEFT":
            s = str(self.evaluate_expr(args[0])) if args else ""
            n = int(to_number(self.evaluate_expr(args[1])) or 1) if len(args) > 1 else 1
            return s[: max(0, n)]
        if fn == "RIGHT":
            s = str(self.evaluate_expr(args[0])) if args else ""
            n = int(to_number(self.evaluate_expr(args[1])) or 1) if len(args) > 1 else 1
            return s[-n:] if n > 0 else ""
        if fn == "MID":
            s = str(self.evaluate_expr(args[0])) if args else ""
            start = max(1, int(to_number(self.evaluate_expr(args[1])) or 1)) if len(args) > 1 else 1
            length = max(0, int(to_number(self.evaluate_expr(args[2])) or 1)) if len(args) > 2 else len(s)
            return s[start - 1 : start - 1 + length]
        if fn == "LEN":
            return len(str(self.evaluate_expr(args[0]))) if args else 0
        if fn == "TODAY":
            return date.today().strftime("%Y-%m-%d")
        if fn == "NOW":
            return datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if fn == "DATEDIFF":
            if len(args) < 2:
                return 0
            d1 = _parse_date(self.evaluate_expr(args[0]))
            d2 = _parse_date(self.evaluate_expr(args[1]))
            return (d2 - d1).days if d1 and d2 else 0
        if fn == "SUMIF":
            if len(args) < 2:
                return 0.0
            crit_vals = self._iter_range_values(args[0])
            criteria = self.evaluate_expr(args[1])
            sum_vals = self._iter_range_values(args[2]) if len(args) > 2 else crit_vals
            total = 0.0
            for cv, sv in zip(crit_vals, sum_vals):
                if self._match_criteria(cv, criteria):
                    n = to_number(sv)
                    if n is not None:
                        total += n
            return round(total, 6)
        if fn == "SUMIFS":
            if len(args) < 3 or len(args) % 2 == 0:
                return 0.0
            sum_vals = self._iter_range_values(args[0])
            pairs = [(self._iter_range_values(args[i]), self.evaluate_expr(args[i + 1])) for i in range(1, len(args), 2)]
            total = 0.0
            for idx, sv in enumerate(sum_vals):
                if all(idx < len(cvals) and self._match_criteria(cvals[idx], crit) for cvals, crit in pairs):
                    n = to_number(sv)
                    if n is not None:
                        total += n
            return round(total, 6)
        if fn == "VLOOKUP":
            if len(args) < 3:
                return ""
            lookup_val = self.evaluate_expr(args[0])
            sname, pure_rng = self._split_sheet_ref(args[1])
            r1, c1, r2, c2 = parse_range(pure_rng)
            if (r2 - r1 + 1) * (c2 - c1 + 1) > 200000:
                raise ValueError("VLOOKUP 引用单元格数量超出安全上限 (200000)")
            col_offset = int(to_number(self.evaluate_expr(args[2])) or 1) - 1
            if col_offset < 0 or c1 + col_offset > c2:
                return ""
            for r in range(r1, r2 + 1):
                if str(self._read_cell(sname, r, c1)) == str(lookup_val):
                    return self._read_cell(sname, r, c1 + col_offset)
            return ""
        if fn == "INDEX":
            if len(args) < 2:
                return ""
            sname, pure_rng = self._split_sheet_ref(args[0])
            r1, c1, r2, c2 = parse_range(pure_rng)
            r_off = int(to_number(self.evaluate_expr(args[1])) or 1) - 1
            c_off = int(to_number(self.evaluate_expr(args[2])) or 1) - 1 if len(args) > 2 else 0
            tr, tc = r1 + r_off, c1 + c_off
            if r1 <= tr <= r2 and c1 <= tc <= c2:
                return self._read_cell(sname, tr, tc)
            return "#REF!"
        if fn == "MATCH":
            if len(args) < 2:
                return "#N/A"
            lookup_val = self.evaluate_expr(args[0])
            arr = self._iter_range_values(args[1], skip_subtotals=False)
            mtype = int(to_number(self.evaluate_expr(args[2])) or 0) if len(args) > 2 else 1
            ln = to_number(lookup_val)
            if mtype == 0:
                for idx, v in enumerate(arr, start=1):
                    vn = to_number(v)
                    if (ln is not None and vn is not None and abs(ln - vn) < 1e-9) or str(v) == str(lookup_val):
                        return idx
                return "#N/A"
            best_idx = 0
            for idx, v in enumerate(arr, start=1):
                vn = to_number(v)
                if ln is not None and vn is not None:
                    if (mtype > 0 and vn <= ln) or (mtype < 0 and vn >= ln):
                        best_idx = idx
            return best_idx if best_idx > 0 else "#N/A"
        if fn == "XLOOKUP":
            if len(args) < 3:
                return "#N/A"
            lookup_val = self.evaluate_expr(args[0])
            lk_arr = self._iter_range_values(args[1], skip_subtotals=False)
            ret_arr = self._iter_range_values(args[2], skip_subtotals=False)
            not_found = self.evaluate_expr(args[3]) if len(args) > 3 else "#N/A"
            ln = to_number(lookup_val)
            for idx, v in enumerate(lk_arr):
                vn = to_number(v)
                if (ln is not None and vn is not None and abs(ln - vn) < 1e-9) or str(v) == str(lookup_val):
                    return ret_arr[idx] if idx < len(ret_arr) else not_found
            return not_found
        if fn == "IFNA":
            if len(args) < 2:
                return ""
            v = self.evaluate_expr(args[0])
            if str(v) in ("#N/A", "#ERR", "#REF!") or v is None:
                return self.evaluate_expr(args[1])
            return v
        if fn == "TEXT":
            if len(args) < 2:
                return str(self.evaluate_expr(args[0])) if args else ""
            raw_v = self.evaluate_expr(args[0])
            fmt_s = str(self.evaluate_expr(args[1]) or "")
            return format_custom_excel_value(raw_v, fmt_s)
        if fn == "SUBTOTAL":
            if len(args) < 2:
                return 0.0
            code = int(to_number(self.evaluate_expr(args[0])) or 9)
            base_code = code - 100 if code > 100 else code
            sub_args = args[1:]
            if base_code == 9:
                return round(sum(self._collect_numbers(sub_args)), 6)
            if base_code == 1:
                nums = self._collect_numbers(sub_args)
                return round(sum(nums) / len(nums), 6) if nums else 0.0
            if base_code == 4:
                nums = self._collect_numbers(sub_args)
                return max(nums) if nums else 0.0
            if base_code == 5:
                nums = self._collect_numbers(sub_args)
                return min(nums) if nums else 0.0
            if base_code in (2, 3):
                return len(self._collect_numbers(sub_args)) if base_code == 2 else sum(
                    1 for a in sub_args for v in (self._iter_range_values(a) if self._is_range_token(a) else [self.evaluate_expr(a)]) if v is not None and str(v).strip() != ""
                )
            return 0.0
        if fn == "DATEDIF":
            if len(args) < 3:
                return 0
            d1 = _parse_date(self.evaluate_expr(args[0]))
            d2 = _parse_date(self.evaluate_expr(args[1]))
            unit = str(self.evaluate_expr(args[2]) or "D").strip().upper()
            if not d1 or not d2:
                return 0
            if unit == "D":
                return (d2 - d1).days
            if unit == "M":
                return (d2.year - d1.year) * 12 + (d2.month - d1.month) - (1 if d2.day < d1.day else 0)
            if unit == "Y":
                return d2.year - d1.year - (1 if (d2.month, d2.day) < (d1.month, d1.day) else 0)
            return (d2 - d1).days
        if fn == "SUMPRODUCT":
            if not args:
                return 0.0
            arrays = [
                [to_number(v) or 0.0 for v in (self._iter_range_values(a, skip_subtotals=False) if self._is_range_token(a) else [self.evaluate_expr(a)])]
                for a in args
            ]
            n_min = min((len(arr) for arr in arrays), default=0)
            total = 0.0
            for i in range(n_min):
                prod = 1.0
                for arr in arrays:
                    prod *= arr[i]
                total += prod
            return round(total, 6)
        if fn == "AND":
            return all(bool(self.evaluate_expr(a)) for a in args) if args else False
        if fn == "OR":
            return any(bool(self.evaluate_expr(a)) for a in args) if args else False
        if fn == "NOT":
            return (not bool(self.evaluate_expr(args[0]))) if args else True
        if fn == "ISBLANK":
            v = self.evaluate_expr(args[0]) if args else ""
            return v is None or str(v).strip() == ""
        if fn == "ISNUMBER":
            v = self.evaluate_expr(args[0]) if args else ""
            return to_number(v) is not None
        if fn == "TEXTJOIN":
            if len(args) < 3:
                return ""
            delim = str(self.evaluate_expr(args[0]))
            ignore_empty = bool(self.evaluate_expr(args[1]))
            out_s: list[str] = []
            for a in args[2:]:
                vals = self._iter_range_values(a, skip_subtotals=False) if self._is_range_token(a) else [self.evaluate_expr(a)]
                for v in vals:
                    sv = "" if v is None else str(v)
                    if ignore_empty and sv.strip() == "":
                        continue
                    out_s.append(sv)
            return delim.join(out_s)
        if fn == "SUBSTITUTE":
            if len(args) < 3:
                return str(self.evaluate_expr(args[0])) if args else ""
            s = str(self.evaluate_expr(args[0]))
            old = str(self.evaluate_expr(args[1]))
            new = str(self.evaluate_expr(args[2]))
            if len(args) > 3:
                inst = int(to_number(self.evaluate_expr(args[3])) or 0)
                if inst > 0 and old:
                    parts_s = s.split(old)
                    if inst < len(parts_s):
                        return old.join(parts_s[:inst]) + new + old.join(parts_s[inst:])
                    return s
            return s.replace(old, new)
        if fn in ("FIND", "SEARCH"):
            if len(args) < 2:
                return "#VALUE!"
            needle = str(self.evaluate_expr(args[0]))
            hay = str(self.evaluate_expr(args[1]))
            start_i = max(0, int(to_number(self.evaluate_expr(args[2])) or 1) - 1) if len(args) > 2 else 0
            pos = hay.lower().find(needle.lower(), start_i) if fn == "SEARCH" else hay.find(needle, start_i)
            return pos + 1 if pos >= 0 else "#VALUE!"
        if fn in ("ROUNDUP", "ROUNDDOWN"):
            val = to_number(self.evaluate_expr(args[0])) if args else 0.0
            digits = int(to_number(self.evaluate_expr(args[1])) or 0) if len(args) > 1 else 0
            v = val or 0.0
            factor = 10.0 ** digits
            if fn == "ROUNDUP":
                res = (math.ceil(abs(v) * factor - 1e-12) / factor) * (-1.0 if v < 0 else 1.0)
            else:
                res = (math.floor(abs(v) * factor + 1e-12) / factor) * (-1.0 if v < 0 else 1.0)
            return round(res, max(0, digits))
        if fn == "MEDIAN":
            nums = self._collect_numbers(args)
            return round(float(statistics.median(nums)), 6) if nums else 0.0
        if fn in ("STDEV", "STDEV.S"):
            nums = self._collect_numbers(args)
            return round(float(statistics.stdev(nums)), 6) if len(nums) >= 2 else 0.0
        if fn in ("LARGE", "SMALL"):
            if len(args) < 2:
                return 0.0
            nums = sorted(self._collect_numbers([args[0]]), reverse=(fn == "LARGE"))
            k = int(to_number(self.evaluate_expr(args[1])) or 1)
            return nums[k - 1] if 1 <= k <= len(nums) else "#NUM!"
        if fn in ("EDATE", "EOMONTH"):
            if len(args) < 2:
                return ""
            d0 = _parse_date(self.evaluate_expr(args[0]))
            m_off = int(to_number(self.evaluate_expr(args[1])) or 0)
            if not d0:
                return ""
            total_m = (d0.year * 12 + (d0.month - 1)) + m_off
            ny, nm = divmod(total_m, 12)
            nm += 1
            last_d = calendar.monthrange(ny, nm)[1]
            nd = last_d if fn == "EOMONTH" else min(d0.day, last_d)
            return date(ny, nm, nd).strftime("%Y-%m-%d")
        if fn == "STRVAL":
            val = self.evaluate_expr(args[0]) if args else ""
            default_v = self.evaluate_expr(args[1]) if len(args) > 1 else ""
            if val is None or str(val).strip() == "":
                return str(default_v)
            return str(val)
        if fn in ("DBSUM", "DBAVG", "DBMAX", "DBMIN", "DBCOUNT"):
            if not args:
                return 0.0
            ds_name = str(self.evaluate_expr(args[0]) if args[0].strip().startswith(("'", '"')) else args[0]).strip().strip("'\"")
            rows = self._datasets_data.get(ds_name, [])
            if fn == "DBCOUNT":
                return len(rows)
            if len(args) < 2 or not rows:
                return 0.0
            fld = str(self.evaluate_expr(args[1]) if args[1].strip().startswith(("'", '"')) else args[1]).strip().strip("'\"")
            nums = [n for rec in rows if (n := to_number(rec.get(fld))) is not None]
            if not nums:
                return 0.0
            if fn == "DBSUM":
                return round(sum(nums), 6)
            if fn == "DBAVG":
                return round(sum(nums) / len(nums), 6)
            if fn == "DBMAX":
                return round(max(nums), 6)
            return round(min(nums), 6)
        if fn in ("COLOR", "ROWCOLOR"):
            val = self.evaluate_expr(args[0]) if args else ""
            fg = str(self.evaluate_expr(args[1])).strip() if len(args) > 1 else ""
            bg = str(self.evaluate_expr(args[2])).strip() if len(args) > 2 else ""
            prefix = "__THROWCOLOR__" if fn == "ROWCOLOR" else "__THCOLOR__"
            return f"{prefix}|{fg}|{bg}|{val}"
        if fn == "HYPERLINK":
            url = str(self.evaluate_expr(args[0])).strip() if args else ""
            txt = str(self.evaluate_expr(args[1])).strip() if len(args) > 1 else url
            return f"__THLINK__|{url}|{txt}"
        if fn == "GROWTH":
            cur_v = to_number(self.evaluate_expr(args[0])) if len(args) > 0 else None
            prev_v = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else None
            if cur_v is None or prev_v is None or prev_v == 0:
                return 0.0
            return round(((cur_v - prev_v) / abs(prev_v)) * 100.0, 2)
        if fn == "PCT_OF":
            part_v = to_number(self.evaluate_expr(args[0])) if len(args) > 0 else None
            tot_v = to_number(self.evaluate_expr(args[1])) if len(args) > 1 else None
            if part_v is None or tot_v is None or tot_v == 0:
                return 0.0
            return round((part_v / tot_v) * 100.0, 2)
        if fn == "PREV":
            if not args:
                return 0.0
            ref_tok = args[0].strip()
            sname, inner = self._split_sheet_ref(ref_tok)
            if CELL_REF_RE.fullmatch(inner):
                rr, cc = parse_a1(inner)
                if rr <= 0:
                    return 0.0
                v = self._read_cell(sname, rr - 1, cc)
                num = to_number(v)
                return num if num is not None else (v if v is not None else 0.0)
            return 0.0
        raise ValueError(f"不支持的报表函数: {fn}")

    def evaluate_expr(self, expr: str) -> Any:
        text = expr.strip()
        if not text:
            return ""
        if (text.startswith('"') and text.endswith('"')) or (text.startswith("'") and text.endswith("'")):
            if text.count(text[0]) == 2:
                return text[1:-1]

        # 替换命名区域（Named Ranges，跳过字符串字面量，优先按名称长度降序避免前缀误匹配）
        if self._named_ranges:
            segs = re.split(r'("[^"]*"|\'[^\']*\')', text)
            sorted_names = sorted(self._named_ranges.items(), key=lambda kv: len(kv[0]), reverse=True)
            for i in range(0, len(segs), 2):
                seg = segs[i]
                for n_key, n_ref in sorted_names:
                    seg = re.sub(rf"(?<![A-Za-z0-9_\u4e00-\u9fff]){re.escape(n_key)}(?![A-Za-z0-9_\u4e00-\u9fff\(])", n_ref, seg)
                segs[i] = seg
            text = "".join(segs)

        def _find_unquoted_func_call(src: str) -> tuple[int, int, str, str] | None:
            """在引号外部查找最内层函数调用（支持 STDEV.S 等带点函数名，忽略引号内的括号如 "A(1)"）。"""
            n = len(src)
            in_q: str | None = None
            i = 0
            while i < n:
                ch = src[i]
                if in_q:
                    if ch == "\\" and i + 1 < n:
                        i += 2
                        continue
                    if ch == in_q:
                        in_q = None
                    i += 1
                    continue
                if ch in ('"', "'"):
                    in_q = ch
                    i += 1
                    continue
                if ch.isalpha() or ch == "_":
                    if i > 0 and (src[i - 1].isalnum() or src[i - 1] in ("_", ".")):
                        i += 1
                        continue
                    j = i + 1
                    while j < n and (src[j].isalnum() or src[j] in ("_", ".")):
                        j += 1
                    if j < n and src[j] == "(":
                        # 扫描参数直到匹配的 ')'：允许参数内含普通算术括号如 ROUND((A1-B1)/C1, 2)，仅遇到内层嵌套函数调用时跳过
                        k = j + 1
                        q2: str | None = None
                        nested = False
                        depth = 1
                        while k < n:
                            c2 = src[k]
                            if q2:
                                if c2 == "\\" and k + 1 < n:
                                    k += 2
                                    continue
                                if c2 == q2:
                                    q2 = None
                                k += 1
                                continue
                            if c2 in ('"', "'"):
                                q2 = c2
                                k += 1
                                continue
                            if c2 == "(":
                                # 判断 '(' 前是否紧跟合法函数名（如 SUM( / STDEV.S(），纯算术括号前是运算符/逗号/空格/左括号
                                p = k - 1
                                while p > j and (src[p].isalnum() or src[p] in ("_", ".")):
                                    p -= 1
                                tok = src[p + 1 : k]
                                if tok and (tok[0].isalpha() or tok[0] == "_"):
                                    nested = True
                                    break
                                depth += 1
                                k += 1
                                continue
                            if c2 == ")":
                                depth -= 1
                                if depth == 0:
                                    return (i, k + 1, src[i:j], src[j + 1 : k])
                            k += 1
                        if nested:
                            i = j + 1
                            continue
                    i = j
                    continue
                i += 1
            return None

        guard = 0
        while True:
            found = _find_unquoted_func_call(text)
            if not found or guard > 50:
                break
            guard += 1
            s_idx, e_idx, fn_name, raw_args = found
            res = self._eval_function(fn_name, raw_args)
            replacement = repr(res) if isinstance(res, str) else str(res)
            text = text[:s_idx] + replacement + text[e_idx:]

        def _replace_cross_cell(m: re.Match[str]) -> str:
            sname = m.group(1) or m.group(2)
            r, c = parse_a1(f"{m.group(3)}{m.group(4)}")
            v = self._read_cell(sname, r, c)
            n = to_number(v)
            return str(n) if n is not None else repr("" if v is None else str(v))

        def _replace_cell_ref(m: re.Match[str]) -> str:
            r, c = parse_a1(m.group(0))
            v = self._get_cell(r, c)
            n = to_number(v)
            return str(n) if n is not None else repr("" if v is None else str(v))

        # 优先替换跨 Sheet 单格引用（含单引号工作表名如 '月度汇总'!B2），再替换同表引用
        text = CROSS_CELL_RE.sub(_replace_cross_cell, text)
        parts = re.split(r'("[^"]*"|\'[^\']*\')', text)
        for i in range(0, len(parts), 2):
            parts[i] = re.sub(r"\b\$?[A-Z]{1,3}\$?\d+\b", _replace_cell_ref, parts[i])
        resolved = "".join(parts)

        try:
            return _safe_eval_arithmetic(resolved)
        except Exception:
            return resolved

    def _eval_python_formula(self, code: str, extra_vars: dict[str, Any] | None = None) -> Any:
        """在严格 AST 白名单 + DoS/递归/OOM 安全守卫沙箱中执行类 Excel =PY(...) / =PY: 高阶 Python 公式。
        支持自定义函数 def / lambda、while、try/except、多变量输入 params、Decimal 财务高精度及参数化字节码 LRU 缓存。
        """
        src = textwrap.dedent(code or "").strip()
        if not src:
            return ""
        if len(src) > 4000:
            raise ValueError("Python 公式代码长度超过 4000 字符上限")

        norm_src, slot_refs = _normalize_py_bare_refs(src)
        compiled, loaded_names, assigned_names = _compile_py_formula_cached(norm_src, len(slot_refs))

        steps = 0
        call_depth = 0
        deadline = time.monotonic() + _PY_MAX_SECONDS

        def _py_tick() -> None:
            nonlocal steps
            steps += 1
            if steps > _PY_MAX_STEPS:
                raise ValueError(f"Python 公式超出最大迭代步数上限 ({_PY_MAX_STEPS})")
            if (steps & 63) == 0 and time.monotonic() > deadline:
                raise TimeoutError(f"Python 公式执行超时 ({int(_PY_MAX_SECONDS * 1000)}ms)")

        def _py_enter() -> None:
            nonlocal call_depth
            _py_tick()
            call_depth += 1
            if call_depth > _PY_MAX_RECURSION:
                raise RecursionError(f"Python 公式函数调用深度超出安全上限 ({_PY_MAX_RECURSION})")

        def _py_exit() -> None:
            nonlocal call_depth
            if call_depth > 0:
                call_depth -= 1

        def _py_iter(iterable: Any):
            for item in iterable:
                _py_tick()
                yield item

        def _py_pow(a: Any, b: Any) -> Any:
            if isinstance(a, (int, float, Decimal)) and isinstance(b, (int, float, Decimal)):
                fa, fb = float(a), float(b)
                if abs(fb) > 100 or (abs(fa) > 1000 and abs(fb) > 10):
                    raise ValueError("Python 公式幂运算超出安全范围")
                if isinstance(a, int) and isinstance(b, int) and b > 0 and abs(a) > 1:
                    if a.bit_length() * b > 4096:
                        raise ValueError("Python 公式幂运算结果位宽超出安全范围")
            return a ** b

        def _py_mul(a: Any, b: Any) -> Any:
            if isinstance(a, int) and isinstance(b, int) and not isinstance(a, bool) and not isinstance(b, bool):
                if a != 0 and b != 0 and (a.bit_length() + b.bit_length() > 4096):
                    raise ValueError("Python 公式整数乘法位宽超出安全上限 (4096 bits)")
            if isinstance(a, (str, bytes, list, tuple)) and isinstance(b, int):
                if b > 0 and len(a) * b > _PY_MAX_SEQ_LEN:
                    raise ValueError(f"Python 公式序列重复长度超出安全上限 ({_PY_MAX_SEQ_LEN})")
            elif isinstance(b, (str, bytes, list, tuple)) and isinstance(a, int):
                if a > 0 and len(b) * a > _PY_MAX_SEQ_LEN:
                    raise ValueError(f"Python 公式序列重复长度超出安全上限 ({_PY_MAX_SEQ_LEN})")
            return a * b

        def _py_add(a: Any, b: Any) -> Any:
            if isinstance(a, (str, bytes, list, tuple)) and isinstance(b, (str, bytes, list, tuple)):
                if len(a) + len(b) > _PY_MAX_SEQ_LEN:
                    raise ValueError(f"Python 公式序列拼接长度超出安全上限 ({_PY_MAX_SEQ_LEN})")
            return a + b

        def _py_mod(a: Any, b: Any) -> Any:
            if isinstance(a, (str, bytes)):
                s_fmt = a.decode("utf-8", "ignore") if isinstance(a, bytes) else a
                for m_spec in re.finditer(r"%(?:\([^)]*\))?[#0\- +]*(\*|\d+)?(?:\.(\*|\d+))?[a-zA-Z]", s_fmt):
                    for g in (m_spec.group(1), m_spec.group(2)):
                        if g and g.isdigit() and int(g) > _PY_MAX_STR_LEN:
                            raise ValueError(f"Python 公式 % 格式化宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                if isinstance(b, tuple):
                    for item in b:
                        if isinstance(item, int) and abs(item) > _PY_MAX_STR_LEN and "*" in s_fmt:
                            raise ValueError(f"Python 公式 % 动态宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                elif isinstance(b, int) and abs(b) > _PY_MAX_STR_LEN and "*" in s_fmt:
                    raise ValueError(f"Python 公式 % 动态宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                out = a % b
                if len(out) > _PY_MAX_STR_LEN:
                    raise ValueError(f"Python 公式 % 格式化结果超出安全上限 ({_PY_MAX_STR_LEN})")
                return out
            return a % b

        def _py_check_fspec(spec: Any) -> str:
            s = str(spec)
            if any(int(n) > _PY_MAX_STR_LEN for n in re.findall(r"\d+", s)):
                raise ValueError(f"Python 公式 f-string 格式化宽度超出安全上限 ({_PY_MAX_STR_LEN})")
            return s

        def _check_format_template(fmt_str: str, depth: int = 0) -> None:
            import string as _string
            if depth > 4:
                raise PermissionError("Python 公式沙箱禁止过深嵌套格式串")
            for _, field_name, format_spec, _ in _string.Formatter().parse(fmt_str):
                if field_name is not None:
                    if any(ch in field_name for ch in (".", "[", "]", "_")):
                        raise PermissionError("Python 公式沙箱禁止在 format 占位符中访问属性或下标")
                if format_spec:
                    if any(int(n) > _PY_MAX_STR_LEN for n in re.findall(r"\d+", format_spec)):
                        raise ValueError(f"Python 公式格式化宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                    if "{" in format_spec:
                        _check_format_template(format_spec, depth + 1)

        def _py_guard_lambda(fn: Any) -> Any:
            def _wrapped(*l_args: Any, **l_kwargs: Any) -> Any:
                _py_enter()
                try:
                    return fn(*l_args, **l_kwargs)
                finally:
                    _py_exit()
            return _wrapped

        def _py_safe_str_call(obj: Any, attr: str, *args: Any, **kwargs: Any) -> Any:
            if attr == "extend" and isinstance(obj, list):
                if args:
                    ext_items = list(args[0]) if not isinstance(args[0], (list, tuple)) else args[0]
                    if len(obj) + len(ext_items) > _PY_MAX_SEQ_LEN:
                        raise ValueError(f"Python 公式列表扩展长度超出安全上限 ({_PY_MAX_SEQ_LEN})")
                    obj.extend(ext_items)
                    return None
            if attr in ("format", "format_map"):
                fmt_target = obj if isinstance(obj, str) else (args[0] if (obj is str and args and isinstance(args[0], str)) else None)
                if fmt_target is not None:
                    _check_format_template(fmt_target)
                    has_dynamic_spec = ":" in fmt_target and "{" in fmt_target
                    val_args = args[1:] if obj is str else args
                    if attr == "format_map" and val_args and isinstance(val_args[0], dict):
                        for mv in val_args[0].values():
                            if isinstance(mv, int) and abs(mv) > _PY_MAX_STR_LEN and has_dynamic_spec:
                                raise ValueError(f"Python 公式格式化参数宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                    else:
                        for a in val_args:
                            if isinstance(a, int) and abs(a) > _PY_MAX_STR_LEN and has_dynamic_spec:
                                raise ValueError(f"Python 公式格式化参数宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                    for kv in kwargs.values():
                        if isinstance(kv, int) and abs(kv) > _PY_MAX_STR_LEN and has_dynamic_spec:
                            raise ValueError(f"Python 公式格式化参数宽度超出安全上限 ({_PY_MAX_STR_LEN})")
            if attr in ("ljust", "rjust", "center", "zfill", "expandtabs"):
                width_arg = args[1] if (obj is str and len(args) >= 2) else (args[0] if (not (obj is str) and args) else None)
                if width_arg is not None:
                    try:
                        if int(width_arg) > _PY_MAX_STR_LEN:
                            raise ValueError(f"Python 公式字符串填充宽度超出安全上限 ({_PY_MAX_STR_LEN})")
                    except ValueError:
                        raise
                    except Exception:
                        pass
            fn = getattr(obj, attr)
            out = fn(*args, **kwargs)
            if isinstance(out, (str, bytes)) and len(out) > _PY_MAX_STR_LEN:
                raise ValueError(f"Python 公式字符串操作结果超出安全上限 ({_PY_MAX_STR_LEN})")
            return out

        def _safe_range(*args: Any) -> range:
            r = range(*[int(a) for a in args])
            if len(r) > 5000:
                raise ValueError("Python 公式单次 range 迭代不得超过 5000 步")
            return r

        def _safe_sum(iterable: Any, start: Any = 0) -> Any:
            if not (isinstance(start, (int, float, Decimal)) and not isinstance(start, bool)):
                raise ValueError("Python 公式 sum() 仅允许数值类型 start，禁止用于序列拼接放大")
            vals = []
            for x in iterable:
                _py_tick()
                if x is None or x == "":
                    continue
                if isinstance(x, (int, float, Decimal)) and not isinstance(x, bool):
                    vals.append(x)
                else:
                    n = to_number(x)
                    if n is not None:
                        vals.append(n)
            return sum(vals, start)

        def _safe_int(val: Any = 0, base: Any = None) -> int:
            if isinstance(val, (str, bytes, bytearray)) and len(val) > 1240:
                raise ValueError("Python 公式 int() 输入位数超出安全上限 (4096 bits)")
            res_i = int(val) if base is None else int(val, int(base))
            if res_i.bit_length() > 4096:
                raise ValueError("Python 公式整数位宽超出安全上限 (4096 bits)")
            return res_i

        def _safe_decimal(val: Any = "0") -> Decimal:
            if isinstance(val, str) and len(val) > 1240:
                raise ValueError("Python 公式 Decimal() 输入位数超出安全上限")
            if isinstance(val, int) and val.bit_length() > 4096:
                raise ValueError("Python 公式 Decimal() 整数位宽超出安全上限")
            return Decimal(val)

        def _py_safe_build_seq(kind: str, items_spec: list[tuple[bool, Any]]) -> Any:
            out_list: list[Any] = []
            for is_star, elem in items_spec:
                if is_star:
                    for sub in _py_iter(elem):
                        if len(out_list) >= _PY_MAX_SEQ_LEN:
                            raise ValueError(f"Python 公式解包构造序列超出安全上限 ({_PY_MAX_SEQ_LEN})")
                        out_list.append(sub)
                else:
                    if len(out_list) >= _PY_MAX_SEQ_LEN:
                        raise ValueError(f"Python 公式构造序列超出安全上限 ({_PY_MAX_SEQ_LEN})")
                    out_list.append(elem)
            if kind == "tuple":
                return tuple(out_list)
            if kind == "set":
                return set(out_list)
            return out_list

        def _py_nsum(iterable: Any) -> float:
            total = 0.0
            for x in iterable:
                _py_tick()
                n = to_number(x)
                if n is not None:
                    total += n
            return total

        def _py_cell(ref: str) -> Any:
            s = str(ref or "").strip()
            if "!" in s:
                m = CROSS_CELL_RE.fullmatch(s)
                if m:
                    v = self._read_cell(m.group(1) or m.group(2), *parse_a1(f"{m.group(3)}{m.group(4)}"))
                    n = to_number(v)
                    return n if n is not None else ("" if v is None else v)
            r, c = parse_a1(s)
            v = self._get_cell(r, c)
            n = to_number(v)
            return n if n is not None else ("" if v is None else v)

        def _py_raw(ref: str) -> Any:
            s = str(ref or "").strip()
            if "!" in s:
                m = CROSS_CELL_RE.fullmatch(s)
                if m:
                    return self._read_cell(m.group(1) or m.group(2), *parse_a1(f"{m.group(3)}{m.group(4)}"))
            r, c = parse_a1(s)
            return self._get_cell(r, c)

        def _py_rng(rng_ref: str) -> list[Any]:
            vals = self._iter_range_values(str(rng_ref or "").strip())
            out: list[Any] = []
            for v in vals:
                n = to_number(v)
                out.append(n if n is not None else v)
            return out

        def _py_nums(rng_ref: str) -> list[float]:
            return self._collect_numbers([str(rng_ref or "").strip()])

        def _py_ds(ds_code: str) -> list[dict[str, Any]]:
            rows = self._datasets_data.get(str(ds_code or "").strip(), [])
            return [dict(r) for r in rows[:2000] if isinstance(r, dict)]

        def _py_col(ds_code: str, field: str) -> list[float]:
            rows = self._datasets_data.get(str(ds_code or "").strip(), [])
            out: list[float] = []
            fld = str(field or "").strip()
            for r in rows[:2000]:
                if isinstance(r, dict):
                    n = to_number(r.get(fld))
                    if n is not None:
                        out.append(n)
            return out

        merged_params: dict[str, Any] = dict(self._py_params)
        if extra_vars:
            merged_params.update(extra_vars)

        safe_env: dict[str, Any] = {
            "abs": abs, "round": round, "min": min, "max": max, "sum": _safe_sum, "nsum": _py_nsum, "len": len,
            "int": _safe_int, "float": float, "str": str, "bool": bool,
            "list": list, "tuple": tuple, "dict": dict, "set": set,
            "sorted": sorted, "reversed": reversed, "enumerate": enumerate, "zip": zip,
            "map": map, "filter": filter, "any": any, "all": all, "range": _safe_range, "divmod": divmod,
            "isinstance": isinstance,
            "ValueError": ValueError, "ZeroDivisionError": ZeroDivisionError, "TypeError": TypeError,
            "KeyError": KeyError, "IndexError": IndexError, "Exception": Exception,
            "math": _SAFE_MATH, "statistics": _SAFE_STATS, "stats": _SAFE_STATS,
            "date": date, "datetime": datetime, "timedelta": timedelta,
            "Decimal": _safe_decimal, "Counter": Counter, "defaultdict": defaultdict,
            "cell": _py_cell, "raw": _py_raw, "rng": _py_rng, "nums": _py_nums,
            "ds": _py_ds, "col": _py_col,
            "params": dict(merged_params),
            "param": lambda k, default=None: merged_params.get(str(k), default),
            "row": lambda: self._cur_row + 1,
            "rmb": lambda v: number_to_rmb_upper(to_number(v) or 0.0),
            "num": lambda v, default=0.0: (to_number(v) if to_number(v) is not None else default),
            "_py_tick": _py_tick, "_py_enter": _py_enter, "_py_exit": _py_exit,
            "_py_iter": _py_iter, "_py_pow": _py_pow, "_py_mul": _py_mul,
            "_py_add": _py_add, "_py_mod": _py_mod, "_py_check_fspec": _py_check_fspec,
            "_py_safe_str_call": _py_safe_str_call,
            "_py_guard_lambda": _py_guard_lambda,
            "_py_safe_build_seq": _py_safe_build_seq,
        }

        # 注入合法多变量输入到顶层命名空间（不覆盖内置函数与保留名）
        for pk, pv in merged_params.items():
            ks = str(pk or "").strip()
            if ks.isidentifier() and not ks.startswith("_") and "__" not in ks and ks not in safe_env and ks not in _PY_FORBIDDEN_NAMES:
                safe_env[ks] = pv

        # 注入参数化归一化槽位对应的单元格数值
        for idx, ref_nm in enumerate(slot_refs):
            try:
                safe_env[f"_py_c{idx}"] = _py_cell(ref_nm)
            except Exception:
                safe_env[f"_py_c{idx}"] = ""

        # 兜底注入其余未归一化但直接引用的裸单元格坐标
        for nm in loaded_names:
            if nm in safe_env or nm in assigned_names:
                continue
            if CELL_REF_RE.fullmatch(nm.upper()):
                try:
                    safe_env[nm] = _py_cell(nm)
                except Exception:
                    pass

        safe_env["__builtins__"] = {}
        exec(compiled, safe_env)

        if "result" in safe_env:
            res = safe_env["result"]
        elif "_py_tail_val" in safe_env:
            res = safe_env["_py_tail_val"]
        else:
            res = ""
        if callable(res):
            raise ValueError("Python 公式不能直接返回函数对象，请调用函数并返回计算结果")
        if isinstance(res, str) and len(res) > _PY_MAX_STR_LEN:
            raise ValueError(f"Python 公式返回文本长度超出安全上限 ({_PY_MAX_STR_LEN})")
        if isinstance(res, (list, tuple, set, dict)) and len(res) > _PY_MAX_CONTAINER_LEN:
            raise ValueError(f"Python 公式返回集合超出安全上限 ({_PY_MAX_CONTAINER_LEN})")
        if isinstance(res, Decimal):
            if res == res.to_integral_value():
                return int(res)
            return float(res)
        if isinstance(res, float):
            if not math.isfinite(res):
                return "Inf" if math.isinf(res) else "NaN"
            if abs(res - round(res)) < 1e-12:
                return int(round(res))
        return res

    def evaluate_formula(self, formula: str, cur_row: int = 0) -> Any:
        self.last_error = ""
        if not isinstance(formula, str) or not formula.startswith("="):
            return formula
        self._cur_row = cur_row
        body = formula[1:].strip()
        try:
            # 支持 =PY(...) / =PYTHON(...) / =PY: <语句> 安全沙箱 Python 公式
            m_py_call = re.match(r"^(?:PY|PYTHON)\s*\((.*)\)\s*$", body, re.IGNORECASE | re.DOTALL)
            if m_py_call:
                return self._eval_python_formula(m_py_call.group(1))
            m_py_colon = re.match(r"^(?:PY|PYTHON)\s*:\s*(.+)$", body, re.IGNORECASE | re.DOTALL)
            if m_py_colon:
                return self._eval_python_formula(m_py_colon.group(1))
            return self.evaluate_expr(body)
        except Exception as exc:
            self.last_error = f"{type(exc).__name__}: {exc}"
            from backend.services.runtime_log import get_runtime_logger
            get_runtime_logger().log_throttled(f"report:formula:{body[:80]}", "WARNING", "formula", "eval_error", f"报表公式求值失败：{body[:120]}", cooldown_sec=60.0, exc=exc)
            return "#ERR"


_SAFE_MATH = SimpleNamespace(
    pi=math.pi, e=math.e, sqrt=math.sqrt, pow=math.pow, fabs=math.fabs,
    ceil=math.ceil, floor=math.floor, trunc=math.trunc, exp=math.exp,
    log=math.log, log10=math.log10, log2=math.log2,
    sin=math.sin, cos=math.cos, tan=math.tan, radians=math.radians, degrees=math.degrees,
    hypot=math.hypot, isnan=math.isnan, isinf=math.isinf,
)
_SAFE_STATS = SimpleNamespace(
    mean=statistics.mean,
    median=statistics.median,
    stdev=lambda xs: statistics.stdev(xs) if len(xs) >= 2 else 0.0,
    pstdev=lambda xs: statistics.pstdev(xs) if xs else 0.0,
    variance=lambda xs: statistics.variance(xs) if len(xs) >= 2 else 0.0,
    pvariance=lambda xs: statistics.pvariance(xs) if xs else 0.0,
)

_PY_ALLOWED_NODES = (
    ast.Module, ast.Expr, ast.Assign, ast.AugAssign, ast.If, ast.For, ast.While,
    ast.FunctionDef, ast.arguments, ast.arg, ast.Return, ast.Lambda,
    ast.Try, ast.ExceptHandler, ast.Raise, ast.Delete, ast.NamedExpr, ast.Starred, ast.Del,
    ast.Break, ast.Continue, ast.Pass,
    ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare, ast.IfExp,
    ast.Call, ast.Name, ast.Load, ast.Store, ast.Constant,
    ast.List, ast.Tuple, ast.Set, ast.Dict, ast.Subscript, ast.Slice,
    ast.Attribute, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp,
    ast.comprehension, ast.JoinedStr, ast.FormattedValue,
    ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow,
    ast.UAdd, ast.USub, ast.Not, ast.And, ast.Or,
    ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.In, ast.NotIn, ast.Is, ast.IsNot,
    ast.keyword,
)
_PY_FORBIDDEN_NAMES = frozenset({
    "open", "exec", "eval", "compile", "__import__", "getattr", "setattr",
    "delattr", "vars", "dir", "globals", "locals", "input", "breakpoint",
    "memoryview", "type", "object", "super", "classmethod", "staticmethod",
    "property", "help", "exit", "quit",
})
_PY_MAX_STEPS = 10000
_PY_MAX_RECURSION = 32
_PY_MAX_SECONDS = 0.25
_PY_MAX_SEQ_LEN = 10000
_PY_MAX_STR_LEN = 20000
_PY_MAX_CONTAINER_LEN = 2000
_PY_BARE_UPPER_REF_RE = re.compile(r"\b([A-Z]{1,3}\d+)\b")
_PY_STR_SPLIT_RE = re.compile(r'("""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\')')


def _normalize_py_bare_refs(src: str) -> tuple[str, tuple[str, ...]]:
    """将不在字符串字面量与赋值左侧的大写裸单元格坐标（如 A2/B2）参数化为槽位 _py_c0/_py_c1，
    让明细展开的数千行公式共享同一份编译字节码缓存（命中率 99.9%）。
    """
    # 若包含函数定义、自定义赋值或已含内部槽位前缀则跳过文本级归一化，交由原码缓存
    if "_py_c" in src or not _PY_BARE_UPPER_REF_RE.search(src):
        return src, ()
    if "def " in src:
        return src, ()
    # 若存在大写坐标作为赋值目标（如 A1 = 10），跳过归一化
    if re.search(r"\b[A-Z]{1,3}\d+\s*=(?!=)", src):
        return src, ()

    slot_map: dict[str, int] = {}
    slot_refs: list[str] = []
    parts = _PY_STR_SPLIT_RE.split(src)
    for i in range(0, len(parts), 2):
        def _repl(m: re.Match[str]) -> str:
            tok = m.group(1)
            idx = slot_map.get(tok)
            if idx is None:
                idx = len(slot_refs)
                slot_map[tok] = idx
                slot_refs.append(tok)
            return f"_py_c{idx}"

        parts[i] = _PY_BARE_UPPER_REF_RE.sub(_repl, parts[i])
    return "".join(parts), tuple(slot_refs)


class _PyFormulaGuardTransformer(ast.NodeTransformer):
    """编译期安全守卫插桩：对循环、递归函数、推导式、幂运算、序列乘法与字符串放大方法注入运行时守卫。"""

    def visit_For(self, node: ast.For) -> ast.AST:
        self.generic_visit(node)
        tick_stmt = ast.Expr(
            value=ast.Call(func=ast.Name(id="_py_tick", ctx=ast.Load()), args=[], keywords=[])
        )
        node.body = [tick_stmt] + list(node.body)
        return node

    def visit_While(self, node: ast.While) -> ast.AST:
        self.generic_visit(node)
        tick_stmt = ast.Expr(
            value=ast.Call(func=ast.Name(id="_py_tick", ctx=ast.Load()), args=[], keywords=[])
        )
        node.body = [tick_stmt] + list(node.body)
        return node

    def visit_FunctionDef(self, node: ast.FunctionDef) -> ast.AST:
        self.generic_visit(node)
        enter_stmt = ast.Expr(
            value=ast.Call(func=ast.Name(id="_py_enter", ctx=ast.Load()), args=[], keywords=[])
        )
        exit_stmt = ast.Expr(
            value=ast.Call(func=ast.Name(id="_py_exit", ctx=ast.Load()), args=[], keywords=[])
        )
        wrapped = ast.Try(
            body=[enter_stmt] + list(node.body),
            handlers=[],
            orelse=[],
            finalbody=[exit_stmt],
        )
        node.body = [wrapped]
        return node

    def visit_comprehension(self, node: ast.comprehension) -> ast.AST:
        self.generic_visit(node)
        node.iter = ast.Call(
            func=ast.Name(id="_py_iter", ctx=ast.Load()),
            args=[node.iter],
            keywords=[],
        )
        return node

    def visit_Lambda(self, node: ast.Lambda) -> ast.AST:
        self.generic_visit(node)
        return ast.Call(
            func=ast.Name(id="_py_guard_lambda", ctx=ast.Load()),
            args=[node],
            keywords=[],
        )

    _GUARDED_STR_METHODS = (
        "replace", "join", "format", "format_map", "translate",
        "ljust", "rjust", "center", "zfill", "expandtabs", "extend",
    )

    def visit_Call(self, node: ast.Call) -> ast.AST:
        if isinstance(node.func, ast.Attribute) and node.func.attr in self._GUARDED_STR_METHODS:
            # 先递归处理 value 与 args/keywords，避免把 node.func 误判为裸绑定方法引用
            val = self.visit(node.func.value)
            new_args = [self.visit(a) for a in node.args]
            new_kws = [self.visit(kw) for kw in node.keywords]
            return ast.Call(
                func=ast.Name(id="_py_safe_str_call", ctx=ast.Load()),
                args=[val, ast.Constant(value=node.func.attr)] + new_args,
                keywords=new_kws,
            )
        self.generic_visit(node)
        return node

    def visit_Attribute(self, node: ast.Attribute) -> ast.AST:
        if node.attr in self._GUARDED_STR_METHODS:
            raise PermissionError(f"Python 公式沙箱禁止将受控方法 {node.attr} 脱离调用单独引用")
        if node.attr == "elements":
            raise PermissionError("Python 公式沙箱禁止调用 Counter.elements() 以防巨量展开 DoS")
        self.generic_visit(node)
        return node

    def _wrap_starred_seq(self, node: ast.List | ast.Tuple | ast.Set, kind: str) -> ast.AST:
        if not any(isinstance(e, ast.Starred) for e in node.elts):
            self.generic_visit(node)
            return node
        spec_elts: list[ast.expr] = []
        for e in node.elts:
            if isinstance(e, ast.Starred):
                spec_elts.append(
                    ast.Tuple(elts=[ast.Constant(value=True), self.visit(e.value)], ctx=ast.Load())
                )
            else:
                spec_elts.append(
                    ast.Tuple(elts=[ast.Constant(value=False), self.visit(e)], ctx=ast.Load())
                )
        return ast.Call(
            func=ast.Name(id="_py_safe_build_seq", ctx=ast.Load()),
            args=[ast.Constant(value=kind), ast.List(elts=spec_elts, ctx=ast.Load())],
            keywords=[],
        )

    def visit_List(self, node: ast.List) -> ast.AST:
        if isinstance(node.ctx, ast.Load):
            return self._wrap_starred_seq(node, "list")
        self.generic_visit(node)
        return node

    def visit_Tuple(self, node: ast.Tuple) -> ast.AST:
        if isinstance(node.ctx, ast.Load):
            return self._wrap_starred_seq(node, "tuple")
        self.generic_visit(node)
        return node

    def visit_Set(self, node: ast.Set) -> ast.AST:
        return self._wrap_starred_seq(node, "set")

    def visit_AugAssign(self, node: ast.AugAssign) -> ast.AST:
        self.generic_visit(node)
        op_map = {ast.Pow: "_py_pow", ast.Mult: "_py_mul", ast.Add: "_py_add", ast.Mod: "_py_mod"}
        helper = op_map.get(type(node.op))
        if helper:
            load_target = copy.deepcopy(node.target)
            if isinstance(load_target, (ast.Name, ast.Attribute, ast.Subscript)):
                load_target.ctx = ast.Load()
            return ast.Assign(
                targets=[node.target],
                value=ast.Call(func=ast.Name(id=helper, ctx=ast.Load()), args=[load_target, node.value], keywords=[]),
            )
        return node

    def visit_FormattedValue(self, node: ast.FormattedValue) -> ast.AST:
        self.generic_visit(node)
        if node.format_spec is not None:
            for sub in ast.walk(node.format_spec):
                if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
                    if any(int(n) > _PY_MAX_STR_LEN for n in re.findall(r"\d+", sub.value)):
                        raise ValueError(f"Python 公式 f-string 格式化宽度超出安全上限 ({_PY_MAX_STR_LEN})")
            # 对包含动态变量的 format_spec 注入运行期宽度检查
            if any(isinstance(sub, ast.FormattedValue) for sub in ast.walk(node.format_spec)):
                node.format_spec = ast.JoinedStr(
                    values=[
                        ast.FormattedValue(
                            value=ast.Call(
                                func=ast.Name(id="_py_check_fspec", ctx=ast.Load()),
                                args=[node.format_spec],
                                keywords=[],
                            ),
                            conversion=-1,
                            format_spec=None,
                        )
                    ]
                )
        return node

    def visit_BinOp(self, node: ast.BinOp) -> ast.AST:
        self.generic_visit(node)
        op_map = {ast.Pow: "_py_pow", ast.Mult: "_py_mul", ast.Add: "_py_add", ast.Mod: "_py_mod"}
        helper = op_map.get(type(node.op))
        if helper:
            return ast.Call(
                func=ast.Name(id=helper, ctx=ast.Load()),
                args=[node.left, node.right],
                keywords=[],
            )
        return node


@functools.lru_cache(maxsize=512)
def _compile_py_formula_cached(src: str, slot_count: int = 0) -> tuple[Any, frozenset[str], frozenset[str]]:
    """带 LRU 缓存的 Python 公式 AST 安全校验、守卫插桩与字节码编译。"""
    tree = ast.parse(src, mode="exec")
    assigned_names: set[str] = set()
    loaded_names: set[str] = set()
    allowed_slots = {f"_py_c{i}" for i in range(slot_count)}

    for node in ast.walk(tree):
        if not isinstance(node, _PY_ALLOWED_NODES):
            raise PermissionError(f"Python 公式沙箱禁止语法节点: {type(node).__name__}")
        if isinstance(node, ast.FunctionDef):
            if node.name.startswith("_") or "__" in node.name or node.name in _PY_FORBIDDEN_NAMES:
                raise PermissionError(f"Python 公式沙箱禁止函数名: {node.name}")
            assigned_names.add(node.name)
        elif isinstance(node, ast.arg):
            if node.arg.startswith("_") or "__" in node.arg or node.arg in _PY_FORBIDDEN_NAMES:
                raise PermissionError(f"Python 公式沙箱禁止参数名: {node.arg}")
            assigned_names.add(node.arg)
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("_") or "__" in node.attr:
                raise PermissionError(f"Python 公式沙箱禁止访问私有/魔术属性: {node.attr}")
        elif isinstance(node, ast.Name):
            if node.id in allowed_slots and isinstance(node.ctx, ast.Load):
                continue
            if node.id.startswith("_") or "__" in node.id or node.id in _PY_FORBIDDEN_NAMES:
                raise PermissionError(f"Python 公式沙箱禁止访问标识符: {node.id}")
            if isinstance(node.ctx, ast.Store):
                assigned_names.add(node.id)
            elif isinstance(node.ctx, ast.Load):
                loaded_names.add(node.id)

    # 若最后一条语句是独立表达式，自动捕获为返回结果
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        tail_expr = tree.body[-1]
        assert isinstance(tail_expr, ast.Expr)
        tree.body[-1] = ast.Assign(
            targets=[ast.Name(id="_py_tail_val", ctx=ast.Store())],
            value=tail_expr.value,
        )

    # 白名单与私有属性检查完成后再插桩内部安全守卫
    tree = _PyFormulaGuardTransformer().visit(tree)
    ast.fix_missing_locations(tree)
    compiled = compile(tree, "<report_py_formula>", "exec")
    return compiled, frozenset(loaded_names), frozenset(assigned_names)


def format_custom_excel_value(val: Any, fmt_str: str) -> str:
    """按类 Excel 自定义数字/日期格式串格式化数值（支持 #,##0.00 / 0.0% / 0.0"万元" / yyyy-mm-dd）。"""
    f = (fmt_str or "").strip()
    if not f or f.lower() == "general":
        return "" if val is None else str(val)
    fl = f.lower()
    if any(tok in fl for tok in ("yyyy", "mm", "dd")):
        d = _parse_date(val)
        if d:
            out = fl.replace("yyyy", f"{d.year:04d}").replace("mm", f"{d.month:02d}").replace("dd", f"{d.day:02d}")
            return out
        return "" if val is None else str(val)
    n = to_number(val)
    if n is None:
        return "" if val is None else str(val)
    # 拆出前缀与后缀字面量（支持引号包裹如 "万元"、"元" 或货币符号 ¥/$）
    prefix = ""
    suffix = ""
    core = f
    m_pre = re.match(r'^(?:"([^"]*)"|([¥$€£]))', core)
    if m_pre:
        prefix = m_pre.group(1) or m_pre.group(2) or ""
        core = core[m_pre.end() :]
    m_suf = re.search(r'(?:"([^"]*)"|(%))$', core)
    is_pct = False
    if m_suf:
        if m_suf.group(2) == "%":
            is_pct = True
            suffix = "%"
        else:
            suffix = m_suf.group(1) or ""
        core = core[: m_suf.start()]
    num_use = n * 100.0 if (is_pct and abs(n) <= 1.0) else n
    use_comma = "," in core
    decimals = 0
    if "." in core:
        dec_part = core.split(".", 1)[1]
        decimals = sum(1 for ch in dec_part if ch in ("0", "#"))
    formatted = f"{num_use:,.{decimals}f}" if use_comma else f"{num_use:.{decimals}f}"
    return f"{prefix}{formatted}{suffix}"


def check_conditional_rule(value: Any, operator_name: str, target: Any) -> bool:
    raw_op = (operator_name or "").strip().lower()
    op_alias = {
        ">": "gt", ">=": "gte", "<": "lt", "<=": "lte",
        "=": "eq", "==": "eq", "!=": "neq", "<>": "neq",
    }
    op = op_alias.get(raw_op, raw_op)
    vn = to_number(value)
    tn = to_number(target)
    if op == "contains":
        return str(target) in str(value or "")
    if op == "not_contains":
        return str(target) not in str(value or "")
    if op == "between" and vn is not None:
        parts = [to_number(x.strip()) for x in str(target or "").split(",")]
        if len(parts) >= 2 and parts[0] is not None and parts[1] is not None:
            return min(parts[0], parts[1]) <= vn <= max(parts[0], parts[1])
        return False
    if vn is not None and tn is not None:
        return {"gt": vn > tn, "gte": vn >= tn, "lt": vn < tn, "lte": vn <= tn, "eq": vn == tn, "neq": vn != tn}.get(op, False)
    vs, ts = str(value or ""), str(target or "")
    return {"eq": vs == ts, "neq": vs != ts}.get(op, False)


# 向后兼容别名（防旧代码引用 rmb_upper）
rmb_upper = number_to_rmb_upper
