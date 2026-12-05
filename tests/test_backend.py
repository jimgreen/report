"""Report V3.0 全量自动化测试套件：
覆盖 SQLite V3 迁移、LRU 缓存、数据字典、分组小计与数据条/趋势图标、
RMBUPPER 财务大写与套打固定行补空行、智能生成报表/大屏、可视化/AI SQL、
派生列与 Web 数据填报写回、版本历史回滚、定时归档与高温告警、带密码分享、RBAC 登录与系统诊断备份。
"""

from __future__ import annotations

import base64
import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("REPORT_DATA_DIR", str(tmp_path))
    from backend.services.cache_service import query_cache

    query_cache.invalidate_prefix()
    query_cache.hits = 0
    query_cache.misses = 0

    from backend.main import app, bootstrap_storage

    bootstrap_storage()
    with TestClient(app) as tc:
        yield tc


def test_overview_and_seed_v3(client: TestClient) -> None:
    resp = client.get("/api/overview")
    assert resp.status_code == 200
    data = resp.json()
    assert data["datasources"] >= 2
    assert data["datasets"] >= 11
    assert data["dictionaries"] >= 3
    assert data["reports"] >= 4
    assert data["dashboards"] >= 2
    assert data["jobs"] >= 2


def test_formula_rmbupper_and_v3_functions() -> None:
    from backend.services.formula_engine import FormulaEvaluator, number_to_rmb_upper

    assert number_to_rmb_upper(0) == "零元整"
    assert number_to_rmb_upper(196300) == "壹拾玖万陆仟叁佰元整"
    assert number_to_rmb_upper(1234.56) == "壹仟贰佰叁拾肆元伍角陆分"

    grid = {
        (0, 0): "华东", (0, 1): "Q1", (0, 2): 100,
        (1, 0): "华北", (1, 1): "Q1", (1, 2): 250,
        (2, 0): "华东", (2, 1): "Q2", (2, 2): 150,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    assert ev.evaluate_formula("=SUM(C1:C3)") == 500
    assert ev.evaluate_formula('=SUMIFS(C1:C3, A1:A3, "华东", B1:B3, "Q2")') == 150
    assert ev.evaluate_formula("=RMBUPPER(500)") == "伍佰元整"
    assert ev.evaluate_formula("=PERCENT(150, 500)") == 30.0
    assert ev.evaluate_formula("=ROWNUM()", cur_row=4) == 5


def test_group_subtotal_databar_iconset_and_no_double_counting(client: TestClient) -> None:
    reports = client.get("/api/reports").json()
    sales_rpt = next(r for r in reports if r["code"] == "rpt_sales_group")

    full_resp = client.post(f"/api/reports/{sales_rpt['id']}/render", json={"params": {}})
    assert full_resp.status_code == 200
    sheet = full_resp.json()["sheets"][0]
    assert sheet["rows"] == 40
    assert len(sheet["subtotalRows"]) == 4
    assert sheet["cells"][f"{sheet['rows'] - 1},6"]["raw"] == 802
    assert abs(sheet["cells"][f"{sheet['rows'] - 1},7"]["raw"] - 3369390.0) < 0.01

    # 验证数据条与趋势图标集计算输出
    assert any("dataBarPct" in c for c in sheet["cells"].values())
    assert any("iconTrend" in c for c in sheet["cells"].values())


def test_dispatch_fixed_rows_pad_rmbupper_and_svg(client: TestClient) -> None:
    """验证出库套打单：5 条明细按 fixedRowsPerPage=8 自动补足 3 空行、RMBUPPER 大写与高清 SVG 条码/二维码。"""
    reports = client.get("/api/reports").json()
    disp_rpt = next(r for r in reports if r["code"] == "rpt_warehouse_dispatch")

    ren = client.post(f"/api/reports/{disp_rpt['id']}/render", json={"params": {}}).json()
    sheet = ren["sheets"][0]
    cells = sheet["cells"]
    # 4 行表头 + 8 行（5明细+3空行）+ 合计行(12) + 大写行(13) + 签字行(14) = 15 行
    assert sheet["rows"] == 15
    assert "<svg" in cells["0,6"]["svg"]
    assert "<svg" in cells["1,7"]["svg"]
    assert cells["13,2"]["display"] == "壹拾玖万陆仟叁佰元整"

    html_resp = client.post(f"/api/reports/{disp_rpt['id']}/export", json={"format": "html"})
    assert html_resp.status_code == 200
    assert b"<svg" in html_resp.content
    assert "Report 内部凭证".encode("utf-8") in html_resp.content


def test_smart_generators_and_visual_sql(client: TestClient) -> None:
    """验证 5 秒一键智能生成报表/大屏、可视化 SQL 与离线 AI SQL 辅助。"""
    sr = client.post("/api/smart/report", json={"dataset_code": "sales", "title": "自动销售表"})
    assert sr.status_code == 200
    rpt = sr.json()
    ren = client.post(f"/api/reports/{rpt['id']}/render", json={"params": {}})
    assert ren.status_code == 200
    assert len(ren.json()["sheets"][0]["charts"]) >= 1

    sb = client.post("/api/smart/dashboard", json={"dataset_code": "kpi_monthly", "title": "自动KPI大屏"})
    assert sb.status_code == 200
    assert len(sb.json()["config"]["widgets"]) >= 8

    vsql = client.post(
        "/api/smart/sql",
        json={"table": "sales_orders", "columns": ["region"], "aggregations": [{"column": "amount", "op": "SUM", "alias": "sum_amt"}], "limit": 50},
    )
    assert vsql.status_code == 200
    assert "GROUP BY region" in vsql.json()["sql"]

    aisql = client.post("/api/smart/ai-sql", json={"prompt": "按区域汇总销售额排行"})
    assert aisql.status_code == 200
    assert "SELECT" in aisql.json()["sql"].upper()


def test_computed_column_and_web_writeback(client: TestClient) -> None:
    """验证派生计算列 exec_rate 与 Web 填报写回 SQLite 数据库。"""
    reports = client.get("/api/reports").json()
    fill_rpt = next(r for r in reports if r["code"] == "rpt_budget_fill")

    ren1 = client.post(f"/api/reports/{fill_rpt['id']}/render", json={"params": {}}).json()
    c_edit = ren1["sheets"][0]["cells"]["2,2"]
    assert c_edit["editable"]["table"] == "budget_entries"
    pk_val = c_edit["editable"]["pkValue"]

    wb = client.post(
        "/api/writeback",
        json={"table": "budget_entries", "pk_field": "id", "changes": [{"pkValue": pk_val, "field": "actual_amount", "value": 480000.0}]},
    )
    assert wb.status_code == 200
    assert wb.json()["updated"] == 1

    ren2 = client.post(f"/api/reports/{fill_rpt['id']}/render", json={"params": {}}).json()
    # actual_amount=480000 / budget_amount=480000 -> 派生列 exec_rate=100.00%
    assert ren2["sheets"][0]["cells"]["2,4"]["display"] == "100.00%"


def test_version_history_and_restore(client: TestClient) -> None:
    """验证保存自动生成版本快照并一键回滚。"""
    rpt = client.post("/api/reports", json={"name": "版本测试V1", "code": "rpt_ver_t1", "config": {"sheets": []}}).json()
    client.put(f"/api/reports/{rpt['id']}", json={"name": "版本测试V2", "code": "rpt_ver_t1", "config": {"sheets": []}, "version_note": "改名V2"})
    vers = client.get(f"/api/versions/report/{rpt['id']}").json()
    assert len(vers) >= 2
    v1 = next(v for v in vers if v["version_no"] == 1)

    restored = client.post(f"/api/versions/{v1['id']}/restore").json()
    assert restored["name"] == "版本测试V1"


def test_scheduled_jobs_snapshot_and_alert(client: TestClient) -> None:
    """验证定时快照归档下载与高温阈值告警执行。"""
    jobs = client.get("/api/jobs").json()
    snap_job = next(j for j in jobs if j["job_type"] == "snapshot")
    alert_job = next(j for j in jobs if j["job_type"] == "alert")

    r_snap = client.post(f"/api/jobs/{snap_job['id']}/run").json()
    assert r_snap["status"] == "ok"
    assert r_snap["artifact_file"].endswith(".xlsx")
    dl = client.get(f"/api/snapshots/{r_snap['artifact_file']}")
    assert dl.status_code == 200
    wb = load_workbook(io.BytesIO(dl.content))
    assert len(wb.sheetnames) >= 1

    r_alert = client.post(f"/api/jobs/{alert_job['id']}/run").json()
    # 示例库存在 temp_c=61.7 > 60.0 的告警设备
    assert r_alert["status"] == "alert"


def test_password_share_rbac_backup_and_upload(client: TestClient) -> None:
    """验证带密码分享校验、RBAC 登录、诊断、一键备份与 CSV 上传。"""
    dashes = client.get("/api/dashboards").json()
    sh = client.post(
        "/api/shares",
        json={"target_type": "dashboard", "target_id": dashes[0]["id"], "password": "secret88", "watermark_text": "机密"},
    ).json()
    assert sh["has_password"] is True
    token = sh["token"]
    assert client.post(f"/api/shares/{token}/verify", json={"password": "wrong"}).status_code == 403
    ok_v = client.post(f"/api/shares/{token}/verify", json={"password": "secret88"})
    assert ok_v.status_code == 200
    assert ok_v.json()["watermark_text"] == "机密"

    # RBAC 登录与系统诊断/备份
    lg = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert lg.status_code == 200
    assert lg.json()["role"] == "admin"

    diag = client.get("/api/system/diagnostics")
    assert diag.status_code == 200
    assert diag.json()["meta_db_kb"] > 0

    bk = client.get("/api/system/backup")
    assert bk.status_code == 200
    assert bk.content.startswith(b"SQLite format 3")

    # CSV Base64 上传
    csv_bytes = "city,sales\n杭州,128000\n南京,96000\n".encode("utf-8")
    up = client.post(
        "/api/datasets/upload",
        json={"filename": "t.csv", "content_base64": base64.b64encode(csv_bytes).decode("ascii"), "code": "up_v3"},
    )
    assert up.status_code == 200
    assert up.json()["imported_rows"] == 2


def test_document_blocks_render_and_5_formats_export(client):
    """验证文档模板渲染（动态指标+人民币大写+表图）及 DOCX/WPS/DOC/PDF/HTML 五格式原生导出。"""
    import io
    import zipfile

    docs = client.get("/api/documents").json()
    assert len(docs) >= 2
    monthly = next(d for d in docs if d["code"] == "doc_monthly_ops")

    # 渲染验证
    rd = client.post(f"/api/documents/{monthly['id']}/render", json={"params": {}})
    assert rd.status_code == 200
    body = rd.json()
    assert body["mode"] == "blocks"
    callout = next(b for b in body["blocks"] if b["type"] == "callout")
    assert "元" in callout["text"] and "RMBUPPER" not in callout["text"]
    tbl = next(b for b in body["blocks"] if b["type"] == "table")
    assert len(tbl["rows"]) >= 4
    ch = next(b for b in body["blocks"] if b["type"] == "chart")
    assert len(ch["values"]) >= 6

    # 1. DOCX 验证（含标准 OOXML 与内嵌 PNG 图表）
    r_docx = client.post(f"/api/documents/{monthly['id']}/export", json={"format": "docx"})
    assert r_docx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_docx.content), "r") as zf:
        names = set(zf.namelist())
        assert "word/document.xml" in names
        assert any(n.startswith("word/media/") and n.endswith(".png") for n in names)
        xml_txt = zf.read("word/document.xml").decode("utf-8")
        assert "2026 年度经营分析自动报告" in xml_txt

    # 2. WPS 验证
    r_wps = client.post(f"/api/documents/{monthly['id']}/export", json={"format": "wps"})
    assert r_wps.status_code == 200
    assert zipfile.is_zipfile(io.BytesIO(r_wps.content))

    # 3. DOC 验证
    r_doc = client.post(f"/api/documents/{monthly['id']}/export", json={"format": "doc"})
    assert r_doc.status_code == 200
    assert b"urn:schemas-microsoft-com:office:word" in r_doc.content

    # 4. PDF 验证（原生 PDF 1.4 + CJK 字体 + 合法 EOF）
    r_pdf = client.post(f"/api/documents/{monthly['id']}/export", json={"format": "pdf"})
    assert r_pdf.status_code == 200
    assert r_pdf.content.startswith(b"%PDF-1.4")
    assert b"STSong-Light" in r_pdf.content
    assert b"%%EOF" in r_pdf.content

    # 5. HTML 验证
    r_html = client.post(f"/api/documents/{monthly['id']}/export", json={"format": "html"})
    assert r_html.status_code == 200
    assert "<svg" in r_html.text


def test_word_wps_standard_template_upload_and_lossless_inject(client):
    """验证加载带固定样式/封面/自动目录的 Word/WPS 标准母版，自动扫描占位符并无损注入真实数据、表格与高清图表。"""
    import base64
    import io
    import zipfile

    # 下载内置标准封面+目录母版
    sample_resp = client.get("/api/documents/sample-template.docx")
    assert sample_resp.status_code == 200
    sample_bytes = sample_resp.content
    assert zipfile.is_zipfile(io.BytesIO(sample_bytes))

    # 新建文档并上传该 Word 母版（模拟用户上传自己的 .docx / .wps）
    created = client.post(
        "/api/documents",
        json={"name": "标准母版注入验证", "code": "doc_word_tpl_test", "category": "word_tpl", "config": {}},
    )
    assert created.status_code == 200
    doc_id = created.json()["id"]

    up = client.post(
        f"/api/documents/{doc_id}/upload-template",
        json={
            "filename": "公司标准汇报母版.docx",
            "content_base64": base64.b64encode(sample_bytes).decode("ascii"),
        },
    )
    assert up.status_code == 200
    meta = up.json()["templateMeta"]
    assert meta["hasCover"] is True
    assert meta["hasToc"] is True
    ph_keys = {p["key"] for p in meta["placeholders"]}
    assert "report_title" in ph_keys
    assert "summary_text" in ph_keys
    assert "chart:monthly_trend" in ph_keys
    assert "table:region_summary" in ph_keys

    # 一键加载内置示范绑定并无损导出 DOCX & PDF
    ld = client.post(f"/api/documents/{doc_id}/load-sample-template")
    assert ld.status_code == 200

    rd = client.post(f"/api/documents/{doc_id}/render", json={"params": {}})
    assert rd.status_code == 200
    assert rd.json()["mode"] == "template"
    assert any(b["type"] == "cover_banner" for b in rd.json()["blocks"])
    assert any(b["type"] == "toc_preview" for b in rd.json()["blocks"])

    exp_docx = client.post(f"/api/documents/{doc_id}/export", json={"format": "docx"})
    assert exp_docx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp_docx.content), "r") as zf:
        names = set(zf.namelist())
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        settings_xml = zf.read("word/settings.xml").decode("utf-8")
        # 保留自动目录 TOC 与自动更新域标记
        assert "TOC" in doc_xml
        assert "updateFields" in settings_xml
        # 占位符均已被真实数据、表格和图表替换
        assert "{{report_title}}" not in doc_xml
        assert "{{table:region_summary}}" not in doc_xml
        assert "{{chart:monthly_trend}}" not in doc_xml
        assert "2026 年度企业经营分析标准报告" in doc_xml
        assert "华东" in doc_xml
        assert "<w:drawing>" in doc_xml
        pngs = [n for n in names if n.startswith("word/media/report_chart_") and n.endswith(".png")]
        assert len(pngs) >= 2
        # 确认每个写入的 PNG 具备合法 PNG 文件头
        for p in pngs:
            assert zf.read(p).startswith(b"\x89PNG\r\n\x1a\n")

    # 原模板同样可输出中文 PDF
    exp_pdf = client.post(f"/api/documents/{doc_id}/export", json={"format": "pdf"})
    assert exp_pdf.status_code == 200
    assert exp_pdf.content.startswith(b"%PDF-1.4")


def test_scheduled_doc_snapshot_job_docx_and_pdf(client):
    """验证定时文档输出任务（doc_snapshot）自动归档 DOCX / PDF 并可下载。"""
    docs = client.get("/api/documents").json()
    doc_id = docs[0]["id"]

    job_pdf = client.post(
        "/api/jobs",
        json={
            "name": "定时巡检PDF输出",
            "job_type": "doc_snapshot",
            "target_id": doc_id,
            "interval_minutes": 60,
            "export_format": "pdf",
            "enabled": True,
        },
    )
    assert job_pdf.status_code == 200
    jid = job_pdf.json()["id"]

    run_res = client.post(f"/api/jobs/{jid}/run")
    assert run_res.status_code == 200
    data = run_res.json()
    assert data["status"] == "ok"
    assert data["artifact_file"].endswith(".pdf")

    dl = client.get(f"/api/snapshots/{data['artifact_file']}")
    assert dl.status_code == 200
    assert dl.content.startswith(b"%PDF-1.4")


def test_fs_tree_and_report_pdf_docx_and_dbsum_and_writeback_crud(client):
    """验证服务器多级文件树 API、DBSUM/STRVAL 函数、报表 PDF/DOCX 原生导出与在线填报增删改闭环。"""
    import io
    import zipfile

    # 1. 服务器多级文件树 API
    roots = client.get("/api/fs/roots")
    assert roots.status_code == 200
    roots_data = roots.json()
    assert len(roots_data) >= 1

    tree = client.get("/api/fs/tree", params={"path": roots_data[0]["path"], "ext": ".db,.sqlite"})
    assert tree.status_code == 200
    entries = tree.json()["entries"]
    assert any(e["type"] == "file" and e["name"].endswith(".db") for e in entries)

    # 2. 报表原生 PDF 与 DOCX 导出 + DBSUM/STRVAL 公式
    rpts = client.get("/api/reports").json()
    rid = rpts[0]["id"]
    pdf_resp = client.post(f"/api/reports/{rid}/export", json={"format": "pdf"})
    assert pdf_resp.status_code == 200
    assert pdf_resp.content.startswith(b"%PDF-1.4")

    docx_resp = client.post(f"/api/reports/{rid}/export", json={"format": "docx"})
    assert docx_resp.status_code == 200
    assert zipfile.is_zipfile(io.BytesIO(docx_resp.content))

    from backend.services.formula_engine import FormulaEvaluator

    ev = FormulaEvaluator(lambda _r, _c: "", datasets_data={"s": [{"v": 10}, {"v": 25}]})
    assert ev.evaluate_formula("=DBSUM(s, v)") == 35.0
    assert ev.evaluate_formula("=DBCOUNT(s)") == 2
    assert ev.evaluate_formula("=STRVAL('', '默认')") == "默认"

    # 3. 在线填报新增/删除闭环
    ins = client.post(
        "/api/writeback",
        json={
            "table": "budget_entries",
            "pk_field": "id",
            "changes": [],
            "inserts": [{"dept": "测试部", "quarter": "2026Q4", "budget_amount": 50000, "actual_amount": 12000, "owner": "tester", "remark": "new"}],
            "deletes": [],
        },
    )
    assert ins.status_code == 200
    assert ins.json()["inserted"] == 1


def test_prod_mode_rbac_guard_and_template_edits_writeback(client, monkeypatch):
    """验证 REPORT_MODE=prod 生产写接口拦截生效，以及 Word 原模板纸面段落编辑无损回写 DOCX。"""
    import io
    import zipfile

    # 1. Word 原模板纸面段落编辑回写校验
    docs = client.get("/api/documents").json()
    did = docs[0]["id"]
    ld = client.post(f"/api/documents/{did}/load-sample-template")
    assert ld.status_code == 200
    cfg = ld.json()["document"]["config"]
    first_h = next(o for o in cfg["templateMeta"]["outline"] if o["kind"] == "heading")
    cfg["templateEdits"] = {str(first_h["pIndex"]): "一、纸面直接修改后的核心摘要标题"}
    exp = client.post(f"/api/documents/{did}/export", json={"format": "docx", "config": cfg})
    assert exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp.content), "r") as zf:
        xml_txt = zf.read("word/document.xml").decode("utf-8")
        assert "纸面直接修改后的核心摘要标题" in xml_txt

    # 2. 生产只读模式 RBAC 拦截校验
    monkeypatch.setenv("REPORT_MODE", "prod")
    blocked = client.post("/api/documents", json={"name": "unauth", "code": "unauth_doc", "config": {}})
    assert blocked.status_code == 403

    login = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert login.status_code == 200
    token = login.json()["token"]
    allowed = client.post(
        "/api/documents",
        json={"name": "auth_ok", "code": "auth_ok_doc", "config": {}},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert allowed.status_code == 200


def test_multidb_datasource_registry_and_crud_and_safety(client, monkeypatch):
    """验证国内外 20 种主流数据库注册表、CRUD 持久化、只读安全拦截及 ClickHouse/Milvus 零依赖 HTTP 查询。"""
    import json
    from backend.services import datasource_service as ds_svc

    # 1. 注册表覆盖全部国内外主流数据库
    types_resp = client.get("/api/datasources/types")
    assert types_resp.status_code == 200
    type_map = {item["type"]: item for item in types_resp.json()}
    required = {
        "polardb", "oceanbase", "gaussdb", "tdsql", "dm", "kingbase", "tidb",
        "mysql", "postgresql", "oracle", "mssql", "clickhouse",
        "mongodb", "redis", "milvus", "sqlite", "duckdb", "api", "json", "csv",
    }
    assert required.issubset(type_map.keys())
    assert type_map["clickhouse"]["available"] is True
    assert type_map["milvus"]["available"] is True

    # 2. 创建国产云/信创/Oracle/MSSQL/NoSQL/向量数据源均合法持久化
    samples = [
        ("阿里云 PolarDB", "polardb", {"host": "10.0.0.1", "port": 3306, "compatMode": "mysql", "database": "erp"}),
        ("蚂蚁 OceanBase", "oceanbase", {"host": "10.0.0.2", "port": 2881, "compatMode": "mysql", "user": "root", "tenant": "prod", "cluster": "ob1"}),
        ("华为 GaussDB", "gaussdb", {"host": "10.0.0.3", "port": 8000, "database": "dw", "schema": "public"}),
        ("腾讯 TDSQL", "tdsql", {"host": "10.0.0.4", "port": 3306, "compatMode": "postgresql", "database": "fin"}),
        ("达梦 DM8", "dm", {"host": "10.0.0.5", "port": 5236, "user": "SYSDBA", "schema": "SYSDBA"}),
        ("Oracle 生产库", "oracle", {"host": "10.0.0.6", "port": 1521, "serviceName": "ORCL", "user": "system"}),
        ("SQL Server", "mssql", {"host": "10.0.0.7", "port": 1433, "database": "master", "user": "sa"}),
        ("MongoDB 订单库", "mongodb", {"host": "10.0.0.8", "port": 27017, "database": "orders", "authSource": "admin"}),
        ("Redis 实时缓存", "redis", {"host": "10.0.0.9", "port": 6379, "db": 0}),
        ("Milvus 知识向量库", "milvus", {"host": "10.0.0.10", "port": 19530, "database": "default", "useRestApi": True}),
    ]
    for name, dstype, cfg in samples:
        r = client.post("/api/datasources", json={"name": name, "type": dstype, "config": cfg})
        assert r.status_code == 200, f"创建 {dstype} 失败: {r.text}"
        assert r.json()["type"] == dstype

    # 3. OceanBase 租户用户名拼装 & Redis 非只读命令安全拦截
    assert ds_svc._compose_oceanbase_user({"user": "admin", "tenant": "t1", "cluster": "c1"}) == "admin@t1#c1"
    try:
        ds_svc._execute_redis_query({"host": "127.0.0.1"}, "FLUSHALL", [], {}, 10)
        assert False, "应拦截 Redis 非只读命令"
    except ValueError as exc:
        assert "仅允许只读命令" in str(exc)

    # 4. Mock httpx 验证 ClickHouse HTTP 与 Milvus v2 REST 零依赖通道端到端工作
    class _FakeResp:
        def __init__(self, payload: dict):
            self.status_code = 200
            self._payload = payload
            self.text = json.dumps(payload)

        def json(self):
            return self._payload

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, **kwargs):
            if "/v2/vectordb/collections/list" in url:
                return _FakeResp({"code": 0, "data": ["kb_docs"]})
            if "/v2/vectordb/entities/query" in url:
                return _FakeResp({
                    "code": 0,
                    "data": [
                        {"id": 1, "title": "设备维护手册", "score": 0.96, "vec": [0.1] * 16},
                        {"id": 2, "title": "年度报表指南", "score": 0.91, "vec": [0.2] * 16},
                    ],
                })
            return _FakeResp({
                "meta": [{"name": "region"}, {"name": "total_sales"}],
                "data": [{"region": "华东", "total_sales": 98000}, {"region": "华南", "total_sales": 76000}],
            })

    monkeypatch.setattr(ds_svc.httpx, "Client", _FakeClient)
    ch_test = ds_svc.test_datasource_connection("clickhouse", {"host": "127.0.0.1", "port": 8123})
    assert ch_test["ok"] is True
    ch_res = ds_svc.execute_dataset_by_record(
        {"code": "ch_sales", "type": "sql", "query_text": "SELECT region, total_sales FROM t", "params_json": "[]", "config_json": "{}"},
        {"type": "clickhouse", "config_json": json.dumps({"host": "127.0.0.1", "port": 8123})},
        use_cache=False,
    )
    assert ch_res["fields"] == ["region", "total_sales"]
    assert ch_res["total"] == 2

    mv_test = ds_svc.test_datasource_connection("milvus", {"host": "127.0.0.1", "port": 19530, "useRestApi": True})
    assert mv_test["ok"] is True and mv_test["tables"] == ["kb_docs"]
    mv_res = ds_svc.execute_dataset_by_record(
        {
            "code": "mv_docs",
            "type": "milvus",
            "query_text": json.dumps({"collection": "kb_docs", "action": "query", "limit": 10}),
            "params_json": "[]",
            "config_json": "{}",
        },
        {"type": "milvus", "config_json": json.dumps({"host": "127.0.0.1", "port": 19530, "useRestApi": True})},
        use_cache=False,
    )
    assert mv_res["total"] == 2
    assert mv_res["rows"][0]["title"] == "设备维护手册"
    assert mv_res["rows"][0]["vec"].startswith("vec[16]")


