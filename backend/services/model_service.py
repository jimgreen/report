"""业务语义模型服务：字段语义规范化、可视化多表 ER JOIN 编译与全站 Schema 断链体检/增量同步。"""

from __future__ import annotations

import json
import re
from typing import Any

from backend.db import get_meta_conn, now_iso
from backend.services.datasource_service import IDENT_RE, execute_dataset_by_code

_EXPR_REF_RE = re.compile(r"#\{([a-zA-Z0-9_]+)\.(?:(?:first|group|across|sum|avg|max|min|count|rmb)\()?([a-zA-Z0-9_]+)\)?\}")


def normalize_field_meta(raw: Any) -> dict[str, dict[str, Any]]:
    """标准化字段语义字典 `{field: {label, role, agg, format, unit, dictCode, filterType}}`。"""
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        fname = str(k or "").strip()
        if not fname or not isinstance(v, dict):
            continue
        out[fname] = {
            "label": str(v.get("label") or fname).strip(),
            "role": str(v.get("role") or "dim").strip(),
            "agg": str(v.get("agg") or "sum").strip(),
            "format": str(v.get("format") or "text").strip(),
            "unit": str(v.get("unit") or "").strip(),
            "dictCode": str(v.get("dictCode") or "").strip(),
            "filterType": str(v.get("filterType") or "select").strip(),
            "maskRule": str(v.get("maskRule") or "none").strip(),
        }
    return out


def build_er_join_sql(model_spec: dict[str, Any]) -> str:
    """根据可视化多表 ER 模型定义编译安全只读 SQL（支持主表 + 多表 JOIN + 列别名与聚合）。"""
    base_table = str(model_spec.get("baseTable") or model_spec.get("table") or "").strip()
    if not IDENT_RE.match(base_table):
        raise ValueError("主表名称非法或为空")
    base_alias = str(model_spec.get("baseAlias") or "t0").strip()
    if not IDENT_RE.match(base_alias):
        base_alias = "t0"

    joins = model_spec.get("joins") or []
    join_clauses: list[str] = []
    valid_aliases: set[str] = {base_alias, base_table}
    for idx, j in enumerate(joins):
        if not isinstance(j, dict):
            continue
        jtbl = str(j.get("table") or "").strip()
        if not IDENT_RE.match(jtbl):
            raise ValueError(f"关联表名非法: {jtbl}")
        jalias = str(j.get("alias") or f"t{idx + 1}").strip()
        if not IDENT_RE.match(jalias):
            jalias = f"t{idx + 1}"
        jtype = str(j.get("joinType") or "LEFT").upper()
        if jtype not in ("LEFT", "INNER", "RIGHT"):
            jtype = "LEFT"
        lalias = str(j.get("leftAlias") or base_alias).strip()
        lcol = str(j.get("leftCol") or "").strip()
        rcol = str(j.get("rightCol") or "").strip()
        if not (IDENT_RE.match(lalias) and IDENT_RE.match(lcol) and IDENT_RE.match(rcol)):
            raise ValueError("关联条件字段或别名非法")
        valid_aliases.add(jalias)
        valid_aliases.add(jtbl)
        join_clauses.append(f"{jtype} JOIN {jtbl} AS {jalias} ON {lalias}.{lcol} = {jalias}.{rcol}")

    cols = model_spec.get("columns") or []
    select_parts: list[str] = []
    group_parts: list[str] = []
    has_agg = False
    valid_aggs = {"SUM", "AVG", "COUNT", "MAX", "MIN"}
    for c in cols:
        if isinstance(c, str):
            col_name = c.strip()
            if IDENT_RE.match(col_name):
                ref = f"{base_alias}.{col_name}"
                select_parts.append(ref)
                group_parts.append(ref)
            continue
        if not isinstance(c, dict):
            continue
        tbl_alias = str(c.get("tableAlias") or base_alias).strip()
        col_name = str(c.get("column") or "").strip()
        if not (IDENT_RE.match(tbl_alias) and tbl_alias in valid_aliases and (col_name == "*" or IDENT_RE.match(col_name))):
            continue
        agg = str(c.get("agg") or "").upper().strip()
        alias = str(c.get("alias") or "").strip()
        ref = "*" if col_name == "*" else f"{tbl_alias}.{col_name}"
        if agg in valid_aggs:
            has_agg = True
            expr = f"ROUND({agg}({ref}), 2)" if agg in ("SUM", "AVG") else f"{agg}({ref})"
            out_alias = alias if (alias and IDENT_RE.match(alias)) else f"{agg.lower()}_{col_name if col_name != '*' else 'rows'}"
            select_parts.append(f"{expr} AS {out_alias}")
        else:
            if ref != "*":
                group_parts.append(ref)
            if alias and IDENT_RE.match(alias) and alias != col_name:
                select_parts.append(f"{ref} AS {alias}")
            else:
                select_parts.append(ref)

    if not select_parts:
        select_parts = [f"{base_alias}.*"]

    sql = f"SELECT {', '.join(select_parts)} FROM {base_table} AS {base_alias}"
    if join_clauses:
        sql += " " + " ".join(join_clauses)
    if has_agg and group_parts:
        sql += " GROUP BY " + ", ".join(group_parts)

    order_by = str(model_spec.get("orderBy") or "").strip()
    if order_by:
        if "." in order_by:
            oa, oc = order_by.split(".", 1)
            if IDENT_RE.match(oa) and oa in valid_aliases and IDENT_RE.match(oc):
                odir = "DESC" if str(model_spec.get("orderDir") or "ASC").upper() == "DESC" else "ASC"
                sql += f" ORDER BY {oa}.{oc} {odir}"
        elif IDENT_RE.match(order_by):
            odir = "DESC" if str(model_spec.get("orderDir") or "ASC").upper() == "DESC" else "ASC"
            sql += f" ORDER BY {order_by} {odir}"

    limit = max(1, min(5000, int(model_spec.get("limit") or 500)))
    sql += f" LIMIT {limit}"
    return sql


