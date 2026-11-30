"""Report 便携单文件可执行包构建脚本（基于可选 PyInstaller）。"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main() -> None:
    if not shutil.which("pyinstaller"):
        print("请先安装 PyInstaller: pip install pyinstaller")
        sys.exit(1)
    sep = ";" if sys.platform == "win32" else ":"
    cmd = [
        "pyinstaller",
        "--noconfirm",
        "--onefile",
        "--name", "Report",
        "--add-data", f"{ROOT / 'frontend'}{sep}frontend",
        str(ROOT / "run.py"),
    ]
    print("执行打包命令:", " ".join(cmd))
    subprocess.run(cmd, cwd=str(ROOT), check=True)
    print("打包完成，输出位于 dist/")


if __name__ == "__main__":
    main()