def test_export_template_save_json_directory_and_overwrite(client, tmp_path):
    """验证模板导出到指定目录与指定名称、新建子目录、重名冲突(409)与确认覆盖(overwrite=True)。"""
    import json

    # 1. 新建导出子目录
    mk = client.post("/api/fs/mkdir", json={"parent": str(tmp_path), "name": "exports_v4"})
    assert mk.status_code == 200
    export_dir = mk.json()["path"]

    # 2. dirs_only 目录树仅返回文件夹
    tree = client.get("/api/fs/tree", params={"path": str(tmp_path), "dirs_only": "true"})
    assert tree.status_code == 200
    assert any(e["type"] == "dir" and e["name"] == "exports_v4" for e in tree.json()["entries"])

    # 3. 首次保存（自动补齐 .json）
    payload = {"name": "月度销售模板", "code": "sales_m", "config": {"version": 1}}
    sv1 = client.post(
        "/api/fs/save-json",
        json={"directory": export_dir, "filename": "my_custom_report", "content": payload, "overwrite": False},
    )
    assert sv1.status_code == 200
    saved_path = sv1.json()["path"]
    assert saved_path.endswith("my_custom_report.json")
    assert json.loads((tmp_path / "exports_v4" / "my_custom_report.json").read_text(encoding="utf-8"))["name"] == "月度销售模板"

    # 4. 同名未允许覆盖时返回 409 FILE_EXISTS
    sv_conflict = client.post(
        "/api/fs/save-json",
        json={"directory": export_dir, "filename": "my_custom_report.json", "content": payload, "overwrite": False},
    )
    assert sv_conflict.status_code == 409
    assert sv_conflict.json()["detail"]["code"] == "FILE_EXISTS"

    # 5. 允许覆盖时成功更新内容
    payload_v2 = {"name": "月度销售模板 V2", "code": "sales_m", "config": {"version": 2}}
    sv2 = client.post(
        "/api/fs/save-json",
        json={"directory": export_dir, "filename": "my_custom_report.json", "content": payload_v2, "overwrite": True},
    )
    assert sv2.status_code == 200
    assert json.loads((tmp_path / "exports_v4" / "my_custom_report.json").read_text(encoding="utf-8"))["config"]["version"] == 2

    # 6. 非法文件名拦截
    bad = client.post(
        "/api/fs/save-json",
        json={"directory": export_dir, "filename": "bad:name*.json", "content": payload, "overwrite": True},
    )
    assert bad.status_code == 400


def test_efile_and_excel_datasources_and_sql_join(client, tmp_path):
    """验证 E 文件（含 GBK 编码、多表块与跨表 SQL 联查）及 Excel（.xlsx 多 Sheet + HTML 伪装 .xls）。"""
    import openpyxl

    # 1. E 文件（使用 GBK 编码验证电力行业自动解码）
    e_text = """<! System=D5000 Version=2.0 Code=GBK !>
// 厂站与负荷
<Substation::Area>
@ id name voltage_kv
% 编号 厂站名称 电压等级
# 1 '华东500kV 枢纽站' 500
# 2 '华南220kV 变电站' 220
</Substation::Area>

<BusLoad>
@ station_id active_mw
# 1 1240.5
# 2 680.8
</BusLoad>
"""
    e_path = tmp_path / "grid_gbk.e"
    e_path.write_bytes(e_text.encode("gbk"))

    t_e = client.post("/api/datasources/test", json={"type": "efile", "config": {"path": str(e_path)}})
    assert t_e.status_code == 200 and t_e.json()["ok"] is True
    assert len(t_e.json()["tables"]) == 2

    ds_e = client.post("/api/datasources", json={"name": "电网E文件", "type": "efile", "config": {"path": str(e_path)}}).json()
    sc_e = client.get(f"/api/datasources/{ds_e['id']}/schema").json()
    assert len(sc_e["tables"]) == 2

    # 直接按表名读取 + 跨表 SQL JOIN 查询
    pv_tbl = client.post("/api/datasets/preview", json={"datasource_id": ds_e["id"], "type": "efile", "query_text": "Substation::Area"})
    assert pv_tbl.status_code == 200
    assert pv_tbl.json()["total"] == 2
    assert pv_tbl.json()["rows"][0]["name"] == "华东500kV 枢纽站"

    pv_sql = client.post(
        "/api/datasets/preview",
        json={
            "datasource_id": ds_e["id"],
            "type": "efile",
            "query_text": "SELECT s.name, b.active_mw FROM Substation_Area s JOIN BusLoad b ON s.id = b.station_id ORDER BY b.active_mw DESC",
        },
    )
    assert pv_sql.status_code == 200
    assert pv_sql.json()["rows"][0]["active_mw"] == 1240.5

    # 2. Excel (.xlsx 多 Sheet + 跨 Sheet SQL)
    xlsx_path = tmp_path / "finance.xlsx"
    wb = openpyxl.Workbook()
    ws1 = wb.active
    ws1.title = "Dept"
    ws1.append(["dept_id", "dept_name"])
    ws1.append([1, "研发中心"])
    ws1.append([2, "市场中心"])
    ws2 = wb.create_sheet("Budget")
    ws2.append(["dept_id", "amount"])
    ws2.append([1, 800000])
    ws2.append([2, 500000])
    wb.save(xlsx_path)

    t_x = client.post("/api/datasources/test", json={"type": "excel", "config": {"path": str(xlsx_path)}})
    assert t_x.status_code == 200 and t_x.json()["ok"] is True
    assert set(t_x.json()["tables"]) == {"Dept", "Budget"}

    ds_x = client.post("/api/datasources", json={"name": "财务Excel", "type": "excel", "config": {"path": str(xlsx_path)}}).json()
    pv_x = client.post(
        "/api/datasets/preview",
        json={
            "datasource_id": ds_x["id"],
            "type": "excel",
            "query_text": "SELECT d.dept_name, b.amount FROM Dept d JOIN Budget b ON d.dept_id = b.dept_id ORDER BY b.amount DESC",
        },
    )
    assert pv_x.status_code == 200
    assert pv_x.json()["rows"][0]["dept_name"] == "研发中心"
    assert pv_x.json()["rows"][0]["amount"] == 800000

    # 3. 业务系统 HTML <table> 伪装 .xls 零依赖解析
    xls_html = tmp_path / "legacy_export.xls"
    xls_html.write_text("<html><body><table><tr><th>区域</th><th>营收</th></tr><tr><td>华东</td><td>125000</td></tr></table></body></html>", encoding="utf-8")
    t_xls = client.post("/api/datasources/test", json={"type": "excel", "config": {"path": str(xls_html)}})
    assert t_xls.status_code == 200 and t_xls.json()["ok"] is True


def test_doc_embedded_report_and_bi_widgets_render_export(client):
    """验证文档模板嵌入报表模板(report块)与大屏可视化控件(gauge/radar等)渲染及 DOCX/PDF 导出。"""
    import io
    import zipfile

    rpts = client.get("/api/reports").json()
    target_rpt = rpts[0]
    docs = client.get("/api/documents").json()
    doc_id = docs[0]["id"]

    cfg = {
        "mode": "blocks",
        "page": {"paper": "A4", "orientation": "portrait", "marginMm": 18, "headerText": "综合报告", "footerText": "第 &P 页"},
        "blocks": [
            {"id": "h1", "type": "heading", "level": 1, "align": "center", "text": "嵌入报表与大屏控件综合报告"},
            {"id": "w1", "type": "chart", "chartType": "gauge", "title": "达成率仪表盘", "datasetCode": "kpi_monthly", "xField": "month", "yField": "achieve_rate", "valueField": "achieve_rate", "style": {"agg": "avg", "max": 100, "unit": "%"}, "height": 210},
            {"id": "r1", "type": "report", "title": f"附表：{target_rpt['name']}", "reportId": target_rpt["id"], "reportCode": target_rpt["code"], "sheetIndex": 0, "maxRows": 30},
        ],
    }

    rd = client.post(f"/api/documents/{doc_id}/render", json={"params": {}, "config": cfg})
    assert rd.status_code == 200
    blocks = rd.json()["blocks"]
    w_blk = next(b for b in blocks if b["id"] == "w1")
    assert w_blk["chartType"] == "gauge"
    assert len(w_blk["rows"]) > 0
    assert w_blk["style"]["unit"] == "%"

    r_blk = next(b for b in blocks if b["id"] == "r1")
    assert r_blk["type"] == "table"
    assert r_blk["isReport"] is True
    assert len(r_blk["columns"]) >= 2
    assert len(r_blk["rows"]) >= 1
    assert "reportGrid" in r_blk

    # 导出 DOCX 与 PDF 均无损包含嵌入报表表格与仪表盘
    exp_docx = client.post(f"/api/documents/{doc_id}/export", json={"format": "docx", "config": cfg})
    assert exp_docx.status_code == 200
    assert zipfile.is_zipfile(io.BytesIO(exp_docx.content))

    exp_pdf = client.post(f"/api/documents/{doc_id}/export", json={"format": "pdf", "config": cfg})
    assert exp_pdf.status_code == 200
    assert exp_pdf.content.startswith(b"%PDF-1.4")


def test_unified_doc_import_blocks_and_all_widget_png_and_report_widget_export(client):
    """验证导入 Word 后生成统一自由编辑 blocks（含封面/TOC/全类型大屏控件 PNG），及报表内嵌大屏控件导出 DOCX/PDF。"""
    import io
    import zipfile
    from backend.services.document_export import render_chart_png

    # 1. 验证全部大屏可视化控件均可生成合法 PNG
    for wt in ("bar", "line", "pie", "donut", "gauge", "liquid", "progress", "funnel", "radar", "kpi", "status"):
        png = render_chart_png({
            "chartType": wt,
            "title": f"test_{wt}",
            "labels": ["A", "B", "C", "D"],
            "values": [88.5, 64.2, 42.0, 29.5],
            "style": {"agg": "avg", "max": 100, "unit": "%"},
            "rows": [{"name": "N1", "state": "OK"}, {"name": "N2", "state": "WARN"}],
        })
        assert png.startswith(b"\x89PNG\r\n\x1a\n"), f"{wt} PNG 生成失败"

    # 2. 导入 Word 母版后直接具备统一可编辑 blocks（封面 + TOC + 章节 + 图表 + 表格）
    docs = client.get("/api/documents").json()
    doc_id = docs[0]["id"]
    ld = client.post(f"/api/documents/{doc_id}/load-sample-template")
    assert ld.status_code == 200
    cfg = ld.json()["document"]["config"]
    assert len(cfg.get("blocks") or []) >= 6
    assert any(b["type"] == "cover_banner" for b in cfg["blocks"])
    assert any(b["type"] == "toc_preview" for b in cfg["blocks"])

    # 在唯一统一 blocks 模式下自由追加一段加粗彩字 + 仪表盘并导出 DOCX，验证保留 TOC 与 updateFields
    cfg["mode"] = "blocks"
    cfg["blocks"].append({"id": "free_p", "type": "paragraph", "text": "统一单模式自由新增段落验证", "bold": True, "color": "#1D4ED8", "indent": 1})
    cfg["blocks"].append({"id": "free_g", "type": "chart", "chartType": "gauge", "title": "平均达成率", "datasetCode": "kpi_monthly", "xField": "month", "yField": "achieve_rate", "valueField": "achieve_rate", "style": {"agg": "avg", "max": 100, "unit": "%"}})
    exp = client.post(f"/api/documents/{doc_id}/export", json={"format": "docx", "config": cfg})
    assert exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp.content), "r") as zf:
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        set_xml = zf.read("word/settings.xml").decode("utf-8")
        assert "统一单模式自由新增段落验证" in doc_xml
        assert "TOC" in doc_xml
        assert "updateFields" in set_xml
        assert any(n.startswith("word/media/report_chart_") for n in zf.namelist())

    # 3. 报表挂载仪表盘(无 xField) 导出 DOCX 与 PDF 均成功
    rpts = client.get("/api/reports").json()
    rpt = client.get(f"/api/reports/{rpts[0]['id']}").json()
    rcfg = rpt["config"]
    rcfg["sheets"][0]["charts"] = [
        {"id": "g1", "type": "gauge", "title": "达成率仪表盘", "datasetCode": "kpi_monthly", "valueField": "achieve_rate", "style": {"agg": "avg", "max": 100, "unit": "%"}}
    ]
    r_docx = client.post(f"/api/reports/{rpt['id']}/export", json={"format": "docx", "config": rcfg})
    assert r_docx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_docx.content), "r") as zf:
        assert any(n.startswith("word/media/report_chart_") for n in zf.namelist())
    r_pdf = client.post(f"/api/reports/{rpt['id']}/export", json={"format": "pdf", "config": rcfg})
    assert r_pdf.status_code == 200 and r_pdf.content.startswith(b"%PDF-1.4")


def test_v44_formulas_rowcolor_hyperlink_hide_and_loopblock(client):
    """验证 V4.4：=COLOR / =ROWCOLOR / =HYPERLINK、整行预警、隐藏行列、主子表循环块与三层控件透传。"""
    from backend.services.report_engine import render_report

    cfg = {
        "datasetCodes": ["region_summary"],
        "params": [],
        "sheets": [
            {
                "name": "S1",
                "rows": 5,
                "cols": 4,
                "hiddenRows": [0],
                "hiddenCols": [3],
                "rowHideRules": [{"col": 1, "operator": "eq", "value": "HIDE_ME"}],
                "conditionalFormats": [
                    {"range": "B2:B2", "operator": "eq", "value": "ALARM", "color": "#FFFFFF", "bg": "#DC2626", "wholeRow": True}
                ],
                "cells": {
                    "0,0": {"value": "隐藏说明行", "style": {}},
                    "1,0": {"value": "区域A", "style": {}},
                    "1,1": {"value": "ALARM", "style": {}},
                    "1,2": {"value": "=HYPERLINK('https://example.com/a', '查看详情')", "style": {}},
                    "1,3": {"value": "隐藏列值", "style": {}},
                    "2,0": {"value": "区域B", "style": {}},
                    "2,1": {"value": "=ROWCOLOR('严重', '#991B1B', '#FEE2E2')", "style": {}},
                    "2,2": {"value": "=COLOR('高亮值', '#1D4ED8', '#DBEAFE')", "style": {}},
                    "3,0": {"value": "区域C", "style": {}},
                    "3,1": {"value": "HIDE_ME", "style": {}},
                },
                "charts": [
                    {
                        "id": "w_front",
                        "type": "gauge",
                        "title": "浮层仪表盘",
                        "layoutMode": "float_front",
                        "x": 120,
                        "y": 60,
                        "w": 320,
                        "height": 180,
                        "datasetCode": "kpi_monthly",
                        "valueField": "achieve_rate",
                    }
                ],
            },
            {
                "name": "LoopSheet",
                "rows": 3,
                "cols": 2,
                "loopBlocks": [{"startRow": 0, "endRow": 1, "datasetCode": "region_summary"}],
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                "cells": {
                    "0,0": {"value": "卡片：#{region_summary.region}", "style": {"bold": True}},
                    "1,0": {"value": "销售额", "style": {}},
                    "1,1": {"value": "#{region_summary.total_amount}", "style": {}},
                },
            },
        ],
    }

    res = render_report(cfg, {})
    s1 = res["sheets"][0]
    # 静态隐藏第 0 行 + 动态条件隐藏第 3 行；静态隐藏第 3 列
    assert 0 in s1["hiddenRows"] and 3 in s1["hiddenRows"]
    assert 3 in s1["hiddenCols"]
    # wholeRow 整行预警作用于第 1 行第 0 列
    assert s1["cells"]["1,0"]["style"]["bg"] == "#DC2626"
    # =HYPERLINK 解包出 linkUrl 和 display
    assert s1["cells"]["1,2"]["linkUrl"] == "https://example.com/a"
    assert s1["cells"]["1,2"]["display"] == "查看详情"
    # =ROWCOLOR 整行染色作用于第 2 行第 0 列，=COLOR 作用于第 2 行第 2 列
    assert s1["cells"]["2,0"]["style"]["bg"] == "#FEE2E2"
    assert s1["cells"]["2,1"]["display"] == "严重"
    assert s1["cells"]["2,2"]["display"] == "高亮值"
    assert s1["cells"]["2,2"]["style"]["color"] == "#1D4ED8"
    # 控件三层排版属性透传
    assert s1["charts"][0]["layoutMode"] == "float_front"
    assert s1["charts"][0]["w"] == 320

    # 主子表循环块展开（region_summary 有多行，每条展开 2 行 + 复制区块内合并单元格）
    s2 = res["sheets"][1]
    assert s2["rows"] >= 4
    assert len(s2["merges"]) >= 2
    assert s2["cells"]["0,0"]["display"].startswith("卡片：")


def test_v44_multi_select_date_range_and_api_dictionary(client, monkeypatch):
    """验证 V4.4：SQL 多选 IN 安全展开、日期范围自动注入与 API 动态数据字典。"""
    import backend.services.datasource_service as ds_svc

    # 1. 多选 IN 展开 + 日期范围 start|end 自动注入 _start / _end
    sql, bind = ds_svc.normalize_sql_and_params(
        "SELECT * FROM sales_records WHERE region IN (:regions) AND order_date BETWEEN :dt_start AND :dt_end",
        [
            {"name": "regions", "type": "multi_select", "default": ""},
            {"name": "dt", "type": "date_range", "default": ""},
        ],
        {"regions": ["华东", "华南"], "dt": "2026-01-01|2026-12-31"},
    )
    assert ":regions__0" in sql and ":regions__1" in sql
    assert bind["regions__0"] == "华东" and bind["regions__1"] == "华南"
    assert bind["dt_start"] == "2026-01-01" and bind["dt_end"] == "2026-12-31"

    # 2. 创建并解析 API 动态数据字典（Mock httpx）
    class _FakeResp:
        def raise_for_status(self):
            return None

        def json(self):
            return {"data": [{"code": "A", "name": "甲级"}, {"code": "B", "name": "乙级"}]}

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, **kwargs):
            return _FakeResp()

    monkeypatch.setattr(ds_svc.httpx, "Client", _FakeClient)
    crt = client.post(
        "/api/dictionaries",
        json={
            "name": "API等级字典",
            "code": "api_grade_dict",
            "type": "api",
            "sql_text": '{"url":"https://mock.local/dict","dataPath":"data","valueField":"code","labelField":"name"}',
        },
    )
    assert crt.status_code == 200
    resolved = ds_svc.resolve_dictionary("api_grade_dict")
    assert resolved["map"]["A"]["label"] == "甲级"
    assert resolved["map"]["B"]["label"] == "乙级"


def test_v45_report_cell_embedded_chart_rowmap_first_subtotal_and_doc_word_layout(client):
    """验证报表单元格内嵌控件行映射、首组小计零翻倍、及文档嵌入报表/控件类 Word 6 种环绕布局透传。"""
    from backend.services.report_engine import render_report
    from backend.services.document_engine import render_document

    # 1. 报表：第 1 行分组展开 + 第 3 行 C4:D5 合并单元格内嵌柱状图
    rpt_cfg = {
        "datasetCodes": ["equip_metrics"],
        "params": [],
        "sheets": [
            {
                "name": "CellEmbed",
                "rows": 7,
                "cols": 5,
                "groupSubtotal": {"enabled": True, "label": "小计", "labelCol": 1, "aggregations": {"2": "sum"}},
                "merges": [{"r1": 3, "c1": 2, "r2": 4, "c2": 3}],
                "cells": {
                    "0,0": {"value": "站点", "style": {"bold": True}},
                    "0,1": {"value": "设备", "style": {"bold": True}},
                    "0,2": {"value": "负荷", "style": {"bold": True}},
                    "1,0": {"value": "#{equip_metrics.group(station)}", "style": {}},
                    "1,1": {"value": "#{equip_metrics.device_code}", "style": {}},
                    "1,2": {"value": "#{equip_metrics.load_kw}", "style": {}},
                    "2,0": {"value": "总计", "style": {"bold": True}},
                    "2,2": {"value": "=SUM(C2:C2)", "style": {"bold": True}},
                },
                "charts": [
                    {
                        "id": "emb_c4",
                        "type": "bar",
                        "title": "单元格内嵌柱状图",
                        "layoutMode": "inline",
                        "cellRow": 3,
                        "cellCol": 2,
                        "datasetCode": "region_summary",
                        "xField": "region",
                        "yField": "total_amount",
                    }
                ],
            }
        ],
    }
    rr = render_report(rpt_cfg, {})
    s = rr["sheets"][0]
    # 数据展开超过 1 行，原来在 cellRow=3 的内嵌控件应自动顺移到 renderedRow > 3
    ch0 = s["charts"][0]
    assert ch0["cellRow"] == 3 and ch0["cellCol"] == 2
    assert ch0["renderedRow"] > 3 and ch0["renderedCol"] == 2
    # 校验首个分组小计不等于总计的两倍（彻底根治首组小计被 _rewrite_formula_rows 二次重写 Bug）
    sub_rows = s["subtotalRows"]
    assert len(sub_rows) >= 2
    first_sub_val = float(s["cells"][f"{sub_rows[0]},2"]["raw"])
    total_row = sub_rows[-1] + 1
    total_val = float(s["cells"][f"{total_row},2"]["raw"])
    assert 0 < first_sub_val < total_val

    # 2. 文档：嵌入报表 + 可视化控件透传 Word 环绕布局字段
    rpts = client.get("/api/reports").json()
    doc_cfg = {
        "mode": "blocks",
        "params": [],
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "文字环绕测试段落"},
            {
                "id": "ch1",
                "type": "chart",
                "chartType": "pie",
                "title": "左环绕环形图",
                "datasetCode": "region_summary",
                "xField": "region",
                "yField": "total_amount",
                "layoutMode": "wrap_left",
                "align": "left",
                "w": 340,
                "height": 210,
            },
            {
                "id": "rp1",
                "type": "report",
                "reportId": rpts[0]["id"],
                "reportCode": rpts[0]["code"],
                "title": "右环绕嵌入报表",
                "layoutMode": "wrap_right",
                "align": "right",
                "w": 360,
                "height": 220,
            },
        ],
    }
    doc_res = render_document(doc_cfg, {})
    ch_out = [b for b in doc_res["blocks"] if b["type"] == "chart"][0]
    rp_out = [b for b in doc_res["blocks"] if b.get("isReport")][0]
    assert ch_out["layoutMode"] == "wrap_left" and ch_out["w"] == 340
    assert rp_out["layoutMode"] == "wrap_right" and rp_out["w"] == 360 and rp_out["height"] == 220


