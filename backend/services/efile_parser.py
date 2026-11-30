"""电力/SCADA 标准 E 语言数据文件（E 文件，DL/T 890 / CIM-E / D5000）纯 Python 零依赖解析器。

支持特性：
- 自动识别 UTF-8 / UTF-8-SIG / GB18030 / GBK 编码
- 解析文件头声明 `<! ... !>` 与 `//` 行注释
- 解析单文件多表块 `<TableName>` / `<TableName::SubType> ... </...>`
- 解析 `@` 字段定义行、`%` 中文别名/注释行、`#` 数据行（兼容带单/双引号的含空格字段与自动数值转换）
- 支持内存建临时只读 SQLite 视图，供报表/BI 直接用标准 SELECT / JOIN / GROUP BY 查询 E 文件多表
"""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path
from typing import Any

HEADER_RE = re.compile(r"<!\s*(.*?)\s*!>", re.DOTALL)
BLOCK_OPEN_RE = re.compile(r"^<\s*([^/!>\s][^>]*)>\s*$")
BLOCK_CLOSE_RE = re.compile(r"^</\s*([^>\s][^>]*)>\s*$")
TOKEN_RE = re.compile(r"'((?:\\.|[^'])*)'|\"((?:\\.|[^\"])*)\"|(\S+)")
KV_RE = re.compile(r"([A-Za-z0-9_.\-]+)\s*=\s*(?:'([^']*)'|\"([^\"]*)\"|(\S+))")


def decode_efile_bytes(raw: bytes) -> tuple[str, str]:
    """按电力行业常见编码顺序自动无损解码 E 文件字节流，返回 (文本, 编码名)。"""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk"):
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace"), "utf-8-replace"


def read_efile_text(path: str | Path) -> tuple[str, str]:
    """从磁盘读取 E 文件并自动检测编码。"""
    p = Path(path)
    if not p.exists() or not p.is_file():
        raise FileNotFoundError(f"E 文件不存在: {p}")
    return decode_efile_bytes(p.read_bytes())


def _tokenize_e_line(body: str) -> list[str]:
    """拆分 E 文件数据行/列头行，保留单/双引号内的空格内容。"""
    tokens: list[str] = []
    for m in TOKEN_RE.finditer(body):
        if m.group(1) is not None:
            tokens.append(m.group(1))
        elif m.group(2) is not None:
            tokens.append(m.group(2))
        elif m.group(3) is not None:
            tokens.append(m.group(3))
    return tokens


def _coerce_value(raw: str) -> Any:
    """将标准数值字符串转换为 int/float，保留前导零编码（如 '0012'）为字符串。"""
    s = raw.strip()
    if s == "" or s.upper() == "NULL":
        return ""
    if len(s) > 1 and s[0] == "0" and s[1].isdigit():
        return s
    try:
        if "." in s or "e" in s.lower():
            return float(s)
        return int(s)
    except ValueError:
        return s


def _sanitize_sql_name(raw: str, fallback: str) -> str:
    """将表块名/字段名转为安全 SQL 标识符（如 BusLoad::AC -> BusLoad_AC）。"""
    cleaned = re.sub(r"[^a-zA-Z0-9_\u4e00-\u9fff]+", "_", (raw or "").strip()).strip("_")
    if not cleaned:
        return fallback
    if cleaned[0].isdigit():
        cleaned = f"t_{cleaned}"
    return cleaned


