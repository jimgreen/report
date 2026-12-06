"""验证 config.py 与 backend.config 的统一配置读取、命令行参数覆盖优先级（显式参数 > 环境变量 > config.py）。"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config
from backend import config as backend_config


class TestConfigAndCliOverrides(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_env = dict(os.environ)
        for k in (
            "REPORT_WORKSPACE",
            "REPORT_WORKSPACE_CODE",
            "REPORT_WORKSPACE_NAME",
            "REPORT_DATA_DIR",
            "REPORT_DEFAULT_SCENE",
            "REPORT_DEFAULT_VIEW",
            "REPORT_DEFAULT_TAB",
        ):
            os.environ.pop(k, None)

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._orig_env)

    def test_root_and_backend_config_consistency(self) -> None:
        """根目录 config.py 与 backend.config 保持完全一致。"""
        self.assertEqual(config.get_workspace_dir(), backend_config.get_workspace_dir())
        self.assertEqual(config.get_default_scene_code(), backend_config.get_default_scene_code())
        self.assertEqual(config.get_builtin_scenes(), backend_config.get_builtin_scenes())
        rt = config.get_runtime_config()
        self.assertIn("workspace", rt)
        self.assertIn("scene", rt)
        self.assertEqual(rt["scene"]["default_code"], config.SCENE["default_code"])
        self.assertGreaterEqual(len(rt["scene"]["builtin_scenes"]), 7)

    def test_cli_args_override_or_fallback_to_config(self) -> None:
        """命令行传入 --workspace / --scene 时优先使用指定值，未传入时回退 config.py。"""
        parser = config.add_workspace_scene_args(argparse.ArgumentParser())

        # 1. 不传参数 -> 全部回退 config.py 默认值
        args_default = parser.parse_args([])
        eff_default = config.apply_cli_overrides(args_default)
        self.assertEqual(eff_default["workspace_code"], config.WORKSPACE["code"])
        self.assertEqual(eff_default["workspace_dir"], Path(config.WORKSPACE["root_dir"]).resolve())
        self.assertEqual(eff_default["scene"], config.SCENE["default_code"])

        # 2. 传入 --workspace（逻辑名）与 --scene -> 使用指定值
        args_named = parser.parse_args(["--workspace", "ems_ws", "--scene", "power_grid"])
        eff_named = config.apply_cli_overrides(args_named)
        self.assertEqual(eff_named["workspace_code"], "ems_ws")
        self.assertEqual(eff_named["scene"], "power_grid")
        self.assertEqual(config.get_workspace_code(), "ems_ws")
        self.assertEqual(config.get_default_scene_code(), "power_grid")

        # 3. 传入 --workspace（真实目录路径）与 --scene
        with tempfile.TemporaryDirectory() as td:
            args_path = parser.parse_args(["--workspace", td, "--scene", "microgrid"])
            eff_path = config.apply_cli_overrides(args_path)
            self.assertEqual(eff_path["workspace_dir"], Path(td).resolve())
            self.assertEqual(eff_path["scene"], "microgrid")
            self.assertEqual(config.get_workspace_dir(), Path(td).resolve())
            self.assertEqual(config.get_default_scene_code(), "microgrid")

    def test_all_cli_entrypoints_support_workspace_and_scene_help(self) -> None:
        """核验全部 5 个可运行程序均原生支持 --workspace 与 --scene 参数。"""
        entrypoints = [
            ROOT / "run.py",
            ROOT / "scripts" / "run_mcp.py",
            ROOT / "scripts" / "build_frontend.py",
            ROOT / "scripts" / "build_portable.py",
            ROOT / "tools" / "print_bridge.py",
        ]
        for ep in entrypoints:
            proc = subprocess.run(
                [sys.executable, str(ep), "--help"],
                capture_output=True,
                text=True,
                timeout=15,
                check=True,
            )
            out = proc.stdout + proc.stderr
            self.assertIn("--workspace", out, f"{ep.name} 缺少 --workspace 参数")
            self.assertIn("--scene", out, f"{ep.name} 缺少 --scene 参数")

    def test_build_frontend_runs_with_and_without_args(self) -> None:
        """实测 build_frontend.py 带参（--scene）与不带参均可正常运行。"""
        ep = ROOT / "scripts" / "build_frontend.py"
        p1 = subprocess.run([sys.executable, str(ep)], capture_output=True, text=True, timeout=20, check=True)
        self.assertIn(f"scene={config.SCENE['default_code']}", p1.stdout)
        p2 = subprocess.run(
            [sys.executable, str(ep), "--workspace", str(ROOT), "--scene", "power_grid"],
            capture_output=True,
            text=True,
            timeout=20,
            check=True,
        )
        self.assertIn("scene=power_grid", p2.stdout)


if __name__ == "__main__":
    unittest.main()