def test_v46_extended_business_formulas(client):
    """验证 V4.6 新增的 15 个企业级高频公式函数。"""
    from backend.services.formula_engine import FormulaEvaluator

    grid = {
        (0, 0): "华东", (0, 1): 120, (0, 2): "A",
        (1, 0): "华东", (1, 1): 180, (1, 2): "B",
        (2, 0): "华南", (2, 1): 150, (2, 2): "A",
        (3, 0): "2026-11-30", (3, 1): "  Abc-01  ",
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    assert ev.evaluate_formula("=COUNTIFS(A1:A3, '华东', C1:C3, 'A')") == 1
    assert ev.evaluate_formula("=AVERAGEIF(A1:A3, '华东', B1:B3)") == 150.0
    assert ev.evaluate_formula("=YOY(125, 100)") == 25.0
    assert ev.evaluate_formula("=MOM(90, 100)") == -10.0
    assert ev.evaluate_formula("=RANK(180, B1:B3)") == 1
    assert ev.evaluate_formula("=RANK(120, B1:B3)") == 3
    assert ev.evaluate_formula("=YEAR(A4)") == 2026
    assert ev.evaluate_formula("=MONTH(A4)") == 11
    assert ev.evaluate_formula("=DAY(A4)") == 30
    assert ev.evaluate_formula("=UPPER(TRIM(B4))") == "ABC-01"
    assert ev.evaluate_formula("=LOWER(REPLACE(TRIM(B4), '-', '_'))") == "abc_01"
    assert ev.evaluate_formula("=MOD(17, 5)") == 2.0
    assert ev.evaluate_formula("=CEIL(3.1)") == 4
    assert ev.evaluate_formula("=FLOOR(3.9)") == 3


def test_v46_fidelity_exports_hidden_links_charts_and_dict_params(client):
    """验证 V4.6：字典参数 {value,label}、高保真 Excel/CSV/HTML/DOCX 导出与文档 HTML 文字环绕导出。"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.report_engine import render_report
    from backend.services.export_service import (
        export_report_to_xlsx,
        export_report_to_csv,
        export_report_to_html,
        export_report_to_docx,
    )
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_html

    # 1. 创建字典并验证参数返回 {value, label}
    client.post(
        "/api/dictionaries",
        json={
            "name": "状态字典V46",
            "code": "status_v46",
            "type": "static",
            "items": [{"value": "1", "label": "运行中"}, {"value": "0", "label": "停机"}],
        },
    )
    rpt_cfg = {
        "datasetCodes": ["region_summary"],
        "params": [{"name": "st", "label": "状态", "type": "select", "dictCode": "status_v46"}],
        "printConfig": {"paper": "A4", "orientation": "landscape", "fitToWidth": True},
        "sheets": [
            {
                "name": "Fidelity",
                "rows": 5,
                "cols": 4,
                "hiddenRows": [1],
                "hiddenCols": [3],
                "pageBreakRows": [2],
                "repeatHeaderRows": 1,
                "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 2}],
                "cells": {
                    "0,0": {"value": "高保真财务总表", "style": {"bold": True, "bg": "#1E3A8A", "color": "#FFFFFF", "align": "center"}},
                    "1,0": {"value": "隐藏备注行", "style": {}},
                    "2,0": {"value": "华东大区", "style": {"border": True, "borderBottom": "double", "underline": True}},
                    "2,1": {"value": "=HYPERLINK('https://example.com/east', '明细链接')", "style": {"border": True}},
                    "2,2": {"value": "项目\\金额", "style": {"diagonal": True, "border": True}},
                    "2,3": {"value": "隐藏列敏感值", "style": {}},
                },
                "charts": [
                    {
                        "id": "c_v46",
                        "type": "bar",
                        "title": "区域柱图",
                        "layoutMode": "inline",
                        "cellRow": 3,
                        "cellCol": 0,
                        "datasetCode": "region_summary",
                        "xField": "region",
                        "yField": "total_amount",
                    }
                ],
            }
        ],
    }
    rd = render_report(rpt_cfg, {})
    opts = rd["params"][0]["options"]
    assert any(isinstance(o, dict) and o["value"] == "1" and o["label"] == "运行中" for o in opts)

    # 2. Excel 导出验证：隐藏行列 + 原生超链接 + 重复表头 + 分页符 + 内嵌图表 PNG
    xlsx_bytes = export_report_to_xlsx(rd, mode="styled")
    wb = load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb.active
    assert ws.row_dimensions[2].hidden is True
    assert ws.column_dimensions["D"].hidden is True
    assert ws["B3"].hyperlink is not None and ws["B3"].hyperlink.target == "https://example.com/east"
    assert ws["A3"].border.bottom.style == "double"
    assert ws.print_title_rows is not None
    assert len(ws.row_breaks.brk) >= 1
    assert len(ws._charts) >= 1

    # 3. CSV 与 HTML 导出均过滤隐藏行/列，且 HTML 还原外链、双底线、分页与 Base64 图表
    csv_txt = export_report_to_csv(rd).decode("utf-8")
    assert "隐藏备注行" not in csv_txt and "隐藏列敏感值" not in csv_txt
    html_txt = export_report_to_html(rd, title="Fidelity").decode("utf-8")
    assert "隐藏备注行" not in html_txt and "隐藏列敏感值" not in html_txt
    assert 'href="https://example.com/east"' in html_txt
    assert "border-bottom:3px double" in html_txt
    assert "page-break-after:always" in html_txt
    assert "data:image/png;base64," in html_txt

    # 4. 报表导出 DOCX 保留原表合并单元格 gridSpan 与背景色 shd
    docx_bytes = export_report_to_docx(rd, title="Fidelity")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert "gridSpan" in dxml and "1E3A8A" in dxml

    # 5. 文档 HTML 导出还原左/右文字环绕与自定义宽度
    doc_rd = render_document({
        "mode": "blocks",
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "环绕正文段落", "bold": True, "underline": True},
            {"id": "c1", "type": "chart", "chartType": "bar", "title": "左环绕图", "datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "layoutMode": "wrap_left", "w": 320, "height": 180},
        ],
    }, {})
    d_html = export_document_to_html(doc_rd, title="WrapDoc").decode("utf-8")
    assert "float:left;width:320px" in d_html and "font-weight:700" in d_html


def test_v47_doc_rich_html_eval_and_clean_default(client):
    """验证 V4.7：新建文档无旧双模式引导文案、段内行内富文本动态求值与 XSS 安全过滤、HTML 导出还原局部样式。"""
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_html

    # 1. 新建空白文档：默认无旧“切换到 Word/WPS 原模板模式”引导文案，且包含干净可编辑正文段落
    crt = client.post("/api/documents", json={"name": "V47连续编辑测试", "code": "doc_v47_clean"})
    assert crt.status_code == 200
    doc_data = crt.json()
    blocks = (doc_data.get("config") or {}).get("blocks") or []
    assert len(blocks) >= 2
    all_text = " ".join(str(b.get("text", "")) for b in blocks)
    assert "原模板模式" not in all_text
    assert any(b.get("type") == "paragraph" and b.get("text") == "" for b in blocks)

    # 2. 段内行内富文本 html 求值：保留 <b>/<span> 局部样式，动态替换 #{_today}，剥离 <script> 与 onclick
    rd = render_document({
        "mode": "blocks",
        "blocks": [
            {
                "id": "p_rich",
                "type": "paragraph",
                "text": "日期 #{_today}，重点结论",
                "html": '日期 <b>#{_today}</b>，<span style="color:#DC2626" onclick="alert(1)">重点结论</span><script>evil()</script>',
            }
        ],
    }, {})
    p_blk = rd["blocks"][0]
    assert "<b>" in p_blk["html"] and "重点结论" in p_blk["html"]
    assert "#{_today}" not in p_blk["html"]
    assert "<script>" not in p_blk["html"] and "onclick" not in p_blk["html"]

    # 3. HTML 导出保留段内局部加粗与标红，且安全放行 https 超链接并剥离 javascript: 链接
    out_html = export_document_to_html(rd, title="RichDoc").decode("utf-8")
    assert "<b>" in out_html and 'style="color:#DC2626"' in out_html
    assert "<script>" not in out_html

    rd_link = render_document({
        "mode": "blocks",
        "blocks": [
            {
                "id": "p_link",
                "type": "paragraph",
                "text": "官网与恶意链接",
                "html": '<a href="https://example.com/doc">查看官网</a> 与 <a href="javascript:alert(1)">危险</a>',
            }
        ],
    }, {})
    link_html = rd_link["blocks"][0]["html"]
    assert 'href="https://example.com/doc"' in link_html and 'rel="noopener"' in link_html
    assert "javascript:" not in link_html


def test_v48_doc_page_setup_header_footer_and_exports(client):
    """验证 V4.8：类 Word 页面设置（纸型/四边距/分栏/首页不同/边框）及三栏页眉页脚显示与隐藏在 DOCX/HTML/PDF 全面还原。"""
    import io
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )

    cfg = {
        "mode": "blocks",
        "page": {
            "paper": "Custom",
            "orientation": "portrait",
            "customWidthMm": 180,
            "customHeightMm": 260,
            "marginTopMm": 22,
            "marginBottomMm": 20,
            "marginLeftMm": 25,
            "marginRightMm": 15,
            "headerDistanceMm": 10,
            "footerDistanceMm": 10,
            "showHeader": True,
            "showFooter": True,
            "headerLeft": "Report 内部报告",
            "headerCenter": "",
            "headerRight": "日期 #{_today}",
            "headerBorder": True,
            "footerLeft": "机密",
            "footerCenter": "第 &P 页 / 共 &N 页",
            "footerRight": "V4.8",
            "footerBorder": True,
            "differentFirstPage": True,
            "pageNumberStart": 3,
            "columns": 2,
            "pageBg": "#FFFDF7",
            "showPageBorder": True,
            "watermarkText": "INTERNAL",
        },
        "blocks": [
            {"id": "h1", "type": "heading", "level": 1, "text": "页面设置验证文档"},
            {"id": "p1", "type": "paragraph", "text": "正文内容验证自定义纸型、独立四边距与三栏页眉页脚。"},
        ],
    }

    rd = render_document(cfg, {})
    pg = rd["page"]
    assert pg["paper"] == "Custom" and pg["marginLeftMm"] == 25 and pg["marginRightMm"] == 15
    assert pg["headerLeft"] == "Report 内部报告"
    assert "#{_today}" not in pg["headerRight"] and len(pg["headerRight"]) >= 10
    assert pg["differentFirstPage"] is True and pg["columns"] == 2

    # 1. DOCX 验证：自定义尺寸、首页不同 titlePg、起始页码、两栏、页面边框、三栏页眉与动态 PAGE/NUMPAGES 域
    docx_bytes = export_document_to_docx(cfg, rd, title="PageSetupDoc")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        names = set(zf.namelist())
        assert {"word/header1.xml", "word/footer1.xml", "word/headerFirst.xml", "word/footerFirst.xml"}.issubset(names)
        doc_xml = zf.read("word/document.xml").decode("utf-8")
        assert "<w:titlePg" in doc_xml
        assert 'w:num="2"' in doc_xml
        assert 'w:start="3"' in doc_xml
        assert "<w:pgBorders" in doc_xml
        hdr_xml = zf.read("word/header1.xml").decode("utf-8")
        assert "Report 内部报告" in hdr_xml and "<w:tbl>" in hdr_xml
        ftr_xml = zf.read("word/footer1.xml").decode("utf-8")
        assert "PAGE" in ftr_xml and "NUMPAGES" in ftr_xml and "机密" in ftr_xml

    # 2. HTML 导出验证：独立四边距、自定义尺寸、两栏、背景色与起始页码
    out_html = export_document_to_html(rd, title="PageSetupDoc").decode("utf-8")
    assert "size: 180.0mm 260.0mm" in out_html
    assert "margin: 22mm 15mm 20mm 25mm" in out_html
    assert "column-count:2" in out_html
    assert "#FFFDF7" in out_html
    assert "第 3 页 / 共 1 页" in out_html

    # 3. PDF 导出验证：合法 PDF 字节流且 MediaBox 映射自定义纸型
    pdf_bytes = export_document_to_pdf(rd, title="PageSetupDoc")
    assert pdf_bytes.startswith(b"%PDF-1.4")
    assert b"/MediaBox [0 0 510.24 737.01]" in pdf_bytes

    # 4. 隐藏页眉/页脚开关验证：DOCX 不包含 header1/footer1，HTML 不输出 hdr/ftr 区块
    cfg_hidden = {**cfg, "page": {**cfg["page"], "showHeader": False, "showFooter": False, "differentFirstPage": False}}
    rd_h = render_document(cfg_hidden, {})
    docx_h = export_document_to_docx(cfg_hidden, rd_h, title="HiddenHF")
    with zipfile.ZipFile(io.BytesIO(docx_h), "r") as zf:
        assert "word/header1.xml" not in zf.namelist()
        assert "word/footer1.xml" not in zf.namelist()
    html_h = export_document_to_html(rd_h, title="HiddenHF").decode("utf-8")
    assert '<div class="hdr"' not in html_h and '<div class="ftr"' not in html_h


def test_v50_doc_pasted_static_table_and_inline_image_export(client):
    """验证 V5.0：从外部/报表粘贴的静态富文本表格 (staticGrid + 合并 + 样式 + 符号公式) 与截图图片在预览/DOCX/HTML/PDF 完整还原。"""
    import base64
    import io
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
        render_chart_png,
    )

    sample_png = render_chart_png({"chartType": "bar", "labels": ["A"], "values": [10]}, width=120, height=80)
    data_url = "data:image/png;base64," + base64.b64encode(sample_png).decode("ascii")

    cfg = {
        "mode": "blocks",
        "blocks": [
            {
                "id": "tbl_paste",
                "type": "table",
                "title": "粘贴对比表",
                "datasetCode": "",
                "columns": ["指标", "数值"],
                "staticGrid": {
                    "rows": 2,
                    "cols": 2,
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                    "cells": {
                        "0,0": {"display": "汇总表 · #{_today}", "style": {"bg": "#1E3A8A", "color": "#FFFFFF", "bold": True, "align": "center"}},
                        "1,0": {"display": "温度 ±0.5℃", "style": {"border": True}},
                        "1,1": {"display": "≥ 98.5%", "style": {"color": "#15803D", "bold": True}},
                    },
                },
            },
            {
                "id": "img_paste",
                "type": "chart",
                "chartType": "image",
                "title": "截图对象",
                "style": {"url": data_url},
                "height": 120,
            },
        ],
    }

    rd = render_document(cfg, {})
    tbl_blk = rd["blocks"][0]
    assert tbl_blk["type"] == "table" and tbl_blk["isStatic"] is True
    assert "#{_today}" not in tbl_blk["reportGrid"]["cells"]["0,0"]["display"]
    assert tbl_blk["reportGrid"]["cells"]["1,0"]["display"] == "温度 ±0.5℃"
    assert len(tbl_blk["reportGrid"]["merges"]) == 1

    # 1. HTML 导出保留合并单元格 colspan、背景色、符号与 data:image 原图
    out_html = export_document_to_html(rd, title="PasteRich").decode("utf-8")
    assert 'colspan="2"' in out_html and "#1E3A8A" in out_html and "温度 ±0.5℃" in out_html
    assert 'src="data:image/png;base64,' in out_html

    # 2. DOCX 导出保留 gridSpan、底色 shd 与原始截图 PNG 字节
    docx_bytes = export_document_to_docx(cfg, rd, title="PasteRich")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert "gridSpan" in dxml and "1E3A8A" in dxml and "温度 ±0.5℃" in dxml
        media_pngs = [n for n in zf.namelist() if n.startswith("word/media/") and n.endswith(".png")]
        assert media_pngs and zf.read(media_pngs[0]) == sample_png

    # 3. PDF 导出正常输出
    pdf_bytes = export_document_to_pdf(rd, title="PasteRich")
    assert pdf_bytes.startswith(b"%PDF-1.4")


def test_v52_report_fixes_and_doc_rich_docx_pdf_exports():
    """验证 V5.2：报表 number0/date/wrap/四边边框/DataBar/IconSet 及文档有序列表递增、DOCX段内局部富文本+超链接+水印+底色与PDF页面边框+合并表。"""
    import io
    import zipfile
    import openpyxl
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_html, export_report_to_xlsx
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )

    # 1. 报表：number0 / number1 / date / wrap / 四边边框 / dataBar / iconSet / repeatHeaderRows
    rpt_cfg = {
        "datasetCodes": [],
        "params": [],
        "printConfig": {
            "paper": "A4",
            "orientation": "landscape",
            "fitToWidth": True,
            "headerText": "财务页眉",
            "footerText": "第 &P 页",
            "watermarkText": "机密水印",
        },
        "sheets": [
            {
                "name": "V52Check",
                "rows": 4,
                "cols": 4,
                "repeatHeaderRows": 1,
                "cells": {
                    "0,0": {"value": "指标", "style": {"bold": True, "borderTop": "thick", "borderBottom": "double", "wrap": False}},
                    "0,1": {"value": "整数", "style": {"bold": True}},
                    "0,2": {"value": "日期", "style": {"bold": True}},
                    "0,3": {"value": "增速", "style": {"bold": True}},
                    "1,0": {"value": "A", "style": {"wrap": True}},
                    "1,1": {"value": 12345.6, "style": {"format": "number0", "dataBar": True}},
                    "1,2": {"value": "2026/05/08 10:20:00", "style": {"format": "date"}},
                    "1,3": {"value": 18.5, "style": {"format": "number1", "iconSet": True}},
                    "2,0": {"value": "B", "style": {}},
                    "2,1": {"value": 6789.2, "style": {"format": "number0", "dataBar": True}},
                    "2,2": {"value": "2026-06-01", "style": {"format": "date"}},
                    "2,3": {"value": -5.2, "style": {"format": "number1", "iconSet": True}},
                },
            }
        ],
    }
    rr = render_report(rpt_cfg, {})
    s0 = rr["sheets"][0]
    assert s0["cells"]["1,1"]["display"] == "12,346"
    assert s0["cells"]["1,2"]["display"] == "2026-05-08"
    assert s0["cells"]["1,3"]["display"] == "18.5"
    assert s0["repeatHeaderRows"] == 1

    xlsx_bytes = export_report_to_xlsx(rr, mode="styled")
    wb = openpyxl.load_workbook(io.BytesIO(xlsx_bytes))
    ws = wb["V52Check"]
    assert ws["B2"].number_format == "#,##0"
    assert ws["C2"].number_format == "yyyy-mm-dd"
    assert ws["A2"].alignment.wrap_text is True
    assert not ws["A1"].alignment.wrap_text
    assert ws["A1"].border.bottom.style == "double"
    assert ws["A1"].border.top.style == "medium"
    assert len(ws.conditional_formatting) >= 1
    assert "▲" in ws["D2"].number_format or "▼" in ws["D3"].number_format

    rpt_html = export_report_to_html(rr).decode("utf-8")
    assert "white-space:pre-wrap" in rpt_html and "white-space:nowrap" in rpt_html
    assert "border-top:2px solid" in rpt_html and "财务页眉" in rpt_html and "机密水印" in rpt_html

    # 2. 文档：连续有序列表递增 + 段内局部富文本(颜色/上标/超链接) + 首行缩进 + 纸张底色 + 水印 + 页面边框 + 合并网格表
    doc_cfg = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "orientation": "portrait",
            "pageBg": "#FFFBEB",
            "showPageBorder": True,
            "watermarkText": "V52绝密水印",
            "showHeader": True,
            "showFooter": True,
        },
        "blocks": [
            {
                "id": "p_rich",
                "type": "paragraph",
                "text": "结论：温度达标 H2O 详见官网",
                "html": '结论：<span style="color:#DC2626"><b>温度达标</b></span> H<sub>2</sub>O <a href="https://example.com">详见官网</a>',
                "firstLineIndent": 2,
                "spaceBefore": 6,
                "spaceAfter": 12,
            },
            {"id": "ol_1", "type": "paragraph", "listType": "ol", "text": "第一项"},
            {"id": "ol_2", "type": "paragraph", "listType": "ol", "text": "第二项"},
            {"id": "ol_3", "type": "paragraph", "listType": "ol", "text": "第三项"},
            {
                "id": "t_grid",
                "type": "table",
                "title": "合并表PDF校验",
                "staticGrid": {
                    "rows": 2,
                    "cols": 2,
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                    "cells": {
                        "0,0": {"display": "合并标题", "style": {"bg": "#1E3A8A", "color": "#FFFFFF"}},
                        "1,0": {"display": "左格", "style": {}},
                        "1,1": {"display": "右格", "style": {}},
                    },
                },
            },
        ],
    }
    rd = render_document(doc_cfg, {})
    assert rd["blocks"][0]["firstLineIndent"] == 2

    out_html = export_document_to_html(rd, title="V52Doc").decode("utf-8")
    assert "1. 第一项" in out_html and "2. 第二项" in out_html and "3. 第三项" in out_html
    assert "text-indent:2.0em" in out_html

    docx_bytes = export_document_to_docx(doc_cfg, rd, title="V52Doc")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        dxml = zf.read("word/document.xml").decode("utf-8")
        rels = zf.read("word/_rels/document.xml.rels").decode("utf-8")
        sxml = zf.read("word/settings.xml").decode("utf-8")
        hxml = zf.read("word/header1.xml").decode("utf-8")
        assert "1. 第一项" in dxml and "2. 第二项" in dxml and "3. 第三项" in dxml
        assert 'w:val="subscript"' in dxml and "DC2626" in dxml
        assert "hyperlink" in dxml and "https://example.com" in rels and 'TargetMode="External"' in rels
        assert 'w:color="FFFBEB"' in dxml and "displayBackgroundShape" in sxml
        assert "V52绝密水印" in hxml and "firstLine" in dxml

    pdf_bytes = export_document_to_pdf(rd, title="V52Doc")
    assert pdf_bytes.startswith(b"%PDF-1.4") and len(pdf_bytes) > 1200


def test_v53_excel_sheet_template_inspect_and_import(client):
    """验证 V5.3：从 .xlsx / .xls 预检多工作表并选择指定 Sheet 高保真导入为可二次加工的报表模板（含公式、合并、四边边框、样式、冻结、打印与建表落库）。"""
    import base64
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

    wb = Workbook()
    ws1 = wb.active
    ws1.title = "封面说明"
    ws1["A1"] = "仅作目录"

    ws2 = wb.create_sheet("月度经营模板")
    ws2.merge_cells("A1:C1")
    ws2["A1"] = "2026年经营分析报表"
    ws2["A1"].font = Font(name="Microsoft YaHei", size=14, bold=True, color="FFFFFFFF")
    ws2["A1"].fill = PatternFill("solid", fgColor="1E3A8A")
    ws2["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws2["A2"] = "区域"
    ws2["B2"] = "营收"
    ws2["C2"] = "占比"
    ws2["A3"] = "#{region_summary.region}"
    ws2["B3"] = 12800.5
    ws2["B3"].number_format = "¥#,##0.00"
    ws2["B3"].alignment = Alignment(horizontal="right", vertical="center", wrap_text=True)
    ws2["C3"] = "=B3/B4"
    ws2["C3"].number_format = "0.00%"
    ws2["A4"] = "合计"
    ws2["B4"] = "=SUM(B3:B3)"
    ws2["B4"].border = Border(
        top=Side(style="thin", color="334155"),
        bottom=Side(style="double", color="334155"),
    )
    ws2.freeze_panes = "A3"
    ws2.column_dimensions["A"].width = 20
    ws2.row_dimensions[1].height = 30
    ws2.page_setup.orientation = ws2.ORIENTATION_LANDSCAPE

    buf = io.BytesIO()
    wb.save(buf)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    # 1. 预检返回全部 Sheet 清单与预览
    resp_ins = client.post("/api/reports/excel-template/inspect", json={"filename": "经营模板.xlsx", "content_base64": b64})
    assert resp_ins.status_code == 200
    ins_data = resp_ins.json()
    assert ins_data["format"] == "xlsx"
    assert [s["name"] for s in ins_data["sheets"]] == ["封面说明", "月度经营模板"]
    assert ins_data["sheets"][1]["merges"] == 1

    # 2. 仅选择「月度经营模板」导入，校验原始公式、合并单元格、样式、四边边框、冻结与列宽
    resp_imp = client.post(
        "/api/reports/excel-template/import",
        json={"filename": "经营模板.xlsx", "content_base64": b64, "sheet_names": ["月度经营模板"], "create_new": True},
    )
    assert resp_imp.status_code == 200
    imp_data = resp_imp.json()
    sh = imp_data["sheet"]
    assert sh["name"] == "月度经营模板"
    assert sh["merges"] == [{"r1": 0, "c1": 0, "r2": 0, "c2": 2}]
    assert sh["cells"]["0,0"]["style"]["bg"] == "#1E3A8A"
    assert sh["cells"]["0,0"]["style"]["bold"] is True
    assert sh["cells"]["2,0"]["value"] == "#{region_summary.region}"
    assert sh["cells"]["2,1"]["style"]["format"] == "currency"
    assert sh["cells"]["2,1"]["style"]["wrap"] is True
    assert sh["cells"]["2,2"]["value"] == "=B3/B4"
    assert sh["cells"]["2,2"]["style"]["format"] == "percent_ratio"
    assert sh["cells"]["3,1"]["value"] == "=SUM(B3:B3)"
    assert sh["cells"]["3,1"]["style"]["borderBottom"] == "double"
    assert sh["freeze"] == {"row": 2, "col": 0}
    assert int(sh["colWidths"]["0"]) >= 120
    assert imp_data["printConfig"]["orientation"] == "landscape"
    assert imp_data["report"]["id"] > 0

    # 3. 兼容 HTML <table> 伪装 .xls 导入（保留 colspan 合并与公式）
    xls_html = '<html><body><table><tr><th colspan="2">汇总表</th></tr><tr><td>华东</td><td x:fmla="=SUM(B2:B2)">100</td></tr></table></body></html>'.encode("utf-8")
    b64_xls = base64.b64encode(xls_html).decode("ascii")
    r_xls = client.post("/api/reports/excel-template/import", json={"filename": "legacy.xls", "content_base64": b64_xls})
    assert r_xls.status_code == 200
    sh_xls = r_xls.json()["sheet"]
    assert sh_xls["merges"] == [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}]
    assert sh_xls["cells"]["1,1"]["value"] == "=SUM(B2:B2)"



def test_v54_v55_cross_sheet_formulas_doc_shapes_and_exports(client):
    """验证 V5.4+V5.5：跨 Sheet 公式、8 个新函数、自定义格式、XLSX 批注/tabColor/printArea/缩进旋转、跨空行合并保留，以及文档文本框/形状/多级编号/奇偶页眉脚三端导出。"""
    import io
    import zipfile
    from openpyxl import load_workbook
    from backend.services.formula_engine import FormulaEvaluator
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx, export_report_to_html, _report_to_doc_rendered
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )

    # 1. 8 个新增 Excel 高频函数（INDEX / MATCH / XLOOKUP / TEXT / SUBTOTAL / DATEDIF / SUMPRODUCT / IFNA）
    grid = {
        (0, 0): "华东", (0, 1): 120, (0, 2): 2,
        (1, 0): "华南", (1, 1): 180, (1, 2): 3,
        (2, 0): "华北", (2, 1): 150, (2, 2): 4,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))
    assert ev.evaluate_formula("=MATCH('华南', A1:A3, 0)") == 2
    assert ev.evaluate_formula("=INDEX(B1:B3, MATCH('华南', A1:A3, 0))") == 180
    assert ev.evaluate_formula("=XLOOKUP('华北', A1:A3, B1:B3, '无')") == 150
    assert ev.evaluate_formula("=XLOOKUP('西北', A1:A3, B1:B3, '未命中')") == "未命中"
    assert ev.evaluate_formula("=IFNA(MATCH('西北', A1:A3, 0), 0)") == 0
    assert ev.evaluate_formula('=TEXT(12.345, "0.0\\"万元\\"")') == "12.3万元"
    assert ev.evaluate_formula("=SUBTOTAL(9, B1:B3)") == 450.0
    assert ev.evaluate_formula("=SUMPRODUCT(B1:B3, C1:C3)") == 1380.0
    assert ev.evaluate_formula("=DATEDIF('2025-01-15', '2026-03-20', 'M')") == 14

    # 2. 多 Sheet 跨表引用 + 自定义数字格式 + 批注/tabColor/printArea/缩进旋转 + 跨空行合并单元格
    rpt_cfg = {
        "datasetCodes": [],
        "params": [],
        "sheets": [
            {
                "name": "汇总表",
                "tabColor": "#2563EB",
                "printArea": "A1:C5",
                "rows": 5,
                "cols": 3,
                "merges": [{"r1": 0, "c1": 0, "r2": 2, "c2": 0}],
                "cells": {
                    "0,0": {"value": "总览", "comment": "汇总各区业绩", "style": {"bold": True, "indent": 2, "textRotate": "vertical"}},
                    "0,1": {"value": "=SUM('月度明细'!B1:B3)", "style": {"format": '0.0"万元"'}},
                    "0,2": {"value": "=XLOOKUP('华南', '月度明细'!A1:A3, '月度明细'!B1:B3, 0)", "style": {}},
                    "2,1": {"value": "尾行数据", "style": {}},
                },
            },
            {
                "name": "月度明细",
                "rows": 4,
                "cols": 2,
                "cells": {
                    "0,0": {"value": "华东", "style": {}}, "0,1": {"value": 12.5, "style": {}},
                    "1,0": {"value": "华南", "style": {}}, "1,1": {"value": 18.5, "style": {}},
                    "2,0": {"value": "华北", "style": {}}, "2,1": {"value": 9.0, "style": {}},
                },
            },
        ],
    }
    rd_rpt = render_report(rpt_cfg, {})
    s0 = rd_rpt["sheets"][0]
    assert s0["cells"]["0,1"]["raw"] == 40.0
    assert s0["cells"]["0,1"]["display"] == "40.0万元"
    assert s0["cells"]["0,2"]["raw"] == 18.5
    assert s0["cells"]["0,0"]["comment"] == "汇总各区业绩"
    assert s0["tabColor"] == "#2563EB" and s0["printArea"] == "A1:C5"

    # 验证跨空行合并单元格在 _report_to_doc_rendered 中不丢失（第 1 行为空，第 0..2 行有合并）
    doc_from_rpt = _report_to_doc_rendered(rd_rpt, "跨空行合并测试")
    tbl_blk = [b for b in doc_from_rpt["blocks"] if b["type"] == "table"][0]
    assert {"r1": 0, "c1": 0, "r2": 2, "c2": 0} in tbl_blk["reportGrid"]["merges"]

    # 验证 XLSX 导出：批注、tabColor、printArea、缩进、竖排旋转、自定义格式
    xlsx_b = export_report_to_xlsx(rd_rpt, mode="styled")
    wb = load_workbook(io.BytesIO(xlsx_b))
    ws = wb["汇总表"]
    assert ws.sheet_properties.tabColor.rgb.endswith("2563EB")
    assert ws.print_area is not None and "$A$1" in str(ws.print_area) and "$C$5" in str(ws.print_area)
    assert ws["A1"].comment is not None and "汇总各区业绩" in ws["A1"].comment.text
    assert ws["A1"].alignment.indent == 2 and ws["A1"].alignment.text_rotation == 255
    assert ws["B1"].number_format == '0.0"万元"'

    # 验证 HTML 导出还原批注 title、缩进与竖排
    html_r = export_report_to_html(rd_rpt, title="V55Rpt").decode("utf-8")
    assert 'title="汇总各区业绩"' in html_r and "writing-mode:vertical-rl" in html_r

    # 3. 文档引擎与 DOCX / HTML / PDF 三端导出：文本框、矢量形状、多级编号、悬挂缩进、字距、奇偶页眉脚、分节符、自动图注
    doc_cfg = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "orientation": "portrait",
            "showHeader": True,
            "showFooter": True,
            "headerLeft": "奇数页左",
            "headerRight": "奇数页右",
            "footerCenter": "第 &P 页 / 共 &N 页",
            "differentOddEven": True,
            "evenHeaderLeft": "偶数页专用页眉",
            "evenFooterCenter": "偶数页专用页脚 &P",
        },
        "blocks": [
            {"id": "p_ml1", "type": "paragraph", "text": "一级条目", "listType": "ml", "indent": 0, "hangingIndent": 2, "letterSpacing": 1.5},
            {"id": "p_ml2", "type": "paragraph", "text": "二级条目", "listType": "ml", "indent": 1},
            {"id": "tb1", "type": "textbox", "text": "独立文本框内容 #{_year}", "w": 320, "height": 80, "bg": "#FEF3C7", "borderColor": "#D97706"},
            {"id": "sh1", "type": "shape", "shapeType": "arrow_right", "text": "审批流程", "w": 240, "height": 70, "bg": "#EFF6FF", "borderColor": "#2563EB"},
            {"id": "sb1", "type": "section_break", "orientation": "landscape"},
            {"id": "ch1", "type": "chart", "chartType": "bar", "title": "营收图", "datasetCode": "region_summary", "xField": "region", "yField": "total_amount", "autoCaption": True, "rotate": 0},
        ],
    }
    doc_rd = render_document(doc_cfg, {})
    assert doc_rd["page"]["differentOddEven"] is True
    assert any(b["type"] == "textbox" and "独立文本框内容" in b["text"] for b in doc_rd["blocks"])
    assert any(b["type"] == "shape" and b["shapeType"] == "arrow_right" for b in doc_rd["blocks"])
    assert any(b["type"] == "section_break" for b in doc_rd["blocks"])

    doc_html = export_document_to_html(doc_rd, title="V54Doc").decode("utf-8")
    assert "1. 一级条目" in doc_html and "1.1. 二级条目" in doc_html
    assert "letter-spacing:1.5px" in doc_html and "独立文本框内容" in doc_html
    assert ("<polygon" in doc_html or "<path" in doc_html) and "审批流程" in doc_html and "图 1 · 营收图" in doc_html

    doc_docx = export_document_to_docx(doc_cfg, doc_rd, title="V54Doc")
    with zipfile.ZipFile(io.BytesIO(doc_docx), "r") as zf:
        names = set(zf.namelist())
        assert "word/headerEven.xml" in names and "word/footerEven.xml" in names
        assert "evenAndOddHeaders" in zf.read("word/settings.xml").decode("utf-8")
        assert "偶数页专用页眉" in zf.read("word/headerEven.xml").decode("utf-8")
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert "1. 一级条目" in dxml and "1.1. 二级条目" in dxml
        assert "w:hanging=" in dxml and "独立文本框内容" in dxml and "审批流程" in dxml

    doc_pdf = export_document_to_pdf(doc_rd, title="V54Doc")
    assert doc_pdf.startswith(b"%PDF-1.4") and len(doc_pdf) > 1500


def test_v56_v57_docx_rich_import_sections_comments_and_excel_roundtrip_formulas():
    """验证 V5.6 + V5.7：DOCX 高保真导入(样式/合并表格/图片/页面信息)、DOCX 原生分节与批注、PDF 分节独立 MediaBox、16 新公式+通配符+命名区域、XLSX 导出→再导入无损闭环。"""
    import io
    import zipfile
    from backend.services.document_engine import inspect_docx_template, docx_meta_to_blocks, render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html, export_document_to_pdf
    from backend.services.formula_engine import FormulaEvaluator
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx
    from backend.services.excel_parser import parse_excel_sheet_to_report_template

    # 1. 文档原生分节(横/纵切换)、原生批注、三线表与表内 cell.html 富文本导出（DOCX / HTML / PDF）
    tiny_png_b64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    doc_cfg = {
        "mode": "blocks",
        "page": {"paper": "A4", "orientation": "portrait", "marginTop": 22, "marginBottom": 22, "marginLeft": 25, "marginRight": 25, "showHeader": True, "headerLeft": "年度分析"},
        "blocks": [
            {
                "id": "p1",
                "type": "paragraph",
                "text": "重点结论段落",
                "bold": True,
                "color": "#1E3A8A",
                "align": "center",
                "comments": [{"author": "审稿人", "text": "请核对第三季度数据", "time": "2026-11-30"}],
            },
            {
                "id": "t1",
                "type": "table",
                "title": "三线表测试",
                "staticGrid": {
                    "rows": 2,
                    "cols": 2,
                    "tblStyle": "three_line",
                    "colWidths": [40, 60],
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                    "cells": {
                        "0,0": {"value": "合并标题", "html": "<b>合并</b><span style='color:#DC2626'>标题</span>", "style": {"bold": True, "bg": "#EFF6FF", "align": "center"}},
                        "1,0": {"value": "指标A", "style": {}},
                        "1,1": {"value": "98.5%", "style": {"align": "right"}},
                    },
                },
            },
            {"id": "img1", "type": "chart", "chartType": "image", "title": "内嵌示意图", "style": {"url": tiny_png_b64}, "w": 120, "height": 80},
            {"id": "sb1", "type": "section_break", "orientation": "landscape"},
            {"id": "p2", "type": "paragraph", "text": "横向分节后的宽表正文"},
        ],
    }
    doc_rd = render_document(doc_cfg, {})
    docx_bytes = export_document_to_docx(doc_cfg, doc_rd, title="V56Doc")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        names = set(zf.namelist())
        assert "word/comments.xml" in names
        cxml = zf.read("word/comments.xml").decode("utf-8")
        assert "请核对第三季度数据" in cxml
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert "commentRangeStart" in dxml and "commentReference" in dxml
        assert 'w:orient="landscape"' in dxml
        assert "DC2626" in dxml and "gridSpan" in dxml

    html_out = export_document_to_html(doc_rd, title="V56Doc").decode("utf-8")
    assert ("width:40%" in html_out or "width:40.0%" in html_out) and "border-top:2px solid" in html_out

    pdf_out = export_document_to_pdf(doc_rd, title="V56Doc").decode("latin-1", errors="ignore")
    assert "/MediaBox [0 0 595.28 841.89]" in pdf_out
    assert "/MediaBox [0 0 841.89 595.28]" in pdf_out

    # 2. 用导出的 DOCX 反向高保真导入：验证样式段落、原生 <w:tbl> -> staticGrid、内嵌图片、页面信息
    meta = inspect_docx_template(docx_bytes)
    assert meta.get("pageInfo", {}).get("paper") == "A4"
    blocks_imp = docx_meta_to_blocks(meta)
    assert any(b.get("type") == "paragraph" and "重点结论段落" in b.get("text", "") and b.get("bold") for b in blocks_imp)
    tbl_blocks = [b for b in blocks_imp if b.get("type") == "table" and b.get("staticGrid")]
    assert len(tbl_blocks) >= 1
    sg = tbl_blocks[0]["staticGrid"]
    assert sg["rows"] >= 2 and sg["cols"] >= 2
    assert any(m["c2"] >= 1 for m in sg.get("merges", []))
    assert any(b.get("type") == "chart" and b.get("chartType") == "image" and str((b.get("style") or {}).get("url", "")).startswith("data:image/") for b in blocks_imp)

    # 3. V5.7 公式引擎：16 新增函数 + 通配符 + 命名区域（含跨 Sheet）
    grid_f = {
        (0, 0): "华东一区", (0, 1): 100,
        (1, 0): "华东二区", (1, 1): 200,
        (2, 0): "华南区",   (2, 1): 300,
        (3, 0): "2026-01-15", (3, 1): 12.345,
        (4, 0): "", (4, 1): "Alpha-Beta-Alpha",
    }
    ev = FormulaEvaluator(
        lambda r, c: grid_f.get((r, c), ""),
        named_ranges={"销售额": "B1:B3"},
    )
    assert ev.evaluate_formula("=SUM(销售额)") == 600.0
    assert ev.evaluate_formula("=AND(B1>50, B2>100)") is True
    assert ev.evaluate_formula("=OR(B1>500, B3=300)") is True
    assert ev.evaluate_formula("=NOT(B1>500)") is True
    assert ev.evaluate_formula("=ISBLANK(A5)") is True
    assert ev.evaluate_formula("=ISNUMBER(B1)") is True
    assert ev.evaluate_formula('=TEXTJOIN("、", TRUE, A1:A5)') == "华东一区、华东二区、华南区、2026-01-15"
    assert ev.evaluate_formula('=SUBSTITUTE(B5, "Alpha", "X", 2)') == "Alpha-Beta-X"
    assert ev.evaluate_formula('=FIND("Beta", B5)') == 7
    assert ev.evaluate_formula('=SEARCH("beta", B5)') == 7
    assert ev.evaluate_formula("=ROUNDUP(B4, 1)") == 12.4
    assert ev.evaluate_formula("=ROUNDDOWN(B4, 1)") == 12.3
    assert ev.evaluate_formula("=MEDIAN(B1:B3)") == 200.0
    assert abs(float(ev.evaluate_formula("=STDEV(B1:B3)")) - 100.0) < 0.01
    assert ev.evaluate_formula("=LARGE(B1:B3, 2)") == 200.0
    assert ev.evaluate_formula("=SMALL(B1:B3, 1)") == 100.0
    assert ev.evaluate_formula("=EDATE(A4, 2)") == "2026-03-15"
    assert ev.evaluate_formula("=EOMONTH(A4, 1)") == "2026-02-28"
    assert ev.evaluate_formula('=SUMIF(A1:A3, "华东*", B1:B3)') == 300.0
    assert ev.evaluate_formula('=COUNTIF(A1:A3, "华?区")') == 1

    # 4. 报表命名区域跨 Sheet 渲染 + XLSX 导出→再导入全保真闭环（批注/tabColor/printArea/缩进/旋转/自定义格式/DataValidation）
    rpt_cfg = {
        "datasetCodes": [],
        "params": [],
        "namedRanges": {"总收入区": "'明细'!B1:B2"},
        "sheets": [
            {
                "name": "主表",
                "tabColor": "#10B981",
                "printArea": "A1:C4",
                "rows": 4,
                "cols": 3,
                "cells": {
                    "0,0": {"value": "审批状态", "comment": "仅限下拉选择", "style": {"bold": True, "indent": 3, "textRotate": "90"}},
                    "0,1": {"value": "已通过", "validation": {"type": "list", "options": ["待审批", "已通过", "已驳回"]}, "style": {}},
                    "0,2": {"value": "=SUM(总收入区)", "style": {"format": '0.0"万元"'}},
                },
            },
            {
                "name": "明细",
                "rows": 3,
                "cols": 2,
                "cells": {
                    "0,0": {"value": "一月", "style": {}}, "0,1": {"value": 45.5, "style": {}},
                    "1,0": {"value": "二月", "style": {}}, "1,1": {"value": 54.5, "style": {}},
                },
            },
        ],
    }
    rd_rpt = render_report(rpt_cfg, {})
    assert rd_rpt["sheets"][0]["cells"]["0,2"]["raw"] == 100.0
    assert rd_rpt["sheets"][0]["cells"]["0,2"]["display"] == "100.0万元"

    xlsx_bytes = export_report_to_xlsx(rd_rpt, mode="styled")
    parsed = parse_excel_sheet_to_report_template(xlsx_bytes, "roundtrip.xlsx", sheet_name="主表")
    sh_imp = parsed["sheet"]
    assert sh_imp.get("tabColor") == "#10B981"
    assert sh_imp.get("printArea") == "A1:C4"
    c00 = sh_imp["cells"]["0,0"]
    assert "仅限下拉选择" in c00.get("comment", "")
    assert c00["style"].get("indent") == 3
    assert c00["style"].get("textRotate") == "90"
    c01 = sh_imp["cells"]["0,1"]
    assert c01.get("validation", {}).get("options") == ["待审批", "已通过", "已驳回"]
    c02 = sh_imp["cells"]["0,2"]
    assert c02["style"].get("format") == '0.0"万元"'


def test_v58_clip_local_images_and_report_print_outline_roundtrip(client):
    """验证 V5.8：Word/WPS 粘贴系统临时目录 file:/// 图片安全还原与越权拦截、文档插图不断号且跨节重置、报表 printGridlines/printHeadings 与行分组 outlineLevel 双向闭环。"""
    import base64
    import io
    import tempfile
    from pathlib import Path
    from openpyxl import load_workbook
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_html
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_xlsx, export_report_to_html
    from backend.services.excel_parser import parse_excel_sheet_to_report_template

    # 1. 验证 Word/WPS 剪贴板临时目录 file:/// 图片安全解析接口（允许 Temp 目录下 PNG，拒绝系统非临时目录路径）
    tiny_png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
    tmp_dir = Path(tempfile.gettempdir()) / "report_clip_test"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_img = tmp_dir / "clip_image001.png"
    tmp_img.write_bytes(tiny_png)
    try:
        file_uri = tmp_img.as_uri()
        bad_path = str((Path(__file__).resolve().parent.parent / "run.py").resolve())
        res = client.post("/api/documents/resolve-clip-images", json={"paths": [file_uri, bad_path]})
        assert res.status_code == 200
        data = res.json()
        assert data["resolved"] == 1
        assert data["images"][file_uri].startswith("data:image/png;base64,")
        assert bad_path not in data["images"]
    finally:
        tmp_img.unlink(missing_ok=True)

    # 2. 验证文档列表间插图不断号（1, 2, [图], 3），遇标题后自动重置为 1
    tiny_b64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    doc_rd = render_document({
        "mode": "blocks",
        "blocks": [
            {"id": "p1", "type": "paragraph", "text": "步骤一", "listType": "ol"},
            {"id": "p2", "type": "paragraph", "text": "步骤二", "listType": "ol"},
            {"id": "im1", "type": "chart", "chartType": "image", "title": "截图1", "style": {"url": tiny_b64}},
            {"id": "p3", "type": "paragraph", "text": "步骤三", "listType": "ol"},
            {"id": "h2", "type": "heading", "level": 2, "text": "第二章"},
            {"id": "p4", "type": "paragraph", "text": "新章节首项", "listType": "ol"},
        ],
    }, {})
    html_d = export_document_to_html(doc_rd, title="V58List").decode("utf-8")
    assert "1. 步骤一" in html_d and "2. 步骤二" in html_d and "3. 步骤三" in html_d
    assert "1. 新章节首项" in html_d and "4. 新章节首项" not in html_d

    # 3. 验证报表 printGridlines / printHeadings 与 rowGroups (outlineLevel) XLSX 导出→再导入无损闭环
    rpt_cfg = {
        "datasetCodes": [],
        "params": [],
        "printConfig": {"paper": "A4", "orientation": "landscape", "printGridlines": True, "printHeadings": True},
        "sheets": [
            {
                "name": "分组表",
                "rows": 6,
                "cols": 3,
                "rowGroups": [{"r1": 1, "r2": 3, "collapsed": True}],
                "cells": {
                    "0,0": {"value": "大类", "style": {"bold": True}},
                    "1,0": {"value": "明细1", "style": {}},
                    "2,0": {"value": "明细2", "style": {}},
                    "3,0": {"value": "明细3", "style": {}},
                    "4,0": {"value": "合计", "style": {"bold": True}},
                },
            }
        ],
    }
    rd = render_report(rpt_cfg, {})
    xlsx_b = export_report_to_xlsx(rd, mode="styled")
    wb = load_workbook(io.BytesIO(xlsx_b))
    ws = wb["分组表"]
    assert ws.print_options.gridLines is True
    assert ws.print_options.headings is True
    assert ws.row_dimensions[2].outlineLevel == 1 and ws.row_dimensions[2].hidden is True
    assert ws.row_dimensions[4].outlineLevel == 1 and ws.row_dimensions[4].hidden is True

    parsed = parse_excel_sheet_to_report_template(xlsx_b, "groups.xlsx", sheet_name="分组表")
    rgs = parsed["sheet"].get("rowGroups") or []
    assert len(rgs) == 1 and rgs[0]["r1"] == 1 and rgs[0]["r2"] == 3 and rgs[0]["collapsed"] is True

    html_r = export_report_to_html(rd, title="V58Rpt").decode("utf-8")
    assert ">A</th>" in html_r and ">1</th>" in html_r and "border:1px solid #E2E8F0;" in html_r


def test_v59_local_image_base64_and_multiformat_exports(client):
    """验证 V5.9：用户指定本地图片路径转 Base64 接口、非法后缀/不存在拦截、文档多格式 JPEG Base64 DOCX 导出、报表 Base64 原图 HTML 直出。"""
    import base64
    import io
    import tempfile
    import zipfile
    from pathlib import Path
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx
    from backend.services.report_engine import render_report
    from backend.services.export_service import export_report_to_html

    # 1. 构造最小合法 PNG (1x1) 与最小合法 JPEG (2x3 SOF0) 测试文件
    tiny_png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    # 最小含 SOF0 宽高 (height=3, width=2) 的 JPEG 头 + EOI
    tiny_jpg = bytes.fromhex(
        "ffd8ffe000104a46494600010100000100010000"
        "ffc0000b080003000201011100ffd9"
    )
    tmp_dir = Path(tempfile.gettempdir()) / "report_v59_img_test"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    png_path = tmp_dir / "sample_logo.png"
    jpg_path = tmp_dir / "sample_photo.jpg"
    png_path.write_bytes(tiny_png)
    jpg_path.write_bytes(tiny_jpg)

    try:
        # 读取本机 PNG 转 Base64
        r_png = client.post("/api/fs/read-image-base64", json={"path": str(png_path)})
        assert r_png.status_code == 200
        d_png = r_png.json()
        assert d_png["ok"] is True
        assert d_png["filename"] == "sample_logo.png"
        assert d_png["mime"] == "image/png"
        assert d_png["width"] == 1 and d_png["height"] == 1
        assert d_png["dataUrl"].startswith("data:image/png;base64,")
        assert base64.b64decode(d_png["dataUrl"].split(",", 1)[1]) == tiny_png

        # 读取本机 JPEG 转 Base64（验证宽高探测与 image/jpeg MIME）
        r_jpg = client.post("/api/fs/read-image-base64", json={"path": str(jpg_path)})
        assert r_jpg.status_code == 200
        d_jpg = r_jpg.json()
        assert d_jpg["ok"] is True
        assert d_jpg["mime"] == "image/jpeg"
        assert d_jpg["width"] == 2 and d_jpg["height"] == 3
        assert d_jpg["dataUrl"].startswith("data:image/jpeg;base64,")

        # 拒绝非图片后缀 (.py) 与不存在文件
        r_bad_ext = client.post("/api/fs/read-image-base64", json={"path": str((Path(__file__).resolve().parent.parent / "run.py").resolve())})
        assert r_bad_ext.status_code == 400
        r_missing = client.post("/api/fs/read-image-base64", json={"path": str(tmp_dir / "not_exists_999.png")})
        assert r_missing.status_code == 404

        # 2. 文档含 JPEG Base64 图片块导出 DOCX：验证 word/media/*.jpg 字节与 [Content_Types].xml MIME
        doc_cfg = {
            "mode": "blocks",
            "blocks": [
                {"id": "p1", "type": "paragraph", "text": "本地照片嵌入测试"},
                {
                    "id": "im_jpg",
                    "type": "chart",
                    "chartType": "image",
                    "title": "本机JPEG图片",
                    "style": {"url": d_jpg["dataUrl"]},
                    "height": 200,
                },
            ],
        }
        doc_rd = render_document(doc_cfg, {})
        docx_bytes = export_document_to_docx(doc_cfg, doc_rd, title="V59JpgDoc")
        with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
            jpg_medias = [n for n in zf.namelist() if n.startswith("word/media/") and n.endswith(".jpg")]
            assert jpg_medias and zf.read(jpg_medias[0]) == tiny_jpg
            ct_xml = zf.read("[Content_Types].xml").decode("utf-8")
            assert 'Extension="jpg" ContentType="image/jpeg"' in ct_xml

        # 3. 报表内嵌 Base64 图片导出 HTML 直接输出原始 DataURL <img>
        rpt_cfg = {
            "datasetCodes": [],
            "params": [],
            "sheets": [
                {
                    "name": "ImgSheet",
                    "rows": 4,
                    "cols": 3,
                    "cells": {"0,0": {"value": "含图报表", "style": {"bold": True}}},
                    "charts": [
                        {
                            "id": "rpt_img_1",
                            "type": "image",
                            "title": "本地Base64插图",
                            "layoutMode": "inline",
                            "cellRow": 1,
                            "cellCol": 0,
                            "style": {"url": d_png["dataUrl"]},
                            "w": 180,
                            "height": 120,
                        }
                    ],
                }
            ],
        }
        rpt_rd = render_report(rpt_cfg, {})
        rpt_html = export_report_to_html(rpt_rd, title="V59ImgRpt").decode("utf-8")
        assert d_png["dataUrl"] in rpt_html and "本地Base64插图" in rpt_html
    finally:
        png_path.unlink(missing_ok=True)
        jpg_path.unlink(missing_ok=True)


def test_v60_font_para_shapes_footnotes_and_exports():
    """验证 V6.0：字体/段落全量精细属性、3栏/竖排/行号、H4、艺术字、脚注尾注、附件与 30 种矢量形状在 DOCX/HTML/PDF 全面还原。"""
    import io
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import (
        export_document_to_docx,
        export_document_to_html,
        export_document_to_pdf,
    )

    sample_shapes = [
        "line_arrow", "elbow_arrow", "curve", "triangle", "diamond",
        "hexagon", "chevron", "flow_terminator", "cylinder", "callout_bubble", "star5", "cross",
    ]
    blocks = [
        {"id": "toc1", "type": "toc_preview", "title": "目 录", "maxLevel": 4, "items": ["四级标题测试"]},
        {"id": "h4_1", "type": "heading", "level": 4, "text": "四级标题测试", "bookmark": "sec_h4"},
        {
            "id": "p_fmt",
            "type": "paragraph",
            "text": "字体与段落精细格式验证段落",
            "fontFamily": "FangSong",
            "fontSize": 15,
            "underline": True,
            "underlineStyle": "wavy",
            "doubleStrike": True,
            "textTransform": "uppercase",
            "textShadow": True,
            "align": "distribute",
            "indent": 1,
            "indentRight": 2,
            "firstLineIndent": 2,
            "lineHeightMode": "exact",
            "lineHeightPt": 24,
            "paraBg": "#EFF6FF",
            "paraBorder": "box",
            "paraBorderColor": "#2563EB",
            "pageBreakBefore": True,
            "dropCap": True,
        },
        {"id": "wa1", "type": "wordart", "text": "年度总结艺术字", "preset": "gradient_gold", "fontSize": 32},
        {"id": "fn1", "type": "footnote", "marker": "1", "text": "数据来源：调度中心统计表"},
        {"id": "en1", "type": "endnote", "marker": "i1", "text": "参考文献 [1] 电网运行规程"},
        {"id": "att1", "type": "attachment", "filename": "附表说明.txt", "mime": "text/plain", "sizeBytes": 2048, "dataUrl": "data:text/plain;base64,SGVsbG8="},
    ]
    for i, stp in enumerate(sample_shapes):
        blocks.append({
            "id": f"sh_{i}",
            "type": "shape",
            "shapeType": stp,
            "text": f"形状{i}",
            "w": 160,
            "height": 80,
            "borderStyle": "dashed" if i % 2 else "solid",
            "rotate": 15 if i == 3 else 0,
        })

    doc_cfg = {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "orientation": "portrait",
            "columns": 3,
            "textDirection": "vertical",
            "showLineNumbers": True,
            "gridPaper": True,
        },
        "blocks": blocks,
    }
    rd = render_document(doc_cfg, {})
    assert rd["page"]["columns"] == 3
    assert rd["page"]["textDirection"] == "vertical"
    assert rd["page"]["showLineNumbers"] is True
    assert any(b["type"] == "heading" and b["level"] == 4 for b in rd["blocks"])

    # 1. HTML 导出验证：3 栏、竖排、波浪下划线、段落边框、首字下沉、艺术字、脚注/尾注、可下载附件与全部形状 SVG
    out_html = export_document_to_html(rd, title="V60Doc").decode("utf-8")
    assert "column-count:3" in out_html and "writing-mode:vertical-rl" in out_html
    assert "text-decoration-style:wavy" in out_html and "text-align-last:justify" in out_html
    assert "class=\"drop-cap\"" in out_html and 'id="bm-sec_h4"' in out_html
    assert "年度总结艺术字" in out_html and "数据来源：调度中心统计表" in out_html and "参考文献" in out_html
    assert 'download="附表说明.txt"' in out_html
    assert out_html.count("<svg ") >= len(sample_shapes)

    # 2. DOCX 导出验证：3 栏、竖排、行号、TOC 1-4、波浪下划线、双删除线、分散对齐、段前分页、右缩进、固定行距、段落边框
    docx_bytes = export_document_to_docx(doc_cfg, rd, title="V60Doc")
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert 'w:num="3"' in dxml and 'w:val="tbRl"' in dxml and "<w:lnNumType" in dxml
        assert 'TOC \\o "1-4"' in dxml
        assert 'w:val="wave"' in dxml and "<w:dstrike" in dxml and 'w:val="distribute"' in dxml
        assert "<w:pageBreakBefore" in dxml and 'w:lineRule="exact"' in dxml and "<w:pBdr>" in dxml
        assert "年度总结艺术字" in dxml and "附表说明.txt" in dxml

    # 3. PDF 导出验证正常生成
    pdf_bytes = export_document_to_pdf(rd, title="V60Doc")
    assert pdf_bytes.startswith(b"%PDF-1.4") and len(pdf_bytes) > 1500


