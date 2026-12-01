"""标准 MCP（Model Context Protocol, JSON-RPC 2.0）服务端实现。

支持两种接入方式：
1. HTTP JSON-RPC 2.0：POST /api/mcp（远程智能体或业务系统直连）
2. 本地 stdio 进程：python scripts/run_mcp.py（Claude Code / Antigravity / Cursor 一键挂载）
"""

from __future__ import annotations

import base64
import json
from typing import Any

from backend.db import get_meta_conn
from backend.services.datasource_service import execute_dataset_by_code
from backend.services.document_engine import render_document
from backend.services.document_export import export_document_to_docx, export_document_to_pdf
from backend.services.formula_engine import FormulaEvaluator
from backend.services.ofd_export import export_document_to_ofd
from backend.services.smart_generator import (
    generate_smart_dashboard_config,
    generate_smart_document_config,
    generate_smart_report_config,
)

MCP_PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "report-mcp-server", "version": "16.0.0"}

MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_datasets",
        "description": "列出平台已注册的数据集（支持按场景 scene_code 过滤）",
        "inputSchema": {
            "type": "object",
            "properties": {"scene_code": {"type": "string", "description": "可选业务场景编码"}},
        },
    },
    {
        "name": "query_dataset",
        "description": "按数据集编码执行安全查询并返回字段与明细行",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dataset_code": {"type": "string", "description": "数据集编码"},
                "limit": {"type": "integer", "description": "返回最大行数，默认 20"},
            },
            "required": ["dataset_code"],
        },
    },
    {
        "name": "list_templates",
        "description": "列出平台表单、大屏、文档模板清单（支持按类型和场景过滤）",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target_type": {"type": "string", "enum": ["report", "dashboard", "document", "all"]},
                "scene_code": {"type": "string"},
            },
        },
    },
    {
        "name": "smart_generate_report",
        "description": "基于指定数据集智能生成类 Excel 统计表单配置",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dataset_code": {"type": "string"},
                "title": {"type": "string"},
                "style": {"type": "string", "enum": ["summary", "detail", "cross"]},
            },
            "required": ["dataset_code"],
        },
    },
    {
        "name": "smart_generate_dashboard",
        "description": "基于指定数据集智能生成 BI 监控大屏配置",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dataset_code": {"type": "string"},
                "title": {"type": "string"},
            },
            "required": ["dataset_code"],
        },
    },
    {
        "name": "smart_generate_document",
        "description": "基于指定数据集智能生成类 Word 动态分析报告配置",
        "inputSchema": {
            "type": "object",
            "properties": {
                "dataset_code": {"type": "string"},
                "title": {"type": "string"},
            },
            "required": ["dataset_code"],
        },
    },
    {
        "name": "eval_python_formula",
        "description": "在安全 AST 白名单沙箱中试算 =PY(...) Python 报表公式",
        "inputSchema": {
            "type": "object",
            "properties": {
                "formula": {"type": "string", "description": "以 =PY( 开头或纯表达式代码"},
            },
            "required": ["formula"],
        },
    },
    {
        "name": "export_document_artifact",
        "description": "将指定文档模板导出为 PDF / DOCX / OFD，返回文件字节数与 Base64 摘要",
        "inputSchema": {
            "type": "object",
            "properties": {
                "document_id": {"type": "integer"},
                "format": {"type": "string", "enum": ["pdf", "docx", "ofd"]},
            },
            "required": ["document_id"],
        },
    },
]


