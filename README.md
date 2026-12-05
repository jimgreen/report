# Report v24.6

> 基于 **Python + FastAPI + SQLite3** 的全离线企业级 **报表 · BI 大屏 · 动态文档 · 快速建站** 四端一体化设计平台，内置 **DeepSeek V3/R1 专业 AI 控制台（≥50 人真并发隔离 + CV v2/VLM 独立视觉通道三端识图解构）**、**开包即用双轨离线快速建站（30 秒小白向导 + 门户区块页 + 安全加固全栈发布包）**、**126 种开源高评价可视化组件（TradingView / echarts-stat / Dagre / SCADA / HLS）**、**类 Excel/Word 深度高保真表单与文档编辑器**、**Qt Designer 级大屏编辑器与 7×24 防泄漏运行态** 及 **百倍提速标准 MCP Server v22.3.0（126/126 组件全覆盖）**。  
> 坚持 **零 Java、零 MySQL、零 Node 构建、零外部 CDN**，单命令开箱即用，断网内网完整运行与导出。

---

## 核心指标一览

| 维度 | 当前规模（v24.6） |
|---|---|
| **四大可视化引擎** | 表单设计器（类 Excel） + 大屏设计器（BI/GIS/3D/Qt Designer 级布局与属性编辑/精装皮肤/照片一键建屏/待绑数据批量关联） + 文档设计器（类 Word） + **网站设计器（3 秒快速建站 + Docker 容器化打包）** |
| **全平台组件与装饰体系** | **118+ 类核心注册组件（100% 达标 ≥4 次真实案例覆盖）**（含 v23 7 类精装复合微件） + **16 种纯 SVG 科技装饰与顶栏** + **6 套成套精装皮肤** + **8 大类 151 种三端共享矢量形状** |
| **开箱示范库与行业场景** | **7 套开箱示范库**（81 个语义数据集）× **14 大应用场景** × **185+ 套大屏（含 4 套 v23 旗舰精装示范屏）/ 53 套表单 / 53 套文档 / 6 套示范网站** |
| **专业 AI 控制台与照片解构** | DeepSeek V3/R1 + MCP Agent Harness + **AI 照片一键解构大屏模板**（Pillow 真实 CV 柔化底图/主体裁切/12MB 限流/非阻塞线程池/待绑数据一键批量关联），**实测 60 人真并发 0 冲突** |
| **独立全栈站与跨环境迁移** | 独立站内置 `403` 敏感目录防护、8 线程并发查数、SSRF 防护、可选 `--allow-write` 受控写回、精装皮肤渲染及 `Dockerfile`/`docker-compose.yml`；`.rpkg.zip` 全量涵盖数据源/API/模板/网站/上传资产 |
| **标准 MCP Server** | **v22.3.0**（Streamable HTTP + STDIO）：**16 模块 61 项工具**（同步 7 类 v23 复合微件、6 套精装皮肤与 16 种 SVG 装饰）/ 11 静态资源 / 6 资源模板 / 6 Prompts / 9 项高危二次确认；**连接池 + 异步批量审计 + STDIO 极速冷启，HTTP 1.6~12 ms / STDIO 245 ms 极速响应** |
| **全离线 A4 使用说明书** | **14 章 · 70 节 · 169 张零超宽真机实景图**（支持在线 A4 打印、Base64 离线单文件 HTML、零越界矢量 A4 PDF） |
| **工程质量保障** | **165+ 项全量自动化测试**（含 118 组件覆盖门禁、MCP 性能/强一致审计、独立站安全/容器化/皮肤、迁移包全资产往返、60 人 AI 并发压测与说明书零无图门禁） |

---

## 五大核心特点

