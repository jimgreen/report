# Report v20.0

基于 **Python + FastAPI + SQLite3** 的轻量化企业级报表、大屏与文档报告设计平台，坚持**零 Java、零 MySQL、零 Node 构建、零外部 CDN**，单命令开箱即用。

## 核心能力全景

- **时序高频采集、自然语言建模与边缘断网同步（v20.0 新增）**：
  - **时序数据库高频采集接入**：深度增强 **TDengine / InfluxDB v2 / ClickHouse** 元数据发现、时间窗降采样查询构造（`INTERVAL`/`aggregateWindow`/`toStartOfInterval`）、Influx 行协议与 JSON 批量高频推送、毫秒/秒级周期采集调度及一键物化为平台标准数据集；
  - **自然语言取数与初期建模辅助草稿**：直接针对数据源原始库表用自然语言生成安全只读 SQL 并试跑预览（自动识别表/维度/指标/筛选/聚合/Top-N，兼容离线与外部 LLM），一键生成「语义数据集 + 表单报表 + BI大屏 + 分析文档」草稿包并支持预审后原子落库；
  - **边缘站区与总部中心库断网缓存及定时同步**：内置 WAL 持久化 Outbox 断网缓存队列、SHA-256 幂等校验、在线/断网演练切换、指数退避重试、网络恢复批量补传、多种冲突裁决策略（`lww`/`hq_wins`/`edge_wins`/`append_only`）与 Cron 定时补传调度。
- **零门槛 5 秒智能出表与多源数据中心**：
  - 支持 **26 类数据源**（主流关系库、DuckDB、TDengine / InfluxDB 时序库、WebSocket / MQTT、REST API、JSON / Excel / CSV 本地建表），内置联邦跨库 JOIN、可视化 Query Builder、动态时间变量（`:_today` / `:_month_start` / `:_year`）、派生计算列与物化缓存；
  - 内置 4 套独立业务示范库（含 `全行业时空与GIS示范库 (SQLite)` 共 18 张空间/多粒度时序/多对象曲线表），合计 **60 个语义数据集**，开箱即用。
- **专业类 Excel 表格报表设计器**：
  - 完整右键菜单（悬浮工具栏已集成进右键菜单，视图零遮挡）、拖拽填充柄、`Shift` 连续扩选、`Ctrl+F` 查找替换、40 步撤销/重做、历史版本快照对比与一键回滚；
  - 二级嵌套分组、组内小计、交叉透视、点击钻取、数据字典翻译、数据条与趋势图标集、**安全沙箱 Python 语句公式（`=PY(...)` / `=PY:`）**、票据套打（`=RMBUPPER()`、离线矢量 `Code128` / `QR` 二维码）与主子表在线填报事务写回/撤销。
- **76 种组件的大屏可视化与交互式调控设计器**：
  - **14 种 2D/3D 空间地理 GIS 组件**：以 **MapLibre GL JS** 为底图内核，融合开源免费免 Key 的 **OpenStreetMap（OpenFreeMap 暗色/浅色矢量 + OSM 标准街道）**、随包内置离线中国 35 省/全球 177 国矢量双层兜底与 **Protomaps（`.pmtiles` 在线/离线 HTTP 206 Range）**，同时内置 **Deck.gl（8 种：2D 散点 / 3D 立体柱 / 3D 六边形蜂窝 / 热力 / 3D 飞线 / 轨迹管网线 / 2D-3D 白模面 / 3D 栅格）** 与 **AntV L7（6 种：呼吸气泡 / 3D 柱 / 3D 峰峦热力 / 3D 弧线 / 流光轨迹 / 3D 体块）**，直接映射数据库点/线/面（含 GeoJSON / WKT）；
  - **专业时间序列曲线组件（`ts_curve`）**：支持当时/当日/当月/当年切换与 `◀`/`▶`/`◎` 左右平移，逐条定制双轴/颜色/粗细/线型/点型/阴影/堆叠累积与折线-平滑-阶梯-柱状-柱线混合，点击图例显隐（隐藏态灰显带删除线），许可下支持**鼠标连续拖拽调值与右键原路径安全回写数据库**（带 Diff 确认窗与一键回滚）；
  - **20 种 Qt 交互控件 + 7 种 Qt 布局容器 + Signal-Slot 信号槽联动**：可视化连线视图、全选择题化联动编排、受控指令执行、实时终端日志与「交互试跑」（文档与表单设计器自动隔离交互控件与 Qt 容器）；
  - **12 种离线 Apache ECharts 高阶控件 + 22 种通用基础组件**；
  - **高效画布操控**：放大态画布空白处**按住鼠标右键拖动可平滑平移视口直至边缘**（短击右键照常弹出菜单）、缩略图精准控制视口、紧凑 5 列小图标组件库与全部 9 分组统一 SVG 图标独立折叠记忆、全局弹窗可拖拽缩放与最大化。
