# Report 平台标准 MCP Server 接入指南

Report v22.6 内置完整的 **MCP（Model Context Protocol, JSON-RPC 2.0, `2026-07-28` 无状态协议，支持 `server/discover` 及 `2025-11-25`/`2025-06-18`/`2025-03-26`/`2024-11-05`）** 服务端（MCP Server **v22.3.0**），将平台全部核心能力按 **16 个模块**封装为 **61 项标准 AI 工具（Tools）**、**11 项静态资源（Resources）**、**6 项资源模板（Resource Templates）** 与 **6 项提示词模板（Prompts）**。

---

## 1. 推荐接入方式：Streamable HTTP

Report 服务启动后（默认 `http://127.0.0.1:18085`），自动暴露两个完全等价的 Streamable HTTP 端点：
- `http://127.0.0.1:18085/mcp`（推荐）
- `http://127.0.0.1:18085/api/mcp`（REST API 路径别名）
- `GET http://127.0.0.1:18085/api/mcp/info`（服务元信息、模块统计与高危工具清单）

支持标准 Streamable HTTP 特性：
- `POST /mcp`：单条或批量 JSON-RPC 2.0 请求；自动签发并维护 `Mcp-Session-Id` 与 `MCP-Protocol-Version` 响应头；纯 Notification（如 `notifications/initialized`）返回 `202 Accepted`；当 `Accept` 仅请求 `text/event-stream` 或携带 `?stream=1` 时按标准 SSE 帧流式返回。
- `GET /mcp`：`Accept: text/event-stream` 建立保活 SSE 通道；普通请求返回服务元信息 JSON。
- `DELETE /mcp`：按 `Mcp-Session-Id` 主动销毁会话（`204 No Content`）。

### 客户端配置示例（Claude Code / Cursor / Antigravity / Cherry Studio）

```json
{
  "mcpServers": {
    "report": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:18085/mcp"
    }
  }
}
```

### 备选接入：本地 STDIO / HTTP 桥接

```json
{
  "mcpServers": {
    "report": {
      "command": "d:/codex/report/.venv/Scripts/python.exe",
      "args": ["scripts/run_mcp.py", "--url", "http://127.0.0.1:18085/mcp"],
      "cwd": "d:/codex/report"
    }
  }
}
```
省略 `--url` 时直接以本地模式加载 SQLite 元数据库运行（无需启动 Web 端口）。

---

## 2. 模块化工具全景（`<module>_<action>`）

所有工具通过统一适配层 `McpToolRegistry` 按模块自动加前缀，并附带标准 MCP `annotations`、`x-module`、`x-risk-level` 与 `x-confirm-required`：

