"""v17.2 专项自动化测试：覆盖 =PY() 沙箱加固/缓存/实时试算、AI 精修/防误触/多轮/SSE/文档缓存/SSRF 与版本 Diff 回归。"""

from __future__ import annotations

import json
import pytest
from fastapi.testclient import TestClient

from backend.main import app, bootstrap_storage
from backend.db import get_meta_conn
from backend.services.document_engine import render_document
from backend.services.formula_engine import FormulaEvaluator, _compile_py_formula_cached
from backend.services.report_engine import _rewrite_formula_rows, render_report
from backend.services.smart_generator import (
    _validate_ai_api_url,
    ai_analyze_document_context,
    ai_refine_template,
    chat2bi_analyze,
)


@pytest.fixture(scope="module")
def client() -> TestClient:
    bootstrap_storage()
    return TestClient(app)


# =========================================================================
# 1. =PY() 沙箱修复、防 DoS、LRU 缓存、行号改写与透传错误
# =========================================================================

def test_py_formula_rng_and_lru_cache() -> None:
    """验证 rng('B2:B4') 修复成功且多次求值命中字节码 LRU 缓存。"""
    grid = {(1, 1): 10, (2, 1): 20, (3, 1): 30}
    eng = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))

    _compile_py_formula_cached.cache_clear()
    res1 = eng.evaluate_formula('=PY(sum(rng("B2:B4")))')
    res2 = eng.evaluate_formula('=PY(sum(rng("B2:B4")))')
    assert res1 == 60
    assert res2 == 60
    assert _compile_py_formula_cached.cache_info().hits >= 1


def test_py_formula_dos_guards() -> None:
    """验证三类 DoS 炸弹（嵌套循环步数、幂炸弹、序列乘法 OOM）全部被安全拦截。"""
    eng = FormulaEvaluator(lambda r, c: "")

    # 1) 嵌套循环超步数上限
    r_loop = eng.evaluate_formula("=PY:\ns = 0\nfor i in range(200):\n  for j in range(200):\n    s += 1\nresult = s")
    assert r_loop == "#ERR"
    assert "最大迭代步数" in eng.last_error

    # 2) 幂运算炸弹 9**9**9
    r_pow = eng.evaluate_formula("=PY(9**9**9)")
    assert r_pow == "#ERR"
    assert "幂运算" in eng.last_error

    # 3) 字符串/列表乘法 OOM 炸弹
    r_str = eng.evaluate_formula('=PY("a" * 1000000000)')
    assert r_str == "#ERR"
    assert "序列重复长度" in eng.last_error

    r_list = eng.evaluate_formula("=PY([0] * 100000000)")
    assert r_list == "#ERR"
    assert "序列重复长度" in eng.last_error


def test_rewrite_py_formula_rows_preserves_local_vars() -> None:
    """验证 =PY: 行号改写不误改小写局部变量 x1/c2，且准确映射大写裸坐标与 rng() 范围。"""
    src = '=PY:\nx1 = B2 * 2\nc2 = sum(rng("B2:B2"))\nresult = x1 + c2'
    row_map = {1: (3, 5)}  # 原第 2 行(索引 1) 展开为第 4~6 行(索引 3~5)
    rewritten = _rewrite_formula_rows(src, row_map)
    assert "x1 =" in rewritten
    assert "c2 =" in rewritten
    assert 'rng("B4:B6")' in rewritten

    # 单行平移场景（原第 2 行平移到第 5 行）
    rewritten_single = _rewrite_formula_rows('=PY:\nx1 = B2 + cell("C2")\nresult = x1', {1: (4, 4)})
    assert "x1 = B5" in rewritten_single
    assert 'cell("C5")' in rewritten_single