def _run_tool(name: str, args: dict[str, Any]) -> Any:
    if name == "list_datasets":
        scene = (args.get("scene_code") or "").strip()
        with get_meta_conn() as conn:
            if scene:
                rows = conn.execute("SELECT id, code, name, type, scene_code FROM datasets WHERE scene_code = ? ORDER BY id", (scene,)).fetchall()
            else:
                rows = conn.execute("SELECT id, code, name, type, scene_code FROM datasets ORDER BY id").fetchall()
        return {"count": len(rows), "items": [dict(r) for r in rows]}

    if name == "query_dataset":
        code = str(args.get("dataset_code") or "").strip()
        lim = max(1, min(200, int(args.get("limit") or 20)))
        res = execute_dataset_by_code(code, runtime_params={})
        return {"dataset_code": code, "columns": res.get("columns", []), "total": len(res.get("rows", [])), "rows": (res.get("rows") or [])[:lim]}

    if name == "list_templates":
        tt = (args.get("target_type") or "all").lower()
        scene = (args.get("scene_code") or "").strip()
        tbls = [("report", "reports"), ("dashboard", "dashboards"), ("document", "documents")]
        if tt != "all":
            tbls = [(k, v) for k, v in tbls if k == tt]
        out: list[dict[str, Any]] = []
        with get_meta_conn() as conn:
            for kind, tbl in tbls:
                if scene:
                    rs = conn.execute(f"SELECT id, code, name, scene_code FROM {tbl} WHERE deleted_at = '' AND scene_code = ? ORDER BY id", (scene,)).fetchall()
                else:
                    rs = conn.execute(f"SELECT id, code, name, scene_code FROM {tbl} WHERE deleted_at = '' ORDER BY id").fetchall()
                for r in rs:
                    out.append({"type": kind, **dict(r)})
        return {"count": len(out), "items": out}

    if name == "smart_generate_report":
        cfg = generate_smart_report_config(
            dataset_code=str(args["dataset_code"]),
            title=str(args.get("title") or ""),
            style=str(args.get("style") or "summary"),
        )
        return {"sheets": len(cfg.get("sheets") or []), "title": args.get("title") or args["dataset_code"], "config": cfg}

    if name == "smart_generate_dashboard":
        cfg = generate_smart_dashboard_config(
            dataset_code=str(args["dataset_code"]),
            title=str(args.get("title") or ""),
        )
        return {"widgets": len(cfg.get("widgets") or []), "config": cfg}

    if name == "smart_generate_document":
        cfg = generate_smart_document_config(
            dataset_code=str(args["dataset_code"]),
            title=str(args.get("title") or ""),
        )
        return {"blocks": len(cfg.get("blocks") or []), "config": cfg}

    if name == "eval_python_formula":
        raw = str(args.get("formula") or "").strip()
        code = raw
        if code.upper().startswith("=PY(") and code.endswith(")"):
            code = code[4:-1].strip()
        elif code.upper().startswith("=PY:"):
            code = code[4:].strip()
        ev = FormulaEvaluator(lambda _r, _c: None)
        val = ev._eval_python_formula(code)
        return {"formula": raw, "result": val}

    if name == "export_document_artifact":
        doc_id = int(args["document_id"])
        fmt = str(args.get("format") or "ofd").lower()
        with get_meta_conn() as conn:
            row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise ValueError(f"文档 #{doc_id} 不存在")
        cfg = json.loads(row["config_json"] or "{}")
        rendered = render_document(cfg)
        if fmt == "pdf":
            raw = export_document_to_pdf(rendered, title=row["name"])
        elif fmt == "docx":
            raw = export_document_to_docx(cfg, rendered, title=row["name"])
        else:
            raw = export_document_to_ofd(cfg, rendered, title=row["name"])
        return {
            "document_id": doc_id,
            "name": row["name"],
            "format": fmt,
            "bytes": len(raw),
            "base64_preview": base64.b64encode(raw[:96]).decode("ascii"),
        }

    raise ValueError(f"未知的 MCP 工具: {name}")


def handle_mcp_rpc(payload: dict[str, Any]) -> dict[str, Any]:
    """处理单条 MCP JSON-RPC 2.0 请求并返回规范响应体。"""
    req_id = payload.get("id")
    method = str(payload.get("method") or "")
    params = payload.get("params") or {}

    try:
        if method == "initialize":
            result = {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {"tools": {}, "resources": {}},
                "serverInfo": SERVER_INFO,
            }
        elif method == "notifications/initialized":
            return {"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}}
        elif method == "tools/list":
            result = {"tools": MCP_TOOLS}
        elif method == "tools/call":
            tname = str(params.get("name") or "")
            targs = params.get("arguments") or {}
            data = _run_tool(tname, targs)
            result = {
                "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, default=str)}],
                "structuredContent": data,
                "isError": False,
            }
        elif method == "resources/list":
            result = {
                "resources": [
                    {"uri": "report://datasets", "name": "平台数据集清单", "mimeType": "application/json"},
                    {"uri": "report://templates", "name": "平台三端模板清单", "mimeType": "application/json"},
                ]
            }
        elif method == "resources/read":
            uri = str(params.get("uri") or "")
            if uri == "report://datasets":
                data = _run_tool("list_datasets", {})
            elif uri == "report://templates":
                data = _run_tool("list_templates", {"target_type": "all"})
            else:
                raise ValueError(f"未知资源 URI: {uri}")
            result = {"contents": [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False)}]}
        else:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    except Exception as exc:
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32000, "message": str(exc)},
        }