def test_sheet_xlsx_fidelity_and_keep_formulas(client: TestClient) -> None:
    """验证 Excel 导出：自动筛选、工作表保护、richHtml 富文本以及 keep_formulas=True 保留原始公式。"""
    rpt = client.post(
        "/api/reports",
        json={
            "name": "FidelityTest",
            "code": "fidelity_test_rpt",
            "config": {
                "sheets": [
                    {
                        "name": "主表",
                        "rows": 4,
                        "cols": 3,
                        "protected": True,
                        "autoFilter": {"headerRow": 0, "c1": 0, "c2": 1},
                        "cells": {
                            "0,0": {"value": "项目", "style": {"bold": True}},
                            "0,1": {"value": "金额", "style": {"bold": True}},
                            "1,0": {"value": "红字说明", "richHtml": '<span style="color:#DC2626"><b>重点</b></span>项目'},
                            "1,1": {"value": 100, "style": {"unlocked": True}},
                            "2,0": {"value": "常规", "style": {}},
                            "2,1": {"value": 250, "style": {}},
                            "3,0": {"value": "合计", "style": {"bold": True}},
                            "3,1": {"value": "=SUM(B2:B3)", "style": {"bold": True}},
                        },
                    }
                ]
            },
        },
    ).json()

    resp = client.post(
        f"/api/reports/{rpt['id']}/export",
        json={"format": "xlsx", "keep_formulas": True},
    )
    assert resp.status_code == 200
    wb = load_workbook(io.BytesIO(resp.content), data_only=False)
    ws = wb["主表"]
    assert ws.protection.sheet is True
    assert ws.auto_filter.ref == "A1:B4"
    assert ws["B2"].protection.locked is False
    assert ws["B4"].value == "=SUM(B2:B3)"
    assert "重点项目" in str(ws["A2"].value)