1. **极简全离线单进程架构**：后端仅依赖 Python + FastAPI + SQLite3（亦支持切 PostgreSQL/MySQL 集群），前端零 Node 打包、零外部 CDN，全部图表/3D/地图/导出库随包离线按需懒加载，适合政企隔离内网、能源站区与涉密展厅 3 分钟落地。
2. **四端同源一体化闭环**：在数据中心完成一次取数与语义建模，即可同时驱动 **表单报表、BI 大屏、Word/PDF/OFD 动态文档、独立 Web 门户网站**，彻底告别多套工具数据口径打架与交付“最后一公里”手写门户壳层。
3. **全组件 100% ≥4 次真实案例覆盖，极低上手门槛**：内置 7 套开箱示范库（含 `v22_showcase.db`、`spatiotemporal_demo.db`、`energy_demo.db` 等）与 14 大行业场景模板，111 种组件每一种都有 `>= 4` 次真实数据库驱动的成品案例，直接照着改源换字段即可投产。
4. **实用化、真并发的 AI + MCP 全栈操控**：内置全新专业 AI 控制台（支持五向缩放、跟随主画面 14 套主题、历史指令侧栏、独立结果页/分屏、多指令排队与实时 Steer 插入），打通 DeepSeek V3/R1 与 61 个标准 MCP 工具，支持 ≥50 人同时独立交互不串话、不锁库。
5. **高颜值交互与出版级离线交付**：全站统一清晰的多级目录字号阶梯与高密度工程布局；支持在线独立门户 `/site/{code}`、**100% 离线可独立运行 ZIP 发布包**，以及纯 Python 原生导出 **DOCX / WPS / DOC / 矢量中文 PDF / 国家标准 OFD / HTML**。

---

## 实景界面画廊

### 空间地理 GIS 与 3D 立体地图

| MapLibre + Deck.gl + AntV L7 四联 2D/3D GIS 全景 | AntV L7 交通拥堵 3D 峰峦热力与智慧高速流光路网 |
| :---: | :---: |
| ![GIS空间2D/3D全景态势](frontend/manual_assets/v19_gis_panorama.jpg) | ![AntV L7 3D峰峦热力与流光路网](frontend/manual_assets/v19_traffic_l7.jpg) |
| **Deck.gl 分布式风光储 3D 六边形蜂窝与离线矢量 3D 白模** | **Deck.gl 城际 3D OD 飞线走廊与主干道拥堵轨迹态势** |
| ![Deck.gl 3D六边形蜂窝与白模](frontend/manual_assets/step_screen_gis_deck_extra.jpg) | ![Deck.gl 3D OD飞线与轨迹态势](frontend/manual_assets/step_screen_gis_grid_path.jpg) |

### 3D WebGL、拓扑指挥舱与高阶商业图表

| ECharts-GL 3D 柱/曲面/散点 · 拓扑 · 录波 · 甘特 · XY 曲线 | 5G-A 与算力核心网交互拓扑 · 渐变桑基 · 矩形树图指挥中心 |
| :---: | :---: |
| ![3D WebGL与专业引擎](frontend/manual_assets/v22_showcase_3d_xy_bim.jpg) | ![5G-A与算力核心网拓扑指挥中心](frontend/manual_assets/ind_telecom_cmd.jpg) |
| **极地微电网在线监控与保电指挥舱（双轴 · 水球 · 健康矩阵）** | **12 款 Office / ECharts 高阶补缺图表全览实战（智慧交通）** |
| ![极地微电网保电指挥舱](frontend/manual_assets/17_energy_antarctic.jpg) | ![12款Office高阶图表全览](frontend/manual_assets/v22_showcase_office_tr.jpg) |

### 快速建站、Qt 工程交互与 ≥50 人并发 AI 控制台

