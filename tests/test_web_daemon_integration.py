"""Report Web / 打印桥接 / 导出独立站点 后台脱离运行回归测试。"""

from __future__ import annotations

import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import run as report_run
from backend.services.standalone_site_server import (
    render_standalone_start_bat,
    render_standalone_start_py,
)
from tools import print_bridge


class TestReportWebDaemonIntegration(unittest.TestCase):
    def test_run_and_print_bridge_parsers_support_daemon_flags(self) -> None:
        run_args = report_run.build_arg_parser().parse_args(["--daemon"])
        self.assertTrue(run_args.daemon)
        self.assertFalse(run_args.foreground)

        pb_args = print_bridge.build_arg_parser().parse_args(["--foreground"])
        self.assertTrue(pb_args.foreground)
        self.assertFalse(pb_args.daemon)

    def test_run_main_exits_early_when_daemonized(self) -> None:
        with mock.patch.object(report_run, "_maybe_daemonize_web", return_value=True) as mocked:
            report_run.main(["--host", "127.0.0.1", "--port", "0", "--daemon"])
            mocked.assert_called_once()

    def test_print_bridge_main_exits_early_when_daemonized(self) -> None:
        with (
            mock.patch.object(print_bridge, "_maybe_daemonize_bridge", return_value=True) as daemon_mock,
            mock.patch.object(print_bridge, "create_print_bridge_server") as srv_mock,
        ):
            print_bridge.main(["--host", "127.0.0.1", "--port", "0", "--daemon"])
            daemon_mock.assert_called_once()
            srv_mock.assert_not_called()

    def test_print_bridge_silent_print_uses_create_no_window_on_windows(self) -> None:
        with (
            mock.patch.object(print_bridge.platform, "system", return_value="Windows"),
            mock.patch.object(print_bridge.subprocess, "Popen") as popen_mock,
        ):
            msg = print_bridge.silent_print_pdf(b"%PDF-1.4\n", printer="TestPrinter")
            self.assertIn("TestPrinter", msg)
            popen_mock.assert_called_once()
            if os.name == "nt":
                _, kwargs = popen_mock.call_args
                expected_flag = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
                self.assertEqual(kwargs.get("creationflags"), expected_flag)

    def test_standalone_site_generated_py_and_bat_support_daemon_and_foreground(self) -> None:
        src = render_standalone_start_py("demo_site", "演示站点")
        compile(src, "start_site.py", "exec")
        self.assertIn("_maybe_daemonize_standalone", src)
        self.assertIn("--daemon", src)
        self.assertIn("--foreground", src)

        bat = render_standalone_start_bat("演示站点", "demo_site")
        self.assertIn("--daemon", bat)
        self.assertIn("--foreground", bat)

    def test_start_ps1_supports_daemon_and_foreground(self) -> None:
        ps1 = (ROOT / "start.ps1").read_text(encoding="utf-8")
        self.assertIn("[switch]$Foreground", ps1)
        self.assertIn("--daemon", ps1)
        self.assertIn("--foreground", ps1)


if __name__ == "__main__":
    unittest.main()
