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


if __name__ == "__main__":
    unittest.main()
