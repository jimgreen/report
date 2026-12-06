"""Report 便携单文件可执行包构建脚本（支持 --workspace / --scene 参数，默认读取 config.py）。"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

_SCRIPT_ROOT = Path(__file__).resolve().parent.parent
if str(_SCRIPT_ROOT) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_ROOT))

import config as app_config


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Report 便携单文件可执行包构建脚本")
    app_config.add_workspace_scene_args(parser)
    args = parser.parse_args(argv)
    eff = app_config.apply_cli_overrides(args)
    ws_dir: Path = eff["workspace_dir"]

    if not shutil.which("pyinstaller"):
        print("请先安装 PyInstaller: pip install pyinstaller")
        sys.exit(1)
    sep = ";" if sys.platform == "win32" else ":"
    cmd = [
        "pyinstaller",
        "--noconfirm",
        "--onefile",
        "--name", app_config.get_workspace_name(),
        "--add-data", f"{ws_dir / 'frontend'}{sep}frontend",
        str(ws_dir / "run.py"),
    ]
    print(f"执行打包命令 (workspace={eff['workspace_code']}@{ws_dir}, scene={eff['scene']}):", " ".join(cmd))
    subprocess.run(cmd, cwd=str(ws_dir), check=True)
    print("打包完成，输出位于 dist/")


if __name__ == "__main__":
    main()
