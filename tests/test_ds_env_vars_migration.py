"""多目录挂载点、多数据库连接变量、多环境热切换、批量迁移与独立站变量解析端到端测试。"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.db import close_cached_meta_conns, get_meta_conn, init_meta_db
from backend.main import app
from backend.services.datasource_service import (
    _resolve_env_placeholders,
    apply_datasource_batch_migration,
    execute_dataset_by_record,
    get_ds_env_vars_config,
    invalidate_ds_env_vars_cache,
    save_ds_env_vars_config,
    scan_datasource_migration_clusters,
    test_datasource_connection as run_datasource_connection_test,
)
from backend.services.standalone_site_server import render_standalone_start_py


def _make_sqlite_db(path: Path, table_name: str, val: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    try:
        conn.execute(f"CREATE TABLE {table_name} (id INTEGER PRIMARY KEY, label TEXT)")
        conn.execute(f"INSERT INTO {table_name} (label) VALUES (?)", (val,))
        conn.commit()
    finally:
        conn.close()


class TestDsEnvVarsAndMigration(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self._tmp.name)
        self._orig_env = dict(os.environ)
        os.environ["REPORT_DATA_DIR"] = str(self.tmp_dir / "meta_data")
        os.environ["REPORT_MODE"] = "dev"
        close_cached_meta_conns()
        init_meta_db()
        invalidate_ds_env_vars_cache()
        self.client = TestClient(app)

    def tearDown(self) -> None:
        invalidate_ds_env_vars_cache()
        close_cached_meta_conns()
        os.environ.clear()
        os.environ.update(self._orig_env)
        self._tmp.cleanup()

    def test_multi_dir_and_multi_db_profile_hot_switch(self) -> None:
        """验证多个目录挂载点 + 多个数据库主机变量，切换环境免重启热生效，且严守宿主密钥隔离。"""
        dir_a_dev = self.tmp_dir / "disk_a_dev"
        dir_a_prod = self.tmp_dir / "disk_a_prod"
        dir_b_dev = self.tmp_dir / "disk_b_dev"
        dir_b_prod = self.tmp_dir / "disk_b_prod"
        _make_sqlite_db(dir_a_dev / "erp.db", "t_erp", "ERP_DEV")
        _make_sqlite_db(dir_a_prod / "erp.db", "t_erp", "ERP_PROD")
        _make_sqlite_db(dir_b_dev / "sub" / "mes.db", "t_mes", "MES_DEV")
        _make_sqlite_db(dir_b_prod / "sub" / "mes.db", "t_mes", "MES_PROD")

        # 1. 保存多个目录挂载点与多个数据库主机变量（default + prod 两套环境）
        saved = save_ds_env_vars_config({
            "active_profile": "default",
            "profiles": ["default", "prod"],
            "vars": [
                {"name": "DIR_ERP", "kind": "dir", "values": {"default": str(dir_a_dev), "prod": str(dir_a_prod)}},
                {"name": "DIR_MES", "kind": "dir", "values": {"default": str(dir_b_dev) + "\\", "prod": str(dir_b_prod) + "/"}},
                {"name": "ERP_DB_HOST", "kind": "db_host", "values": {"default": "10.0.0.11", "prod": "10.99.0.11"}},
                {"name": "MES_DB_HOST", "kind": "db_host", "values": {"default": "10.0.0.22", "prod": "10.99.0.22"}},
            ],
        })
        self.assertEqual(saved["active_profile"], "default")
        self.assertEqual(len(saved["vars"]), 4)

        # 2. 验证 default 环境下解析多个目录与多个库主机
        res_erp = run_datasource_connection_test("sqlite", {"path": "${DIR_ERP}/erp.db"})
        res_mes = run_datasource_connection_test("sqlite", {"path": "${DIR_MES}/sub/mes.db"})
        self.assertTrue(res_erp["ok"], res_erp)
        self.assertTrue(res_mes["ok"], res_mes)
        resolved_hosts = _resolve_env_placeholders({"erp": "${ERP_DB_HOST}", "mes": "${MES_DB_HOST}"})
        self.assertEqual(resolved_hosts, {"erp": "10.0.0.11", "mes": "10.0.0.22"})

        # 真实查询 default 环境下的 SQLite 内容
        r_dev_erp = self.client.post("/api/datasources", json={"name": "ERP_SQLITE", "type": "sqlite", "config": {"path": "${DIR_ERP}/erp.db"}})
        r_dev_mes = self.client.post("/api/datasources", json={"name": "MES_SQLITE", "type": "sqlite", "config": {"path": "${DIR_MES}/sub/mes.db"}})
        self.assertEqual(r_dev_erp.status_code, 200)
        self.assertEqual(r_dev_mes.status_code, 200)
        erp_id = r_dev_erp.json()["id"]
        mes_id = r_dev_mes.json()["id"]

        erp_row = {"id": erp_id, "type": "sqlite", "config_json": json.dumps({"path": "${DIR_ERP}/erp.db"})}
        mes_row = {"id": mes_id, "type": "sqlite", "config_json": json.dumps({"path": "${DIR_MES}/sub/mes.db"})}
        d1 = execute_dataset_by_record({"code": "ds_erp", "type": "sql", "datasource_id": erp_id, "query_text": "SELECT label FROM t_erp", "params_json": "[]", "cache_ttl": 60}, erp_row)
        d2 = execute_dataset_by_record({"code": "ds_mes", "type": "sql", "datasource_id": mes_id, "query_text": "SELECT label FROM t_mes", "params_json": "[]", "cache_ttl": 60}, mes_row)
        self.assertEqual(d1["rows"][0]["label"], "ERP_DEV")
        self.assertEqual(d2["rows"][0]["label"], "MES_DEV")

        # 3. 通过 API 切换到 prod 环境（免重启热生效，缓存自动失效）
        r_sw = self.client.put("/api/datasources/env-vars", json={
            "active_profile": "prod",
            "profiles": ["default", "prod"],
            "vars": [
                {"name": "DIR_ERP", "kind": "dir", "values": {"default": str(dir_a_dev), "prod": str(dir_a_prod)}},
                {"name": "DIR_MES", "kind": "dir", "values": {"default": str(dir_b_dev), "prod": str(dir_b_prod)}},
                {"name": "ERP_DB_HOST", "kind": "db_host", "values": {"default": "10.0.0.11", "prod": "10.99.0.11"}},
                {"name": "MES_DB_HOST", "kind": "db_host", "values": {"default": "10.0.0.22", "prod": "10.99.0.22"}},
            ],
        })
        self.assertEqual(r_sw.status_code, 200)
        v_by_name = {v["name"]: v for v in r_sw.json()["vars"]}
        self.assertEqual(v_by_name["DIR_ERP"]["ref_count"], 1)
        self.assertEqual(v_by_name["DIR_MES"]["ref_count"], 1)

        d1_prod = execute_dataset_by_record({"code": "ds_erp", "type": "sql", "datasource_id": erp_id, "query_text": "SELECT label FROM t_erp", "params_json": "[]", "cache_ttl": 60}, erp_row)
        d2_prod = execute_dataset_by_record({"code": "ds_mes", "type": "sql", "datasource_id": mes_id, "query_text": "SELECT label FROM t_mes", "params_json": "[]", "cache_ttl": 60}, mes_row)
        self.assertEqual(d1_prod["rows"][0]["label"], "ERP_PROD")
        self.assertEqual(d2_prod["rows"][0]["label"], "MES_PROD")

        # 4. 宿主白名单变量 REPORT_DS_<NAME> 可覆盖平台变量；未注册敏感环境变量（如 DEEPSEEK_API_KEY）严禁外泄
        with patch.dict(os.environ, {"REPORT_DS_ERP_DB_HOST": "172.16.8.8", "DEEPSEEK_API_KEY": "sk-secret-must-not-leak"}, clear=False):
            out = _resolve_env_placeholders({"ok": "${ERP_DB_HOST}", "leak": "${DEEPSEEK_API_KEY}"})
            self.assertEqual(out["ok"], "172.16.8.8")
            self.assertEqual(out["leak"], "")

    def test_scan_clusters_and_batch_extract_migration(self) -> None:
        """验证存量数据源自动聚类扫描、Dry-Run 预览与一键提取为命名变量并测通。"""
        old_root = self.tmp_dir / "legacy_root"
        new_root = self.tmp_dir / "migrated_root"
        _make_sqlite_db(old_root / "a.db", "t1", "OLD_A")
        _make_sqlite_db(old_root / "b.db", "t1", "OLD_B")
        _make_sqlite_db(new_root / "a.db", "t1", "NEW_A")
        _make_sqlite_db(new_root / "b.db", "t1", "NEW_B")

        self.client.post("/api/datasources", json={"name": "旧库A", "type": "sqlite", "config": {"path": str(old_root / "a.db")}})
        self.client.post("/api/datasources", json={"name": "旧库B", "type": "sqlite", "config": {"path": str(old_root / "b.db")}})
        self.client.post("/api/datasources", json={"name": "旧MySQL", "type": "mysql", "config": {"host": "192.168.50.10", "port": 3306, "database": "app", "user": "u", "password": "secret"}})

        # 1. 扫描聚类
        scan = self.client.post("/api/datasources/migrate/scan").json()
        dir_clusters = [c for c in scan["clusters"] if c["kind"] == "dir" and c["count"] == 2]
        host_clusters = [c for c in scan["clusters"] if c["kind"] == "db_host" and c["prefix"] == "192.168.50.10"]
        self.assertEqual(len(dir_clusters), 1)
        self.assertEqual(len(host_clusters), 1)

        # 2. Dry-Run 预览提取变量（不修改库）
        dry = self.client.post("/api/datasources/migrate/apply", json={
            "find_text": dir_clusters[0]["prefix"],
            "extract_var": {"name": "DIR_BIZ_ROOT", "kind": "dir", "value": str(new_root)},
            "dry_run": True,
        }).json()
        self.assertTrue(dry["dry_run"])
        self.assertEqual(dry["affected_count"], 2)
        self.assertEqual(dry["items"][0]["changes"][0]["after"], "${DIR_BIZ_ROOT}/a.db")

        # 3. 正式执行迁移并自动测通
        applied = self.client.post("/api/datasources/migrate/apply", json={
            "find_text": dir_clusters[0]["prefix"],
            "extract_var": {"name": "DIR_BIZ_ROOT", "kind": "dir", "value": str(new_root)},
            "dry_run": False,
            "test_after": True,
        }).json()
        self.assertFalse(applied["dry_run"])
        self.assertEqual(applied["affected_count"], 2)
        self.assertTrue(all(x["ok"] for x in applied["test_results"]))

        # 确认变量表已落库且 MySQL 密码未被破坏
        cfg_vars = get_ds_env_vars_config(include_refs=True)
        v_map = {v["name"]: v for v in cfg_vars["vars"]}
        self.assertIn("DIR_BIZ_ROOT", v_map)
        self.assertEqual(v_map["DIR_BIZ_ROOT"]["ref_count"], 2)
        with get_meta_conn() as conn:
            my_row = conn.execute("SELECT config_json FROM datasources WHERE name = '旧MySQL'").fetchone()
        self.assertIn("password", json.loads(my_row["config_json"]))

    def test_dir_var_security_block_and_standalone_syntax(self) -> None:
        """验证目录挂载点安全拦截（禁止系统敏感目录）与独立站 start_site.py 变量解析代码语法正确。"""
        r_bad = self.client.put("/api/datasources/env-vars", json={
            "active_profile": "default",
            "profiles": ["default"],
            "vars": [{"name": "DIR_SYS", "kind": "dir", "values": {"default": "C:\\Windows\\System32"}}],
        })
        self.assertEqual(r_bad.status_code, 400)

        # 验证独立站生成的 start_site.py 语法合法且运行时可解析 config/env_vars.json
        src_code = render_standalone_start_py("demo_site", "演示站点")
        compile(src_code, "start_site.py", "exec")
        ns: dict[str, object] = {"__file__": str(self.tmp_dir / "start_site.py")}
        exec(src_code, ns)
        eng = ns["StandaloneDataEngine"]()  # type: ignore[operator]
        eng.env_vars = {
            "active_profile": "prod",
            "vars": [
                {"name": "DIR_A", "values": {"default": "/old", "prod": "/new_prod/"}},
                {"name": "ERP_HOST", "values": {"default": "127.0.0.1", "prod": "10.8.8.8"}},
            ],
        }
        resolved = eng._resolve_env_cfg({"path": "${DIR_A}/a.db", "host": "${ERP_HOST}", "leak": "${PATH}"})
        self.assertEqual(resolved["path"], "/new_prod/a.db")
        self.assertEqual(resolved["host"], "10.8.8.8")
        self.assertEqual(resolved["leak"], "")


if __name__ == "__main__":
    unittest.main()