def parse_efile_text(text: str) -> dict[str, Any]:
    """解析完整 E 语言文本，返回文件头 meta 与全部表块结构。

    返回结构：
    {
        "meta": {"System": "EMS", ...},
        "tables": [
            {
                "name": "Substation",
                "sql_name": "Substation",
                "attrs": {...},
                "fields": ["id", "name", ...],
                "aliases": ["编号", "厂站名称", ...],
                "rows": [{"id": 1, "name": "...", ...}, ...],
            },
            ...
        ]
    }
    """
    meta: dict[str, str] = {}
    hm = HEADER_RE.search(text or "")
    if hm:
        for km in KV_RE.finditer(hm.group(1)):
            meta[km.group(1)] = km.group(2) if km.group(2) is not None else (km.group(3) if km.group(3) is not None else (km.group(4) or ""))

    tables: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    in_header_comment = False

    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if in_header_comment:
            if "!>" in line:
                in_header_comment = False
            continue
        if line.startswith("<!"):
            if "!>" not in line:
                in_header_comment = True
            continue
        if line.startswith("//"):
            continue

        # 表块关闭标签
        cm = BLOCK_CLOSE_RE.match(line)
        if cm:
            if cur is not None:
                tables.append(cur)
                cur = None
            continue

        # 表块开启标签
        om = BLOCK_OPEN_RE.match(line)
        if om:
            if cur is not None:
                tables.append(cur)
            header_tokens = _tokenize_e_line(om.group(1))
            tname = header_tokens[0] if header_tokens else f"table_{len(tables) + 1}"
            attrs: dict[str, str] = {}
            for km in KV_RE.finditer(om.group(1)):
                attrs[km.group(1)] = km.group(2) if km.group(2) is not None else (km.group(3) if km.group(3) is not None else (km.group(4) or ""))
            cur = {
                "name": tname,
                "sql_name": _sanitize_sql_name(tname, f"table_{len(tables) + 1}"),
                "attrs": attrs,
                "fields": [],
                "aliases": [],
                "rows": [],
            }
            continue

        if cur is None:
            # 容错：无 <Table> 包裹的极简 E 文本自动归入 default_table
            if line[0] in ("@", "%", "#"):
                cur = {
                    "name": "default_table",
                    "sql_name": "default_table",
                    "attrs": {},
                    "fields": [],
                    "aliases": [],
                    "rows": [],
                }
            else:
                continue

        prefix = line[0]
        body = line[1:].strip()
        if prefix == "@":
            tokens = _tokenize_e_line(body)
            # 兼容某些规范以 "@ 序号 字段1 字段2" 或 "@ 字段1 字段2" 书写
            if tokens:
                cur["fields"] = tokens
        elif prefix == "%":
            tokens = _tokenize_e_line(body)
            if tokens:
                cur["aliases"] = tokens
        elif prefix == "#":
            vals = _tokenize_e_line(body)
            if not vals:
                continue
            fields: list[str] = cur["fields"]
            if not fields:
                fields = [f"col_{i + 1}" for i in range(len(vals))]
                cur["fields"] = fields
            # 若数据行比字段多 1 列且首列为纯整数行号（常见 D5000 `# 1 ...` 格式），自动保留或对齐
            if len(vals) == len(fields) + 1 and vals[0].isdigit() and fields[0].lower() not in ("no", "idx", "index", "seq", "id"):
                vals = vals[1:]
            row_dict: dict[str, Any] = {}
            for idx, fname in enumerate(fields):
                row_dict[fname] = _coerce_value(vals[idx]) if idx < len(vals) else ""
            cur["rows"].append(row_dict)

    if cur is not None:
        tables.append(cur)

    return {"meta": meta, "tables": tables}


def query_efile_with_sql(
    parsed: dict[str, Any],
    sql: str,
    bound_params: dict[str, Any],
    limit: int = 2000,
) -> tuple[list[str], list[dict[str, Any]]]:
    """将 E 文件中的全部表块加载至内存只读 SQLite 并执行标准 SELECT / JOIN / GROUP BY 查询。"""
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
            col_seen: set[str] = set()
            for ci, f in enumerate(fields):
                cf = _sanitize_sql_name(f, f"col_{ci + 1}")
                orig = cf
                n = 2
                while cf in col_seen:
                    cf = f"{orig}_{n}"
                    n += 1
                col_seen.add(cf)
                safe_cols.append((f, cf))

            # 推断列类型（REAL/TEXT）以便 SUM/AVG/ORDER BY 数值准确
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
            # 若原始表名含 "::" 等符号，额外用双引号原名建视图方便直接引用
            raw_tname = tbl["name"]
            if raw_tname != tname and '"' not in raw_tname:
                try:
                    conn.execute(f'CREATE VIEW "{raw_tname}" AS SELECT * FROM "{tname}"')
                except sqlite3.OperationalError:
                    pass
        cur = conn.execute(sql, bound_params)
        out_fields = [d[0] for d in (cur.description or [])]
        raw_rows = cur.fetchmany(limit)
        out_rows = [dict(r) for r in raw_rows]
        return out_fields, out_rows
    finally:
        conn.close()


SAMPLE_EFILE_TEXT = """<! System=Report_EMS Version=1.0 Code=UTF-8 Time='2026-11-29 12:00:00' !>
// 电网厂站与母线负荷示范 E 文件
<Substation::Area>
@ id name region voltage_kv capacity_mva status
% 编号 厂站名称 所属区域 电压等级(kV) 装机容量(MVA) 运行状态
# 101 '华东500kV枢纽站' 华东 500 1800 正常
# 102 '华南220kV变电站' 华南 220 960 正常
# 103 '华北500kV特高压站' 华北 500 2400 重载
# 104 '西南水电汇集站' 西南 500 1500 正常
</Substation::Area>

<BusLoad>
@ station_id bus_name active_mw reactive_mvar voltage_pu
% 厂站编号 母线名称 有功负荷(MW) 无功负荷(Mvar) 电压标幺值
# 101 '500kV I母' 1240.5 185.2 1.012
# 102 '220kV II母' 680.8 92.4 0.998
# 103 '500kV 主母线' 2110.3 310.6 0.985
# 104 '500kV 汇集母线' 990.0 120.0 1.005
</BusLoad>
"""
