"""Report 按天运行日志文件、90 天清理与检索回归测试。"""
from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
import tempfile
import unittest

from backend.services.runtime_log import configure_runtime_logger, render_runtime_log_viewer_html


class ReportRuntimeLogTests(unittest.TestCase):
    def test_daily_log_and_90d_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            log_dir = Path(tmp) / "logs"
            rlog = configure_runtime_logger(log_dir)
            self.assertEqual(rlog.get_retention_days(), 90)
            rlog.log("ERROR", "tsdb", "ingest_job_failed", "TSDB 采集失败")
            rlog.log("WARNING", "formula", "eval_error", "公式求值失败")

            old_day = (datetime.now() - timedelta(days=95)).strftime("%Y%m%d")
            old_file = log_dir / f"report-runtime-{old_day}.log"
            old_file.write_text("2025-01-01 00:00:00.000 [ERROR] [tsdb] [old] expired\n", encoding="utf-8")

            res = rlog.read_logs(log_type="tsdb", keyword="采集失败")
            self.assertEqual(res["matched_lines"], 1)
            self.assertEqual(res["items"][0]["level"], "ERROR")

            cleaned = rlog.cleanup_expired(force=True)
            self.assertEqual(cleaned["removed_files"], 1)
            self.assertFalse(old_file.exists())

            html_doc = render_runtime_log_viewer_html(module_title="Report 运行日志", api_prefix="/api/system/runtime-logs")
            self.assertIn("/api/system/runtime-logs", html_doc)

    def test_mcp_daily_runtime_log_tools(self) -> None:
        """验证 Report MCP 4 个按天运行日志文件工具的列表、查询、策略读取、设置清理与只读保护。"""
        import importlib
        import os
        import sys
        import types

        # 若离线环境缺少可选第三方导出库，提供最小占位 stub 以实测真实 mcp_server 调度核心
        added_stubs: list[str] = []
        optional_mods = (
            "httpx",
            "docx",
            "docx.shared",
            "docx.enum",
            "docx.enum.text",
            "docx.enum.table",
            "docx.oxml",
            "docx.oxml.ns",
            "reportlab",
            "reportlab.lib",
            "reportlab.lib.pagesizes",
            "reportlab.pdfgen",
            "reportlab.pdfgen.canvas",
            "reportlab.pdfbase",
            "reportlab.pdfbase.ttfonts",
            "reportlab.pdfbase.cidfonts",
            "reportlab.lib.colors",
            "reportlab.platypus",
            "reportlab.lib.styles",
            "reportlab.lib.units",
        )
        try:
            mcp_mod = importlib.import_module("backend.services.mcp_server")
        except ModuleNotFoundError:
            for mod_name in optional_mods:
                if mod_name not in sys.modules:
                    stub = types.ModuleType(mod_name)
                    stub.__getattr__ = lambda name: type(name, (), {})  # type: ignore[method-assign]
                    sys.modules[mod_name] = stub
                    added_stubs.append(mod_name)
            sys.modules.pop("backend.services.mcp_server", None)
            mcp_mod = importlib.import_module("backend.services.mcp_server")

        try:
            with tempfile.TemporaryDirectory() as tmp:
                log_dir = Path(tmp) / "logs"
                rlog = configure_runtime_logger(log_dir, module="report", env_prefix="REPORT")
                rlog.log("INFO", "scheduler", "job_done", "定时报表任务完成")
                rlog.log("WARNING", "formula", "eval_warn", "公式求值警告")
                rlog.log("ERROR", "tsdb", "ingest_failed", "时序库同步异常")

                today_iso = datetime.now().strftime("%Y-%m-%d")
                today_file = f"report-runtime-{datetime.now().strftime('%Y%m%d')}.log"
                old_day = (datetime.now() - timedelta(days=45)).strftime("%Y%m%d")
                old_file = log_dir / f"report-runtime-{old_day}.log"
                old_file.write_text("2025-01-01 00:00:00.000 [ERROR] [tsdb] [old] expired\n", encoding="utf-8")

                # 校验 tools/list 存在 4 个新工具且符合命名与安全规范
                list_resp = mcp_mod.handle_mcp_rpc({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}})
                assert list_resp is not None
                tools = list_resp["result"]["tools"]
                by_name = {t["name"]: t for t in tools}
                expected = {
                    "platform_list_runtime_log_files",
                    "platform_query_runtime_log_content",
                    "platform_get_runtime_log_retention",
                    "platform_set_runtime_log_retention",
                }
                self.assertTrue(expected.issubset(set(by_name.keys())))
                self.assertTrue(by_name["platform_list_runtime_log_files"]["annotations"]["readOnlyHint"])
                self.assertFalse(by_name["platform_set_runtime_log_retention"]["annotations"]["readOnlyHint"])

                def call(name: str, arguments: dict | None = None) -> dict:
                    resp = mcp_mod.handle_mcp_rpc(
                        {
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "tools/call",
                            "params": {"name": name, "arguments": arguments or {}},
                        }
                    )
                    assert resp is not None
                    return resp["result"]

                # 1. 列出日志文件
                r_list = call("platform_list_runtime_log_files", {"date": today_iso, "filename": "runtime"})
                self.assertFalse(r_list["isError"])
                self.assertEqual(len(r_list["structuredContent"]["files"]), 1)
                self.assertEqual(r_list["structuredContent"]["files"][0]["name"], today_file)

                # 2. 查询日志内容
                r_q = call(
                    "platform_query_runtime_log_content",
                    {
                        "date": today_iso,
                        "filename": today_file,
                        "keyword": "同步异常",
                        "level": "ERROR",
                        "limit": 10,
                    },
                )
                self.assertFalse(r_q["isError"])
                self.assertEqual(r_q["structuredContent"]["matched_lines"], 1)
                self.assertEqual(r_q["structuredContent"]["items"][0]["level"], "ERROR")

                # 3. 获取保留策略
                r_cfg = call("platform_get_runtime_log_retention")
                self.assertFalse(r_cfg["isError"])
                self.assertEqual(r_cfg["structuredContent"]["retention_days"], 90)

                # 4. 非法保留天数校验
                self.assertTrue(call("platform_set_runtime_log_retention", {"retention_days": 0})["isError"])
                self.assertTrue(call("platform_set_runtime_log_retention", {"retention_days": 3651})["isError"])

                # 5. 设置保留天数 30 并立即清理 45 天前的过期日志
                r_set = call("platform_set_runtime_log_retention", {"retention_days": 30})
                self.assertFalse(r_set["isError"])
                self.assertEqual(r_set["structuredContent"]["retention_days"], 30)
                self.assertEqual(r_set["structuredContent"]["removed_files"], 1)
                self.assertFalse(old_file.exists())

                # 6. REPORT_MCP_READONLY=1 时拦截写工具
                old_ro = os.environ.get("REPORT_MCP_READONLY")
                try:
                    os.environ["REPORT_MCP_READONLY"] = "1"
                    r_blk = call("platform_set_runtime_log_retention", {"retention_days": 60})
                    self.assertTrue(r_blk["isError"])
                    self.assertEqual(r_blk["structuredContent"]["reason"], "readonly_mode")
                finally:
                    if old_ro is None:
                        os.environ.pop("REPORT_MCP_READONLY", None)
                    else:
                        os.environ["REPORT_MCP_READONLY"] = old_ro
        finally:
            if added_stubs:
                sys.modules.pop("backend.services.mcp_server", None)
                for mod_name in added_stubs:
                    sys.modules.pop(mod_name, None)


if __name__ == "__main__":
    unittest.main()
