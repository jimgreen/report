"""v17.3 专项回归测试：覆盖 Python 高阶函数/多变量/Decimal/5x缓存/OOM防护 + AI 零误判路由/WHERE行过滤/公式生成。"""

from __future__ import annotations

import time
import pytest
from fastapi.testclient import TestClient

from backend.db import get_meta_conn
from backend.main import app, bootstrap_storage
from backend.services.formula_engine import FormulaEvaluator, _compile_py_formula_cached
from backend.services.report_engine import render_report
from backend.services.smart_generator import chat2bi_analyze


@pytest.fixture(scope="module")
def client() -> TestClient:
    bootstrap_storage()
    return TestClient(app)


# =========================================================================
# 1. Python 高阶函数定义、多变量输入、Decimal、容错与安全兜底
# =========================================================================

def test_py_formula_custom_function_and_multi_variables() -> None:
    """验证 =PY: 支持 def 自定义函数、多变量顶层输入 & param()、try/except 与 Decimal 高精度计算。"""
    code = """=PY:
def calc_tier(amount, rate=0.05):
    if amount <= 10000:
        return Decimal(str(amount)) * Decimal(str(rate))
    return Decimal("10000") * Decimal(str(rate)) + Decimal(str(amount - 10000)) * Decimal(str(rate + 0.03))

try:
    base = num(B2, 0)
    res_d = calc_tier(base, tax_rate) + Decimal(str(param("bonus", 0)))
    result = round(float(res_d), 2)
except ZeroDivisionError:
    result = 0
"""
    eng = FormulaEvaluator(
        lambda r, c: 25000 if (r, c) == (1, 1) else "",
        py_params={"tax_rate": 0.05, "bonus": 300},
    )
    val = eng.evaluate_formula(code)
    # 10000*0.05 + 15000*0.08 + 300 = 500 + 1200 + 300 = 2000
    assert val == 2000
    assert eng.last_error == ""


def test_py_formula_recursion_while_and_replace_oom_guards() -> None:
    """验证递归深度超限、while True 死循环与 str.replace 指数放大 OOM 全部被安全拦截。"""
    eng = FormulaEvaluator(lambda r, c: "")

    # 1) 无限递归拦截（> 32 层）
    r_rec = eng.evaluate_formula("=PY:\ndef boom(n):\n    return boom(n + 1)\nresult = boom(1)")
    assert r_rec == "#ERR"
    assert "深度" in eng.last_error or "RecursionError" in eng.last_error

    # 2) while True 死循环拦截
    r_while = eng.evaluate_formula("=PY:\ni = 0\nwhile True:\n    i += 1\nresult = i")
    assert r_while == "#ERR"
    assert "最大迭代步数" in eng.last_error

    # 3) str.replace 指数放大 OOM 拦截
    r_oom = eng.evaluate_formula('=PY:\ns = "a" * 100\ns = s.replace("a", "b" * 100)\ns = s.replace("b", "c" * 100)\nresult = len(s)')
    assert r_oom == "#ERR"
    assert "字符串操作结果超出安全上限" in eng.last_error

    # 4) 禁止访问函数对象的 __globals__ 逃逸
    r_esc = eng.evaluate_formula("=PY:\ndef f(): return 1\nresult = f.__globals__")
    assert r_esc == "#ERR"
    assert "禁止访问" in eng.last_error


def test_py_formula_rng_empty_cells_and_nan_inf_safe() -> None:
    """验证 sum(rng(...)) 自动忽略空单元格不再报 TypeError，且 NaN/Inf 安全返回不崩溃。"""
    grid = {(0, 0): "标题", (0, 1): "", (1, 0): 15, (1, 1): 25}
    eng = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    assert eng.evaluate_formula('=PY(sum(rng("A1:B2")) + 10)') == 50
    assert eng.evaluate_formula('=PY(float("inf"))') == "Inf"
    assert eng.evaluate_formula('=PY(float("nan"))') == "NaN"


