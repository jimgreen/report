"""零 Node 依赖的轻量化前端资产校验与生产打包脚本。

功能：
1. 校验 frontend/js/*.js 全部 ES Module 本地相对导入路径闭环（防断链）；
2. 计算全部 JS / CSS / HTML 资源的 SHA256 内容指纹，生成 frontend/dist/manifest.json；
3. 生成 GZip 预压缩产物（*.gz）用于反代静态直出，保持开发态零构建的极致轻量化优势。
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sys
from pathlib import Path

_SCRIPT_ROOT = Path(__file__).resolve().parent.parent
if str(_SCRIPT_ROOT) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_ROOT))

import config as app_config

IMPORT_RE = re.compile(r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\./[^'"]+|\.\./[^'"]+)['"]""")


def build_frontend_assets(workspace_dir: Path | None = None) -> dict[str, object]:
    ws_dir = Path(workspace_dir).expanduser().resolve() if workspace_dir else app_config.get_workspace_dir()
    frontend_dir = ws_dir / "frontend" if workspace_dir else app_config.get_frontend_dir()
    dist_dir = frontend_dir / "dist"
    js_files = sorted((frontend_dir / "js").glob("*.js"))
    css_files = sorted((frontend_dir / "css").glob("*.css"))
    html_files = sorted(frontend_dir.glob("*.html"))

    broken_imports: list[str] = []
    for jf in js_files:
        text = jf.read_text(encoding="utf-8", errors="ignore")
        for m in IMPORT_RE.finditer(text):
            rel = m.group(1)
            target = (jf.parent / rel).resolve()
            if not target.exists():
                broken_imports.append(f"{jf.name} -> {rel}")

    if broken_imports:
        raise RuntimeError(f"发现前端断链导入: {broken_imports}")

    dist_dir.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict[str, object]] = {}
    total_raw = 0
    total_gz = 0

    for fp in js_files + css_files + html_files:
        raw = fp.read_bytes()
        sha = hashlib.sha256(raw).hexdigest()[:12]
        gz_bytes = gzip.compress(raw, compresslevel=6)
        rel_key = fp.relative_to(frontend_dir).as_posix()
        out_gz = dist_dir / f"{rel_key}.gz"
        out_gz.parent.mkdir(parents=True, exist_ok=True)
        out_gz.write_bytes(gz_bytes)
        manifest[rel_key] = {
            "sha256": sha,
            "bytes": len(raw),
            "gzip_bytes": len(gz_bytes),
        }
        total_raw += len(raw)
        total_gz += len(gz_bytes)

    summary = {
        "workspace": str(ws_dir),
        "scene": app_config.get_default_scene_code(),
        "files": len(manifest),
        "total_bytes": total_raw,
        "total_gzip_bytes": total_gz,
        "compression_ratio": round(total_gz / max(1, total_raw), 3),
        "manifest": manifest,
    }
    (dist_dir / "manifest.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="前端资产校验与生产打包脚本")
    app_config.add_workspace_scene_args(parser)
    args = parser.parse_args(argv)
    eff = app_config.apply_cli_overrides(args)
    res = build_frontend_assets(eff["workspace_dir"])
    print(
        f"Frontend build OK: {res['files']} files, raw={res['total_bytes']}B, "
        f"gzip={res['total_gzip_bytes']}B (ratio={res['compression_ratio']}, "
        f"workspace={eff['workspace_code']}@{eff['workspace_dir']}, scene={eff['scene']})"
    )


if __name__ == "__main__":
    main()
    sys.exit(0)
