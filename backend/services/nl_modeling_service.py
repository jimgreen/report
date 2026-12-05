"""自然语言取数（NL2SQL 直连原始库表）与初期建模辅助草稿生成引擎。

支持零外部依赖离线语义解析 + 可选外部 LLM 精修，将自然语言直接转为安全只读 SQL、
试跑预览数据、推导中文字段元数据，并一键生成「语义数据集 + 表单报表 + BI大屏 + 分析文档」草稿包。
"""

from __future__ import annotations

import json
import re
import threading
import time
from typing import Any

import httpx

from backend.db import get_meta_conn, now_iso
from backend.services.auth_service import decrypt_sensitive_config
from backend.services.datasource_service import (
    execute_dataset_by_record,
    infer_field_meta,
    inspect_datasource_schema,
    validate_readonly_sql,
)
from backend.services.smart_generator import (
    _validate_ai_api_url,
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
    get_ai_runtime_config,
)

_SAFE_IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")


def _quote_ident(name: str) -> str:
    """严格校验 SQL 标识符（表名/列名）仅允许 [a-zA-Z_][a-zA-Z0-9_]*，阻断恶意标识注入。"""
    s = str(name or "").strip()
    if not _SAFE_IDENT_RE.match(s):
        raise ValueError(f"非法 SQL 标识符: {s}")
    return s

# 常见中英文业务字段语义映射表（既用于自然语言匹配，也用于自动推导中文列标签）
_FIELD_CN_DICT: dict[str, str] = {
    "id": "编号",
    "region": "区域",
    "area": "片区",
    "province": "省份",
    "city": "城市",
    "station": "站点",
    "station_name": "站点名称",
    "obj_name": "监测对象",
    "device": "设备",
    "device_id": "设备编号",
    "device_name": "设备名称",
    "category": "类别",
    "product": "产品",
    "product_name": "产品名称",
    "channel": "渠道",
    "dept": "部门",
    "department": "部门",
    "customer": "客户",
    "sales_rep": "负责人",
    "status": "状态",
    "quality": "质量码",
    "metric": "监测指标",
    "order_date": "订单日期",
    "biz_date": "业务日期",
    "dt": "日期",
    "ts": "采集时间",
    "month": "月份",
    "month_key": "月份",
    "hour": "时段",
    "amount": "金额",
    "sales_amount": "销售额",
    "revenue": "营收",
    "profit": "利润",
    "cost": "成本",
    "qty": "数量",
    "quantity": "数量",
    "order_count": "订单数",
    "price": "单价",
    "value": "数值",
    "actual_mw": "实测出力(MW)",
    "plan_mw": "计划出力(MW)",
    "load_mw": "负荷(MW)",
    "active_mw": "有功功率(MW)",
    "voltage_kv": "电压(kV)",
    "freq_hz": "频率(Hz)",
    "temp_c": "温度(℃)",
    "temperature": "温度",
    "efficiency": "效率(%)",
    "rate": "比率(%)",
    "utilization": "利用率(%)",
    "score": "评分",
    "target_mw": "目标出力(MW)",
    "rated_mw": "额定容量(MW)",
    "load_kw": "设备负荷(kW)",
    "efficiency_pct": "运行效率(%)",
    "uptime_hrs": "运行时长(h)",
    "health_status": "健康状态",
}