def test_version_detail_endpoint(client: TestClient) -> None:
    """验证 GET /api/versions/detail/{id} 返回完整快照 config 供前端 Diff 对比。"""
    rlist = client.get("/api/reports").json()
    rid = rlist[0]["id"]
    cur = client.get(f"/api/reports/{rid}").json()
    client.put(
        f"/api/reports/{rid}",
        json={
            "name": cur["name"],
            "code": cur["code"],
            "category": cur.get("category", "general"),
            "description": cur.get("description", ""),
            "config": cur["config"],
            "version_note": "单测快照",
        },
    )
    vers = client.get(f"/api/versions/report/{rid}").json()
    assert len(vers) >= 1
    vid = vers[0]["id"]
    detail = client.get(f"/api/versions/detail/{vid}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["id"] == vid
    assert isinstance(body["config"], dict)
    assert "sheets" in body["config"]
    assert client.get("/api/versions/detail/999999").status_code == 404


def test_document_mail_merge_and_math_code_export(client: TestClient) -> None:
    """验证文档 math/code 块导出与 POST /api/documents/{id}/mail-merge ZIP 打包生成。"""
    import zipfile
    from backend.services.document_engine import render_document
    from backend.services.document_export import export_document_to_docx, export_document_to_html, export_document_to_pdf

    doc = client.post(
        "/api/documents",
        json={
            "name": "BatchLetter",
            "code": "batch_letter_doc",
            "config": {
                "mode": "blocks",
                "page": {"paper": "A4", "differentOddEven": True},
                "blocks": [
                    {"id": "h1", "type": "heading", "level": 1, "text": "月份通知：#{month}"},
                    {"id": "m1", "type": "math", "expr": "E = mc^2", "label": "(1)"},
                    {"id": "c1", "type": "code", "lang": "python", "code": "print('hello')"},
                ],
            },
        },
    ).json()

    rd = render_document(doc["config"], {"month": "2026-01"})
    assert "E = mc^2" in export_document_to_html(rd, "Test").decode("utf-8")
    assert export_document_to_pdf(rd, "Test").startswith(b"%PDF-1.4")
    with zipfile.ZipFile(io.BytesIO(export_document_to_docx(doc["config"], rd, "Test")), "r") as zf:
        dxml = zf.read("word/document.xml").decode("utf-8")
        assert "E = mc^2" in dxml and "print('hello')" in dxml

    mm_resp = client.post(
        f"/api/documents/{doc['id']}/mail-merge",
        json={"dataset_code": "kpi_monthly", "fmt": "docx", "filename_field": "month", "limit": 3},
    )
    assert mm_resp.status_code == 200
    assert mm_resp.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(mm_resp.content), "r") as zf:
        names = zf.namelist()
        assert len(names) >= 1 and all(n.endswith(".docx") for n in names)
        first_doc = zf.read(names[0])
        with zipfile.ZipFile(io.BytesIO(first_doc), "r") as dzf:
            assert "word/document.xml" in dzf.namelist()


def test_datasource_parse_uri_and_batch_datasets(client: TestClient) -> None:
    """验证 URI 智能解析与从数据源 Schema 勾选表一键批量生成数据集（默认仅写回/Webhook事件模式）。"""
    r_mysql = client.post("/api/datasources/parse-uri", json={"uri": "mysql://admin:sec%231@10.0.0.8:3307/sales_db"})
    assert r_mysql.status_code == 200
    d_m = r_mysql.json()
    assert d_m["type"] == "mysql" and d_m["config"]["host"] == "10.0.0.8" and d_m["config"]["port"] == 3307
    assert d_m["config"]["database"] == "sales_db" and d_m["config"]["password"] == "sec#1"

    r_pg = client.post("/api/datasources/parse-uri", json={"uri": "jdbc:postgresql://pg.internal:5432/analytics"})
    assert r_pg.status_code == 200
    assert r_pg.json()["type"] == "postgresql" and r_pg.json()["config"]["database"] == "analytics"

    r_redis = client.post("/api/datasources/parse-uri", json={"uri": "rediss://:pass@127.0.0.1:6380/2"})
    assert r_redis.status_code == 200
    assert r_redis.json()["type"] == "redis" and r_redis.json()["config"]["db"] == 2 and r_redis.json()["config"]["ssl"] is True

    srcs = client.get("/api/datasources").json()
    sqlite_src = next(s for s in srcs if s["type"] == "sqlite")
    batch_res = client.post(
        f"/api/datasources/{sqlite_src['id']}/batch-datasets",
        json={"tables": ["sales_orders", "monthly_kpi"], "prefix": "quick"},
    )
    assert batch_res.status_code == 200
    body = batch_res.json()
    assert body["count"] == 2
    for ds in body["datasets"]:
        assert ds["code"].startswith("quick_")
        assert ds["realtime"]["mode"] == "event"
        assert ds["realtime"]["enabled"] is True


def test_dataset_usage_and_rebind_template(client: TestClient) -> None:
    """验证全站模板血缘索引扫描与表单/大屏/文档一键换源并生成版本快照。"""
    usage = client.get("/api/datasets/kpi_monthly/usage").json()
    assert usage["total"] >= 1
    assert len(usage["dashboards"]) >= 1 or len(usage["documents"]) >= 1 or len(usage["reports"]) >= 1

    # 新建备选数据集并测试对新建大屏模板一键换源
    ds_alt = client.post(
        "/api/datasets",
        json={
            "datasource_id": client.get("/api/datasources").json()[0]["id"],
            "name": "AltKPI",
            "code": "kpi_monthly_alt",
            "type": "sql",
            "query_text": "SELECT month, revenue, target FROM monthly_kpi",
            "fields": ["month", "revenue", "target"],
        },
    ).json()
    assert ds_alt["realtime"]["mode"] == "event"

    dash = client.post(
        "/api/dashboards",
        json={
            "name": "RebindDash",
            "code": "rebind_dash_tmp",
            "config": {
                "canvas": {"width": 1280, "height": 720},
                "pages": [{"id": "p1", "name": "主屏", "widgets": [{"id": "w1", "type": "bar", "dataConfig": {"datasetCode": "kpi_monthly", "xField": "month", "yField": "revenue"}}]}],
            },
        },
    ).json()

    rb = client.post(
        f"/api/templates/dashboard/{dash['id']}/rebind-dataset",
        json={"from_code": "kpi_monthly", "to_code": "kpi_monthly_alt"},
    )
    assert rb.status_code == 200
    rb_data = rb.json()
    assert rb_data["replaced"] == 1
    assert rb_data["config"]["pages"][0]["widgets"][0]["dataConfig"]["datasetCode"] == "kpi_monthly_alt"


def test_realtime_writeback_webhook_and_sse_stream(client: TestClient) -> None:
    """验证数据写回触发订阅广播、Webhook notify 入口及 SSE 流式端点格式。"""
    import asyncio
    import time
    from backend.services.datasource_service import apply_writeback_updates
    from backend.services.realtime_service import realtime_hub

    def _pop_evt(queue: Any) -> dict[str, Any]:
        for _ in range(25):
            try:
                return queue.get_nowait()
            except asyncio.QueueEmpty:
                time.sleep(0.02)
        raise AssertionError("未收到预期的实时推送事件")

    sub_id, q = realtime_hub.subscribe({"budget_fill", "kpi_monthly"})
    try:
        wb = apply_writeback_updates(
            table="budget_entries",
            pk_field="id",
            changes=[{"pkValue": 1, "field": "budget_amount", "value": 999}],
        )
        assert wb["updated"] >= 0
        evt1 = _pop_evt(q)
        assert evt1["event"] == "dataset_updated" and evt1["dataset_code"] == "budget_fill"

        wh = client.post("/api/realtime/notify", json={"dataset_codes": ["kpi_monthly"], "reason": "erp_sync"})
        assert wh.status_code == 200
        assert wh.json()["ok"] is True and wh.json()["delivered"] >= 1
        evt2 = _pop_evt(q)
        assert evt2["dataset_code"] == "kpi_monthly" and evt2["reason"] == "erp_sync"
    finally:
        realtime_hub.unsubscribe(sub_id)

    sse_resp = client.get("/api/realtime/stream?datasets=kpi_monthly&once=1")
    assert sse_resp.status_code == 200
    assert sse_resp.headers["content-type"].startswith("text/event-stream")
    assert "event: connected" in sse_resp.text and "kpi_monthly" in sse_resp.text


def test_singleflight_parallel_and_auto_filters(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """验证 Singleflight 防击穿合并、多线程并发查数、环境变量占位解析与免 SQL 筛选下推。"""
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor
    from backend.services.cache_service import QueryCache
    from backend.services.datasource_service import _resolve_env_placeholders, execute_datasets_parallel

    # 1. Singleflight 合并验证：4 并发仅执行 1 次 loader
    qc = QueryCache(max_entries=32)
    calls = {"n": 0}
    lock = threading.Lock()

    def _slow_loader() -> dict[str, Any]:
        with lock:
            calls["n"] += 1
        time.sleep(0.08)
        return {"rows": [1, 2, 3]}

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: qc.singleflight("sf:key1", _slow_loader, ttl_sec=10), range(4)))
    assert calls["n"] == 1
    assert qc.stats()["coalesced"] >= 1
    assert all(r[1]["rows"] == [1, 2, 3] for r in results)

    # 2. 环境变量占位解析与并发查询
    monkeypatch.setenv("REPORT_TEST_SECRET_PWD", "s3cr3t_val")
    resolved = _resolve_env_placeholders({"host": "127.0.0.1", "password": "${REPORT_TEST_SECRET_PWD}"})
    assert resolved["password"] == "s3cr3t_val"

    ds_map, errs = execute_datasets_parallel(["kpi_monthly", "region_summary"], runtime_params={}, limit=200)
    assert not errs
    assert "kpi_monthly" in ds_map and "region_summary" in ds_map
    assert ds_map["kpi_monthly"]["truncated"] is False

    # 3. 免写 SQL 安全筛选下推 & truncated 超限截断检测
    q_filtered = client.post(
        "/api/datasets/code/kpi_monthly/query",
        json={"params": {"__filters": [{"field": "month", "op": "contains", "value": "2026-01"}]}, "limit": 100},
    )
    assert q_filtered.status_code == 200
    f_rows = q_filtered.json()["rows"]
    assert len(f_rows) >= 1 and all("2026-01" in str(r["month"]) for r in f_rows)

    q_trunc = client.post("/api/datasets/code/kpi_monthly/query", json={"params": {}, "limit": 2})
    assert q_trunc.status_code == 200
    assert len(q_trunc.json()["rows"]) == 2
    assert q_trunc.json()["truncated"] is True


def test_field_meta_er_join_and_schema_drift_sync(client: TestClient) -> None:
    """验证字段语义推导保存、可视化 ER JOIN 编译及全站 Schema 断链体检与自动同步。"""
    # 1. 一键推导并持久化字段语义
    inf = client.post("/api/datasets/kpi_monthly/infer-meta")
    assert inf.status_code == 200
    fmeta = inf.json()["field_meta"]
    assert fmeta["revenue"]["label"] == "营收"
    assert fmeta["revenue"]["role"] == "metric"
    assert fmeta["revenue"]["unit"] == "元"

    # 2. 可视化多表 ER JOIN 编译与安全校验
    bad_er = client.post("/api/datasets/build-join-sql", json={"baseTable": "sales_orders; DROP TABLE users", "joins": []})
    assert bad_er.status_code == 400

    er_res = client.post(
        "/api/datasets/build-join-sql",
        json={
            "baseTable": "sales_orders",
            "baseAlias": "o",
            "joins": [{"table": "budget_entries", "alias": "b", "joinType": "LEFT", "leftAlias": "o", "leftCol": "region", "rightCol": "dept"}],
            "columns": [
                {"tableAlias": "o", "column": "region"},
                {"tableAlias": "o", "column": "amount", "agg": "SUM", "alias": "sum_amount"},
            ],
            "orderBy": "o.region",
            "orderDir": "ASC",
            "limit": 100,
        },
    )
    assert er_res.status_code == 200
    sql = er_res.json()["sql"]
    assert "LEFT JOIN budget_entries AS b ON o.region = b.dept" in sql
    assert "GROUP BY o.region" in sql

    # 3. 构造含断链旧字段的报表并体检 + 一键同步修复与追加列
    rpt = client.post(
        "/api/reports",
        json={
            "name": "DriftRpt",
            "code": "drift_rpt_tmp",
            "config": {
                "sheets": [{
                    "name": "S1", "rows": 6, "cols": 6,
                    "cells": {
                        "0,0": {"value": "旧字段"},
                        "1,0": {"value": "#{kpi_monthly.old_rev_col}"},
                    },
                }],
            },
        },
    ).json()

    drift = client.get("/api/models/schema-drift?dataset_code=kpi_monthly")
    assert drift.status_code == 200
    hits = [t for t in drift.json()["templates"] if t["target_type"] == "report" and t["target_id"] == rpt["id"]]
    assert len(hits) == 1 and "old_rev_col" in hits[0]["missing_fields"]

    sync = client.post(
        "/api/models/schema-sync",
        json={
            "target_type": "report",
            "target_id": rpt["id"],
            "dataset_code": "kpi_monthly",
            "renames": {"old_rev_col": "revenue"},
            "append_fields": ["target"],
        },
    )
    assert sync.status_code == 200 and sync.json()["changed"] >= 2
    updated_rpt = client.get(f"/api/reports/{rpt['id']}").json()
    cells = updated_rpt["config"]["sheets"][0]["cells"]
    assert cells["1,0"]["value"] == "#{kpi_monthly.revenue}"
    assert cells["1,1"]["value"] == "#{kpi_monthly.target}"


def test_smart_document_suite_and_dashboard_lazy_load(client: TestClient) -> None:
    """验证智能建文档（报告/合并函）、单模型三端联建以及大屏按页懒加载与单集增量刷新。"""
    # 1. 智能建文档（分析报告 + 邮件合并函）
    doc_r = client.post("/api/smart/document", json={"dataset_code": "kpi_monthly", "title": "月度自动经营分析", "style": "report"})
    assert doc_r.status_code == 200
    doc_cfg = doc_r.json()["config"]
    assert any(b.get("type") == "kpi" for b in doc_cfg["blocks"])
    assert any(b.get("type") == "chart" for b in doc_cfg["blocks"])

    doc_l = client.post("/api/smart/document", json={"dataset_code": "kpi_monthly", "style": "letter"})
    assert doc_l.status_code == 200
    assert doc_l.json()["config"]["mergeConfig"]["enabled"] is True

    # 2. 单模型三端联建（多数据集协同）
    suite = client.post(
        "/api/smart/suite",
        json={"dataset_codes": ["kpi_monthly", "region_summary"], "title": "经营全域套件", "scenario": "business"},
    )
    assert suite.status_code == 200
    sb = suite.json()
    assert sb["ok"] is True
    bi_detail = client.get(f"/api/dashboards/{sb['dashboard']['id']}").json()
    assert len(bi_detail["config"]["pages"]) == 2
    p0_chart = next(w for w in bi_detail["config"]["pages"][0]["widgets"] if w["type"] in ("bar", "line"))
    assert p0_chart["dataConfig"]["drillTargetCode"] == sb["report"]["code"]

    # 3. 大屏按页懒加载与 only_datasets 增量拉数
    p0_data = client.post(f"/api/dashboards/{sb['dashboard']['id']}/data", json={"page_index": 0})
    assert p0_data.status_code == 200
    assert "kpi_monthly" in p0_data.json()["datasets"]
    assert "region_summary" not in p0_data.json()["datasets"]

    only_p1 = client.post(
        f"/api/dashboards/{sb['dashboard']['id']}/data",
        json={"only_datasets": ["region_summary"]},
    )
    assert only_p1.status_code == 200
    assert list(only_p1.json()["datasets"].keys()) == ["region_summary"]

    rt_stats = client.get("/api/realtime/stats").json()
    assert "pool" in rt_stats and "cache" in rt_stats and "coalesced" in rt_stats["cache"]


