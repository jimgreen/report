"""v24.4 全链路深挖复查闭环专项测试（真运行态行为验证，杜绝假断言）。"""

from __future__ import annotations

import base64
import io
import json
import os
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from backend.db import flush_audit_logs, get_data_dir, get_meta_conn, now_iso
from backend.main import app
from backend.seed import seed_initial_data
from backend.services.action_service import _write_audit
from backend.services.auth_service import sign_session, verify_password
from backend.services.document_export import export_document_to_docx, export_document_to_html, export_document_to_pdf
from backend.services.photo_deconstruct import (
    deconstruct_photo_to_document,
    deconstruct_photo_to_report,
    preview_photo_deconstruct,
)
from backend.services.scheduler_service import prune_expired_leases, try_acquire_lease
from backend.services.standalone_site_server import render_standalone_start_bat, render_standalone_start_command
from backend.services.web_site_service import (
    build_web_site_package_zip,
    create_web_site,
    delete_web_site,
    render_published_site_html,
)

ROOT = Path(__file__).resolve().parents[1]


def _make_png_b64() -> str:
    from PIL import Image

    im = Image.new("RGB", (240, 140), (14, 30, 56))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def test_v24_4_scheduler_lease_prune_and_atomic_acquire():
    """定时调度清理过期租约使用 expires_at 不抛 SQL 错误，且原子抢锁防止不同节点重复抢跑。"""
    key = "test_v24_4_atomic_slot"
    assert try_acquire_lease(key, ttl_sec=60, owner_id="node-A") is True
    assert try_acquire_lease(key, ttl_sec=60, owner_id="node-B") is False
    # 写入一条已过期租约，验证 prune_expired_leases 正常清理无 OperationalError
    with get_meta_conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO scheduler_leases (job_key, owner_id, expires_at, updated_at) VALUES (?, ?, ?, ?)",
            ("test_v24_4_expired", "node-old", 100.0, now_iso()),
        )
    deleted = prune_expired_leases(120)
    assert deleted >= 1


def test_v24_4_seed_fast_path_heals_moved_sqlite_paths():
    """即使命中 seed_all_ver 快路径，目录迁移后的内置 sample_business.db 路径仍会自动自愈。"""
    seed_initial_data()
    expected = str(get_data_dir() / "sample_business.db")
    with get_meta_conn() as conn:
        row = conn.execute("SELECT id, config_json FROM datasources WHERE type = 'sqlite' ORDER BY id LIMIT 1").fetchone()
        assert row is not None
        cfg = json.loads(row["config_json"] or "{}")
        cfg["path"] = "C:/old_moved_dir/sample_business.db"
        conn.execute("UPDATE datasources SET config_json = ? WHERE id = ?", (json.dumps(cfg), row["id"]))

    # 命中快路径再次调用，应自动把路径自愈为当前目录
    seed_initial_data()
    with get_meta_conn() as conn:
        row2 = conn.execute("SELECT config_json FROM datasources WHERE id = ?", (row["id"],)).fetchone()
        cfg2 = json.loads(row2["config_json"] or "{}")
    assert cfg2["path"] == expected


def test_v24_4_figure_toc_dict_items_export_all_formats_no_500():
    """刷新图表目录后 items 为对象数组，HTML / PDF / DOCX 导出均不得抛 TypeError 或打印字典原文。"""
    rendered = {
        "title": "图表目录导出验证",
        "page": {"paper": "A4", "showHeader": True, "showFooter": True, "pageNumFormat": "dash"},
        "blocks": [
            {
                "type": "toc_preview",
                "tocKind": "figure",
                "title": "图 表 目 录",
                "items": [
                    {"id": "b1", "text": "图 1 · 负荷趋势图", "level": 1, "page": 2},
                    {"id": "b2", "text": "表 1 · 经营汇总表", "level": 1, "page": 3},
                ],
            },
            {"type": "paragraph", "text": "正文内容"},
        ],
    }
    html_bytes = export_document_to_html(rendered, title="图表目录导出验证")
    html_str = html_bytes.decode("utf-8")
    assert "图 1 · 负荷趋势图" in html_str
    assert "{'id':" not in html_str

    pdf_bytes = export_document_to_pdf(rendered, title="图表目录导出验证")
    assert pdf_bytes.startswith(b"%PDF-")

    docx_bytes = export_document_to_docx(rendered, rendered, title="图表目录导出验证")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
    assert "图 1 · 负荷趋势图" in doc_xml