# 纯无单位中英文同义词表（专用于自然语言字段与表精准匹配，避免带括号单位导致匹配失败）
_FIELD_SYNONYMS: dict[str, tuple[str, ...]] = {
    "amount": ("销售额", "销售金额", "成交额", "金额", "营收", "营业额", "流水"),
    "sales_amount": ("销售额", "销售金额", "成交额", "营收"),
    "quantity": ("销量", "数量", "件数", "订购量"),
    "profit": ("利润", "毛利", "净利", "盈利"),
    "cost": ("成本", "费用", "支出"),
    "unit_price": ("单价", "价格"),
    "temp_c": ("温度", "气温", "机温", "设备温度", "高温"),
    "temperature": ("温度", "气温", "设备温度"),
    "actual_mw": ("实测出力", "实际出力", "实测功率", "有功出力", "出力"),
    "plan_mw": ("计划出力", "调度计划", "计划功率"),
    "target_mw": ("目标出力", "目标功率"),
    "rated_mw": ("额定功率", "额定容量", "装机容量"),
    "load_kw": ("负荷", "负载", "设备负荷"),
    "load_mw": ("负荷", "负载", "电网负荷"),
    "active_mw": ("有功功率", "有功出力", "有功"),
    "voltage_kv": ("电压", "母线电压"),
    "freq_hz": ("频率", "电网频率"),
    "efficiency_pct": ("效率", "运行效率", "能效"),
    "efficiency": ("效率", "能效"),
    "uptime_hrs": ("运行时长", "在线时长"),
    "region": ("区域", "大区", "地区", "片区"),
    "category": ("产品类别", "类别", "品类", "分类"),
    "product_name": ("产品名称", "产品", "商品"),
    "customer": ("客户", "买方"),
    "obj_name": ("监测对象", "对象", "设备对象", "主变"),
    "station": ("站点", "场站", "变电站"),
    "device_code": ("设备编号", "设备", "测点设备"),
    "device_id": ("设备编号", "设备", "测点设备"),
    "device_name": ("设备名称", "设备"),
    "biz_date": ("业务日期", "日期"),
    "order_date": ("订单日期", "日期"),
    "ts": ("采集时间", "时间", "时刻"),
}

_SCHEMA_CACHE: dict[int, tuple[float, list[dict[str, Any]]]] = {}
_SCHEMA_CACHE_LOCK = threading.Lock()
_SCHEMA_CACHE_TTL = 60.0


def clear_schema_cache() -> None:
    """清空自然语言建模的 Schema TTL 缓存。"""
    with _SCHEMA_CACHE_LOCK:
        _SCHEMA_CACHE.clear()


def _get_cached_schema(ds_id: int) -> list[dict[str, Any]]:
    now_m = time.monotonic()
    with _SCHEMA_CACHE_LOCK:
        hit = _SCHEMA_CACHE.get(ds_id)
        if hit and now_m - hit[0] < _SCHEMA_CACHE_TTL:
            return hit[1]
    try:
        sch = inspect_datasource_schema(ds_id)
        tables = list(sch.get("tables") or [])
    except Exception:
        tables = []
    with _SCHEMA_CACHE_LOCK:
        _SCHEMA_CACHE[ds_id] = (now_m, tables)
    return tables


def _col_match_score(col_name: str, q_low: str) -> int:
    """按同义词与字段名计算自然语言匹配得分（>0 表示命中，词越长权重越高）。"""
    cn = (col_name or "").strip().lower()
    if not cn or not q_low:
        return 0
    best = 0
    for syn in _FIELD_SYNONYMS.get(cn, ()):
        if syn and syn.lower() in q_low:
            best = max(best, 40 + len(syn) * 4)
    # 去括号单位后的显示名匹配（如 "温度(℃)" -> "温度"）
    lbl = re.sub(r"[（(][^）)]*[）)]", "", _cn_label(cn)).strip().lower()
    if lbl and len(lbl) >= 2 and lbl in q_low:
        best = max(best, 28 + len(lbl) * 3)
    if len(cn) >= 3 and cn in q_low:
        best = max(best, 22 + len(cn))
    return best