| 模块前缀 | 工具清单 | 说明 |
|---|---|---|
| `platform` | `platform_overview`, `platform_manual_search`, `platform_audit_logs` | 平台统计、说明书检索、审计日志 |
| `scene` | `scene_list`, `scene_create` | 业务场景列表与新建 |
| `datasource` | `datasource_list`, `datasource_test`, `datasource_schema` | 脱敏数据源清单、连通性测试、库表 Schema 探查 |
| `dataset` | `dataset_list`, `dataset_get`, `dataset_query`, `dataset_create`, `dataset_schema_drift` | 数据集定义、参数化只读查询、建集、字段漂移检测 |
| `template` | `template_list`, `template_gallery_list`, `template_gallery_install`, `template_delete` | 表单/大屏/文档/网站（`web_site`）与门户资产检索、模板中心安装、软删除 |
| `website` | `website_presets`, `website_list`, `website_get`, `website_generate_from_scene`, `website_save`, `website_clone`, `website_publish`, `website_package`, `website_delete` | 网站预设查询、按场景一键建站、目录树保存、克隆、发布上线、导出 100% 离线 ZIP 包与删站 |
| `widget` | `widget_catalog`, `widget_shapes_catalog` | 全平台可视化组件/9 款 Office 图表目录检索与 151 种标准矢量形状编码查询 |
| `report` | `report_get`, `report_save`, `report_render`, `report_export`, `report_smart_generate`, `report_eval_python` | 报表读写、渲染、多格式导出（返回可下载 URL）、智能生成、`=PY(...)` 试算 |
| `dashboard` | `dashboard_get`, `dashboard_save`, `dashboard_data`, `dashboard_smart_generate` | 大屏读写、全组件并发取数、智能生成 |
| `document` | `document_get`, `document_save`, `document_render`, `document_export`, `document_smart_generate` | 类 Word 文档读写、渲染、DOCX/WPS/DOC/PDF/OFD/HTML 导出、智能生成 |
| `ai` | `ai_nl_query`, `ai_nl_modeling_draft`, `ai_chat2bi`, `ai_refine_template` | NL2SQL 自然语言取数、四件套建模草稿/落库、Chat2BI、对话优化模板 |
| `tsdb` | `tsdb_overview`, `tsdb_query_samples`, `tsdb_job_control` | 时序高频采集概览、降采样查询、采集启停/拉取/物化 |
| `edge` | `edge_overview`, `edge_sync_control` | 边缘站区 Outbox/日志查看、网络模式切换与补传同步 |
| `scheduler` | `scheduler_list_jobs`, `scheduler_run_job` | 定时调度任务列表与手动触发 |
| `version` | `version_list_and_diff`, `version_restore` | 历史版本查询、结构 Diff 对比、版本回滚 |
| `action` | `action_list_commands`, `action_exec_command`, `action_dataset_writeback`, `action_db_mutate`, `action_writeback_rollback` | 受控命令白名单、控机执行、在线数据写回、业务表变更、批次回滚 |

> 向后兼容：`tools/call` 自动兼容 v16.0 历史无前缀工具名（`list_datasets`、`query_dataset`、`list_templates`、`smart_generate_*`、`eval_python_formula`、`export_document_artifact`）。
>
> **内置 6 个 Prompts**：`build_report_from_requirement`、`build_dashboard_from_requirement`、`build_document_from_requirement`、`build_website_from_scene`、`analyze_business_data`、`safe_writeback_and_control`。

---

## 3. 安全规范与高危写/控机工具护栏

1. **显式风险标注**：
   - 只读工具：`x-risk-level: "safe"`、`annotations.readOnlyHint: true`，描述前缀 `[只读]`；
   - 普通写工具：`x-risk-level: "write"`、`annotations.readOnlyHint: false`，描述前缀 `[写操作]`；
   - 高危写库/控机/删除/回滚工具：`x-risk-level: "high_risk"`、`annotations.destructiveHint: true`、`x-confirm-required: true`，描述前缀 `[高危·控机命令]` / `[高危·写库]` / `[高危·变更]` / `[高危·删站]`。
2. **强制二次确认（`confirm: true`）**：
   - 以下 9 个高危工具未显式传 `confirm: true` 时一律拦截并返回风险确认提示：`template_delete`、`tsdb_job_control`、`edge_sync_control`、`version_restore`、`action_exec_command`、`action_dataset_writeback`、`action_db_mutate`、`action_writeback_rollback`、`website_delete`。
3. **全局只读开关与生产 RBAC**：
   - 启动服务前设置 `REPORT_MCP_READONLY=1` 可一键禁用所有非只读工具，适合生产巡检 AI 接入；
   - 生产模式（`REPORT_MODE=prod`）需在 HTTP 请求头传递 `Authorization: Bearer <token>`，未登录或 `viewer` 角色仅允许只读工具；
   - 所有 MCP 工具调用自动记入 `audit_logs`（`method = 'MCP'`）。

---

## 4. 快速联调（curl / PowerShell）

```bash
# 1. 查看服务元信息
curl http://127.0.0.1:18085/api/mcp/info

# 2. 初始化握手（响应头返回 Mcp-Session-Id）
curl -i -X POST http://127.0.0.1:18085/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" -H "MCP-Method: server/discover" \
-d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0"}}}}'

# 3. 列出全部模块化工具
curl -X POST http://127.0.0.1:18085/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'

# 4. 调用只读工具查询平台概览
curl -X POST http://127.0.0.1:18085/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"platform_overview","arguments":{}}}'
```