| 快速建站三栏工作台（14 场景模板 · 0ms 热更新预览） | 独立门户网站双主题换肤（全布局左栏调出 · 离线 ZIP） |
| :---: | :---: |
| ![快速建站三栏工作台](frontend/manual_assets/v22_web_designer_main.jpg) | ![独立门户网站](frontend/manual_assets/v22_web_site_live.jpg) |
| **Qt 专业工程台（向导 · MDI 多子窗 · 树表 · XY 特性曲线）** | **v22.6 专业 AI 控制台（宽窗分屏 · ≥50 人并发隔离）** |
| ![Qt工程控制台](frontend/manual_assets/v22_showcase_qt_pump_ce.jpg) | ![专业AI控制台](frontend/manual_assets/v22_ai_console_dark.jpg) |

---

## 核心功能模块详解

### 一、快速建站与 100% 离线 ZIP 打包发布
- **3 秒按场景一键建站**：内置 **14 大应用场景建站模板库**与 **6 套开箱示范网站**，自动归类场景下的大屏、报表与文档并生成中文化多级目录树（支持角标、默认传参、显隐与 `#node=` URL 深链同步）。
- **柔和多态可拖拽左栏 + 多级字号阶梯 + 全布局三重调出**：
  - 严格执行逐级递减字号阶梯（侧栏标题 `15.5px` > 一级分组 `14.5px` > 二级分组 `13px` > 三级分组 `12px`，叶子节点 `13.5/12.5/11.5/11px` 配柔和竖线引导），支持嵌入/悬浮切换、图标轨与拖拽调宽；
  - **全 12 种布局**（含指挥舱、顶部导航、轮播墙、纯屏 Kiosk）均支持通过 **顶栏高亮 `☰ 目录` 按钮**、**屏幕边缘贴边「☰ 目录 ›」胶囊拉耳** 与快捷键 **`Ctrl+B` / `Alt+M`** 一键随时调出目录（悬浮态 `Esc` 收起，`📌` 一键固定嵌入）。
- **双主题防穿帮与全栈独立发布（v23.4）**：12 套皮肤 + 全量 `themes.css` 同步，顶栏换肤自动重绘大屏、`ScreenRuntime.dispose()` 切页零泄漏；支持在线 `/site/{code}` 即刻上线与 **完整独立全栈网站 ZIP 发布包**（内置 `config/datasources.json` + `config/datasets.json` + `config/api_config.json` + 内嵌 `db/*.db` + 零依赖 `start_site.py` 数据库/REST API 实时查询服务，同时保留离线静态快照双活兜底）。

### 二、专业 BI 大屏、精装皮肤、3D/GIS 与 Qt 工程交互引擎
- **6 套成套精装皮肤 + 16 种纯 SVG 装饰 + 7 类复合微件（v23.0）**：内置深海科技蓝 / 典雅黑金 / 黄绿工业 / 赛博青 / 碳黑琥珀金 / 极简商务白 6 套联动皮肤与 16 种无损纯 SVG 顶栏/角框/3D 全息底座；新增大屏分页导航（`page_nav`）、双向 PK 对比条（`pk_bar`）、尖峰渐变柱（`peak_bar`）、多环仪表盘组（`multi_gauge`）、中心环四象限（`quad_kpi`）、预警滚动流（`alert_feed`）、设备状态灯牌（`device_lamp`）与富状态监控表格（内嵌进度条/迷你圆环/告警灯/涨跌徽章），配套 3 套旗舰行业示范大屏。
- **14 种 2D/3D 空间 GIS 组件**：以 MapLibre GL JS 为底座，融合免费 OpenStreetMap / 离线中国 35 省与全球 177 国矢量兜底 / Protomaps `.pmtiles`，内置 **Deck.gl（8 种）** 与 **AntV L7（6 种）**，直连 GeoJSON / WKT。
- **24 种 ECharts 高阶与 9 款 Office/WPS 补缺图表**：覆盖瀑布增减图（`ec_waterfall`）、KPI 子弹图（`ec_bullet`）、组合双轴、直方帕累托、堆叠百分比柱、水平双向对比条、堆叠面积、嵌套双环、极坐标玉玦、哑铃差值、思维导图、动态排位竞速与 180 天日历热力图，全部支持画布右键无损变形与文档全离线 SVG/PNG 导出。
- **4 款 ECharts-GL 3D WebGL + 5 款专业开源引擎**：3D 地球 / 3D 柱 / 3D 曲面 / 3D 散点 + uPlot 百万点高频录波 / Mermaid 架构流程图 / Cytoscape 交互拓扑 / 交互甘特排程 / 多轨事件时间轴。
- **专业时序曲线（`ts_curve`）与 XY 特性曲线（`xy_curve`）**：支持选中态防误拖、多曲线一次原子批量回写、横表宽行适配器（`v1..v96`、`val1..val24`、`d1..d31` 28/29/30/31 天自然断点）、单行三元组/多行配对双形态包络带越限标红，以及柴发/风机/冷机/水泵成对横表 XY 特性曲线（`p1,o1..pN,oN`）。
- **Qt 专业交互控件与工程机制**：涵盖多列属性树表、旋转旋钮、双滑块、分割菜单按钮、月历排班、双列穿梭框、属性键值表、底部状态栏、手风琴抽屉、可停靠面板、多步向导与多子窗工作区（MDI），支持 `F4` 信号槽连线、状态机安全联锁、动作中心快捷键、输入掩码校验与前端代理筛选。
- **8 大类 151 种三端共享矢量形状**：大屏/表单左栏 **6 列高密度小图标懒渲染面板**（`24px` 按钮 / `15×13px` 图标），文档 Ribbon **8 列紧凑浮窗**与右键「更改形状 (151种)」，DOCX 原生 `<wps:wsp>` 可编辑形状与 PDF 真矢量导出。

