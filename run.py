"""Report 轻量化独立启动入口（支持命令行指定 workspace / scene，未指定时自动读取 config.py）。"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
from pathlib import Path

_SCRIPT_ROOT = Path(__file__).resolve().parent
if str(_SCRIPT_ROOT) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_ROOT))

import config as app_config


def _load_web_daemon():
    """动态加载公共后台脱离助手 D:\\codex\\web_daemon.py，缺失时安全降级。"""
    candidates = [
        _SCRIPT_ROOT.parent / "web_daemon.py",
        Path(r"D:\codex\web_daemon.py"),
    ]
    for candidate in candidates:
        try:
            if candidate.is_file():
                resolved = candidate.resolve()
                existing = sys.modules.get("_codex_web_daemon")
                if existing is not None and getattr(existing, "__file__", None):
                    if Path(existing.__file__).resolve() == resolved:
                        return existing
                spec = importlib.util.spec_from_file_location("_codex_web_daemon", resolved)
                if spec is not None and spec.loader is not None:
                    mod = importlib.util.module_from_spec(spec)
                    sys.modules[spec.name] = mod
                    spec.loader.exec_module(mod)
                    return mod
        except Exception:
            continue
    return None


def _maybe_daemonize_web(
    service_name: str,
    *,
    script: Path,
    argv: list[str] | None,
    cwd: Path,
    url_hint: str,
) -> bool:
    """按需将 Web 服务转入脱离终端窗口的后台守护进程。"""
    mod = _load_web_daemon()
    if mod is None or not hasattr(mod, "maybe_daemonize"):
        return False
    daemonized, _ = mod.maybe_daemonize(
        service_name,
        script=script,
        argv=list(sys.argv[1:] if argv is None else argv),
        cwd=cwd,
        log_dir=cwd / "logs",
        url_hint=url_hint,
    )
    return bool(daemonized)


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
    parser.add_argument("--daemon", "--background", dest="daemon", action="store_true", help="强制转入脱离终端窗口的后台守护运行")
    parser.add_argument("--foreground", action="store_true", help="强制留在当前终端前台运行（便于调试）")
    return parser


def main(argv: list[str] | None = None) -> None:
    """解析命令行参数并从 config.py 读取未指定项，启动 FastAPI 服务。"""
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    parser = build_arg_parser()
    args = parser.parse_args(raw_argv)
    eff = app_config.apply_cli_overrides(args)
    ws_dir: Path = eff["workspace_dir"]

    host = (args.host or "").strip() or app_config.get_host()
    # 显式传入 --port 0 时原样保留 0（用于随机空闲端口绑定），不可经 normalize_port 抛错
    port = 0 if args.port == 0 else (int(args.port) if args.port is not None else app_config.get_port("web"))
    hint_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    if _maybe_daemonize_web(
        "report-web",
        script=Path(__file__).resolve(),
        argv=raw_argv,
        cwd=_SCRIPT_ROOT,
        url_hint=f"http://{hint_host}:{port}",
    ):
        return

    if str(ws_dir) not in sys.path:
        sys.path.insert(0, str(ws_dir))
    os.chdir(ws_dir)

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
