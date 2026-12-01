# Report V3.1

基于 **Python + FastAPI + SQLite3** 的轻量化企业级报表、大屏与文档报告设计平台，全面对标并超越 [JimuReport（积木报表）](https://help.jimureport.com/) 核心能力——**零 Java、零 MySQL、零 Node 构建、零外部 CDN**，单命令开箱即用。

## 核心能力全景

- **零门槛 5 秒智能出表**：选中任意数据集（或上传本地 `.csv`/`.xlsx`），纯离线一键智能生成分组汇总报表（含内嵌图表）或高密度 大屏；内置可视化 SQL 生成器（Query Builder）、动态时间变量（`:_today` / `:_month_start` / `:_year`）、安全派生计算列与可选 AI SQL 辅助（支持本地 Ollama / OpenAI 兼容 API）。
- **专业类 Excel 报表设计器**：
  - 完整类 Excel 右键菜单（剪切/复制/粘贴/选择性粘贴/格式刷、插删行列、合并拆分、边框清除、冻结窗格、快速求和、插条码/二维码/迷你图）；
  - 拖拽填充柄（AutoFill）、`Shift` 连续扩选、`Ctrl+F` 查找替换、40 步撤销/重做（`Ctrl+Z`/`Ctrl+Y`）、版本历史快照与一键回滚；
  - 二级嵌套分组、组内小计（防总计重复累加）、报表点击钻取、数据字典翻译、条件预警、单元格**数据条（Data Bar）与趋势图标集（Icon Set）**、同页内嵌图表浮层；
  - 票据套打增强：人民币金额大写 `=RMBUPPER()`、每页固定行数自动补空行、动态页眉页脚、防伪平铺水印、套打底图与离线高清矢量 `Code128` 条码 / `QR` 二维码；
  - **Web 在线数据填报**：指定列支持在线编辑并直接校验写回 SQLite 业务表。
- **17 种离线控件的 大屏设计器**：
  - 标题栏、KPI 数字翻牌器、折线图（悬停 Crosshair/Tooltip）、柱状图、环形/饼图、仪表盘、雷达图、滚屏表格、转化漏斗、气泡散点、波浪水球、权重词云、进度排行、离线中国大区飞线地图、实时时钟、跑马灯、画布联动筛选器；
  - 8 方向缩放、智能磁吸辅助线、`Shift` 多选批量对齐分布、科技感四角边框预设、一键布局骨架、多页自动轮播、多组件点击联动、定时刷新、单图导出高清 PNG / 查看底层明细与全屏沉浸演示。
- **类 Word 文档设计器与 Word/WPS 标准母版无损注入**：
  - **自由排版模式**：仿 A4 纸张所见即所得编排 10 种文档块（H1/H2/H3 标题、正文、摘要高亮框、KPI 指标条、动态表格、内嵌折线/柱状/环形图表、条码/二维码、分割线、分页符、签字栏），支持 `#{ds.sum(field)}` / `=RMBUPPER(...)` 动态表达式；
  - **Word/WPS 原模板注入模式**：直接上传 Word 或 WPS 画好的标准 `.docx` / `.wps` 母版（**完整保留固定样式、正式封面、自动目录 TOC、页眉页脚与原图片**），自动扫描文档占位符并通过可视化下拉绑定填充实时业务数据、动态表格与高清图表，并写入自动更新目录页码域；
  - **零依赖原生多格式输出与定时归档**：纯 Python 原生导出 **DOCX / WPS / DOC / 矢量中文 PDF / HTML**，接入调度中心实现按计划定时输出归档与 Webhook 推送。
- **多库连接、调度运维与轻量化安全**：
  - 元数据 100% SQLite3（WAL + 索引 + LRU/TTL 缓存 + GZip 压缩），数据源插件化按需支持 MySQL / PostgreSQL / DuckDB / SQL Server / REST API / JSON / CSV；
  - 内置轻量 `asyncio` 定时任务调度（定时报表快照归档、定时文档 DOCX/WPS/DOC/PDF 输出、指标阈值告警与钉钉/企微/飞书 Webhook 推送）；
  - 可选本地 RBAC 账户与 `REPORT_MODE=prod` 生产只读模式、带访问密码与防伪水印的只读分享链接（`/?share=<token>`）、系统内存/慢查询诊断与一键数据库备份。
- **多主题与三语支持**：`冷灰工程` / `精密暗黑` / `深海工业蓝` 主题，以及简体中文 (`zh-CN`) / English (`en-US`) / Русский (`ru-RU`) 实时切换。

## 快速启动与部署

> 运行环境要求：**Python 3.11**（推荐使用项目独立 `.venv` 虚拟环境，避免影响系统其他 Python 服务）。

```bash
# 使用 Python 3.11 创建并启用项目虚拟环境（Windows PowerShell 示例）
D:\Python\Python311\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py

# 容器部署（内置 python:3.11-slim）
docker compose up -d --build

# 打包单文件便携版（需安装 pyinstaller）
.\.venv\Scripts\python.exe scripts/build_portable.py

# 运行全量自动化测试
.\.venv\Scripts\python.exe -m pytest -v

# 按需安装外部数据库/时序/实时驱动
.\.venv\Scripts\python.exe -m pip install -e ".[pg,mysql,timeseries,nosql]"

# 启动标准 MCP Server（供 Claude Code / Antigravity / Cursor 直连）
.\.venv\Scripts\python.exe scripts/run_mcp.py

# 校验前端 ES Module 导入闭环并生成生产 GZip 清单
.\.venv\Scripts\python.exe scripts/build_frontend.py
```

## v16.0 企业级增强特性
- **双引擎元数据存储与分布式调度锁**：默认 SQLite3 WAL 零配置，通过 `REPORT_META_DB_URL` 可选切至 PostgreSQL/MySQL 集群；内置 `scheduler_leases` 分布式租约锁防多副本任务抢跑。
- **国家标准 OFD 版式导出 & ECharts 所见即所得**：纯 Python 输出符合 GB/T 33190-2016 的 `.ofd`（含电子签章占位），在线导出 DOCX/PDF/OFD 自动附带前端 ECharts 高清渲染图。
- **安全与统一认证**：API / Webhook SSRF 内网拦截与白名单管理、OIDC / OAuth2 / 企业微信 / 钉钉 / 飞书 SSO 适配器、填报附件上传与省市区三级级联。
- **26 类数据源 + 标准 MCP Server + 多语言集成套件**：新增 TDengine / InfluxDB / WebSocket / MQTT 接入；内置 HTTP/STDIO 双模 MCP Server；详见 `docs/integrations/`（Java Spring Boot / Node Express / Go Gin / MCP 客户端配置）。

默认访问：`http://127.0.0.1:18085`（默认演示账号：`admin / admin123`、`viewer / viewer123`）。