def test_phase1_enterprise_writeback_macros_and_dynamic_hide(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """第一期：验证服务端填报校验(422)、API写回处理器、SQL安全宏、动态隐藏行列、双栏卡片循环与级联参数。"""
    import httpx
    from backend.services.datasource_service import normalize_sql_and_params

    # 1. SQL 安全宏 #{in(...)} / #{like(...)} / #{concat(...)}
    sql_out, params_out = normalize_sql_and_params(
        "SELECT * FROM sales_orders WHERE region IN (#{in(regions)}) AND product_name LIKE #{like(kw)} AND order_date >= #{concat(day, ' 00:00:00')}",
        [],
        {"regions": ["华东", "华北"], "kw": "云", "day": "2026-01-01"},
    )
    assert "IN (:_m_0, :_m_1)" in sql_out
    assert params_out["_m_0"] == "华东" and params_out["_m_1"] == "华北"
    assert params_out["_m_2"] == "%云%"
    assert params_out["_m_3"] == "2026-01-01 00:00:00"

    # 2. 服务端必填与数值范围校验返回 422 结构化错误
    bad_wb = client.post(
        "/api/writeback",
        json={
            "table": "budget_entries",
            "pk_field": "id",
            "changes": [{"pkValue": 1, "field": "budget_amount", "value": -50}],
            "field_rules": {"budget_amount": {"required": True, "min": 0, "max": 1000000}},
        },
    )
    assert bad_wb.status_code == 422
    assert bad_wb.json()["detail"]["errors"][0]["field"] == "budget_amount"

    # 3. API 写回处理器转发（mock httpx.Client.request）
    class _FakeResp:
        content = b'{"success": true}'
        def raise_for_status(self) -> None:
            return None
        def json(self) -> dict[str, Any]:
            return {"success": True}

    orig_request = httpx.Client.request
    def _mock_request(self: Any, method: str, url: Any, **kw: Any) -> Any:
        if "erp.local" in str(url):
            return _FakeResp()
        return orig_request(self, method, url, **kw)

    monkeypatch.setattr(httpx.Client, "request", _mock_request)
    api_wb = client.post(
        "/api/writeback",
        json={
            "table": "budget_entries",
            "pk_field": "id",
            "handler_type": "api",
            "api_config": {"url": "http://erp.local/api/budget/save", "method": "POST"},
            "changes": [{"pkValue": 1, "field": "budget_amount", "value": 888}],
        },
    )
    assert api_wb.status_code == 200 and api_wb.json()["handler"] == "api"

    # 4. 动态隐藏行/列 + 双栏卡片循环 + 级联参数
    rpt = client.post(
        "/api/reports",
        json={
            "name": "Phase1AdvRpt",
            "code": "phase1_adv_rpt",
            "config": {
                "params": [
                    {"name": "region", "label": "区域", "type": "select", "datasetCode": "sales", "valueField": "region", "labelField": "region"},
                    {"name": "category", "label": "品类", "type": "select", "datasetCode": "sales", "parentParam": "region", "parentField": "region", "valueField": "category", "labelField": "category"},
                ],
                "sheets": [{
                    "name": "卡片与动态隐藏",
                    "rows": 6,
                    "cols": 6,
                    "rowHideRules": [{"row": 0, "expr": "param.hideTitle == '1'"}],
                    "colHideRules": [{"col": 1, "expr": "param.hideCost == '1'"}],
                    "loopBlocks": [{"startRow": 1, "endRow": 2, "startCol": 0, "endCol": 1, "columns": 2, "datasetCode": "kpi_monthly"}],
                    "cells": {
                        "0,0": {"value": "标题"},
                        "1,0": {"value": "#{kpi_monthly.month}"},
                        "1,1": {"value": "#{kpi_monthly.revenue}"},
                    },
                }],
            },
        },
    ).json()
    rend = client.post(f"/api/reports/{rpt['id']}/render", json={"params": {"hideTitle": "1", "hideCost": "1"}})
    assert rend.status_code == 200
    sh0 = rend.json()["sheets"][0]
    assert 0 in sh0["hiddenRows"] and 1 in sh0["hiddenCols"]
    assert sh0["cols"] >= 4  # 双栏横向展开 2*2=4 列

    casc = client.post(f"/api/reports/{rpt['id']}/param-options", json={"params": {"region": "华东"}})
    assert casc.status_code == 200 and len(casc.json()["params"]) == 2


def test_phase2_portals_and_offline_geomaps(client: TestClient) -> None:
    """第二期：验证预置企业门户、门户 CRUD 及离线 GeoJSON 地图存取。"""
    pts = client.get("/api/portals").json()
    assert any(p["code"] == "portal_exec_center" for p in pts)

    created = client.post(
        "/api/portals",
        json={"name": "测试门户", "code": "portal_test_tmp", "layout": "tabs", "nav_items": [{"title": "主屏", "targetType": "dashboard", "targetId": 1}]},
    )
    assert created.status_code == 200
    pid = created.json()["id"]
    assert client.get(f"/api/portals/{pid}").json()["layout"] == "tabs"
    assert client.delete(f"/api/portals/{pid}").status_code == 200

    gms = client.get("/api/geo-maps").json()
    assert any(m["code"] == "east_china" for m in gms)
    save_gm = client.post(
        "/api/geo-maps",
        json={"name": "测试省", "code": "test_prov", "parent_code": "china", "geojson": {"type": "FeatureCollection", "features": []}},
    )
    assert save_gm.status_code == 200
    assert client.get("/api/geo-maps/test_prov").json()["name"] == "测试省"
    assert client.delete("/api/geo-maps/test_prov").status_code == 200


def test_phase3_multitenant_sys_vars_and_embed_token(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """第三期：验证 4 段多租户令牌、:sys_user/:sys_tenant 自动注入 SQL 及 REPORT_SAAS_MODE=tenant 隔离。"""
    from backend.services.auth_service import sign_session, verify_session

    tok_a = sign_session("alice", "designer", "tenant_a")
    tok_b = sign_session("bob", "designer", "tenant_b")
    assert verify_session(tok_a)["tenant_id"] == "tenant_a"

    # 通过 ?token= 免登执行含 :sys_user / :sys_tenant 的 SQL 预览
    prev = client.post(
        f"/api/datasets/preview?token={tok_a}",
        json={"datasource_id": client.get("/api/datasources").json()[0]["id"], "type": "sql", "query_text": "SELECT :sys_user AS u, :sys_tenant AS t"},
    )
    assert prev.status_code == 200
    row0 = prev.json()["rows"][0]
    assert row0["u"] == "alice" and row0["t"] == "tenant_a"

    # 开启按租户隔离：tenant_a 建的门户对 tenant_b 不可见
    monkeypatch.setenv("REPORT_SAAS_MODE", "tenant")
    p_a = client.post(
        "/api/portals",
        headers={"X-Access-Token": tok_a},
        json={"name": "租户A门户", "code": "portal_ta_only", "layout": "sidebar", "nav_items": []},
    )
    assert p_a.status_code == 200
    list_a = client.get("/api/portals", headers={"X-Access-Token": tok_a}).json()
    list_b = client.get("/api/portals", headers={"X-Access-Token": tok_b}).json()
    assert any(x["code"] == "portal_ta_only" for x in list_a)
    assert not any(x["code"] == "portal_ta_only" for x in list_b)


def test_phase4_template_gallery_fonts_and_ai_generate(client: TestClient) -> None:
    """第四期：验证行业模板中心一键安装、自定义字体管理及 AI 一句话生成三端模板。"""
    import base64

    gal = client.get("/api/templates/gallery").json()
    assert len(gal) >= 6
    inst = client.post("/api/templates/gallery/bi_exec_combo/install", json={"title": "测试双轴驾驶舱"})
    assert inst.status_code == 200 and inst.json()["target_type"] == "dashboard"
    assert any(w["type"] == "combo" for w in inst.json()["config"]["widgets"])

    # 字体上传、列表与删除
    up = client.post("/api/fonts/upload", json={"filename": "test_custom.ttf", "content_base64": base64.b64encode(b"TTF_FAKE_BYTES").decode()})
    assert up.status_code == 200
    assert any(f["filename"] == "test_custom.ttf" for f in client.get("/api/fonts").json())
    assert client.delete("/api/fonts/test_custom.ttf").status_code == 200

    # AI 一句话生成（离线语义规划）
    ai_res = client.post("/api/smart/ai-generate", json={"prompt": "根据月度KPI和营收趋势生成一个监控大屏", "target_type": "auto"})
    assert ai_res.status_code == 200
    data = ai_res.json()
    assert data["ok"] is True and data["plan"]["target_type"] == "dashboard"
    assert "kpi_monthly" in data["plan"]["dataset_codes"]


def test_phase_a_master_detail_excel_import_mask_audit_recycle(client: TestClient) -> None:
    """第 A 期：主子表联动单事务填报、Excel/CSV 批导填报解析、字段脱敏、操作审计日志与软删除回收站。"""
    import base64
    import sqlite3
    from backend.db import get_sample_db_path
    from backend.services.auth_service import sign_session

    # 1. 在样例库创建临时主子表，验证单事务原子写回与主表主键自动回填外键
    with sqlite3.connect(str(get_sample_db_path())) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS md_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, order_no TEXT, customer TEXT)")
        conn.execute("CREATE TABLE IF NOT EXISTS md_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, sku TEXT, qty INTEGER)")

    md_res = client.post(
        "/api/writeback/master-detail",
        json={
            "master": {"table": "md_orders", "pk_field": "id", "action": "insert", "record": {"order_no": "SO-2026-01", "customer": "华东电网"}},
            "details": [
                {
                    "table": "md_items",
                    "fk_field": "order_id",
                    "pk_field": "id",
                    "inserts": [{"sku": "DEV-A", "qty": 3}, {"sku": "DEV-B", "qty": 5}],
                }
            ],
        },
    )
    assert md_res.status_code == 200
    md_body = md_res.json()
    assert md_body["ok"] is True and md_body["master_pk"] > 0 and md_body["details"][0]["inserted"] == 2
    with sqlite3.connect(str(get_sample_db_path())) as conn:
        cnt = conn.execute("SELECT COUNT(1) FROM md_items WHERE order_id = ?", (md_body["master_pk"],)).fetchone()[0]
        assert cnt == 2

    # 2. Excel/CSV 批量导入填报解析
    csv_bytes = "id,sku,qty\n1,DEV-A,9\n,DEV-C,12\n".encode("utf-8")
    rpts = client.get("/api/reports").json()
    imp = client.post(
        f"/api/reports/{rpts[0]['id']}/fill-import-excel",
        json={
            "filename": "batch_fill.csv",
            "content_base64": base64.b64encode(csv_bytes).decode(),
            "editable_fields": ["sku", "qty"],
            "pk_field": "id",
        },
    )
    assert imp.status_code == 200
    imp_data = imp.json()
    assert len(imp_data["changes"]) == 2 and len(imp_data["inserts"]) == 1
    assert imp_data["changes"][0]["pkValue"] == "1" and imp_data["inserts"][0]["sku"] == "DEV-C"

    # 3. 零 SQL 字段脱敏（非 admin 查看脱敏值，admin 查看明文）
    ds_res = client.post(
        "/api/datasets",
        json={
            "name": "客户脱敏测试",
            "code": "ds_mask_test",
            "type": "json",
            "query_text": '[{"phone":"13812345678","idcard":"310101199001011234","name":"张三丰","email":"zhang@example.com"}]',
            "field_meta": {
                "phone": {"label": "手机", "maskRule": "phone"},
                "idcard": {"label": "身份证", "maskRule": "idcard"},
                "name": {"label": "姓名", "maskRule": "name"},
                "email": {"label": "邮箱", "maskRule": "email"},
            },
        },
    )
    assert ds_res.status_code == 200
    viewer_tok = sign_session("v_user", "viewer", "default")
    q_viewer = client.post("/api/datasets/code/ds_mask_test/query", headers={"X-Access-Token": viewer_tok}, json={})
    assert q_viewer.status_code == 200
    vr = q_viewer.json()["rows"][0]
    assert vr["phone"] == "138****5678" and vr["idcard"].startswith("3101") and "****" in vr["idcard"]
    assert vr["name"].startswith("张") and "*" in vr["name"] and "@" in vr["email"]

    q_admin = client.post("/api/datasets/code/ds_mask_test/query", json={})
    assert q_admin.status_code == 200 and q_admin.json()["rows"][0]["phone"] == "13812345678"

    # 4. 审计日志记录与 CSV 导出
    logs = client.get("/api/audit-logs?limit=20").json()
    assert len(logs) >= 1 and any("/api/datasets" in x["path"] for x in logs)
    csv_exp = client.get("/api/audit-logs/export")
    assert csv_exp.status_code == 200 and "text/csv" in csv_exp.headers["content-type"]

    # 5. 模板软删除 -> 回收站可见 -> 还原恢复 -> 再次删除并清空回收站
    new_rpt = client.post(
        "/api/reports",
        json={"name": "回收站测试报表", "code": "rpt_recycle_test", "category": "test", "config": {"sheets": [{"name": "S1", "rows": 2, "cols": 2, "cells": {}}]}},
    ).json()
    rid = new_rpt["id"]
    assert client.delete(f"/api/reports/{rid}").status_code == 200
    assert not any(r["id"] == rid for r in client.get("/api/reports").json())
    rec = client.get("/api/recycle-bin").json()
    assert any(x["target_type"] == "report" and x["target_id"] == rid for x in rec)
    assert client.post(f"/api/recycle-bin/report/{rid}/restore").status_code == 200
    assert any(r["id"] == rid for r in client.get("/api/reports").json())
    assert client.delete(f"/api/reports/{rid}").status_code == 200
    empt = client.delete("/api/recycle-bin")
    assert empt.status_code == 200 and empt.json()["purged"] >= 1


def test_phase_b_window_functions_page_subtotal_and_procedure(client: TestClient) -> None:
    """第 B 期：零 SQL 窗口分析算子、固定行页小计与存储过程数据集。"""
    from backend.services.datasource_service import _apply_computed_columns
    from backend.services.report_engine import render_report

    # 1. 窗口算子：RUNNING_SUM / PCT_TOTAL / RANK / MOM / YOY
    rows = [
        {"m": "2025-01", "val": 100},
        {"m": "2025-02", "val": 150},
        {"m": "2025-03", "val": 250},
    ]
    _, out = _apply_computed_columns(
        ["m", "val"],
        rows,
        [
            {"name": "cum", "expr": "RUNNING_SUM(val)"},
            {"name": "pct", "expr": "PCT_TOTAL(val)"},
            {"name": "rk", "expr": "RANK(val)"},
            {"name": "mom", "expr": "MOM(val)"},
        ],
    )
    assert [r["cum"] for r in out] == [100.0, 250.0, 500.0]
    assert out[0]["pct"] == 20.0 and out[2]["pct"] == 50.0
    assert [r["rk"] for r in out] == [3, 2, 1]
    assert out[0]["mom"] == 0.0 and out[1]["mom"] == 50.0

    # 2. 套打固定行页小计（pageSubtotal）
    cfg = {
        "sheets": [
            {
                "name": "单据套打",
                "rows": 3,
                "cols": 2,
                "fixedRowsPerPage": 2,
                "pageSubtotal": True,
                "cells": {
                    "0,0": {"value": "区域", "style": {"bold": True}},
                    "0,1": {"value": "金额", "style": {"bold": True}},
                    "1,0": {"value": "#{region_summary.region}", "style": {}},
                    "1,1": {"value": "#{region_summary.total_amount}", "style": {}},
                },
            }
        ]
    }
    rd = render_report(cfg, runtime_params={})
    sh0 = rd["sheets"][0]
    assert len(sh0.get("subtotalRows") or []) >= 1
    sub_r = sh0["subtotalRows"][0]
    assert "小计" in str(sh0["cells"][f"{sub_r},0"]["display"])

    # 3. 存储过程数据集安全白名单校验与 SQLite 明确提示
    src_id = client.get("/api/datasources").json()[0]["id"]
    bad_proc = client.post(
        "/api/datasets/preview",
        json={"datasource_id": src_id, "type": "procedure", "query_text": "DROP TABLE sales_records"},
    )
    assert bad_proc.status_code == 400
    sqlite_proc = client.post(
        "/api/datasets/preview",
        json={"datasource_id": src_id, "type": "procedure", "query_text": "CALL sp_sales_summary()"},
    )
    assert sqlite_proc.status_code == 400 and "SQLite" in sqlite_proc.json()["detail"]


def test_phase_c_cron_mail_attachment_and_silent_print_ticket(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """第 C 期：5 段 CRON 解析、SMTP 真附件邮件分发与无预览静默直连打印票据 API。"""
    from datetime import datetime
    from pathlib import Path
    from backend.services import scheduler_service

    # 1. 零依赖 5 段 CRON 匹配校验
    assert scheduler_service.cron_matches("30 8 * * 1-5", datetime(2026, 12, 1, 8, 30)) is True  # 周二
    assert scheduler_service.cron_matches("30 8 * * 1-5", datetime(2026, 12, 5, 8, 30)) is False  # 周六
    assert scheduler_service.cron_matches("*/15 * * * *", datetime(2026, 12, 1, 9, 45)) is True
    assert scheduler_service.cron_matches("*/15 * * * *", datetime(2026, 12, 1, 9, 46)) is False

    # 2. 定时任务保存 cron_expr / mail_to 并触发带附件的邮件分发
    sent_calls: list[dict] = []

    def _fake_smtp(to_addrs: str, subject: str, body: str, attachment_path: Path | None = None) -> str:
        sent_calls.append({"to_addrs": to_addrs, "subject": subject, "attachment": str(attachment_path) if attachment_path else ""})
        return "SMTP 模拟发送成功"

    monkeypatch.setattr(scheduler_service, "_send_smtp_optional", _fake_smtp)
    rpts = client.get("/api/reports").json()
    job = client.post(
        "/api/jobs",
        json={
            "name": "晨会CRON邮件附件任务",
            "job_type": "snapshot",
            "target_id": rpts[0]["id"],
            "interval_minutes": 1440,
            "cron_expr": "0 8 * * 1-5",
            "mail_to": "ops@example.com,lead@example.com",
            "export_format": "xlsx",
            "enabled": True,
        },
    )
    assert job.status_code == 200
    jdata = job.json()
    assert jdata["cron_expr"] == "0 8 * * 1-5" and jdata["mail_to"] == "ops@example.com,lead@example.com"
    run_res = client.post(f"/api/jobs/{jdata['id']}/run")
    assert run_res.status_code == 200 and run_res.json()["status"] == "ok"
    assert len(sent_calls) == 1
    assert sent_calls[0]["to_addrs"] == "ops@example.com,lead@example.com"
    assert sent_calls[0]["attachment"].endswith(".xlsx") and Path(sent_calls[0]["attachment"]).exists()

    # 3. 静默直连打印票据签发与 PDF 字节流直出
    tk_res = client.post("/api/print/ticket", json={"target_type": "report", "target_id": rpts[0]["id"], "params": {}})
    assert tk_res.status_code == 200
    tk_body = tk_res.json()
    assert tk_body["ok"] is True and tk_body["url_path"].startswith("/api/print/ticket/")
    pdf_res = client.get(tk_body["url_path"])
    assert pdf_res.status_code == 200 and pdf_res.content.startswith(b"%PDF-")
    assert client.get("/api/print/ticket/nonexistent_ticket_xyz").status_code == 404


def test_p0_p1_soft_delete_all_types_and_custom_fonts_html(client: TestClient) -> None:
    """P0+P1 闭环：大屏/文档/门户全量软删除入回收站与还原、自定义字体读取与 HTML @font-face 注入。"""
    import base64

    # 1. 大屏、文档、门户均进入软删除回收站，且还原后重新可见
    bi = client.post("/api/dashboards", json={"name": "回收大屏", "code": "bi_rec_t1", "category": "test", "config": {}}).json()
    doc = client.post("/api/documents", json={"name": "回收文档", "code": "doc_rec_t1", "category": "test", "config": {}}).json()
    pt = client.post("/api/portals", json={"name": "回收门户", "code": "pt_rec_t1", "layout": "sidebar", "nav_items": []}).json()

    assert client.delete(f"/api/dashboards/{bi['id']}").status_code == 200
    assert client.delete(f"/api/documents/{doc['id']}").status_code == 200
    assert client.delete(f"/api/portals/{pt['id']}").status_code == 200

    assert client.get(f"/api/dashboards/{bi['id']}").status_code == 404
    assert client.get(f"/api/documents/{doc['id']}").status_code == 404
    assert client.get(f"/api/portals/{pt['id']}").status_code == 404

    rec = client.get("/api/recycle-bin").json()
    rec_keys = {(x["target_type"], x["target_id"]) for x in rec}
    assert ("dashboard", bi["id"]) in rec_keys
    assert ("document", doc["id"]) in rec_keys
    assert ("portal", pt["id"]) in rec_keys

    assert client.post(f"/api/recycle-bin/dashboard/{bi['id']}/restore").status_code == 200
    assert client.post(f"/api/recycle-bin/document/{doc['id']}/restore").status_code == 200
    assert client.post(f"/api/recycle-bin/portal/{pt['id']}/restore").status_code == 200
    assert client.get(f"/api/dashboards/{bi['id']}").status_code == 200
    assert client.get(f"/api/documents/{doc['id']}").status_code == 200
    assert client.get(f"/api/portals/{pt['id']}").status_code == 200

    # 2. 自定义字体上传、GET /api/fonts/{filename} 下载、HTML 导出注入 @font-face
    up = client.post("/api/fonts/upload", json={"filename": "CustomBrandFont.ttf", "content_base64": base64.b64encode(b"FAKE_TTF_DATA").decode()})
    assert up.status_code == 200
    flist = client.get("/api/fonts").json()
    hit = next((f for f in flist if f["filename"] == "CustomBrandFont.ttf"), None)
    assert hit is not None and hit["family"] == "CustomBrandFont" and hit["url"] == "/api/fonts/CustomBrandFont.ttf"
    fget = client.get("/api/fonts/CustomBrandFont.ttf")
    assert fget.status_code == 200 and fget.content == b"FAKE_TTF_DATA"

    rpts = client.get("/api/reports").json()
    exp_html = client.post(f"/api/reports/{rpts[0]['id']}/export", json={"format": "html", "params": {}})
    assert exp_html.status_code == 200 and "@font-face" in exp_html.text and "CustomBrandFont" in exp_html.text
    assert client.delete("/api/fonts/CustomBrandFont.ttf").status_code == 200


def test_doc_pasted_dynamic_sheet_expands_data_and_formulas(client: TestClient) -> None:
    """跨设计器复制：表单表格（含数据源绑定、公式、合并单元格与样式）粘贴到文档后自动按数据库实时展开与求值。"""
    doc_cfg = {
        "mode": "blocks",
        "page": {"paper": "A4", "orientation": "portrait", "marginMm": 18},
        "blocks": [
            {
                "id": "b_dyn_tbl",
                "type": "table",
                "title": "区域营收动态表单",
                "datasetCode": "",
                "columns": ["区域营收汇总", ""],
                "staticGrid": {
                    "rows": 4,
                    "cols": 2,
                    "dynamicSheet": True,
                    "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 1}],
                    "colWidths": {"0": 140, "1": 160},
                    "cells": {
                        "0,0": {"value": "区域营收汇总", "display": "区域营收汇总", "style": {"bold": True, "bg": "#1E3A8A", "color": "#FFFFFF", "align": "center"}},
                        "1,0": {"value": "区域", "display": "区域", "style": {"bold": True, "bg": "#DBEAFE", "border": True}},
                        "1,1": {"value": "金额", "display": "金额", "style": {"bold": True, "bg": "#DBEAFE", "border": True}},
                        "2,0": {"value": "#{region_summary.region}", "display": "#{region_summary.region}", "style": {"border": True}},
                        "2,1": {"value": "#{region_summary.total_amount}", "display": "#{region_summary.total_amount}", "style": {"border": True, "format": "number2"}},
                        "3,0": {"value": "合计", "display": "合计", "style": {"bold": True, "bg": "#EFF6FF", "border": True}},
                        "3,1": {"value": "=SUM(B3:B3)", "display": "=SUM(B3:B3)", "style": {"bold": True, "bg": "#EFF6FF", "border": True, "format": "number2"}},
                    },
                },
            }
        ],
    }
    doc = client.post("/api/documents", json={"name": "跨端动态表单文档测试", "code": "doc_dyn_sheet_t1", "category": "test", "config": doc_cfg}).json()
    rd = client.post(f"/api/documents/{doc['id']}/render", json={"params": {}}).json()
    tbl = next(b for b in rd["blocks"] if b["id"] == "b_dyn_tbl")
    assert tbl.get("isDynamicSheet") is True
    rg = tbl["reportGrid"]
    # region_summary 至少展开 4 个区域，总行数应 > 原模板 4 行，且合计行求值 > 0 并保留顶行合并单元格
    assert rg["rows"] >= 7
    assert {"r1": 0, "c1": 0, "r2": 0, "c2": 1} in rg["merges"]
    last_r = rg["rows"] - 1
    assert rg["cells"][f"{last_r},0"]["display"] == "合计"
    assert float(rg["cells"][f"{last_r},1"]["raw"]) > 0
    # 验证 HTML 与 DOCX 导出均包含展开后真实区域与合计
    exp_h = client.post(f"/api/documents/{doc['id']}/export", json={"format": "html", "params": {}})
    assert exp_h.status_code == 200 and "华东" in exp_h.text and "合计" in exp_h.text
    exp_d = client.post(f"/api/documents/{doc['id']}/export", json={"format": "docx", "params": {}})
    assert exp_d.status_code == 200 and exp_d.content.startswith(b"PK")
    assert client.delete(f"/api/documents/{doc['id']}").status_code == 200


def test_v14_phase1_favorites_lineage_presets_and_share_security(client: TestClient) -> None:
    """v14.0 第1期：收藏置顶排序、数据源/数据集血缘 usage 与删除拦截、查询方案书签 CRUD、分享提取码/限次/禁导出。"""
    # 1. 收藏置顶排序
    rpts = client.get("/api/reports").json()
    assert len(rpts) >= 2
    last_id = rpts[-1]["id"]
    fav_res = client.post(f"/api/favorites/report/{last_id}").json()
    assert fav_res["is_favorite"] is True
    rpts_after = client.get("/api/reports").json()
    assert rpts_after[0]["id"] == last_id and rpts_after[0]["is_favorite"] is True

    # 2. 数据源/数据集血缘 usage 与 ?check_refs=1 拦截
    sources = client.get("/api/datasources").json()
    src_id = sources[0]["id"]
    usage = client.get(f"/api/datasources/{src_id}/usage").json()
    assert usage["total_refs"] > 0 and len(usage["datasets"]) > 0
    assert client.delete(f"/api/datasources/{src_id}?check_refs=1").status_code == 409

    ds_list = client.get("/api/datasets").json()
    used_ds = next((d for d in ds_list if d["code"] == "sales_orders"), ds_list[0])
    assert client.delete(f"/api/datasets/{used_ds['id']}?check_refs=1").status_code == 409

    # 3. 常用查询方案书签 CRUD
    qp = client.post(
        "/api/query-presets",
        json={"target_type": "report", "target_id": last_id, "name": "华东Q4方案", "params": {"region": "华东"}, "is_default": True},
    )
    assert qp.status_code == 200
    qp_id = qp.json()["id"]
    qp_list = client.get(f"/api/query-presets?target_type=report&target_id={last_id}").json()
    assert any(x["id"] == qp_id and x["params"].get("region") == "华东" for x in qp_list)
    assert client.delete(f"/api/query-presets/{qp_id}").status_code == 200

    # 4. 分享高级管控：提取码 403 / 放行 + max_views 410 + allow_export=False
    sh = client.post(
        "/api/shares",
        json={
            "target_type": "report",
            "target_id": last_id,
            "expire_hours": 24,
            "passcode": "8866",
            "allow_export": False,
            "max_views": 2,
            "watermark_text": "机密",
        },
    ).json()
    tok = sh["token"]
    assert sh["has_passcode"] is True and sh["allow_export"] is False and sh["max_views"] == 2
    assert client.get(f"/api/shares/{tok}?passcode=0000").status_code == 403
    ok1 = client.get(f"/api/shares/{tok}?passcode=8866")
    assert ok1.status_code == 200 and ok1.json()["allow_export"] is False and ok1.json()["view_count"] == 1
    ok2 = client.get(f"/api/shares/{tok}?passcode=8866")
    assert ok2.status_code == 200 and ok2.json()["view_count"] == 2
    assert client.get(f"/api/shares/{tok}?passcode=8866").status_code == 410


def test_v14_phase2_federated_wb_rollback_batch_zip_and_job_macros(client: TestClient) -> None:
    """v14.0 第2期：跨源联邦哈希 Join、填报写回历史与批次一键撤销、批量拆分导出 ZIP、定时任务宏参数与 SMTP 测试。"""
    import io
    import json
    import zipfile
    from backend.services.scheduler_service import _resolve_job_params

    # 1. 联邦数据集（跨数据集零 SQL 哈希 Join）
    fed_spec = {"left": "sales", "right": "region_summary", "joinType": "inner", "leftKey": "region", "rightKey": "region", "rightPrefix": "rs_"}
    fed_ds = client.post(
        "/api/datasets",
        json={
            "datasource_id": None,
            "name": "销售区域联邦表",
            "code": "fed_sales_region_t1",
            "type": "federated",
            "query_text": json.dumps(fed_spec),
        },
    )
    assert fed_ds.status_code == 200
    fed_q = client.post("/api/datasets/code/fed_sales_region_t1/query", json={"params": {}, "limit": 50}).json()
    assert fed_q["total"] > 0 and "region" in fed_q["fields"] and any("total_amount" in f for f in fed_q["fields"])

    # 2. 填报写回历史与一键批次撤销
    before_rows = client.post("/api/datasets/code/budget_fill/query", json={"params": {}, "limit": 20}).json()["rows"]
    row0 = before_rows[0]
    orig_val = row0["actual_amount"]
    wb = client.post(
        "/api/writeback",
        json={"table": "budget_entries", "pk_field": "id", "changes": [{"pkValue": row0["id"], "field": "actual_amount", "value": 999999}]},
    ).json()
    assert wb["updated"] == 1 and wb.get("batch_id")
    hist = client.get("/api/writeback/history?table_name=budget_entries").json()
    assert any(b["batch_id"] == wb["batch_id"] for b in hist)
    rb = client.post(f"/api/writeback/rollback/{wb['batch_id']}").json()
    assert rb["ok"] is True and rb["reverted"] >= 1
    after_rows = client.post("/api/datasets/code/budget_fill/query", json={"params": {}, "limit": 20}).json()["rows"]
    restored = next(r for r in after_rows if r["id"] == row0["id"])
    assert float(restored["actual_amount"]) == float(orig_val)

    # 3. 报表按参数字段批量拆分导出 ZIP
    rpts = client.get("/api/reports").json()
    zres = client.post(
        f"/api/reports/{rpts[0]['id']}/batch-export",
        json={"split_param": "region", "values": ["华东", "华北"], "format": "html"},
    )
    assert zres.status_code == 200 and zres.content.startswith(b"PK")
    with zipfile.ZipFile(io.BytesIO(zres.content), "r") as zf:
        names = zf.namelist()
        assert len(names) == 2 and all(n.endswith(".html") for n in names)

    # 4. 定时任务动态宏参数解析与 SMTP 测试接口
    resolved = _resolve_job_params('{"d1":"#{_today}","d2":"#{_yesterday}","m1":"#{_month}","m2":"#{_last_month}","y":"#{_year}"}')
    assert len(resolved["d1"]) == 10 and len(resolved["d2"]) == 10 and len(resolved["m1"]) == 7 and len(resolved["m2"]) == 7 and len(resolved["y"]) == 4
    smtp_res = client.post("/api/ops/test-smtp", json={"to_addrs": "ops@example.com"}).json()
    assert "ok" in smtp_res and "message" in smtp_res


def test_v14_phase3_rpkg_export_and_import_migration(client: TestClient) -> None:
    """v14.0 第3期：.rpkg.zip 跨环境一键打包导出与幂等导入迁移。"""
    import base64
    import io
    import json
    import zipfile

    rpt = client.post(
        "/api/reports",
        json={"name": "跨环境迁移测试表", "code": "rpt_rpkg_mig_t1", "category": "mig", "config": {"datasetCodes": ["region_summary"], "sheets": [{"name": "S1", "rows": 5, "cols": 3, "cells": {"0,0": {"raw": "#{region_summary.region}"}}}]}},
    ).json()
    pkg_res = client.post(
        "/api/packages/export",
        json={"items": [{"type": "report", "id": rpt["id"]}], "include_datasets": True, "include_dictionaries": False, "include_geomaps": False},
    )
    assert pkg_res.status_code == 200 and pkg_res.content.startswith(b"PK")
    with zipfile.ZipFile(io.BytesIO(pkg_res.content), "r") as zf:
        mf = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert mf["format"] == "report-rpkg"
        assert any(r["code"] == "rpt_rpkg_mig_t1" for r in mf["reports"])
        assert any(d["code"] == "region_summary" for d in mf["datasets"])

    # 软删并彻底销毁该测试模板，再导入 .rpkg.zip 验证无损恢复
    assert client.delete(f"/api/reports/{rpt['id']}").status_code == 200
    assert client.delete(f"/api/recycle-bin/report/{rpt['id']}").status_code == 200
    assert client.get(f"/api/reports/code/rpt_rpkg_mig_t1").status_code == 404

    imp = client.post(
        "/api/packages/import",
        json={"content_base64": base64.b64encode(pkg_res.content).decode(), "overwrite": False},
    )
    assert imp.status_code == 200 and imp.json()["summary"]["reports"] == 1
    restored = client.get("/api/reports/code/rpt_rpkg_mig_t1")
    assert restored.status_code == 200 and restored.json()["name"] == "跨环境迁移测试表"


def test_v141_share_export_guard_revoke_master_detail_rollback_and_rpkg_inspect(client: TestClient) -> None:
    """v14.1 P0/P1 加固：分享禁导出后端 403 硬拦截与外链台账吊销、主子表写回历史回滚、.rpkg 预检与指定数据源映射。"""
    import base64

    rpts = client.get("/api/reports").json()
    rpt_id = rpts[0]["id"]

    # 1. 分享禁导出后端 403 硬拦截 + 分享列表 + 吊销后 404
    sh = client.post(
        "/api/shares",
        json={"target_type": "report", "target_id": rpt_id, "expire_hours": 24, "allow_export": False},
    ).json()
    tok = sh["token"]
    exp_blocked = client.post(
        f"/api/reports/{rpt_id}/export",
        json={"format": "html", "params": {}},
        headers={"X-Share-Token": tok},
    )
    assert exp_blocked.status_code == 403
    batch_blocked = client.post(
        f"/api/reports/{rpt_id}/batch-export",
        json={"split_param": "region", "values": ["华东"], "format": "html"},
        headers={"X-Share-Token": tok},
    )
    assert batch_blocked.status_code == 403

    shares = client.get("/api/shares").json()
    assert any(s["token"] == tok and s["allow_export"] is False for s in shares)
    assert client.delete(f"/api/shares/{tok}").status_code == 200
    assert client.get(f"/api/shares/{tok}").status_code == 404

    # 2. 主子表联动写回记录 writeback_history 并支持按批次一键逆序撤销
    before = client.post("/api/datasets/code/budget_fill/query", json={"params": {}, "limit": 50}).json()["rows"]
    before_cnt = len(before)
    md_res = client.post(
        "/api/writeback/master-detail",
        json={
            "master": {
                "table": "budget_entries",
                "pk_field": "id",
                "record": {"dept": "测试撤销部", "quarter": "2026Q4", "budget_amount": 10000, "actual_amount": 5000, "owner": "tester", "remark": "md_rb"},
            },
            "details": [],
        },
    ).json()
    assert md_res["ok"] is True and md_res.get("batch_id")
    mid_rows = client.post("/api/datasets/code/budget_fill/query", json={"params": {}, "limit": 50}).json()["rows"]
    assert len(mid_rows) == before_cnt + 1
    rb = client.post(f"/api/writeback/rollback/{md_res['batch_id']}").json()
    assert rb["ok"] is True and rb["reverted"] >= 1
    after_rows = client.post("/api/datasets/code/budget_fill/query", json={"params": {}, "limit": 50}).json()["rows"]
    assert len(after_rows) == before_cnt

    # 3. .rpkg.zip 预检接口与指定数据源映射导入
    pkg_bytes = client.post(
        "/api/packages/export",
        json={"items": [{"type": "report", "id": rpt_id}], "include_datasets": True},
    ).content
    b64 = base64.b64encode(pkg_bytes).decode()
    ins = client.post("/api/packages/inspect", json={"content_base64": b64})
    assert ins.status_code == 200 and ins.json()["ok"] is True and ins.json()["counts"]["reports"] == 1
    src_id = client.get("/api/datasources").json()[0]["id"]
    imp = client.post("/api/packages/import", json={"content_base64": b64, "overwrite": True, "datasource_id": src_id})
    assert imp.status_code == 200 and imp.json()["ok"] is True


def test_help_manual_html_route(client: TestClient) -> None:
    """交互式使用说明书（/help）、28 篇单一真源 JSON、12 张截图与 HTML/PDF 独立下载全量校验。"""
    resp = client.get("/help")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "")
    assert "Report 使用说明书" in resp.text and 'id="manualDataJson"' in resp.text and 'id="shotLightbox"' in resp.text

    # 校验单一真源 manual_data.json（12 组 × 36 篇 + 第1章背景 + 第12章总结 + 22 种通用组件 + 6 大能源行业专题）
    mj = client.get("/static/manual_data.json")
    assert mj.status_code == 200
    groups = mj.json()
    assert len(groups) >= 12
    all_items = [it for g in groups for it in g.get("items", [])]
    assert len(all_items) >= 36
    ids = {it["id"] for it in all_items}
    assert {
        "intro-background", "start-overview", "sheet-excel-ops", "screen-widgets-part1", "screen-widgets-part2",
        "doc-word-ops", "ops-jobs-smtp", "ind-power-grid", "ind-antarctic-qinling", "project-summary",
    } <= ids
    raw_json = mj.text
    for w_code in (
        "title", "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel",
        "scatter", "liquid", "wordcloud", "progress", "map", "clock", "marquee",
        "filter", "image", "iframe", "status", "combo", "carousel_card",
    ):
        assert f">{w_code}<" in raw_json, f"missing widget doc: {w_code}"

    # 校验全部 12 张主界面截图 + 6 张能源大屏截图 + 22 张单组件示例图（共 40 张 JPEG）均正常提供服务
    all_widget_codes = (
        "title", "kpi", "line", "bar", "pie", "gauge", "radar", "table", "funnel",
        "scatter", "liquid", "wordcloud", "progress", "map", "clock", "marquee",
        "filter", "image", "iframe", "status", "combo", "carousel_card",
    )
    all_img_names = [
        "01_workspace.jpg", "02_datacenter_sql.jpg", "03_federated_wizard.jpg",
        "04_sheet_semantic.jpg", "05_sheet_split_preview.jpg", "06_sheet_vi_theme.jpg",
        "07_screen_designer.jpg", "08_doc_split_preview.jpg", "09_preview_crosstab_presets.jpg",
        "10_preview_batch_split.jpg", "11_preview_writeback_history.jpg", "12_ops_jobs_shares.jpg",
        "13_energy_power_grid.jpg", "14_energy_microgrid.jpg", "15_energy_city_internet.jpg",
        "16_energy_zero_carbon.jpg", "17_energy_antarctic.jpg", "18_energy_qinling.jpg",
        "19_energy_form_qinling.jpg", "20_energy_doc_qinling.jpg",
    ] + [f"w_{wc}.jpg" for wc in all_widget_codes]
    for img_name in all_img_names:
        ir = client.get(f"/static/manual_assets/{img_name}")
        assert ir.status_code == 200 and ir.content.startswith(b"\xff\xd8"), f"bad manual asset: {img_name}"

    # 校验独立下载离线 HTML（自动内联 JSON + 全部 100 张 Base64 截图，零外链依赖）
    dl_html = client.get("/api/help/download?format=html")
    assert dl_html.status_code == 200
    assert "attachment" in dl_html.headers.get("content-disposition", "")
    assert 'id="manualDataJson"' in dl_html.text
    assert "intro-background" in dl_html.text and "project-summary" in dl_html.text
    assert "sheet-excel-ops" in dl_html.text and "ind-antarctic-qinling" in dl_html.text
    assert dl_html.text.count("data:image/jpeg;base64,") >= 100
    assert "/static/manual_assets/" not in dl_html.text

    # 校验独立下载原生矢量图文 PDF（四字体混排 + 100 张原生 JPEG XObject）
    dl_pdf = client.get("/api/help/download?format=pdf")
    assert dl_pdf.status_code == 200
    assert dl_pdf.headers.get("content-type", "").startswith("application/pdf")
    assert dl_pdf.content.startswith(b"%PDF-")
    assert b"/BaseFont /STSong-Light" in dl_pdf.content
    assert b"/BaseFont /Helvetica" in dl_pdf.content
    assert b"/BaseFont /Helvetica-Bold" in dl_pdf.content
    assert b"/BaseFont /Courier" in dl_pdf.content
    assert dl_pdf.content.count(b"/Subtype /Image") >= 100
    assert b"/Filter /DCTDecode" in dl_pdf.content
    assert len(dl_pdf.content) > 250000


def test_scenes_and_energy_54_templates(client: TestClient) -> None:
    """校验场景-模板两级分级 CRUD、独立能源库 12 表、54 套能源模板落库渲染与模板中心 24 套。"""
    import sqlite3
    from backend.db import get_energy_db_path

    # 1. 7 大一级场景与各场景精准计数
    sc_res = client.get("/api/scenes")
    assert sc_res.status_code == 200
    scenes = sc_res.json()
    sc_map = {s["code"]: s for s in scenes}
    energy_scenes = ("power_grid", "microgrid", "city_energy", "zero_carbon", "antarctic_cluster", "antarctic_qinling")
    assert "general" in sc_map
    for code in energy_scenes:
        assert code in sc_map, f"missing scene {code}"
        assert sc_map[code]["report_count"] >= 3
        assert sc_map[code]["dashboard_count"] >= 3
        assert sc_map[code]["document_count"] >= 3
        assert sc_map[code]["portal_count"] >= 1

    # 2. 按 scene_code 严格隔离过滤
    ql_rpts = client.get("/api/reports?scene_code=antarctic_qinling").json()
    assert len(ql_rpts) >= 3 and all(r["scene_code"] == "antarctic_qinling" for r in ql_rpts)
    ql_bis = client.get("/api/dashboards?scene_code=antarctic_qinling").json()
    assert len(ql_bis) >= 3 and all(b["scene_code"] == "antarctic_qinling" for b in ql_bis)
    ql_docs = client.get("/api/documents?scene_code=antarctic_qinling").json()
    assert len(ql_docs) >= 3 and all(d["scene_code"] == "antarctic_qinling" for d in ql_docs)
    ql_ds = client.get("/api/datasets?scene_code=antarctic_qinling").json()
    assert len(ql_ds) == 2 and all(d["scene_code"] == "antarctic_qinling" for d in ql_ds)

    # 3. 自定义场景 CRUD + 单模板跨场景迁移 + 删除自动迁移回 general
    c_sc = client.post("/api/scenes", json={"code": "ut_wind_farm", "name": "海上风电测试场景", "sort_order": 99, "description": "单测场景"})
    assert c_sc.status_code == 200
    sc_id = c_sc.json()["id"]
    u_sc = client.put(f"/api/scenes/{sc_id}", json={"code": "ut_wind_farm", "name": "海上风电集群", "sort_order": 95, "description": "已更新"})
    assert u_sc.status_code == 200 and u_sc.json()["name"] == "海上风电集群"

    # 模板中心 24 套 + 安装透传 scene_code
    gal = client.get("/api/templates/gallery").json()
    assert len(gal) >= 24
    inst = client.post("/api/templates/gallery/rpt_energy_qinling_rt/install", json={"title": "风电测试报表", "scene_code": "ut_wind_farm"})
    assert inst.status_code == 200 and inst.json()["scene_code"] == "ut_wind_farm"
    tid = inst.json()["id"]

    # 删除场景后模板应安全迁移回 general
    d_sc = client.delete(f"/api/scenes/{sc_id}")
    assert d_sc.status_code == 200
    moved_rpt = client.get(f"/api/reports/{tid}").json()
    assert moved_rpt["scene_code"] == "general"

    # PATCH 单模板迁移回 antarctic_qinling 再清理
    mv = client.patch(f"/api/assets/report/{tid}/scene", json={"scene_code": "antarctic_qinling"})
    assert mv.status_code == 200 and mv.json()["scene_code"] == "antarctic_qinling"
    client.delete(f"/api/reports/{tid}")

    # 4. 独立能源示例库 12 表非空
    energy_tables = (
        "power_grid_realtime", "power_grid_monthly", "microgrid_realtime", "microgrid_hourly",
        "city_energy_district", "city_energy_mix", "zero_carbon_buildings", "zero_carbon_monthly",
        "antarctic_microgrid_rt", "antarctic_microgrid_monthly", "qinling_station_devices", "qinling_station_daily",
    )
    conn = sqlite3.connect(str(get_energy_db_path()))
    try:
        for tbl in energy_tables:
            cnt = conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
            assert cnt >= 6, f"energy table {tbl} has too few rows: {cnt}"
    finally:
        conn.close()

    # 5. 12 套能源数据集具备完整中文 field_meta
    ds_all = {d["code"]: d for d in client.get("/api/datasets").json()}
    for ds_code in ("energy_power_rt", "energy_mg_rt", "energy_city_district", "energy_zcp_buildings", "energy_antarctic_rt", "energy_qinling_devices", "energy_qinling_daily"):
        assert ds_code in ds_all and len(ds_all[ds_code].get("field_meta") or {}) >= 6

    # 6. 南极某考察站表单/大屏/文档抽样渲染与 DOCX/PDF 导出全通过（且全库彻底脱敏无真实南极站名）
    import re as _re
    assert sc_map["antarctic_qinling"]["name"] == "南极某考察站"
    assert not _re.search(r"秦岭|中山|长城|泰山|昆仑|冰穹", sc_res.text)
    # 校验 6 大能源场景全部 54 套模板均已逐一收录于使用说明书 manual_data.json 中
    manual_txt = client.get("/static/manual_data.json").text
    covered_54 = 0
    for sc_code in energy_scenes:
        for ep in ("reports", "dashboards", "documents"):
            for item in client.get(f"/api/{ep}?scene_code={sc_code}").json():
                assert item["code"] in manual_txt, f"manual missing energy template: {item['code']}"
                covered_54 += 1
    assert covered_54 >= 54
    r_id = next(r["id"] for r in ql_rpts if r["code"] == "rpt_energy_qinling_rt")
    rr = client.post(f"/api/reports/{r_id}/render", json={"params": {}})
    assert rr.status_code == 200 and len(rr.json().get("sheets") or []) >= 2

    b_id = next(b["id"] for b in ql_bis if b["code"] == "bi_energy_qinling_main")
    bd = client.post(f"/api/dashboards/{b_id}/data", json={"params": {}})
    assert bd.status_code == 200 and "energy_qinling_devices" in (bd.json().get("datasets") or {})

    d_id = next(d["id"] for d in ql_docs if d["code"] == "doc_energy_qinling_ops")
    dr = client.post(f"/api/documents/{d_id}/render", json={"params": {}})
    assert dr.status_code == 200
    d_docx = client.post(f"/api/documents/{d_id}/export", json={"format": "docx", "params": {}})
    assert d_docx.status_code == 200 and d_docx.content[:2] == b"PK"
    d_pdf = client.post(f"/api/documents/{d_id}/export", json={"format": "pdf", "params": {}})
    assert d_pdf.status_code == 200 and d_pdf.content.startswith(b"%PDF-")


def test_security_v2_token_logout_refresh_rate_limit_and_embed_ticket(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """验证 V2 会话令牌过期/吊销/续期、登录防爆破限流、安全态势与一次性嵌入免登票据。"""
    # 1. 安全态势接口
    st = client.get("/api/security/status")
    assert st.status_code == 200
    assert "token_ttl_sec" in st.json()

    # 2. 登录签发 6 段 V2 令牌、续期并吊销旧令牌
    login = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert login.status_code == 200
    tok1 = login.json()["token"]
    assert len(tok1.split(":")) == 6

    me1 = client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok1}"}).json()
    assert me1["authenticated"] is True and me1["username"] == "admin"

    ref = client.post("/api/auth/refresh", headers={"Authorization": f"Bearer {tok1}"})
    assert ref.status_code == 200
    tok2 = ref.json()["token"]
    assert tok2 != tok1
    # 旧令牌已被服务端吊销
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok1}"}).json()["authenticated"] is False
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok2}"}).json()["authenticated"] is True

    # 主动登出吊销 tok2
    lo = client.post("/api/auth/logout", headers={"Authorization": f"Bearer {tok2}"})
    assert lo.status_code == 200 and lo.json()["revoked"] is True
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok2}"}).json()["authenticated"] is False

    # 3. 登录防爆破限流（设置阈值 3 次）
    monkeypatch.setenv("REPORT_LOGIN_MAX_ATTEMPTS", "3")
    monkeypatch.setenv("REPORT_LOGIN_WINDOW_SEC", "60")
    for _ in range(3):
        r_bad = client.post("/api/auth/login", json={"username": "rate_limit_probe", "password": "wrong"})
        assert r_bad.status_code == 401
    assert client.post("/api/auth/login", json={"username": "rate_limit_probe", "password": "wrong"}).status_code == 429

    # 4. 一次性短期嵌入免登票据（核销一次即失效）
    tkt = client.post(
        "/api/auth/embed-ticket",
        json={"target_type": "report", "target_id": 1, "params": {"region": "华东"}, "ttl_sec": 120, "max_uses": 1},
    )
    assert tkt.status_code == 200
    tkt_code = tkt.json()["ticket"]
    assert tkt_code.startswith("tkt_")
    ex1 = client.post("/api/auth/embed-ticket/exchange", json={"ticket": tkt_code})
    assert ex1.status_code == 200
    assert ex1.json()["params"].get("region") == "华东" and ex1.json()["token"]
    # 超过 max_uses=1 后再次核销应返回 401
    assert client.post("/api/auth/embed-ticket/exchange", json={"ticket": tkt_code}).status_code == 401