def test_py_formula_parameterized_lru_cache_2000_rows() -> None:
    """验证 2000 行独特坐标 =PY(round(A2*0.6+B2*0.4, 2)) 参数化归一化缓存命中率 > 99%。"""
    cells = {"0,0": {"value": "A"}, "0,1": {"value": "B"}, "0,2": {"value": "PY"}}
    for i in range(1, 2001):
        cells[f"{i},0"] = {"value": i}
        cells[f"{i},1"] = {"value": i * 1.5}
        cells[f"{i},2"] = {"value": f"=PY(round(A{i+1} * 0.6 + B{i+1} * 0.4, 2))"}

    _compile_py_formula_cached.cache_clear()
    t0 = time.perf_counter()
    rd = render_report({"sheets": [{"name": "Perf", "rows": 2001, "cols": 3, "cells": cells}]}, runtime_params={})
    elapsed_ms = (time.perf_counter() - t0) * 1000
    info = _compile_py_formula_cached.cache_info()

    assert rd["sheets"][0]["cells"]["1000,2"]["raw"] == 1200
    assert info.hits >= 1990
    assert info.misses <= 5
    assert elapsed_ms < 400


def test_py_formula_eval_api_with_variables_and_gen_api(client: TestClient) -> None:
    """验证试算接口多变量传参 + /api/ai/gen-py-formula 生成的代码可直接通过沙箱试算。"""
    g = client.post("/api/ai/gen-py-formula", json={"prompt": "按B2金额计算三档阶梯提成", "target_cell": "C2"})
    assert g.status_code == 200
    gd = g.json()
    assert gd["ok"] is True
    assert "def " in gd["code"]

    ev = client.post(
        "/api/reports/eval-python-formula",
        json={
            "code": gd["code"],
            "cells": {"1,1": 30000},
            "cur_row": 1,
            "use_live_data": False,
            "variables": {"base_rate": 0.05},
        },
    )
    assert ev.status_code == 200
    ed = ev.json()
    assert ed["ok"] is True
    assert ed["result"] == 2100


# =========================================================================
# 2. Copilot 零误判路由（公式帮助 / 总结当前文档 / 不误建空模板）+ Chat2BI WHERE 过滤
# =========================================================================

def test_copilot_formula_help_and_doc_summary_no_false_create(client: TestClient) -> None:
    """验证问 Python 公式走 formula_help、文档态问总结风险走 summarize_current_doc，绝不误建模板。"""
    with get_meta_conn() as conn:
        before_rpts = conn.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
        before_docs = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
        doc_id = int(conn.execute("SELECT id FROM documents WHERE deleted_at = '' ORDER BY id LIMIT 1").fetchone()[0])

    # 1) 问怎么写 Python 阶梯提成公式 -> formula_help，不新建报表
    r1 = client.post(
        "/api/ai/copilot",
        json={"prompt": "怎么在报表里用 Python 公式计算阶梯提成？", "context": {"active_scene": "general"}},
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["intent"] == "formula_help"
    assert d1["action"]["type"] == "offer_py_formula"
    assert "def " in d1["action"]["code"]

    # 2) 文档态问“帮我总结这份报告里的核心异常风险” -> summarize_current_doc，不新建文档
    r2 = client.post(
        "/api/ai/copilot",
        json={
            "prompt": "帮我总结这份报告里的核心异常风险",
            "context": {"active_scene": "general", "target_type": "document", "target_id": doc_id},
        },
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["intent"] == "summarize_current_doc"
    assert d2["action"]["type"] == "none"

    with get_meta_conn() as conn:
        after_rpts = conn.execute("SELECT COUNT(*) FROM reports").fetchone()[0]
        after_docs = conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
    assert after_rpts == before_rpts
    assert after_docs == before_docs


def test_chat2bi_where_dimension_value_filter() -> None:
    """验证 Chat2BI 问“只看华东区的数据”真正执行 WHERE 行级过滤，结果仅含华东。"""
    res = chat2bi_analyze("只看华东区的销售订单数据", dataset_code="sales")
    assert "WHERE" in res["sql"]
    assert "华东" in res["sql"]
    assert len(res["rows"]) == 1
    assert any("华东" in str(v) for v in res["rows"][0].values())
