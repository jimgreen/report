"""结构化版本历史差异对比（Visual Diff）引擎。

面向表单（report）、大屏（dashboard）与动态文档（document）三端模板，
提供单元格级、组件级与文档块级的精确差异检出，供前端可视化分栏对照展示。
"""

from __future__ import annotations

from typing import Any


def _short_val(val: Any, limit: int = 120) -> str:
    if val is None:
        return ""
    s = str(val)
    return s if len(s) <= limit else (s[: limit - 1] + "…")


def _diff_report(old_cfg: dict[str, Any], new_cfg: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    old_sheets = {s.get("name") or f"Sheet{i+1}": s for i, s in enumerate(old_cfg.get("sheets") or [])}
    new_sheets = {s.get("name") or f"Sheet{i+1}": s for i, s in enumerate(new_cfg.get("sheets") or [])}

    for sname in sorted(set(old_sheets) | set(new_sheets)):
        osht = old_sheets.get(sname)
        nsht = new_sheets.get(sname)
        if osht is None:
            items.append({"kind": "added", "path": f"sheet:{sname}", "label": f"新增工作表「{sname}」", "before": "", "after": f"{nsht.get('rows', 0)}×{nsht.get('cols', 0)}"})
            continue
        if nsht is None:
            items.append({"kind": "removed", "path": f"sheet:{sname}", "label": f"删除工作表「{sname}」", "before": f"{osht.get('rows', 0)}×{osht.get('cols', 0)}", "after": ""})
            continue

        ocells = osht.get("cells") or {}
        ncells = nsht.get("cells") or {}
        for ck in sorted(set(ocells) | set(ncells)):
            ov = ocells.get(ck)
            nv = ncells.get(ck)
            if ov == nv:
                continue
            ov_txt = _short_val(ov.get("value") if isinstance(ov, dict) else ov)
            nv_txt = _short_val(nv.get("value") if isinstance(nv, dict) else nv)
            if ov is None:
                items.append({"kind": "added", "path": f"{sname}!{ck}", "label": f"工作表「{sname}」单元格 ({ck}) 新增", "before": "", "after": nv_txt})
            elif nv is None:
                items.append({"kind": "removed", "path": f"{sname}!{ck}", "label": f"工作表「{sname}」单元格 ({ck}) 清空", "before": ov_txt, "after": ""})
            else:
                items.append({"kind": "modified", "path": f"{sname}!{ck}", "label": f"工作表「{sname}」单元格 ({ck}) 变更", "before": ov_txt, "after": nv_txt})
            if len(items) >= 200:
                return items
    return items


def _collect_dashboard_widgets(cfg: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    pages = cfg.get("pages") or []
    if pages:
        for pi, pg in enumerate(pages):
            for wi, w in enumerate(pg.get("widgets") or []):
                wid = str(w.get("id") or f"p{pi}_w{wi}")
                out[wid] = {"_page": pg.get("name") or f"页{pi+1}", **w}
    else:
        for wi, w in enumerate(cfg.get("widgets") or []):
            wid = str(w.get("id") or f"w{wi}")
            out[wid] = {"_page": "主画布", **w}
    return out


def _diff_dashboard(old_cfg: dict[str, Any], new_cfg: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    ow_map = _collect_dashboard_widgets(old_cfg)
    nw_map = _collect_dashboard_widgets(new_cfg)
    for wid in sorted(set(ow_map) | set(nw_map)):
        ow = ow_map.get(wid)
        nw = nw_map.get(wid)
        if ow is None:
            items.append({
                "kind": "added",
                "path": f"widget:{wid}",
                "label": f"新增大屏组件「{nw.get('title') or nw.get('type') or wid}」",
                "before": "",
                "after": f"{nw.get('type', '')} ({nw.get('x', 0)},{nw.get('y', 0)} {nw.get('w', 0)}×{nw.get('h', 0)})",
            })
            continue
        if nw is None:
            items.append({
                "kind": "removed",
                "path": f"widget:{wid}",
                "label": f"删除大屏组件「{ow.get('title') or ow.get('type') or wid}」",
                "before": f"{ow.get('type', '')} ({ow.get('x', 0)},{ow.get('y', 0)})",
                "after": "",
            })
            continue
        changes: list[str] = []
        for field, cname in (("title", "标题"), ("type", "类型"), ("x", "X"), ("y", "Y"), ("w", "宽"), ("h", "高")):
            if ow.get(field) != nw.get(field):
                changes.append(f"{cname}: {ow.get(field)}→{nw.get(field)}")
        ods = (ow.get("dataConfig") or {}).get("datasetCode") or ""
        nds = (nw.get("dataConfig") or {}).get("datasetCode") or ""
        if ods != nds:
            changes.append(f"数据集: {ods or '无'}→{nds or '无'}")
        if changes or ow != nw:
            items.append({
                "kind": "modified",
                "path": f"widget:{wid}",
                "label": f"修改大屏组件「{nw.get('title') or ow.get('title') or wid}」",
                "before": _short_val(f"{ow.get('title', '')} / {ods}"),
                "after": _short_val("；".join(changes) if changes else "样式或子配置更新"),
            })
    return items


def _diff_document(old_cfg: dict[str, Any], new_cfg: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    if (old_cfg.get("page") or {}) != (new_cfg.get("page") or {}):
        items.append({
            "kind": "modified",
            "path": "page",
            "label": "页面版式/页眉页脚设置变更",
            "before": _short_val(old_cfg.get("page")),
            "after": _short_val(new_cfg.get("page")),
        })
    ob = old_cfg.get("blocks") or []
    nb = new_cfg.get("blocks") or []
    max_len = max(len(ob), len(nb))
    for i in range(max_len):
        o = ob[i] if i < len(ob) else None
        n = nb[i] if i < len(nb) else None
        if o == n:
            continue
        if o is None:
            items.append({
                "kind": "added",
                "path": f"block[{i}]",
                "label": f"新增文档块 #{i+1}（{n.get('type', '')}）",
                "before": "",
                "after": _short_val(n.get("title") or n.get("text") or n.get("datasetCode") or n.get("type")),
            })
        elif n is None:
            items.append({
                "kind": "removed",
                "path": f"block[{i}]",
                "label": f"删除文档块 #{i+1}（{o.get('type', '')}）",
                "before": _short_val(o.get("title") or o.get("text") or o.get("datasetCode") or o.get("type")),
                "after": "",
            })
        else:
            items.append({
                "kind": "modified",
                "path": f"block[{i}]",
                "label": f"修改文档块 #{i+1}（{n.get('type', '')}）",
                "before": _short_val(o.get("title") or o.get("text") or o.get("datasetCode") or o),
                "after": _short_val(n.get("title") or n.get("text") or n.get("datasetCode") or n),
            })
    return items


def compute_version_diff(target_type: str, old_cfg: dict[str, Any], new_cfg: dict[str, Any]) -> dict[str, Any]:
    """计算三端模板两个配置快照之间的结构化差异明细与摘要统计。"""
    tt = (target_type or "").lower()
    if tt == "report":
        items = _diff_report(old_cfg or {}, new_cfg or {})
    elif tt == "dashboard":
        items = _diff_dashboard(old_cfg or {}, new_cfg or {})
    else:
        items = _diff_document(old_cfg or {}, new_cfg or {})

    added = sum(1 for x in items if x["kind"] == "added")
    removed = sum(1 for x in items if x["kind"] == "removed")
    modified = sum(1 for x in items if x["kind"] == "modified")
    return {
        "target_type": tt,
        "summary": {
            "added": added,
            "removed": removed,
            "modified": modified,
            "total": len(items),
        },
        "items": items,
    }
