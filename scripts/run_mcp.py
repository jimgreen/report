"""Report 独立 MCP Server（stdio 模式启动入口）。

可直接配置到 Claude Desktop / Claude Code / Antigravity / Cursor：
    python scripts/run_mcp.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.main import bootstrap_storage
from backend.services.mcp_server import handle_mcp_rpc


def main() -> None:
    bootstrap_storage()
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
            resp = handle_mcp_rpc(req)
        except Exception as exc:
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": f"Parse error: {exc}"}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
