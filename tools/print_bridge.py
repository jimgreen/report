"""Report 零依赖本地静默直连打印桥接代理（监听 127.0.0.1:18099）。

启动方式：
    python tools/print_bridge.py

提供接口：
    GET  /health   - 探测本地打印代理是否在线
    GET  /printers - 列出本机可用打印机清单
    POST /print    - 接收 {ticketUrl, printer?}，拉取服务端签名 PDF 并直接送往打印机静默出纸
"""

from __future__ import annotations

import argparse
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


def list_local_printers() -> list[str]:
    sys_name = platform.system().lower()
    try:
        if "windows" in sys_name:
            out = subprocess.check_output(
                ["powershell", "-NoProfile", "-Command", "Get-Printer | Select-Object -ExpandProperty Name"],
                text=True,
                timeout=5,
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
            subprocess.Popen(cmd)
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


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Report 本地静默直连打印桥接代理")
    app_config.add_workspace_scene_args(parser)
    parser.add_argument("--port", type=int, default=None, help="监听端口（默认 PRINT_BRIDGE_PORT 或 18099）")
    args = parser.parse_args(argv)
    eff = app_config.apply_cli_overrides(args)
    port = int(args.port) if args.port is not None else int(os.environ.get("PRINT_BRIDGE_PORT", "18099"))
    print(
        f"[Report Print Bridge] listening on http://127.0.0.1:{port} "
        f"(workspace={eff['workspace_code']}@{eff['workspace_dir']}, scene={eff['scene']})"
    )
    HTTPServer(("127.0.0.1", port), _Handler).serve_forever()


if __name__ == "__main__":
    main()
