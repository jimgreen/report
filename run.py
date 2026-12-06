"""Report 轻量化独立启动入口（支持命令行指定 workspace / scene，未指定时自动读取 config.py）。"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

_SCRIPT_ROOT = Path(__file__).resolve().parent
if str(_SCRIPT_ROOT) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_ROOT))

import config as app_config


def build_arg_parser() -> argparse.ArgumentParser:
    """构建主服务启动命令行参数解析器。"""
    parser = argparse.ArgumentParser(description="Report 平台 Web 服务启动入口")
    app_config.add_workspace_scene_args(parser)
    parser.add_argument(
        "--host",
        default=None,
        help=f"可选：覆盖监听地址（默认取 config.HOST: {app_config.get_host()}）",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=f"可选：覆盖监听端口（默认取 config.PORTS['web']: {app_config.get_port('web')}；支持 0 随机分配）",
    )
    parser.add_argument("--reload", action="store_true", default=None, help="可选：启用开发热重载")
    return parser


def main(argv: list[str] | None = None) -> None:
    """解析命令行参数并从 config.py 读取未指定项，启动 FastAPI 服务。"""
    parser = build_arg_parser()
    args = parser.parse_args(argv)
    eff = app_config.apply_cli_overrides(args)
    ws_dir: Path = eff["workspace_dir"]
    if str(ws_dir) not in sys.path:
        sys.path.insert(0, str(ws_dir))
    os.chdir(ws_dir)

    host = (args.host or "").strip() or app_config.get_host()
    # 显式传入 --port 0 时原样保留 0（用于随机空闲端口绑定），不可经 normalize_port 抛错
    port = 0 if args.port == 0 else (int(args.port) if args.port is not None else app_config.get_port("web"))
    reload_flag = bool(args.reload) if args.reload is not None else app_config.get_server_reload()

    import uvicorn

    rt_tag = f", runtime={eff['runtime']}" if eff.get("runtime") else ""
    print(
        f"{app_config.get_workspace_name()} 启动中 -> http://{host}:{port} "
        f"(workspace={eff['workspace_code']}@{ws_dir}{rt_tag}, scene={eff['scene']}, data={eff['data_dir']})"
    )
    uvicorn.run("backend.main:app", host=host, port=port, reload=reload_flag, limit_concurrency=256, backlog=2048)


if __name__ == "__main__":
    main()