def _scan_report_field_refs(cfg: dict[str, Any]) -> dict[str, set[str]]:
    refs: dict[str, set[str]] = {}
    for sh in cfg.get("sheets") or []:
        for cell in (sh.get("cells") or {}).values():
            val = str(cell.get("value") or "")
            for m in _EXPR_REF_RE.finditer(val):
                ds, fn = m.group(1), m.group(2)
                if ds.startswith("_") or ds == "param" or fn in ("sum", "avg", "max", "min", "count", "rmb", "first", "group", "across"):
                    continue
                refs.setdefault(ds, set()).add(fn)
        for ch in sh.get("charts") or []:
            ds = str(ch.get("datasetCode") or "").strip()
            if not ds:
                continue
            for k in ("xField", "yField"):
                if ch.get(k):
                    refs.setdefault(ds, set()).add(str(ch[k]))
    return refs


def _scan_dashboard_field_refs(cfg: dict[str, Any]) -> dict[str, set[str]]:
    refs: dict[str, set[str]] = {}
    all_w = list(cfg.get("widgets") or [])
    for pg in cfg.get("pages") or []:
        all_w.extend(pg.get("widgets") or [])
    for w in all_w:
        dc = w.get("dataConfig") or {}
        ds = str(dc.get("datasetCode") or w.get("datasetCode") or "").strip()
        if not ds:
            continue
        for k in ("xField", "yField", "yField2", "valueField"):
            if dc.get(k):
                refs.setdefault(ds, set()).add(str(dc[k]))
        for col in dc.get("columns") or []:
            if col:
                refs.setdefault(ds, set()).add(str(col))
    return refs


def _scan_document_field_refs(cfg: dict[str, Any]) -> dict[str, set[str]]:
    refs: dict[str, set[str]] = {}
    for blk in cfg.get("blocks") or []:
        ds = str(blk.get("datasetCode") or "").strip()
        if ds:
            for k in ("xField", "yField", "valueField", "field"):
                if blk.get(k):
                    refs.setdefault(ds, set()).add(str(blk[k]))
            for col in blk.get("columns") or []:
                if isinstance(col, dict) and col.get("field"):
                    refs.setdefault(ds, set()).add(str(col["field"]))
                elif isinstance(col, str) and col:
                    refs.setdefault(ds, set()).add(col)
        for key in ("text", "title", "subtitle", "expr"):
            v = str(blk.get(key) or "")
            for m in _EXPR_REF_RE.finditer(v):
                mds, fn = m.group(1), m.group(2)
                if not mds.startswith("_") and mds != "param":
                    refs.setdefault(mds, set()).add(fn)
    return refs