### 三、类 Excel 表单设计器与类 Word 文档设计器
- **类 Excel 表格报表设计器**：右键集成悬浮工具栏、250+ 行窗口化虚拟滚动、二级分组小计、交叉透视、条件图标集、安全沙箱 Python 公式（`=PY(...)` / `=PY:`）、票据套打（`=RMBUPPER()` / 离线 Code128 与 QR 二维码）、单元格内嵌组件跨格拖拽迁移及主子表在线填报事务写回/撤销。
- **类 Word 动态文档设计器**：支持 `.docx` / `.wps` 红头母版无损注入、四大上下文顶栏自动显隐（表设计/表布局/图片格式/图形格式）、Word 级静态表体系（自由拖拽、拆分单元格、二/三分斜线表头、A1 公式），纯 Python 原生导出 **DOCX / WPS / DOC / 矢量中文 PDF / 国家标准 OFD（GB/T 33190-2016）/ HTML**。

### 四、多源数据中心、时序高频采集、NL2SQL 与边缘断网同步
- **26 类数据源 + 7 套开箱示范库（81 个语义数据集）**：支持主流关系库、DuckDB、TDengine / InfluxDB v2 / ClickHouse、WebSocket / MQTT、REST API 与 Excel/CSV 本地建表；支持跨库联邦 JOIN、可视化 Query Builder、动态时间变量与物化缓存。
- **自然语言建模与边缘断网同步**：NL2SQL 安全只读取数试跑并一键生成「数据集 + 表单 + 大屏 + 文档」草稿包；内置 WAL Outbox 断网缓存队列、SHA-256 幂等校验、在线/断网切换演练、冲突裁决与 Cron 定时补传。