def test_datasource_secret_encryption_masking_and_preserve_on_update(client: TestClient) -> None:
    """验证数据源敏感凭据落库自动 enc:v1: 静态加密、API 返回脱敏、回传 ****** 保留原密文且运行时可透明解密。"""
    import json
    from backend.db import get_meta_conn
    from backend.services.auth_service import decrypt_sensitive_config

    cr = client.post(
        "/api/datasources",
        json={
            "name": "加密凭据测试库",
            "type": "mysql",
            "config": {"host": "10.0.0.8", "port": 3306, "user": "ops", "password": "SuperSecret#2026", "api_token": "tok_abc123"},
            "description": "凭据静态加密测试",
        },
    )
    assert cr.status_code == 200
    ds_id = cr.json()["id"]
    # API 返回必须脱敏
    assert cr.json()["config"]["password"] == "******"
    assert cr.json()["config"]["api_token"] == "******"

    # 数据库底层存储必须为 enc:v1: 密文而非明文
    with get_meta_conn() as conn:
        raw_cfg = json.loads(conn.execute("SELECT config_json FROM datasources WHERE id = ?", (ds_id,)).fetchone()["config_json"])
    assert raw_cfg["password"].startswith("enc:v1:") and "SuperSecret" not in raw_cfg["password"]
    assert raw_cfg["api_token"].startswith("enc:v1:")
    assert decrypt_sensitive_config(raw_cfg)["password"] == "SuperSecret#2026"

    # 更新数据源时前端回传 ****** 应保留原密文不丢失
    upd = client.put(
        f"/api/datasources/{ds_id}",
        json={
            "name": "加密凭据测试库-已改名",
            "type": "mysql",
            "config": {"host": "10.0.0.9", "port": 3306, "user": "ops", "password": "******", "api_token": "******"},
            "description": "保留原密文",
        },
    )
    assert upd.status_code == 200
    with get_meta_conn() as conn:
        raw_cfg2 = json.loads(conn.execute("SELECT config_json FROM datasources WHERE id = ?", (ds_id,)).fetchone()["config_json"])
    assert decrypt_sensitive_config(raw_cfg2)["password"] == "SuperSecret#2026"
    assert decrypt_sensitive_config(raw_cfg2)["api_token"] == "tok_abc123"
    assert client.delete(f"/api/datasources/{ds_id}").status_code == 200