def inspect_schema_drift(dataset_code: str | None = None) -> dict[str, Any]:
    """扫描所有数据集实时字段与表单/大屏/文档模板字段绑定差异（断链与新增列）。"""
    with get_meta_conn() as conn:
        if dataset_code:
            ds_rows = conn.execute("SELECT * FROM datasets WHERE code = ?", (dataset_code,)).fetchall()
        else:
            ds_rows = conn.execute("SELECT * FROM datasets ORDER BY id").fetchall()
        rep_rows = conn.execute("SELECT id, name, code, config_json FROM reports ORDER BY id").fetchall()
        dash_rows = conn.execute("SELECT id, name, code, config_json FROM dashboards ORDER BY id").fetchall()
        doc_rows = conn.execute("SELECT id, name, code, config_json FROM documents ORDER BY id").fetchall()

    live_fields: dict[str, list[str]] = {}
    stored_fields: dict[str, list[str]] = {}
    dataset_diffs: list[dict[str, Any]] = []
    for ds in ds_rows:
        code = ds["code"]
        old_f = [str(x) for x in json.loads(ds["fields_json"] or "[]") if x]
        stored_fields[code] = old_f
        try:
            res = execute_dataset_by_code(code, runtime_params={}, limit=20, use_cache=False)
            cur_f = [str(x) for x in (res.get("fields") or []) if x]
        except Exception:
            cur_f = old_f
        live_fields[code] = cur_f
        added = [f for f in cur_f if f not in old_f]
        removed = [f for f in old_f if f not in cur_f]
        dataset_diffs.append({
            "code": code,
            "name": ds["name"],
            "live_fields": cur_f,
            "stored_fields": old_f,
            "added_fields": added,
            "removed_fields": removed,
        })

    items: list[dict[str, Any]] = []
    def _collect(ttype: str, rows: list[Any], scanner: Any) -> None:
        for r in rows:
            cfg = json.loads(r["config_json"] or "{}")
            refs = scanner(cfg)
            for ds_c, used in refs.items():
                if ds_c not in live_fields:
                    continue
                cur_set = set(live_fields[ds_c])
                missing = sorted(f for f in used if f not in cur_set)
                unmapped = sorted(f for f in live_fields[ds_c] if f not in used)
                if missing or unmapped:
                    items.append({
                        "target_type": ttype,
                        "target_id": r["id"],
                        "target_name": r["name"],
                        "target_code": r["code"],
                        "dataset_code": ds_c,
                        "used_fields": sorted(used),
                        "live_fields": live_fields[ds_c],
                        "missing_fields": missing,
                        "new_fields": unmapped,
                    })

    _collect("report", rep_rows, _scan_report_field_refs)
    _collect("dashboard", dash_rows, _scan_dashboard_field_refs)
    _collect("document", doc_rows, _scan_document_field_refs)

    broken_count = sum(1 for it in items if it["missing_fields"])
    return {"datasets": dataset_diffs, "templates": items, "broken_count": broken_count}


