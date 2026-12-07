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
            "REPORT_WORKSPACE_ROOT",
            "REPORT_WORKSPACE_CODE",
            "REPORT_WORKSPACE_NAME",
            "REPORT_RUNTIME",
            "REPORT_RUNTIME_NAME",
            "REPORT_DATA_DIR",
            "REPORT_SCENE",
            "REPORT_DEFAULT_SCENE",
            "REPORT_SCENE_NAME",
            "REPORT_DEFAULT_VIEW",
            "REPORT_DEFAULT_TAB",
            "REPORT_HOST",
            "THREPORT_HOST",
            "REPORT_PORT",
            "THREPORT_PORT",
            "REPORT_WEB_PORT",
            "REPORT_PRINT_BRIDGE_PORT",
            "PRINT_BRIDGE_PORT",
            "REPORT_STANDALONE_PORT",
        ):
            os.environ.pop(k, None)
        config.reset_config()

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._orig_env)
        config.reset_config()

    def test_root_and_backend_config_consistency(self) -> None:
        """根目录 config.py 与 backend.config 保持完全一致。"""
        self.assertEqual(config.get_workspace_dir(), backend_config.get_workspace_dir())
        self.assertEqual(config.get_default_scene_code(), backend_config.get_default_scene_code())
        self.assertEqual(config.get_builtin_scenes(), backend_config.get_builtin_scenes())
        rt = config.get_runtime_config()
        self.assertIn("workspace", rt)
        self.assertIn("scene", rt)
        self.assertEqual(rt["scene"]["default_code"], config.SCENE)
        self.assertGreaterEqual(len(rt["scene"]["builtin_scenes"]), 7)

    def test_dynamic_getters_and_configure_lock(self) -> None:
        """未锁定 overridden 时动态感知环境变量与模块常量变更；configure() 后锁定直至 reset_config()。"""
        self.assertEqual(config.get_host(), config.HOST)
        self.assertEqual(config.get_port("web"), config.PORTS["web"])
        self.assertEqual(config.get_port("print_bridge"), config.PORTS["print_bridge"])
        self.assertEqual(config.get_port("standalone"), config.PORTS["standalone"])

        os.environ["REPORT_HOST"] = "0.0.0.0"
        os.environ["REPORT_PORT"] = "19085"
        os.environ["PRINT_BRIDGE_PORT"] = "19099"
        os.environ["REPORT_RUNTIME"] = "sim"
        os.environ["REPORT_SCENE"] = "power_grid"
        self.assertEqual(config.get_host(), "0.0.0.0")
        self.assertEqual(config.get_port("web"), 19085)
        self.assertEqual(config.get_port("print_bridge"), 19099)
        self.assertEqual(config.get_runtime(), "sim")
        self.assertEqual(config.get_scene(), "power_grid")
        self.assertEqual(config.get_scene_dir(), config.get_workspace() / "power_grid" / "sim")
        self.assertEqual(config.get_ports()["web"], 19085)
        self.assertEqual(config.get_ports()["print_bridge"], 19099)

        # 通过 configure() 锁定覆盖后，环境变量变化不再覆盖已锁定值
        config.configure(host="127.0.0.1", port=20001, service="web", scene="microgrid")
        os.environ["REPORT_HOST"] = "10.0.0.1"
        os.environ["REPORT_PORT"] = "21000"
        os.environ["REPORT_SCENE"] = "zero_carbon"
        self.assertEqual(config.get_host(), "127.0.0.1")
        self.assertEqual(config.get_port("web"), 20001)
        self.assertEqual(config.get_scene(), "microgrid")

        # reset_config() 解除锁定后恢复动态读取
        config.reset_config()
        self.assertEqual(config.get_host(), "10.0.0.1")
        self.assertEqual(config.get_port("web"), 21000)
        self.assertEqual(config.get_scene(), "zero_carbon")

    def test_print_bridge_factory_preserves_port_zero(self) -> None:
        """打印桥接服务工厂显式传入 port=0 时原样保留并成功绑定系统随机空闲端口。"""
        from tools.print_bridge import create_print_bridge_server

        srv = create_print_bridge_server(host="127.0.0.1", port=0)
        try:
            self.assertGreater(srv.server_address[1], 0)
        finally:
            srv.server_close()

    def test_cli_args_override_or_fallback_to_config(self) -> None:
        """命令行传入 --workspace / --scene 时优先使用指定值，未传入时回退 config.py。"""
        parser = config.add_workspace_scene_args(argparse.ArgumentParser())

        # 1. 不传参数 -> 全部回退 config.py 默认值
        args_default = parser.parse_args([])
        eff_default = config.apply_cli_overrides(args_default)
        self.assertEqual(eff_default["workspace_code"], config.WORKSPACE_SETTINGS["code"])
        self.assertEqual(eff_default["workspace_dir"], config.get_workspace_dir())
        self.assertEqual(eff_default["scene"], config.SCENE)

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
        self.assertIn(f"scene={config.SCENE}", p1.stdout)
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