# 表名语义关键词打分映射
_TABLE_KEYWORDS: list[tuple[tuple[str, ...], tuple[str, ...]]] = [
    (("销售", "订单", "营收", "利润", "区域", "产品", "渠道", "客户"), ("sales", "order", "revenue")),
    (("设备", "温度", "告警", "运维", "故障", "健康"), ("equip", "device", "metric")),
    (("出库", "发货", "仓库", "物流", "库存"), ("dispatch", "warehouse", "stock")),
    (("预算", "费用", "财务", "填报"), ("budget", "finance", "cost")),
    (("漏斗", "转化", "商机"), ("funnel", "convert")),
    (("曲线", "负荷", "出力", "电网", "变电", "主变", "光伏", "风电", "储能", "对象"), ("curve", "power", "grid", "obj", "microgrid", "pv")),
    (("高频", "时序", "遥测", "采集", "tdengine", "influx", "clickhouse"), ("tsdb", "sample", "telemetry")),
]

_NUMERIC_TYPE_HINTS = ("int", "real", "float", "double", "dec", "num", "money")
_DATE_NAME_HINTS = ("date", "time", "ts", "month", "day", "year", "dt", "hour")
_ID_NAME_HINTS = ("id", "code", "no", "sn")


def _cn_label(col_name: str) -> str:
    low = (col_name or "").strip().lower()
    if low in _FIELD_CN_DICT:
        return _FIELD_CN_DICT[low]
    for k, v in _FIELD_CN_DICT.items():
        if len(k) >= 3 and (low.endswith("_" + k) or low == k):
            return v
    return col_name


def _is_numeric_col(col: dict[str, Any]) -> bool:
    ct = str(col.get("type") or "").lower()
    cn = str(col.get("name") or "").lower()
    if any(h in ct for h in _NUMERIC_TYPE_HINTS) and cn != "id" and not cn.endswith("_id"):
        return True
    if any(k in cn for k in ("amount", "revenue", "profit", "cost", "qty", "count", "price", "value", "mw", "kw", "kv", "hz", "temp", "pct", "rate", "score", "load")):
        return True
    return False


def _is_date_col(col: dict[str, Any]) -> bool:
    cn = str(col.get("name") or "").lower()
    ct = str(col.get("type") or "").lower()
    return any(h in cn for h in _DATE_NAME_HINTS) or any(h in ct for h in ("date", "time"))