def apply_schema_sync(
    target_type: str,
    target_id: int,
    dataset_code: str,
    renames: dict[str, str] | None = None,
    append_fields: list[str] | None = None,
) -> dict[str, Any]:
    """对指定模板执行 Schema 断链字段改名映射或向明细表/表格块增量追加新字段（自动保存版本快照）。"""
    tbl_map = {"report": "reports", "dashboard": "dashboards", "document": "documents"}
    if target_type not in tbl_map:
        raise ValueError(f"不支持的模板类型: {target_type}")
    tbl = tbl_map[target_type]
    ren = {str(k).strip(): str(v).strip() for k, v in (renames or {}).items() if str(k).strip() and str(v).strip()}
    add_list = [str(f).strip() for f in (append_fields or []) if str(f).strip()]
    ts = now_iso()

    with get_meta_conn() as conn:
        row = conn.execute(f"SELECT * FROM {tbl} WHERE id = ?", (target_id,)).fetchone()
        if not row:
            raise ValueError("模板不存在")
        ds_row = conn.execute("SELECT field_meta_json FROM datasets WHERE code = ?", (dataset_code,)).fetchone()
        fmeta = normalize_field_meta(json.loads(ds_row["field_meta_json"] or "{}")) if ds_row else {}
        cfg = json.loads(row["config_json"] or "{}")

        # 保存修订前快照
        ver_row = conn.execute(
            "SELECT COALESCE(MAX(version_no), 0) AS mv FROM versions WHERE target_type = ? AND target_id = ?",
            (target_type, target_id),
        ).fetchone()
        next_ver = int(ver_row["mv"] or 0) + 1
        conn.execute(
            "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (target_type, target_id, next_ver, row["name"], f"Schema 同步前自动备份 ({dataset_code})", row["config_json"], ts),
        )

        changed = 0
        if target_type == "report":
            for sh in cfg.get("sheets") or []:
                cells = sh.get("cells") or {}
                for old_f, new_f in ren.items():
                    pat = re.compile(rf"(#\{{{re.escape(dataset_code)}\.(?:first\(|group\(|across\()?)({re.escape(old_f)})(\)?\}})")
                    for cell in cells.values():
                        val = str(cell.get("value") or "")
                        if pat.search(val):
                            cell["value"] = pat.sub(rf"\g<1>{new_f}\g<3>", val)
                            changed += 1
                for ch in sh.get("charts") or []:
                    if ch.get("datasetCode") == dataset_code:
                        for k in ("xField", "yField"):
                            if ch.get(k) in ren:
                                ch[k] = ren[ch[k]]
                                changed += 1
                if add_list:
                    # 在首张包含该数据集明细表达式的行尾追加新列
                    data_row_idx = None
                    max_col = -1
                    for k, cell in cells.items():
                        val = str(cell.get("value") or "")
                        if f"#{{{dataset_code}." in val:
                            r, c = map(int, k.split(","))
                            if data_row_idx is None:
                                data_row_idx = r
                            if r == data_row_idx and c > max_col:
                                max_col = c
                    if data_row_idx is not None and max_col >= 0:
                        for nf in add_list:
                            max_col += 1
                            lbl = (fmeta.get(nf) or {}).get("label") or nf
                            if data_row_idx > 0:
                                cells[f"{data_row_idx - 1},{max_col}"] = {
                                    "value": lbl,
                                    "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True},
                                }
                            cells[f"{data_row_idx},{max_col}"] = {
                                "value": f"#{{{dataset_code}.{nf}}}",
                                "style": {"border": True},
                            }
                            sh["cols"] = max(int(sh.get("cols") or 8), max_col + 1)
                            changed += 1
        elif target_type == "dashboard":
            all_w = list(cfg.get("widgets") or [])
            for pg in cfg.get("pages") or []:
                all_w.extend(pg.get("widgets") or [])
            for w in all_w:
                dc = w.get("dataConfig") or {}
                if dc.get("datasetCode") != dataset_code:
                    continue
                for k in ("xField", "yField", "yField2", "valueField"):
                    if dc.get(k) in ren:
                        dc[k] = ren[dc[k]]
                        changed += 1
                if isinstance(dc.get("columns"), list):
                    dc["columns"] = [ren.get(c, c) for c in dc["columns"]]
                    if w.get("type") == "table" and add_list:
                        for nf in add_list:
                            if nf not in dc["columns"]:
                                dc["columns"].append(nf)
                                changed += 1
        elif target_type == "document":
            for blk in cfg.get("blocks") or []:
                if blk.get("datasetCode") == dataset_code:
                    for k in ("xField", "yField", "valueField", "field"):
                        if blk.get(k) in ren:
                            blk[k] = ren[blk[k]]
                            changed += 1
                    if isinstance(blk.get("columns"), list):
                        new_cols = []
                        for col in blk["columns"]:
                            if isinstance(col, dict) and col.get("field") in ren:
                                col["field"] = ren[col["field"]]
                                changed += 1
                            elif isinstance(col, str) and col in ren:
                                col = ren[col]
                                changed += 1
                            new_cols.append(col)
                        if blk.get("type") == "table" and add_list:
                            exist = {c["field"] if isinstance(c, dict) else c for c in new_cols}
                            for nf in add_list:
                                if nf not in exist:
                                    lbl = (fmeta.get(nf) or {}).get("label") or nf
                                    new_cols.append({"field": nf, "label": lbl})
                                    changed += 1
                        blk["columns"] = new_cols
                for old_f, new_f in ren.items():
                    pat = re.compile(rf"(#\{{{re.escape(dataset_code)}\.(?:(?:sum|avg|max|min|count|rmb|first)\()?){re.escape(old_f)}(\)?\}})")
                    for k in ("text", "title", "subtitle", "expr"):
                        if isinstance(blk.get(k), str) and pat.search(blk[k]):
                            blk[k] = pat.sub(rf"\g<1>{new_f}\g<2>", blk[k])
                            changed += 1

        conn.execute(
            f"UPDATE {tbl} SET config_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(cfg, ensure_ascii=False), ts, target_id),
        )
    return {"ok": True, "changed": changed, "target_type": target_type, "target_id": target_id}