def test_resource_acl_and_dataset_rls_isolation(client: TestClient) -> None:
    """验证资源级 ACL 拦截（view/export/deny）与数据集行级权限 RLS 自动过滤及缓存隔离。"""
    viewer_tok = client.post("/api/auth/login", json={"username": "viewer", "password": "viewer123"}).json()["token"]
    admin_tok = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"}).json()["token"]
    v_hdr = {"Authorization": f"Bearer {viewer_tok}"}
    a_hdr = {"Authorization": f"Bearer {admin_tok}"}

    # 1. 资源级 ACL：仅允许 viewer 查看（view），禁止其导出（export）
    rpt_id = client.get("/api/reports").json()[0]["id"]
    acl = client.post(
        "/api/security/acls",
        json={"resource_type": "report", "resource_id": rpt_id, "principal_type": "role", "principal_id": "viewer", "permission": "view"},
    )
    assert acl.status_code == 200
    acl_id = acl.json()["id"]
    assert client.get(f"/api/reports/{rpt_id}", headers=v_hdr).status_code == 200
    assert client.post(f"/api/reports/{rpt_id}/export", json={"format": "csv", "params": {}}, headers=v_hdr).status_code == 403
    # admin 豁免 ACL
    assert client.post(f"/api/reports/{rpt_id}/export", json={"format": "csv", "params": {}}, headers=a_hdr).status_code == 200
    assert client.delete(f"/api/security/acls/{acl_id}").status_code == 200

    # 2. 数据集行级权限 RLS：限制 viewer 仅能看到 sales 中 region='华东' 的行
    rls = client.post(
        "/api/security/rls",
        json={"dataset_code": "sales", "role_match": "viewer", "field_name": "region", "operator": "=", "value_expr": "华东"},
    )
    assert rls.status_code == 200
    rule_id = rls.json()["id"]
    ds_id = next(d["id"] for d in client.get("/api/datasets").json() if d["code"] == "sales")
    # 先以 admin 查询（含多区域），再以 viewer 查询（应严格只含华东，且不命中 admin 缓存）
    adm_rows = client.post("/api/datasets/code/sales/query", json={"params": {}, "limit": 200}, headers=a_hdr).json()["rows"]
    vw_rows = client.post("/api/datasets/code/sales/query", json={"params": {}, "limit": 200}, headers=v_hdr).json()["rows"]
    assert len({r["region"] for r in adm_rows}) > 1
    assert len(vw_rows) > 0 and all(r["region"] == "华东" for r in vw_rows)
    assert client.delete(f"/api/security/rls/{rule_id}").status_code == 200


def test_federated_multisource_sql_stream_xlsx_pagination_and_hierarchy(client: TestClient) -> None:
    """验证多表任意 SQL 联邦查询、流式 write_only XLSX 导出、服务端分页切片与父子格依赖图解析。"""
    import io
    import json
    from openpyxl import load_workbook

    # 1. 多源 SQL 联邦查询（两表 JOIN + 聚合）
    fed_cfg = {
        "sources": [{"code": "sales", "alias": "so"}, {"code": "region_geo", "alias": "rg"}],
        "sql": "SELECT so.region, COUNT(*) AS order_cnt, ROUND(SUM(so.amount), 2) AS sum_amt FROM so LEFT JOIN rg ON so.region = rg.region GROUP BY so.region ORDER BY sum_amt DESC",
    }
    fed_ds = client.post(
        "/api/datasets",
        json={"name": "多源SQL联邦汇总", "code": "fed_multi_sql_t1", "type": "federated", "query_text": json.dumps(fed_cfg, ensure_ascii=False), "params": [], "config": {}},
    )
    assert fed_ds.status_code == 200
    fed_id = fed_ds.json()["id"]
    qres = client.post("/api/datasets/code/fed_multi_sql_t1/query", json={"params": {}, "limit": 50})
    assert qres.status_code == 200
    qdata = qres.json()
    assert qdata["total"] >= 3 and qdata.get("federated_engine") in ("duckdb", "sqlite_memory")
    assert float(qdata["rows"][0]["sum_amt"]) > 0
    assert client.delete(f"/api/datasets/{fed_id}").status_code == 200

    # 2. 流式 write_only XLSX 导出 + 服务端分页 + 父子格依赖图
    rpt_cfg = {
        "sheets": [
            {
                "name": "分页父子格",
                "rows": 4,
                "cols": 3,
                "freeze": {"row": 2, "col": 0},
                "cells": {
                    "0,0": {"value": "大表分页测试"},
                    "1,0": {"value": "订单号"},
                    "1,1": {"value": "区域"},
                    "1,2": {"value": "金额"},
                    "2,0": {"value": "#{sales.order_no}"},
                    "2,1": {"value": "#{sales.region}", "leftParent": "2,0"},
                    "2,2": {"value": "#{sales.amount}", "leftParent": "2,1", "style": {"format": "number2"}},
                },
            }
        ]
    }
    rpt = client.post("/api/reports", json={"name": "分页流式测试表", "code": "rpt_stream_pg_t1", "category": "test", "config": rpt_cfg}).json()
    rid = rpt["id"]

    # 服务端分页：每页 3 条数据 + 2 行表头 = 5 行
    pg1 = client.post(f"/api/reports/{rid}/render", json={"params": {"__page": 1, "__page_size": 3}}).json()
    sh1 = pg1["sheets"][0]
    assert sh1["pagination"]["page"] == 1 and sh1["pagination"]["pageSize"] == 3 and sh1["pagination"]["totalPages"] >= 2
    assert sh1["rows"] == 5
    assert sh1["hierarchyInfo"]["hasCycle"] is False and len(sh1["hierarchyInfo"]["relations"]) == 2

    # 流式 XLSX 导出并验证可被 openpyxl 无损读回
    st_exp = client.post(f"/api/reports/{rid}/export", json={"format": "xlsx", "mode": "stream", "params": {}})
    assert st_exp.status_code == 200 and st_exp.content[:2] == b"PK"
    wb = load_workbook(io.BytesIO(st_exp.content))
    ws = wb.active
    assert ws.max_row >= 5 and ws.cell(1, 1).value == "大表分页测试"
    assert client.delete(f"/api/reports/{rid}").status_code == 200


def test_chat2bi_analyze_and_pin_to_dashboard(client: TestClient) -> None:
    """验证 Chat2BI 对话式智能分析（统计结论、只读 SQL、推荐图表、追问）及一键钉入新建大屏。"""
    c2b = client.post("/api/ai/chat2bi", json={"question": "按区域统计订单金额排行前3", "dataset_code": "sales"})
    assert c2b.status_code == 200
    data = c2b.json()
    assert data["dataset_code"] == "sales"
    assert len(data["rows"]) <= 3 and len(data["rows"]) > 0
    assert data["recommended_chart"]["type"] == "bar"
    assert "SELECT" in data["sql"].upper() and "总值" in data["answer"]
    assert len(data["follow_ups"]) >= 1

    # 一键钉入新建大屏
    pin = client.post("/api/ai/chat2bi/pin", json={"question": "查看月度营收变化趋势", "dataset_code": "kpi_monthly"})
    assert pin.status_code == 200
    pin_d = pin.json()
    assert pin_d["ok"] is True and pin_d["dashboard_id"] > 0
    assert pin_d["analysis"]["recommended_chart"]["type"] == "line"
    assert client.delete(f"/api/dashboards/{pin_d['dashboard_id']}").status_code == 200


def test_seven_new_industry_scenes_63_templates_and_echarts_coverage(client: TestClient) -> None:
    """验证 7 大新增行业场景（交通/通信/体育/娱乐/医院/建筑/教育）× 3×3=63套模板、7套门户与 12 种 ECharts 炫酷控件全覆盖。"""
    # 1. 离线 ECharts 资源本地可访问（零 CDN）
    ec_resp = client.get("/static/vendor/echarts.min.js")
    assert ec_resp.status_code == 200 and len(ec_resp.content) > 300_000

    # 2. 7 大新行业一级场景全部注册且每场景 >= 3表单 + 3大屏 + 3文档 + 1门户
    target_scenes = ["traffic", "telecom", "sports", "entertainment", "hospital", "construction", "education"]
    scenes = {s["code"]: s for s in client.get("/api/scenes").json()}
    used_ec_widgets: set[str] = set()
    total_templates = 0

    for sc in target_scenes:
        assert sc in scenes, f"缺少行业场景: {sc}"
        rpts = client.get(f"/api/reports?scene_code={sc}").json()
        bis = client.get(f"/api/dashboards?scene_code={sc}").json()
        docs = client.get(f"/api/documents?scene_code={sc}").json()
        pts = client.get(f"/api/portals?scene_code={sc}").json()
        assert len(rpts) >= 3, f"场景 {sc} 表单数不足3: {len(rpts)}"
        assert len(bis) >= 3, f"场景 {sc} 大屏数不足3: {len(bis)}"
        assert len(docs) >= 3, f"场景 {sc} 文档数不足3: {len(docs)}"
        assert len(pts) >= 1, f"场景 {sc} 缺少专属门户"
        total_templates += len(rpts) + len(bis) + len(docs)

        # 收集全部大屏中使用的 ECharts 高阶控件类型
        for b in bis:
            detail = client.get(f"/api/dashboards/{b['id']}").json()
            cfg = detail.get("config") or {}
            pages = cfg.get("pages") or [{"widgets": cfg.get("widgets") or []}]
            for pg in pages:
                for w in (pg.get("widgets") or []):
                    wt = str(w.get("type") or "")
                    if wt.startswith("ec_"):
                        used_ec_widgets.add(wt)

        # 每行业抽样验证 1 报表渲染 + 1 大屏数据拉取 + 1 文档渲染导出
        rr = client.post(f"/api/reports/{rpts[0]['id']}/render", json={"params": {}})
        assert rr.status_code == 200 and len(rr.json().get("sheets") or []) >= 1
        bd = client.post(f"/api/dashboards/{bis[0]['id']}/data", json={"params": {}})
        assert bd.status_code == 200 and len(bd.json().get("datasets") or {}) >= 1
        dr = client.post(f"/api/documents/{docs[0]['id']}/render", json={"params": {}})
        assert dr.status_code == 200
        dx = client.post(f"/api/documents/{docs[0]['id']}/export", json={"format": "docx", "params": {}})
        assert dx.status_code == 200 and dx.content[:2] == b"PK"

    assert total_templates >= 63
    expected_ec_types = {
        "ec_sankey", "ec_sunburst", "ec_treemap", "ec_heatmap",
        "ec_graph", "ec_polar", "ec_boxplot", "ec_candlestick",
        "ec_pictorial", "ec_parallel", "ec_themeriver", "ec_effect_scatter",
    }
    assert expected_ec_types.issubset(used_ec_widgets), f"未覆盖的 ECharts 控件: {expected_ec_types - used_ec_widgets}"


def test_ai_config_screenshot_refine_auto_table_doc_plugin_and_copilot(client: TestClient) -> None:
    """验证 AI 参数静态加密配置、截图还原、对话式修改+快照、受控自动建表、文档 AI 分析插件与浮动 AI Copilot 一句话路由。"""
    import base64
    import struct
    import zlib

    # 1. AI 参数配置与静态加密、连通性探测
    cfg0 = client.get("/api/ai/config").json()
    assert cfg0["provider"] == "offline" and cfg0["auto_table_enabled"] is False
    saved = client.put(
        "/api/ai/config",
        json={"provider": "offline", "api_url": "", "api_key": "sk-test-secret-999", "model": "offline-semantic-v2", "auto_table_enabled": False},
    ).json()
    assert saved["api_key"] == "******" and saved["has_api_key"] is True
    t_res = client.post("/api/ai/config/test", json={"provider": "offline"}).json()
    assert t_res["ok"] is True and t_res["mode"] == "offline"

    # 2. AI 自动建表：未开启开关时必须 403 拦截；开启后成功建表+注册数据集+生成报表
    assert client.post("/api/ai/auto-table", json={"prompt": "做一个按部门分组的工资统计报表", "target_type": "report"}).status_code == 403
    client.put("/api/ai/config", json={"provider": "offline", "api_key": "******", "auto_table_enabled": True})
    at = client.post("/api/ai/auto-table", json={"prompt": "做一个按部门分组的工资统计报表", "target_type": "report"})
    assert at.status_code == 200
    at_d = at.json()
    assert at_d["auto_table"]["row_count"] >= 6 and at_d["template"]["id"] > 0
    assert client.delete(f"/api/reports/{at_d['template']['id']}").status_code == 200

    # 3. 上传 PNG 截图还原可编辑大屏（构造合法 1280x720 头部 PNG 字节）
    ihdr = struct.pack(">IIBBBBB", 1280, 720, 8, 2, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr) & 0xFFFFFFFF)
    shot = client.post(
        "/api/ai/from-screenshot",
        json={"image_base64": base64.b64encode(png_bytes).decode("ascii"), "prompt": "销售监控大屏", "target_type": "auto"},
    )
    assert shot.status_code == 200
    shot_d = shot.json()
    assert shot_d["target_type"] == "dashboard" and shot_d["detected"]["width"] == 1280 and shot_d["id"] > 0

    # 4. 对话式 AI 修改优化现有大屏（升级 ECharts + 新增桑基图 + 自动版本快照）
    ref = client.post(
        "/api/ai/refine",
        json={"target_type": "dashboard", "target_id": shot_d["id"], "instruction": "将标题改为智慧运营总控屏，切换交通配色并新增桑基流向图"},
    )
    assert ref.status_code == 200
    ref_d = ref.json()
    assert ref_d["snapshot_version"] >= 1 and len(ref_d["changes"]) >= 2
    assert client.delete(f"/api/dashboards/{shot_d['id']}").status_code == 200

    # 5. 文档模板内嵌 AI 分析插件（渲染自动结合全文生成结论，且 DOCX/PDF 正常导出）
    traffic_doc = client.get("/api/documents?scene_code=traffic").json()[0]
    rd = client.post(f"/api/documents/{traffic_doc['id']}/render", json={"params": {}}).json()
    ai_blk = next((b for b in rd["blocks"] if b.get("type") == "ai_analysis"), None)
    assert ai_blk is not None and len(ai_blk.get("text") or "") > 30
    assert client.post(f"/api/documents/{traffic_doc['id']}/export", json={"format": "docx", "params": {}}).content[:2] == b"PK"
    assert client.post(f"/api/documents/{traffic_doc['id']}/export", json={"format": "pdf", "params": {}}).content.startswith(b"%PDF-")

    # 6. 浮动 AI Copilot 一句话路由：新建场景 + Chat2BI
    c_sc = client.post("/api/ai/copilot", json={"prompt": "新建智慧农业业务场景", "context": {"active_view": "workspace"}})
    assert c_sc.status_code == 200 and c_sc.json()["intent"] == "create_scene"
    sc_id = c_sc.json()["action"]["scene_id"]
    assert client.delete(f"/api/scenes/{sc_id}").status_code == 200

    c_bi = client.post("/api/ai/copilot", json={"prompt": "按区域统计订单金额排行前3", "context": {"active_view": "workspace"}})
    assert c_bi.status_code == 200 and c_bi.json()["intent"] == "chat2bi" and len(c_bi.json()["data"]["rows"]) <= 3


def test_v15_manual_html_and_pdf_downloads(client: TestClient) -> None:
    """验证更新后的 v15.0 使用说明书（在线 HTML、离线单文件 HTML、高清矢量 PDF）完整覆盖新特性。"""
    h = client.get("/api/help/download?format=html")
    assert h.status_code == 200
    htxt = h.text
    for kw in ("v15.0", "ec_sankey", "ai_analysis", "智慧交通出行", "智慧教育校园", "Chat2BI"):
        assert kw in htxt, f"HTML 说明书缺少关键词: {kw}"

    pdf = client.get("/api/help/download?format=pdf")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF-") and len(pdf.content) > 50_000


def test_excel_python_formula_sandbox_and_dynamic_expand(client: TestClient) -> None:
    """验证 Excel 公式引擎安全沙箱 Python 语句（=PY / =PYTHON / =PY:）、动态扩展重写与安全防逃逸拦截。"""
    from backend.services.formula_engine import FormulaEvaluator

    grid = {
        (0, 0): "区域", (0, 1): "预算", (0, 2): "实际",
        (1, 0): "华东", (1, 1): 100, (1, 2): 125,
        (2, 0): "华北", (2, 1): 80, (2, 2): 64,
        (3, 0): "华南", (3, 1): 120, (3, 2): 150,
    }
    ev = FormulaEvaluator(lambda r, c: grid.get((r, c), ""))

    # 1. 单行表达式 + 裸单元格坐标 + math/statistics
    assert ev.evaluate_formula("=PY(round((C2 - B2) / B2 * 100, 1))") == 25
    assert ev.evaluate_formula('=PY(round(math.sqrt(B2) + stats.median(nums("C2:C4")), 2))') == 135
    assert ev.evaluate_formula('=PY(rmb(sum(nums("C2:C4"))))') == "叁佰叁拾玖元整"

    # 2. 多语句代码块（if/for/列表推导 + result 返回）与 =PY: 简写
    multi_f = '=PY(\nvals = nums("C2:C4")\navg = sum(vals) / len(vals)\nover = sum(1 for x in vals if x > avg)\nresult = f"超均{over}项"\n)'
    assert ev.evaluate_formula(multi_f) == "超均2项"
    assert ev.evaluate_formula('=PY: x = cell("C3"); "低" if x < 80 else "高"') == "低"

    # 3. 安全沙箱防逃逸对抗：所有危险语法/魔术属性/系统调用必须被拦截为 #ERR
    for bad in (
        '=PY(__import__("os").system("echo hack"))',
        '=PY(().__class__.__base__.__subclasses__())',
        '=PY(open("hack.txt", "w"))',
        '=PY(import os; result = 1)',
        '=PY(while True: pass)',
        '=PY(sum(range(100000)))',
    ):
        assert ev.evaluate_formula(bad) == "#ERR", f"沙箱未拦截危险公式: {bad}"

    # 4. 在真实动态扩展报表中验证 =PY(round(sum(nums("B3:B3")) * 1.13, 2)) 自动随行数扩展重写
    rpt_cfg = {
        "sheets": [
            {
                "name": "Python公式表",
                "rows": 5,
                "cols": 3,
                "cells": {
                    "0,0": {"value": "区域"},
                    "0,1": {"value": "销售额"},
                    "0,2": {"value": "Python评级"},
                    "1,0": {"value": "#{region_summary.region}"},
                    "1,1": {"value": "#{region_summary.total_amount}"},
                    "1,2": {"value": '=PY("优" if B2 >= 50000 else "良")'},
                    "2,0": {"value": "含税总计(PY)"},
                    "2,1": {"value": '=PY(round(sum(nums("B2:B2")) * 1.13, 2))'},
                    "2,2": {"value": '=PY: v = nums("B2:B2"); f"共{len(v)}区/均值{round(stats.mean(v), 1)}"'},
                },
            }
        ]
    }
    rpt = client.post("/api/reports", json={"name": "Python公式动态报表", "code": "rpt_py_formula_t1", "category": "test", "config": rpt_cfg}).json()
    rd = client.post(f"/api/reports/{rpt['id']}/render", json={"params": {}}).json()
    sh = rd["sheets"][0]
    last_r = sh["rows"] - 1
    assert sh["cells"][f"{last_r},0"]["display"] == "含税总计(PY)"
    assert float(sh["cells"][f"{last_r},1"]["raw"]) > 0
    assert "共" in sh["cells"][f"{last_r},2"]["display"] and "均值" in sh["cells"][f"{last_r},2"]["display"]
    assert client.delete(f"/api/reports/{rpt['id']}").status_code == 200


def test_upload_dedup_and_doc_table_full_export(client: TestClient) -> None:
    """校验 /api/uploads SHA-256 去重以及文档新表格属性（styleOpts/自定义边框/非满宽/斜线表头/媒体短链）在 DOCX/HTML/PDF 导出闭环。"""
    import zipfile
    import io as _io

    png_1x1_b64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    u1 = client.post("/api/uploads", json={"filename": "dot.png", "content_type": "image/png", "content_base64": png_1x1_b64})
    assert u1.status_code == 200
    d1 = u1.json()
    assert d1["url"].startswith("/api/uploads/")

    u2 = client.post("/api/uploads", json={"filename": "dot_copy.png", "content_type": "image/png", "content_base64": png_1x1_b64})
    assert u2.status_code == 200
    d2 = u2.json()
    assert d2["url"] == d1["url"] and d2.get("deduplicated") is True

    doc_cfg = {
        "page": {"paper": "A4", "orientation": "portrait"},
        "blocks": [
            {
                "id": "b_tbl_t1",
                "type": "table",
                "title": "全属性测试表",
                "w": 360,
                "align": "center",
                "staticGrid": {
                    "rows": 3,
                    "cols": 3,
                    "tblStyle": "grid",
                    "tblStyleKey": "zebra",
                    "repeatHeader": True,
                    "styleOpts": {"headerRow": True, "totalRow": True, "bandedRows": True},
                    "rowHeights": {"0": 38, "1": 30, "2": 34},
                    "colWidths": {"0": 120, "1": 120, "2": 120},
                    "cells": {
                        "0,0": {"display": "指标 / 部门", "diagonal": {"mode": "two", "topRight": "指标", "bottomLeft": "部门"}, "style": {"borderTop": "thin", "borderBottom": "thin", "borderLeft": "thin", "borderRight": "thin", "borderColor": "#334155"}},
                        "0,1": {"display": "电量", "style": {"align": "center", "valign": "middle"}},
                        "0,2": {"display": "负荷", "style": {"align": "right", "writingMode": "vertical-rl"}},
                        "1,0": {"display": "A区", "style": {"borderTop": "dashed", "borderColor": "#DC2626", "borderWidth": "2px"}},
                        "1,1": {"display": "120", "style": {}},
                        "1,2": {"display": "80", "style": {}},
                        "2,0": {"display": "合计", "style": {}},
                        "2,1": {"display": "120", "style": {}},
                        "2,2": {"display": "80", "style": {}},
                    },
                    "merges": [],
                },
            },
            {
                "id": "b_img_t1",
                "type": "chart",
                "chartType": "image",
                "title": "短链图片",
                "w": 180,
                "height": 120,
                "style": {"url": d1["url"]},
            },
        ],
    }
    created = client.post("/api/documents", json={"name": "全属性导出校验文档", "code": "doc_full_tbl_exp_t1", "config": doc_cfg})
    assert created.status_code == 200
    did = created.json()["id"]
    try:
        # 1. HTML 导出：应含居中非满宽 width:360px、斜线 SVG、以及内嵌 data:image/png
        r_html = client.post(f"/api/documents/{did}/export", json={"format": "html", "config": doc_cfg, "params": {}})
        assert r_html.status_code == 200
        h_txt = r_html.text
        assert "width:360px" in h_txt and "margin:0 auto" in h_txt
        assert "<line x1=\"0\" y1=\"0\" x2=\"100\" y2=\"100\"" in h_txt
        assert "data:image/png;base64," in h_txt

        # 2. DOCX 导出：应含 tl2br 斜线、textDirection tbRl、1E3A8A 斑马表头与内嵌 PNG 媒体
        r_docx = client.post(f"/api/documents/{did}/export", json={"format": "docx", "config": doc_cfg, "params": {}})
        assert r_docx.status_code == 200 and len(r_docx.content) > 1000
        with zipfile.ZipFile(_io.BytesIO(r_docx.content)) as zf:
            xml_s = zf.read("word/document.xml").decode("utf-8")
            assert "tl2br" in xml_s and "tbRl" in xml_s and "1E3A8A" in xml_s
            assert any(n.startswith("word/media/") for n in zf.namelist())

        # 3. PDF 导出：HTTP 200 且有效 PDF 头
        r_pdf = client.post(f"/api/documents/{did}/export", json={"format": "pdf", "config": doc_cfg, "params": {}})
        assert r_pdf.status_code == 200 and r_pdf.content.startswith(b"%PDF-")
    finally:
        client.delete(f"/api/documents/{did}")