- **类 Word 文档设计器与 Word/WPS 母版无损注入**：
  - 自由排版 + 原生 `.docx` / `.wps` 母版无损注入（保留封面、目录 TOC、页眉页脚），内嵌 AI 分析插件与动态语义胶囊；
  - 纯 Python 原生导出 **DOCX / WPS / DOC / 矢量中文 PDF / 国家标准 OFD（GB/T 33190-2016）/ HTML**。
- **14 大行业应用案例 × 104 套内置大屏模板**：
  - 覆盖通用经营、6 大能源专业领域（电力系统、新能源微电网、城市能源互联网、零碳园区、南极考察站集群、南极某考察站）及 7 大综合行业（智慧交通、通信算网、体育联赛、文化娱乐、智慧医院、建筑 BIM、智慧教育），每个应用案例均内置 **Deck.gl 3D 空间舱 + AntV L7 剖析舱 + 时间序列拖拽调度屏 + Qt 交互调控台（右侧时序曲线同样默认开启 `✎` 拖拽调值与原路径写回）** 4 套差异化 v19 大屏与三端基础模板，并在电力系统场景额外提供**「多对象 × 多日期曲线与表格双向存库控制台」**（`bi_v19_pg_obj_curve_studio`）综合互动标杆模板。
  - **一次开发四端自适应（PC / 移动 H5 / 大屏墙 / 企业门户）**：移动端自动按 `(y, x)` 顺序重排为单列流式卡片（`412px` 手机真机框、全类型组件分档高度、GIS 地图与时序曲线完整渲染且工具栏自动折行）；大屏墙模式自动隐藏顶栏/侧栏/AI 浮动球并解除 `<= 1` 缩放限制，通过 `ResizeObserver` 在 1080P/2K/4K 大屏等比放大居中铺满，门户大屏模式下默认仅全屏显示右侧绘图区、左侧模板列表自动隐藏为浮层抽屉（悬停/点击左边缘 `☰ 模板` 滑出切页），按 `Esc` 自动退出大屏模式。
- **企业级治理、AI Copilot 与标准 MCP Server**：
  - 双引擎元数据存储（默认 SQLite3 WAL，可通过 `REPORT_META_DB_URL` 切至 PostgreSQL / MySQL 集群 + 分布式调度锁）、Protomaps `.pmtiles` 离线地图包管理、RBAC/ACL/RLS、SSRF 防护、OIDC/企微/钉钉/飞书 SSO、全局浮动 AI Copilot 与 HTTP/STDIO 双模 MCP Server（详见 `docs/integrations/`）；
  - 三套工程主题 + 简体中文（`zh-CN`）/ English（`en-US`）/ Русский（`ru-RU`）实时切换；内置 **13 章 61 节 145 张真机实景配图**全离线 **A4 打印版**使用说明书（`/help`，默认标准 A4 纵向 210mm × 297mm 纸面版式，带内容指纹极速缓存，支持一键「打印本节」「打印全书 A4」、下载离线单文件 HTML 与零越界矢量 A4 PDF）。

## 快速启动与部署

> 运行环境要求：**Python 3.11**（推荐使用项目独立 `.venv` 虚拟环境，避免影响系统其他 Python 服务）。

```bash
# 1. 使用 Python 3.11 创建并启用项目虚拟环境（Windows PowerShell 示例）
D:\Python\Python311\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py

# 2. 容器部署（内置 python:3.11-slim）
docker compose up -d --build

# 3. 打包单文件便携版（需安装 pyinstaller）
.\.venv\Scripts\python.exe scripts/build_portable.py

# 4. 运行全量自动化测试（127+ 项）
.\.venv\Scripts\python.exe -m pytest -q

# 5. 校验前端 ES Module 导入闭环并生成生产 GZip 清单
.\.venv\Scripts\python.exe scripts/build_frontend.py

# 6. 启动标准 MCP Server（供 Claude Code / Antigravity / Cursor 直连）
.\.venv\Scripts\python.exe scripts/run_mcp.py

# 7. 按需安装外部数据库/时序/实时驱动
.\.venv\Scripts\python.exe -m pip install -e ".[pg,mysql,timeseries,nosql]"
```

默认访问：`http://127.0.0.1:18085`（使用说明书：`http://127.0.0.1:18085/help`，默认演示账号：`admin / admin123`、`viewer / viewer123`）。