def test_v24_4_photo_deconstruct_real_dataset_fields_and_format_passthrough():
    """识图生成表单/文档传 dataset_code 真实探测字段写 #{ds.field}，且预检不返回 rgb_cached。"""
    seed_initial_data()
    img_b64 = _make_png_b64()
    prev = preview_photo_deconstruct(img_b64, prompt="电网大屏")
    assert prev["detected"]["format"] != "rgb_cached"

    rpt = deconstruct_photo_to_report(img_b64, prompt="销售明细表", dataset_code="sales")
    cells_json = json.dumps(rpt["config"], ensure_ascii=False)
    assert "#{sales." in cells_json

    doc = deconstruct_photo_to_document(img_b64, prompt="销售报告", dataset_code="sales")
    doc_json = json.dumps(doc["config"], ensure_ascii=False)
    assert "#{sales." in doc_json


def test_v24_4_security_hardening_empty_site_zip_shell_xss_audit_and_prod_rbac():
    """验证空数据集站 ZIP 零数据源泄露、启动脚本防命令注入、CSS 防闭合逃逸、审计落库及 prod 鉴权。"""
    # 1. 空哈希密码拒绝
    assert verify_password("anything", "") is False

    # 2. 启动脚本剥离命令注入元字符
    bat = render_standalone_start_bat('演示站 & calc.exe | whoami', "site_demo")
    assert "& calc.exe" not in bat and "| whoami" not in bat
    cmd = render_standalone_start_command('演示站 $(id) `whoami`', "site_demo")
    assert "$(id)" not in cmd and "`whoami`" not in cmd

    # 3. custom_css 剥离 </style> 防逃逸 + 空数据集站 ZIP 不泄露全平台数据源
    empty_site = create_web_site({
        "name": "空白安全测试站",
        "code": "site_v24_4_empty_sec",
        "scene_code": "general",
        "status": "draft",
        "config": {
            "navTree": [{"id": "n1", "title": "首页", "nodeType": "portal_blocks", "blocks": []}],
            "interaction": {"customCss": "body{}</style><script>alert(1)</script>"},
        },
    })
    try:
        html_out = render_published_site_html(empty_site)
        assert "</style><script>alert(1)" not in html_out
        _fn, zip_bytes = build_web_site_package_zip(empty_site["id"], include_runtime=True, include_datasources=True, include_sqlite_db=True)
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = zf.namelist()
            assert not any(n.startswith("db/") for n in names), f"Empty site leaked DBs: {names}"
            ds_json = json.loads(zf.read("config/datasources.json").decode("utf-8"))
            assert ds_json == [], f"Empty site leaked datasources: {ds_json}"
    finally:
        delete_web_site(empty_site["id"])

    # 4. action_service 审计日志真实落库 audit_logs
    _write_audit("test_v24_4_act", "cmd", "42", "verify audit schema", operator="qa_tester")
    flush_audit_logs(2.0)
    with get_meta_conn() as conn:
        arow = conn.execute(
            "SELECT summary FROM audit_logs WHERE username = 'qa_tester' ORDER BY id DESC LIMIT 1"
        ).fetchone()
    assert arow is not None and "test_v24_4_act" in arow["summary"]

    # 5. prod 模式安全收敛：匿名敏感 GET、匿名 datasets/preview、designer 提权 embed-ticket 全部返回 403
    client = TestClient(app)
    old_mode = os.environ.get("REPORT_MODE")
    os.environ["REPORT_MODE"] = "prod"
    try:
        assert client.get("/api/system/backup").status_code == 403
        assert client.post("/api/datasets/preview", json={"datasource_id": 1, "query_text": "SELECT 1"}).status_code == 403
        des_tok = sign_session("des1", "designer", "default")
        r_esc = client.post(
            "/api/auth/embed-ticket",
            json={"username": "admin", "role": "admin"},
            headers={"Authorization": f"Bearer {des_tok}"},
        )
        assert r_esc.status_code == 403
    finally:
        if old_mode is None:
            os.environ.pop("REPORT_MODE", None)
        else:
            os.environ["REPORT_MODE"] = old_mode


def test_v24_4_css_modal_mask_ctx_menu_and_runtime_guards():
    """验证 .modal-mask 样式补齐、.ctx-menu 保持 overflow:visible 不裁切二级菜单、previewContainer 与 _disposed 消费。"""
    css = (ROOT / "frontend" / "css" / "app.css").read_text(encoding="utf-8")
    assert ".modal-mask {" in css or ".modal-backdrop,\n.modal-mask {" in css
    assert ".ctx-menu.is-scrollable" in css
    m_ctx = css.split(".ctx-menu {", 1)[1].split("}", 1)[0]
    assert "overflow: visible;" in m_ctx and "overflow-y: auto" not in m_ctx

    prev_js = (ROOT / "frontend" / "js" / "preview_ui.js").read_text(encoding="utf-8")
    assert 'getElementById("previewContent")' not in prev_js
    assert 'getElementById("previewContainer")' in prev_js

    rt_js = (ROOT / "frontend" / "js" / "screen_runtime.js").read_text(encoding="utf-8")
    assert rt_js.count("this._disposed") >= 4