### 五、专业 AI 控制台（≥50 人并发隔离 + 照片一键解构）与标准 MCP Server v22.3.0
- **AI 照片一键解构大屏模板（v23.2）**：在 AI 控制台上传或 `Ctrl+V` 粘贴任意大屏效果图/现场照片，一键自动拆解为**底图/背景样式**（柔化氛围底图 / 原图透底参照 / 纯皮肤底纹）+ **原图视觉主体羽化裁切图层** + **系列透明/玻璃态可编辑可视化组件**（保留演示初值、单位、主色与真实导航项），自动加载进大屏设计器并通过「待绑数据」角标点击直达业务数据集关联。
- **专业 AI 控制台窗口**：支持五向自由缩放/最大化、100% 跟随主画面 14 套主题实时换肤、左侧历史指令栏（嵌入/悬浮/调宽/筛选/二次确认删除）、日志/独立结果页/宽窗分屏、多指令自动排队与 **`↳ 插入当前`（Steer）实时纠偏**、协作中止及高危 MCP 工具人工审批卡。
- **≥50 人真并发隔离后端**：原生适配 DeepSeek V3 / R1（R1 自适应 ≥90s 超时与 ≥4096 `max_tokens`）及 Ollama，采用 `async` 非阻塞 SSE 桥接、**96 并发执行池 / 2048 活跃会话 / 128 HTTP 连接池**、物理隔离独立历史库 `data/ai_history.db`（WAL + 写锁）与 `client_id` 强会话隔离，实测 60 人真并发零串话、零锁库。
- **全功能标准 MCP Server v22.3.0**：支持 **Streamable HTTP**（`/mcp`、`/api/mcp`）与 STDIO 双模，封装 **16 模块 61 项 `<module>_<action>` 工具**（含 9 个 `website_*` 建站工具与 2 个 `widget_*` 目录工具）、11 静态资源、6 资源模板、6 Prompts 及 9 项高危写库/控机/删站二次确认护栏，详见 [MCP 接入指南](docs/integrations/mcp/README.md)。

### 六、企业级治理、四端自适应与 A4 离线说明书
- **一次开发四端自适应**：PC 工作台 / 移动 H5 单列流式卡片 / 1080P-4K 大屏墙无框铺满 / 企业独立门户网站。
- **安全与多语主题**：RBAC/ACL/RLS、SSRF 防护、OIDC/企微/钉钉/飞书 SSO、历史版本 Diff 回滚、**`.rpkg.zip` 跨环境迁移包（同步导出/导入数据源数据库连接、AI 与系统 API 配置，支持完整密钥或脱敏双模式）**、14 套主题体系、简体中文（`zh-CN`）/ English（`en-US`）/ Русский（`ru-RU`）实时切换；内置 **14 章 70 节 169 张零超宽实景图 A4 打印版说明书**（`/help`）。

---

## 快速启动与部署

> 运行环境要求：**Python 3.11+**（推荐使用 Python 3.11 独立 `.venv` 虚拟环境，避免影响系统其他 Python 服务）。

```bash
# 1. 使用 Python 3.11 创建并启用项目虚拟环境（Windows PowerShell 示例）
D:\Python\Python311\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py

# 2. 容器部署（内置 python:3.11-slim）
docker compose up -d --build

# 3. 打包单文件便携版（需安装 pyinstaller）
.\.venv\Scripts\python.exe scripts/build_portable.py

# 4. 运行全量自动化测试（157 项）
.\.venv\Scripts\python.exe -m pytest -q

# 5. 校验前端 ES Module 导入闭环并生成生产 GZip 清单
.\.venv\Scripts\python.exe scripts/build_frontend.py

# 6. 启动标准 MCP Server（推荐 Streamable HTTP：http://127.0.0.1:18085/mcp，或本地 STDIO / HTTP 桥接）
.\.venv\Scripts\python.exe scripts/run_mcp.py --url http://127.0.0.1:18085/mcp

# 7. 按需安装外部数据库/时序/实时驱动
.\.venv\Scripts\python.exe -m pip install -e ".[pg,mysql,timeseries,nosql]"
```

- **默认访问**：`http://127.0.0.1:18085`
- **A4 使用说明书**：`http://127.0.0.1:18085/help`
- **示范独立网站**：`http://127.0.0.1:18085/site/site_general_bi`（及 `site_power_grid`、`site_city_energy`、`site_zero_carbon`、`site_microgrid`、`site_exhibition_wall`）
- **默认演示账号**：`admin / admin123`、`viewer / viewer123`