def test_render_report_py_formula_error_and_excel_skip() -> None:
    """验证 render_report 对出错 =PY 透传 formulaError，且正常 =PY 不写入 Excel formula 字段防 #NAME?。"""
    cfg = {
        "sheets": [
            {
                "name": "测试表",
                "rows": 3,
                "cols": 3,
                "cells": {
                    "0,0": {"value": 10},
                    "0,1": {"value": "=PY(A1 * 3)"},
                    "0,2": {"value": "=PY(1 / 0)"},
                    "1,0": {"value": "=A1+5"},
                },
            }
        ]
    }
    rendered = render_report(cfg, runtime_params={})
    cells = rendered["sheets"][0]["cells"]
    assert cells["0,1"]["raw"] == 30
    assert "formula" not in cells["0,1"]  # =PY 不写入 Excel 公式，防止 WPS/Excel #NAME?
    assert cells["0,2"]["raw"] == "#ERR"
    assert "ZeroDivisionError" in cells["0,2"].get("formulaError", "")
    assert cells["1,0"]["formula"] == "=A1+5"  # 普通 Excel 公式仍保留


def test_eval_python_formula_live_data_sampling(client: TestClient) -> None:
    """验证设计器试算接口支持自动注入真实数据集样本替代 #{ds.field} 占位符。"""
    resp = client.post(
        "/api/reports/eval-python-formula",
        json={
            "code": "round(B2 * 2, 2)",
            "cells": {"1,1": "#{sales.amount}"},
            "cur_row": 1,
            "use_live_data": True,
        },
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["live_sampled"] is True
    assert "sales" in data["sample_datasets"]
    assert isinstance(data["result"], (int, float)) and data["result"] > 0


# =========================================================================
# 2. /api/versions/diff 真实表名 versions 回归
# =========================================================================

def test_versions_diff_http_endpoint(client: TestClient) -> None:
    """验证修复 template_versions -> versions 表名后 /api/versions/diff HTTP 路由正常返回结构化差异。"""
    with get_meta_conn() as conn:
        rpt = conn.execute("SELECT id, name, config_json FROM reports WHERE deleted_at = '' ORDER BY id LIMIT 1").fetchone()
        assert rpt is not None
        rpt_id = int(rpt["id"])
        cur = conn.execute(
            "INSERT INTO versions (target_type, target_id, version_no, name, note, config_json, created_at) VALUES ('report', ?, 999, ?, 'v172 diff test', ?, datetime('now'))",
            (rpt_id, rpt["name"], rpt["config_json"]),
        )
        ver_id = int(cur.lastrowid)

    try:
        resp = client.get(f"/api/versions/diff?target_type=report&from_version_id={ver_id}")
        assert resp.status_code == 200
        body = resp.json()
        assert "from_label" in body and "to_label" in body
        assert "summary" in body
    finally:
        with get_meta_conn() as conn:
            conn.execute("DELETE FROM versions WHERE id = ?", (ver_id,))


# =========================================================================
# 3. AI 精修防假执行、Copilot 防误触、多轮 Chat2BI、SSE、文档缓存与 SSRF
# =========================================================================

def test_ai_refine_unsupported_not_fake_applied(client: TestClient) -> None:
    """验证未命中离线规则（且无外部 LLM）时不再假执行，也不污染 versions 表。"""
    res_local = ai_refine_template("report", {"sheets": [{"cells": {}}]}, "把按月统计改成按季度并新增同比增长列", "测试表")
    assert res_local["applied"] is False
    assert res_local["mode"] == "unsupported"
    assert res_local["changes"] == []
    assert "aiLastRefineNote" not in res_local["config"]

    with get_meta_conn() as conn:
        rpt = conn.execute("SELECT id FROM reports WHERE deleted_at = '' ORDER BY id LIMIT 1").fetchone()
        rpt_id = int(rpt["id"])
        before_cnt = conn.execute("SELECT COUNT(*) FROM versions WHERE target_type='report' AND target_id=?", (rpt_id,)).fetchone()[0]

    resp = client.post(
        "/api/ai/refine",
        json={"target_type": "report", "target_id": rpt_id, "instruction": "请按神秘星象重新编排所有列宽"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["applied"] is False
    assert body["snapshot_id"] == 0

    with get_meta_conn() as conn:
        after_cnt = conn.execute("SELECT COUNT(*) FROM versions WHERE target_type='report' AND target_id=?", (rpt_id,)).fetchone()[0]
    assert after_cnt == before_cnt


def test_copilot_prevents_false_refine_and_supports_sse_and_history(client: TestClient) -> None:
    """验证 Copilot 防误触（分析+优化建议走 chat2bi）、SSE 流式响应与多轮追问。"""
    with get_meta_conn() as conn:
        rpt = conn.execute("SELECT id FROM reports WHERE deleted_at = '' ORDER BY id LIMIT 1").fetchone()
        rpt_id = int(rpt["id"])

    # 1) 打开报表状态下问“分析利润下滑原因并给出优化建议”不应误触 refine_current
    r1 = client.post(
        "/api/ai/copilot",
        json={
            "prompt": "帮我分析一下销售利润下滑原因并给出优化建议",
            "context": {"active_scene": "general", "target_type": "report", "target_id": rpt_id},
        },
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["intent"] == "chat2bi"
    ds_code = d1["data"]["dataset_code"]

    # 2) 多轮追问：带 history 问“改成折线图只看前3名”继承数据集并切换为 line
    r2 = chat2bi_analyze(
        "改成折线图只看前3名",
        history=[{"role": "user", "content": "统计销售额", "dataset_code": ds_code}],
    )
    assert r2["dataset_code"] == ds_code
    assert r2["recommended_chart"]["type"] == "line"
    assert len(r2["rows"]) <= 3

    # 3) SSE 流式接口推送 status / delta / done
    r_sse = client.post(
        "/api/ai/copilot/stream",
        json={"prompt": "按区域统计订单金额排行前3", "context": {"active_scene": "general"}},
    )
    assert r_sse.status_code == 200
    assert "text/event-stream" in r_sse.headers.get("content-type", "")
    txt = r_sse.text
    assert "event: status" in txt
    assert "event: delta" in txt
    assert "event: done" in txt


def test_document_ai_cache_and_locked_reuse() -> None:
    """验证文档 ai_analysis 块内容哈希缓存命中与 locked=True 锁定复用。"""
    blocks = [{"type": "heading", "text": "季度经营复盘"}, {"type": "kpi", "items": [{"label": "营收", "value": "1200万"}]}]
    r1 = ai_analyze_document_context("总结经营亮点", blocks, title="AI结论", style="executive", force_refresh=True)
    assert r1["cached"] is False
    r2 = ai_analyze_document_context("总结经营亮点", blocks, title="AI结论", style="executive", force_refresh=False)
    assert r2["cached"] is True
    assert r2["text"] == r1["text"]

    # 锁定模式直接复用 lockedText
    doc_cfg = {
        "page": {"size": "A4"},
        "blocks": [
            {"type": "heading", "text": "锁定测试文档"},
            {
                "id": "ai_lock_1",
                "type": "ai_analysis",
                "title": "审定结论",
                "prompt": "分析数据",
                "locked": True,
                "lockedText": "这是人工审定并锁定的最终结论文本。",
            },
        ],
    }
    rd = render_document(doc_cfg, runtime_params={})
    ai_blk = [b for b in rd["blocks"] if b.get("type") == "ai_analysis"][0]
    assert ai_blk["mode"] == "locked"
    assert ai_blk["locked"] is True
    assert ai_blk["text"] == "这是人工审定并锁定的最终结论文本。"


def test_ai_api_url_ssrf_guard() -> None:
    """验证 AI URL 拦截云元数据地址并放行本机 Ollama。"""
    with pytest.raises(ValueError):
        _validate_ai_api_url("http://169.254.169.254/latest/meta-data", provider="custom")
    with pytest.raises(ValueError):
        _validate_ai_api_url("file:///etc/passwd", provider="custom")
    # 本机 Ollama 显式放行
    _validate_ai_api_url("http://127.0.0.1:11434/v1/chat/completions", provider="ollama")