def _pick_datasource_and_schema(question: str, datasource_id: int | None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    with get_meta_conn() as conn:
        if datasource_id:
            ds = conn.execute("SELECT * FROM datasources WHERE id = ?", (int(datasource_id),)).fetchone()
            if not ds:
                raise ValueError(f"数据源 #{datasource_id} 不存在")
            ds_list = [dict(ds)]
        else:
            ds_list = [dict(r) for r in conn.execute("SELECT * FROM datasources ORDER BY id ASC").fetchall()]
    if not ds_list:
        raise ValueError("当前系统无可用数据源")

    q_low = (question or "").lower()
    best_ds = ds_list[0]
    best_tables: list[dict[str, Any]] = []
    best_score = -1

    for ds in ds_list:
        if str(ds.get("type") or "").lower() not in ("sqlite", "mysql", "postgresql", "clickhouse", "duckdb", "mssql", "oracle", "dm", "kingbase"):
            continue
        tables = _get_cached_schema(int(ds["id"]))
        if not tables:
            continue
        # 计算该数据源所有表中最高匹配分
        ds_top = 0
        for t in tables:
            sc = _score_table_for_question(t, q_low)
            if sc > ds_top:
                ds_top = sc
        if ds_top > best_score:
            best_score = ds_top
            best_ds = ds
            best_tables = tables
        if datasource_id:
            break

    if not best_tables:
        raise ValueError(f"数据源「{best_ds.get('name')}」下未发现可查询数据表")
    return best_ds, best_tables


def _score_table_for_question(tbl: dict[str, Any], q_low: str) -> int:
    tname = str(tbl.get("name") or "").lower()
    if tname.startswith("sqlite_"):
        return -100
    score = 1
    if tname in q_low:
        score += 60
    for cn_kws, en_kws in _TABLE_KEYWORDS:
        if any(ck in q_low for ck in cn_kws) and any(ek in tname for ek in en_kws):
            score += 22
    for col in tbl.get("columns") or []:
        cname = str(col.get("name") or "")
        score += _col_match_score(cname, q_low)
    return score


def _try_llm_refine_sql(question: str, table_info: dict[str, Any], fallback_sql: str) -> tuple[str, str]:
    """若已配置外部 LLM，则尝试用大模型精修 SQL，并强制经只读安全校验，异常自动降级离线 SQL。"""
    cfg = get_ai_runtime_config(mask_key=False)
    provider = str(cfg.get("provider") or "offline").lower()
    api_url = str(cfg.get("api_url") or "").strip()
    if provider == "offline" or not api_url:
        return fallback_sql, "offline"
    cols_desc = ", ".join(f"{c.get('name')}({c.get('type', '')}/{_cn_label(str(c.get('name', '')))})" for c in (table_info.get("columns") or []))
    sys_p = (
        "你是严谨的 SQLite/SQL 只读数据分析专家。仅返回一条可直接执行的只读 SELECT SQL（不含 Markdown 代码块与任何解释），"
        "严禁使用 INSERT/UPDATE/DELETE/DROP/ALTER。"
    )
    user_p = f"表名: {table_info.get('name')}\n字段: {cols_desc}\n需求: {question}\n参考SQL: {fallback_sql}"
    headers = {"Content-Type": "application/json"}
    if cfg.get("api_key"):
        headers["Authorization"] = f"Bearer {cfg['api_key']}"
    try:
        _validate_ai_api_url(api_url, provider=provider)
        with httpx.Client(timeout=min(15.0, float(cfg.get("timeout_sec") or 15)), follow_redirects=False) as client:
            resp = client.post(
                api_url,
                headers=headers,
                json={
                    "model": cfg.get("model") or "gpt-4o-mini",
                    "temperature": 0.1,
                    "max_tokens": 512,
                    "messages": [
                        {"role": "system", "content": sys_p},
                        {"role": "user", "content": user_p},
                    ],
                },
            )
            resp.raise_for_status()
            raw = resp.json()["choices"][0]["message"]["content"].strip()
        cand = re.sub(r"^```(?:sql)?\s*|\s*```$", "", raw, flags=re.IGNORECASE | re.DOTALL).strip().rstrip(";")
        validate_readonly_sql(cand)
        return cand, "llm"
    except Exception:
        return fallback_sql, "offline"


def nl_to_sql_query(
    question: str,
    *,
    datasource_id: int | None = None,
    limit: int = 200,
) -> dict[str, Any]:
    """自然语言直连原始数据源表生成只读 SQL 并试跑预览，返回字段语义、结果与图表建议。"""
    t0 = time.perf_counter()
    q = (question or "").strip()
    if not q:
        raise ValueError("请输入自然语言取数需求")
    q_low = q.lower()
    lim = max(1, min(int(limit or 200), 2000))

    ds_row, tables = _pick_datasource_and_schema(q, datasource_id)
    ranked = sorted(tables, key=lambda t: _score_table_for_question(t, q_low), reverse=True)
    picked_tbl = ranked[0]
    tname = str(picked_tbl["name"])
    q_tname = _quote_ident(tname)
    cols = [c for c in (picked_tbl.get("columns") or []) if _SAFE_IDENT_RE.match(str(c.get("name") or ""))]
    col_names = [str(c.get("name")) for c in cols if c.get("name")]

    num_cols = [str(c["name"]) for c in cols if _is_numeric_col(c)]
    date_cols = [str(c["name"]) for c in cols if _is_date_col(c)]
    dim_cols = [c for c in col_names if c not in num_cols and c not in date_cols and c.lower() != "id"]

    # 识别聚合意图
    is_detail = any(k in q for k in ("明细", "列表", "清单", "全部记录", "原始数据", "前20条", "查看数据"))
    agg_fn = "SUM"
    agg_cn = "汇总"
    if any(k in q for k in ("平均", "均值", "均价", "平均率")):
        agg_fn, agg_cn = "AVG", "平均"
    elif any(k in q for k in ("最高", "最大", "峰值")):
        agg_fn, agg_cn = "MAX", "最大"
    elif any(k in q for k in ("最低", "最小", "谷值")):
        agg_fn, agg_cn = "MIN", "最小"
    elif any(k in q for k in ("数量", "多少条", "次数", "计数", "个数")):
        agg_fn, agg_cn = "COUNT", "计数"

    # 识别分组维度与度量字段（按同义词匹配分择优，杜绝带单位漏匹配回退首列）
    def _pick_col(pool: list[str], fallback: list[str], text_scope: str = "") -> str:
        scope = (text_scope or q_low).lower()
        best_c = ""
        best_sc = 0
        for c in pool:
            sc = _col_match_score(c, scope)
            if sc > best_sc:
                best_sc = sc
                best_c = c
        if best_c:
            return best_c
        return pool[0] if pool else (fallback[0] if fallback else (col_names[0] if col_names else "*"))

    is_trend = any(k in q for k in ("趋势", "走势", "曲线", "逐日", "按日", "按月", "每月", "逐时", "按小时", "变化"))
    dim_pool = (date_cols + dim_cols) if is_trend else (dim_cols + date_cols)
    dim_col = _pick_col(dim_pool, col_names)
    metric_col = _pick_col(num_cols, [c for c in col_names if c != dim_col])

    # 探测样本行以支持自然语言中的枚举值自动 WHERE 过滤
    where_clauses: list[str] = []
    suggested_params: list[dict[str, Any]] = []
    try:
        sample_res = execute_dataset_by_record(
            {"code": "nl_probe", "type": "sql", "query_text": f"SELECT * FROM {q_tname} LIMIT 120"},
            ds_row,
            limit=120,
            use_cache=False,
        )
        sample_rows = sample_res.get("rows") or []
    except Exception:
        sample_rows = []

    if sample_rows and dim_cols:
        for dc in dim_cols[:5]:
            seen_vals: list[str] = []
            for r in sample_rows:
                sv = str(r.get(dc) or "").strip()
                if len(sv) >= 2 and sv not in seen_vals:
                    seen_vals.append(sv)
            matched = [v for v in sorted(seen_vals, key=len, reverse=True) if v in q]
            if matched and len(matched) < len(seen_vals):
                v0 = matched[0].replace("'", "''")
                where_clauses.append(f"{_quote_ident(dc)} = '{v0}'")
                suggested_params.append({"name": dc, "label": _cn_label(dc), "default": matched[0]})
                break

    # 识别日期字面量过滤（如 2026-12-02）
    m_date = re.search(r"(20\d{2}-\d{2}-\d{2})", q)
    if m_date and date_cols:
        dcol = date_cols[0]
        dval = m_date.group(1)
        where_clauses.append(f"{_quote_ident(dcol)} LIKE '{dval}%'")
        suggested_params.append({"name": dcol, "label": _cn_label(dcol), "default": dval})

    # 识别数值比较筛选（如 温度超过50 / 大于100 / 低于80），优先用比较词前文精准匹配筛选列
    m_cmp = re.search(r"(大于|超过|高于|>=|不低于|小于|低于|不超过|<=)\s*([0-9]+(?:\.[0-9]+)?)", q)
    if m_cmp and num_cols:
        op_word, num_str = m_cmp.group(1), m_cmp.group(2)
        prefix_ctx = q[max(0, m_cmp.start() - 10) : m_cmp.start()]
        cmp_col = _pick_col(num_cols, [metric_col], text_scope=prefix_ctx) if prefix_ctx else metric_col
        if cmp_col and cmp_col != "*":
            sql_op = ">=" if op_word in (">=", "不低于") else (">" if op_word in ("大于", "超过", "高于") else ("<=" if op_word in ("<=", "不超过") else "<"))
            where_clauses.append(f"{_quote_ident(cmp_col)} {sql_op} {num_str}")

    # 识别 Top-N 与排序方向
    m_top = re.search(r"(?:top\s*|前|最高|最低|倒数)\s*(\d{1,3})", q_low)
    top_n = max(1, min(int(m_top.group(1)), 500)) if m_top else 0
    is_asc = any(k in q for k in ("最低", "最小", "倒数", "升序"))
    order_dir = "ASC" if (is_asc or is_trend) else "DESC"

    where_sql = (" WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
    out_limit = top_n or lim

    if is_detail or not dim_col or not metric_col or dim_col == metric_col:
        sel_cols = ", ".join(_quote_ident(c) for c in col_names[:10]) if col_names else "*"
        order_col = date_cols[0] if date_cols else (metric_col if metric_col in col_names else (col_names[0] if col_names else ""))
        order_clause = f" ORDER BY {_quote_ident(order_col)} {order_dir}" if order_col else ""
        base_sql = f"SELECT {sel_cols} FROM {q_tname}{where_sql}{order_clause} LIMIT {out_limit}"
        chart_type = "table"
        explanation = f"已从数据源「{ds_row['name']}」的数据表 `{tname}` 提取明细记录（按 {_cn_label(order_col)} {'升序' if order_dir == 'ASC' else '降序'}，最多 {out_limit} 条）。"
    else:
        val_alias = "record_cnt" if agg_fn == "COUNT" else f"{agg_fn.lower()}_{metric_col}"
        q_dim = _quote_ident(dim_col)
        q_metric = _quote_ident(metric_col)
        q_alias = _quote_ident(val_alias)
        agg_expr = "COUNT(*)" if agg_fn == "COUNT" else f"ROUND({agg_fn}({q_metric}), 2)"
        order_col = q_dim if is_trend else q_alias
        base_sql = (
            f"SELECT {q_dim}, {agg_expr} AS {q_alias}, COUNT(*) AS cnt "
            f"FROM {q_tname}{where_sql} GROUP BY {q_dim} "
            f"ORDER BY {order_col} {order_dir} LIMIT {out_limit}"
        )
        chart_type = "line" if is_trend else ("pie" if any(k in q for k in ("占比", "比例", "构成", "分布")) else "bar")
        explanation = (
            f"已自动匹配数据表 `{tname}`，按维度「{_cn_label(dim_col)}」对「{_cn_label(metric_col)}」执行 {agg_cn}({agg_fn}) 统计"
            + (f"（含条件：{where_sql.strip()}）" if where_sql else "")
            + (f"，取前 {top_n} 项。" if top_n else "。")
        )

    final_sql, mode = _try_llm_refine_sql(q, picked_tbl, base_sql)
    validate_readonly_sql(final_sql)

    try:
        exec_res = execute_dataset_by_record(
            {"code": "nl_query", "type": "sql", "query_text": final_sql},
            ds_row,
            limit=lim,
            use_cache=False,
        )
    except Exception:
        # 若 LLM SQL 执行报错，自动回退离线基准 SQL
        final_sql = base_sql
        mode = "offline"
        exec_res = execute_dataset_by_record(
            {"code": "nl_query", "type": "sql", "query_text": final_sql},
            ds_row,
            limit=lim,
            use_cache=False,
        )

    res_fields = list(exec_res.get("fields") or [])
    res_rows = list(exec_res.get("rows") or [])
    inferred = infer_field_meta(res_fields, res_rows)
    field_meta: dict[str, dict[str, Any]] = {}
    for f in res_fields:
        base_m = dict(inferred.get(f) or {})
        base_m["label"] = _cn_label(f)
        field_meta[f] = base_m

    x_field = res_fields[0] if res_fields else ""
    y_field = res_fields[1] if len(res_fields) >= 2 else x_field
    rec_chart = {
        "type": chart_type,
        "title": q[:28],
        "xField": x_field,
        "yField": y_field,
        "valueField": y_field,
    }
    return {
        "ok": True,
        "mode": mode,
        "question": q,
        "datasource_id": int(ds_row["id"]),
        "datasource_name": str(ds_row["name"]),
        "table_name": tname,
        "sql": final_sql,
        "explanation": explanation,
        "fields": res_fields,
        "field_meta": field_meta,
        "rows": res_rows,
        "row_count": len(res_rows),
        "suggested_params": suggested_params,
        "recommended_chart": rec_chart,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
    }


def generate_modeling_draft(
    prompt: str,
    *,
    datasource_id: int | None = None,
    sql: str | None = None,
    targets: list[str] | None = None,
    scene_code: str = "general",
    save: bool = False,
) -> dict[str, Any]:
    """根据自然语言或 SQL 一键生成初期建模草稿包（数据集 + 表单报表 + BI大屏 + 分析文档），支持预审与原子落库。"""
    req_targets = [str(x).lower() for x in (targets or ["dataset", "report", "dashboard", "document"])]
    title_clean = re.sub(r"\s+", " ", (prompt or "").strip())[:24] or "智能建模分析"
    ts = now_iso()

    if sql and sql.strip():
        validate_readonly_sql(sql.strip())
        ds_row, _ = _pick_datasource_and_schema(prompt or "分析", datasource_id)
        exec_res = execute_dataset_by_record(
            {"code": "nl_draft_probe", "type": "sql", "query_text": sql.strip()},
            ds_row,
            limit=200,
            use_cache=False,
        )
        res_fields = list(exec_res.get("fields") or [])
        res_rows = list(exec_res.get("rows") or [])
        inferred = infer_field_meta(res_fields, res_rows)
        field_meta = {f: {**dict(inferred.get(f) or {}), "label": _cn_label(f)} for f in res_fields}
        nl_info = {
            "ok": True,
            "mode": "sql",
            "datasource_id": int(ds_row["id"]),
            "datasource_name": str(ds_row["name"]),
            "table_name": "custom_sql",
            "sql": sql.strip(),
            "explanation": f"基于指定只读 SQL 自动完成字段语义推导（共 {len(res_fields)} 列、{len(res_rows)} 行样本）。",
            "fields": res_fields,
            "field_meta": field_meta,
            "rows": res_rows,
            "row_count": len(res_rows),
            "elapsed_ms": 1.0,
            "suggested_params": [],
            "recommended_chart": {"type": "bar", "title": title_clean, "xField": res_fields[0] if res_fields else "", "yField": res_fields[1] if len(res_fields) > 1 else ""},
        }
    else:
        nl_info = nl_to_sql_query(prompt, datasource_id=datasource_id, limit=200)

    slug = f"nl_{int(time.time() * 1000) % 10000000}"
    ds_code = f"ds_{slug}"
    dataset_draft = {
        "name": f"{title_clean}·数据集",
        "code": ds_code,
        "datasource_id": nl_info["datasource_id"],
        "type": "sql",
        "query_text": nl_info["sql"],
        "params": nl_info.get("suggested_params") or [],
        "fields": nl_info["fields"],
        "field_meta": nl_info["field_meta"],
        "scene_code": scene_code or "general",
    }

    if not save:
        # 预览模式：在内存中返回草稿摘要，不落库污染元数据库
        drafts: dict[str, Any] = {"dataset": dataset_draft}
        if "report" in req_targets:
            drafts["report"] = {
                "name": f"{title_clean}·统计报表",
                "code": f"rpt_{slug}",
                "columns": [{"field": f, "label": nl_info["field_meta"][f]["label"]} for f in nl_info["fields"]],
                "paper": "A4",
            }
        if "dashboard" in req_targets:
            drafts["dashboard"] = {
                "name": f"{title_clean}·分析大屏",
                "code": f"bi_{slug}",
                "recommended_chart": nl_info["recommended_chart"],
                "widget_count": 4,
            }
        if "document" in req_targets:
            drafts["document"] = {
                "name": f"{title_clean}·分析报告",
                "code": f"doc_{slug}",
                "sections": ["执行摘要", "核心指标卡", "可视化图表", "数据明细表"],
            }
        return {
            "ok": True,
            "saved": False,
            "prompt": prompt,
            "nl_query": nl_info,
            "drafts": drafts,
        }

    # 落库模式：原子创建语义数据集 + 选中的三端模板
    created: dict[str, Any] = {}
    with get_meta_conn() as conn:
        cur_ds = conn.execute(
            """
            INSERT INTO datasets (datasource_id, name, code, type, query_text, params_json, fields_json, field_meta_json, scene_code, created_at, updated_at)
            VALUES (?, ?, ?, 'sql', ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                dataset_draft["datasource_id"],
                dataset_draft["name"],
                ds_code,
                dataset_draft["query_text"],
                json.dumps(dataset_draft["params"], ensure_ascii=False),
                json.dumps(dataset_draft["fields"], ensure_ascii=False),
                json.dumps(dataset_draft["field_meta"], ensure_ascii=False),
                dataset_draft["scene_code"],
                ts,
                ts,
            ),
        )
        created["dataset"] = {"id": int(cur_ds.lastrowid), "code": ds_code, "name": dataset_draft["name"]}

    if "report" in req_targets:
        rcfg = generate_smart_report_config(ds_code, title=f"{title_clean}·统计报表", style="summary", dataset_codes=[ds_code])
        rcode = f"rpt_{slug}"
        with get_meta_conn() as conn:
            cur_r = conn.execute(
                "INSERT INTO reports (name, code, category, description, config_json, scene_code, created_at, updated_at) VALUES (?, ?, 'nl_draft', ?, ?, ?, ?, ?)",
                (f"{title_clean}·统计报表", rcode, f"由自然语言建模自动生成：{prompt[:60]}", json.dumps(rcfg, ensure_ascii=False), scene_code or "general", ts, ts),
            )
            created["report"] = {"id": int(cur_r.lastrowid), "code": rcode, "name": f"{title_clean}·统计报表"}

    if "dashboard" in req_targets:
        dcfg = generate_smart_dashboard_config(ds_code, title=f"{title_clean}·分析大屏", style="overview", dataset_codes=[ds_code])
        dcode = f"bi_{slug}"
        with get_meta_conn() as conn:
            cur_d = conn.execute(
                "INSERT INTO dashboards (name, code, description, config_json, scene_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (f"{title_clean}·分析大屏", dcode, f"由自然语言建模自动生成：{prompt[:60]}", json.dumps(dcfg, ensure_ascii=False), scene_code or "general", ts, ts),
            )
            created["dashboard"] = {"id": int(cur_d.lastrowid), "code": dcode, "name": f"{title_clean}·分析大屏"}

    if "document" in req_targets:
        doc_cfg = generate_smart_document_config(ds_code, title=f"{title_clean}·分析报告", style="executive", dataset_codes=[ds_code])
        for blk in doc_cfg.get("blocks") or []:
            if isinstance(blk, dict) and blk.get("type") == "table" and isinstance(blk.get("columns"), list):
                blk["columns"] = [
                    str(c.get("field") or c.get("name") or "") if isinstance(c, dict) else str(c)
                    for c in blk["columns"]
                ]
        doc_code = f"doc_{slug}"
        with get_meta_conn() as conn:
            cur_doc = conn.execute(
                "INSERT INTO documents (name, code, category, description, config_json, scene_code, created_at, updated_at) VALUES (?, ?, 'nl_draft', ?, ?, ?, ?, ?)",
                (f"{title_clean}·分析报告", doc_code, f"由自然语言建模自动生成：{prompt[:60]}", json.dumps(doc_cfg, ensure_ascii=False), scene_code or "general", ts, ts),
            )
            created["document"] = {"id": int(cur_doc.lastrowid), "code": doc_code, "name": f"{title_clean}·分析报告"}

    return {
        "ok": True,
        "saved": True,
        "prompt": prompt,
        "nl_query": nl_info,
        "created": created,
    }
