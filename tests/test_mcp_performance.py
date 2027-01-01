"""MCP HTTP/STDIO 响应性能与异步审计强一致回归测试。"""

from __future__ import annotations

import json
import subprocess
import sys
import time

from fastapi.testclient import TestClient

from backend.main import app


def test_mcp_http_fast_latency_and_audit_consistency() -> None:
    """验证 HTTP MCP 常见请求均值 < 50ms，且异步审计队列在查询前自动 flush 强一致。"""
    with TestClient(app) as client:
        # 预热一次
        r0 = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 0, "method": "ping"})
        assert r0.status_code == 200

        cases = [
            {"jsonrpc": "2.0", "id": 1, "method": "ping"},
            {"jsonrpc": "2.0", "id": 2, "method": "server/discover"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "widget_catalog", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "dataset_list", "arguments": {}}},
        ]
        t0 = time.perf_counter()
        for idx in range(10):
            body = cases[idx % len(cases)]
            resp = client.post("/api/mcp", json=body, headers={"MCP-Protocol-Version": "2026-07-28"})
            assert resp.status_code == 200
            assert resp.headers.get("mcp-protocol-version") == "2026-07-28"
        avg_ms = ((time.perf_counter() - t0) * 1000.0) / 10.0
        assert avg_ms < 50.0, f"HTTP MCP average latency too slow: {avg_ms:.1f} ms"

        # 验证异步审计队列在查询 platform_audit_logs 时强一致可见
        r_aud = client.post(
            "/api/mcp",
            json={
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {"name": "platform_audit_logs", "arguments": {"method": "MCP", "limit": 10}},
            },
        )
        assert r_aud.status_code == 200
        items = r_aud.json()["result"]["structuredContent"]["items"]
        paths = [it.get("path") for it in items]
        assert any(p in ("/mcp/widget_catalog", "/mcp/dataset_list") for p in paths), f"audit missing: {paths}"


def test_mcp_stdio_cold_start_and_tool_latency() -> None:
    """验证 STDIO scripts/run_mcp.py 冷启动跳过 FastAPI/bootstrap，工具调用 < 100ms。"""
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        [sys.executable, "scripts/run_mcp.py"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        assert proc.stdin and proc.stdout
        proc.stdin.write(
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}})
            + "\n"
        )
        proc.stdin.flush()
        line1 = proc.stdout.readline()
        cold_ms = (time.perf_counter() - t0) * 1000.0
        assert '"protocolVersion"' in line1

        t1 = time.perf_counter()
        proc.stdin.write(
            json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "widget_catalog", "arguments": {}}})
            + "\n"
        )
        proc.stdin.flush()
        line2 = proc.stdout.readline()
        call_ms = (time.perf_counter() - t1) * 1000.0
        assert '"total_widgets"' in line2
        assert cold_ms < 2000.0, f"STDIO cold start too slow: {cold_ms:.1f} ms"
        assert call_ms < 100.0, f"STDIO widget_catalog too slow: {call_ms:.1f} ms"
    finally:
        proc.terminate()
        proc.wait(timeout=5)
