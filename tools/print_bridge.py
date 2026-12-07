"""Report 零依赖本地静默直连打印桥接代理（默认地址与端口读取 config.py）。

启动方式：
    python tools/print_bridge.py

提供接口：
    GET  /health   - 探测本地打印代理是否在线
    GET  /printers - 列出本机可用打印机清单
    POST /print    - 接收 {ticketUrl, printer?}，拉取服务端签名 PDF 并直接送往打印机静默出纸
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import platform
import subprocess
import sys
import tempfile
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

_SCRIPT_ROOT = Path(__file__).resolve().parent.parent
if str(_SCRIPT_ROOT) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_ROOT))

import config as app_config

_WIN_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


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


def _maybe_daemonize_bridge(
    argv: list[str] | None,
    *,
    url_hint: str,
) -> bool:
    """按需将打印桥接服务转入脱离终端窗口的后台守护进程。"""
    mod = _load_web_daemon()
    if mod is None or not hasattr(mod, "maybe_daemonize"):
        return False
    daemonized, _ = mod.maybe_daemonize(
        "report-print-bridge",
        script=Path(__file__).resolve(),
        argv=list(sys.argv[1:] if argv is None else argv),
        cwd=_SCRIPT_ROOT,
        log_dir=_SCRIPT_ROOT / "logs",
        url_hint=url_hint,
    )
    return bool(daemonized)


def list_local_printers() -> list[str]:
    sys_name = platform.system().lower()
    try:
        if "windows" in sys_name:
            kwargs = {"creationflags": _WIN_CREATE_NO_WINDOW} if os.name == "nt" else {}
            out = subprocess.check_output(
                ["powershell", "-NoProfile", "-Command", "Get-Printer | Select-Object -ExpandProperty Name"],
                text=True,
                timeout=5,
                **kwargs,
            )
            return [x.strip() for x in out.splitlines() if x.strip()]
        out = subprocess.check_output(["lpstat", "-a"], text=True, timeout=5)
        return [line.split()[0] for line in out.splitlines() if line.strip()]
    except Exception:
        return ["Default Printer"]


def silent_print_pdf(pdf_bytes: bytes, printer: str = "") -> str:
    sys_name = platform.system().lower()
    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tf:
        tf.write(pdf_bytes)
        tmp_path = Path(tf.name)
    try:
        if "windows" in sys_name:
            if printer:
                cmd = ["powershell", "-NoProfile", "-Command", f'Start-Process -FilePath "{tmp_path}" -Verb PrintTo -ArgumentList "{printer}" -WindowStyle Hidden']
            else:
                cmd = ["powershell", "-NoProfile", "-Command", f'Start-Process -FilePath "{tmp_path}" -Verb Print -WindowStyle Hidden']
            popen_kwargs = {"creationflags": _WIN_CREATE_NO_WINDOW} if os.name == "nt" else {}
            subprocess.Popen(cmd, **popen_kwargs)
            return f"已下发至 Windows 打印队列 ({printer or '默认打印机'})"
        cmd = ["lp", "-d", printer, str(tmp_path)] if printer else ["lp", str(tmp_path)]
        subprocess.check_call(cmd, timeout=15)
        return f"已下发至 CUPS 打印队列 ({printer or '默认打印机'})"
    finally:
        pass


class _Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, data: dict) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:
        self._send_json(200, {"ok": True})

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "report-print-bridge",
                    "os": platform.system(),
                    "workspace": app_config.get_workspace_code(),
                    "scene": app_config.get_default_scene_code(),
                },
            )
            return
        if self.path == "/printers":
            self._send_json(200, {"ok": True, "printers": list_local_printers()})
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self) -> None:
        if self.path != "/print":
            self._send_json(404, {"ok": False, "error": "Not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        url = str(body.get("ticketUrl") or "").strip()
        printer = str(body.get("printer") or "").strip()
        offset_x_mm = float(body.get("offsetXmm") or 0.0)
        offset_y_mm = float(body.get("offsetYmm") or 0.0)
        copies = max(1, min(99, int(body.get("copies") or 1)))
        if not url.startswith(("http://", "https://")):
            self._send_json(400, {"ok": False, "error": "无效的 ticketUrl"})
            return
        try:
            with urllib.request.urlopen(url, timeout=15) as resp:
                pdf_bytes = resp.read()
            msg = silent_print_pdf(pdf_bytes, printer=printer)
            self._send_json(
                200,
                {
                    "ok": True,
                    "message": msg,
                    "bytes": len(pdf_bytes),
                    "calibration": {"offsetXmm": offset_x_mm, "offsetYmm": offset_y_mm, "copies": copies},
                },
            )
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": str(exc)})


def create_print_bridge_server(
    host: str | None = None,
    port: int | None = None,
) -> HTTPServer:
    """构建打印桥接 HTTPServer（未传 host/port 时回退 config.py，显式 port=0 原样保留用于随机空闲端口）。"""
    resolved_host = (host or "").strip() or app_config.get_host()
    resolved_port = 0 if port == 0 else (int(port) if port is not None else app_config.get_port("print_bridge"))
    return HTTPServer((resolved_host, resolved_port), _Handler)


def build_arg_parser() -> argparse.ArgumentParser:
    """构建打印桥接代理命令行参数解析器。"""
    parser = argparse.ArgumentParser(description="Report 本地静默直连打印桥接代理")
    app_config.add_workspace_scene_args(parser)
    parser.add_argument(
        "--host",
        default=None,
        help=f"监听主机地址（默认 config.HOST: {app_config.get_host()}）",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=f"监听端口（默认 config.PORTS['print_bridge']: {app_config.get_port('print_bridge')}，支持 0 随机分配）",
    )
    parser.add_argument("--daemon", "--background", dest="daemon", action="store_true", help="强制转入脱离终端窗口的后台守护运行")
    parser.add_argument("--foreground", action="store_true", help="强制留在当前终端前台运行（便于调试）")
    return parser


def main(argv: list[str] | None = None) -> None:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    parser = build_arg_parser()
    args = parser.parse_args(raw_argv)
    eff = app_config.apply_cli_overrides(args)
    resolved_host = (args.host or "").strip() or app_config.get_host()
    resolved_port = 0 if args.port == 0 else (int(args.port) if args.port is not None else app_config.get_port("print_bridge"))
    hint_host = "127.0.0.1" if resolved_host in ("0.0.0.0", "::", "") else resolved_host
    if _maybe_daemonize_bridge(raw_argv, url_hint=f"http://{hint_host}:{resolved_port}"):
        return
    server = create_print_bridge_server(host=args.host, port=args.port)
    bind_host, bind_port = server.server_address[0], server.server_address[1]
    rt_tag = f", runtime={eff['runtime']}" if eff.get("runtime") else ""
    print(
        f"[Report Print Bridge] listening on http://{bind_host}:{bind_port} "
        f"(workspace={eff['workspace_code']}@{eff['workspace_dir']}{rt_tag}, scene={eff['scene']})"
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
