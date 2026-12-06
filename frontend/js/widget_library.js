/**
 * 全平台公用可视化组件库（Report Universal Widget Library）：
 * - 从大屏设计器提取的 20 种全离线通用组件单一真源（Single Source of Truth）
 * - 同时供大屏设计器、表单设计器、文档设计器定义、调用、渲染与运行预览
 * - 提供 大屏 <-> 表单 <-> 文档 三向无损结构转换，支撑跨模板与跨模块自由复制粘贴
 */

import { t } from "./i18n.js";
import { DOC_SHAPE_GROUPS, DOC_SHAPE_FLAT, getShapeMeta, renderDocShapeSvg } from "./doc_shapes.js";

/** 大屏 / 通用组件剪贴板协议标记（与 REPORT_DOC_V1 / REPORT_RPT_V1 协同） */
export const TH_CLIP_BI_TAG = "REPORT_BI_V1";

/** 20 种全平台公用组件元数据清单 */
export const UNIVERSAL_WIDGET_LIBRARY = [
  { type: "title", labelKey: "bi.w.title", fallback: "标题栏", w: 600, h: 42, height: 64, needsData: false },
  { type: "kpi", labelKey: "bi.w.kpi", fallback: "KPI 翻牌器", w: 280, h: 88, height: 120, needsData: true },
  { type: "line", labelKey: "bi.w.line", fallback: "折线图", w: 480, h: 260, height: 220, needsData: true },
  { type: "bar", labelKey: "bi.w.bar", fallback: "柱状图", w: 380, h: 260, height: 220, needsData: true },
  { type: "pie", labelKey: "bi.w.pie", fallback: "环形/饼图", w: 340, h: 260, height: 220, needsData: true },
  { type: "gauge", labelKey: "bi.w.gauge", fallback: "仪表盘", w: 260, h: 260, height: 210, needsData: true },
  { type: "radar", labelKey: "bi.w.radar", fallback: "雷达图", w: 340, h: 260, height: 220, needsData: true },
  { type: "table", labelKey: "bi.w.table", fallback: "滚屏表格", w: 560, h: 260, height: 220, needsData: true },
  { type: "funnel", labelKey: "bi.w.funnel", fallback: "转化漏斗", w: 380, h: 270, height: 220, needsData: true },
  { type: "scatter", labelKey: "bi.w.scatter", fallback: "气泡散点", w: 400, h: 270, height: 220, needsData: true },
  { type: "liquid", labelKey: "bi.w.liquid", fallback: "波浪水球", w: 230, h: 250, height: 200, needsData: true },
  { type: "wordcloud", labelKey: "bi.w.wordcloud", fallback: "权重词云", w: 380, h: 260, height: 200, needsData: true },
  { type: "progress", labelKey: "bi.w.progress", fallback: "进度排行", w: 360, h: 260, height: 210, needsData: true },
  { type: "map", labelKey: "bi.w.map", fallback: "飞线地图", w: 400, h: 270, height: 250, needsData: true },
  { type: "clock", labelKey: "bi.w.clock", fallback: "实时时钟", w: 190, h: 42, height: 96, needsData: false },
  { type: "marquee", labelKey: "bi.w.marquee", fallback: "跑马灯", w: 340, h: 42, height: 64, needsData: false },
  { type: "filter", labelKey: "bi.w.filter", fallback: "联动筛选", w: 210, h: 42, height: 64, needsData: true },
  { type: "image", labelKey: "bi.w.image", fallback: "图片/Logo", w: 260, h: 160, height: 180, needsData: false },
  { type: "iframe", labelKey: "bi.w.iframe", fallback: "Iframe 嵌入", w: 420, h: 260, height: 240, needsData: false },
  { type: "status", labelKey: "bi.w.status", fallback: "状态指示灯", w: 320, h: 120, height: 130, needsData: true },
  { type: "combo", labelKey: "bi.w.combo", fallback: "柱折双轴图", w: 460, h: 270, height: 230, needsData: true },
  { type: "carousel_card", labelKey: "bi.w.carouselCard", fallback: "轮播指标卡", w: 340, h: 200, height: 180, needsData: true },
  { type: "ts_curve", labelKey: "bi.w.tsCurve", fallback: "时间序列曲线", w: 620, h: 320, height: 280, needsData: true },
  { type: "xy_curve", labelKey: "bi.w.xyCurve", fallback: "XY 特性曲线", w: 540, h: 300, height: 260, needsData: true },
  // v23.0 大屏精装复合与高颜值业务微件 (7)
  { type: "page_nav", labelKey: "bi.w.pageNav", fallback: "大屏分页导航", w: 460, h: 46, height: 52, needsData: false, group: "screen_pro" },
  { type: "pk_bar", labelKey: "bi.w.pkBar", fallback: "双向PK对比条", w: 440, h: 250, height: 220, needsData: true, group: "screen_pro" },
  { type: "peak_bar", labelKey: "bi.w.peakBar", fallback: "尖峰渐变柱图", w: 440, h: 250, height: 220, needsData: true, group: "screen_pro" },
  { type: "multi_gauge", labelKey: "bi.w.multiGauge", fallback: "多环仪表盘组", w: 440, h: 220, height: 200, needsData: true, group: "screen_pro" },
  { type: "quad_kpi", labelKey: "bi.w.quadKpi", fallback: "中心环四象限卡", w: 460, h: 260, height: 230, needsData: true, group: "screen_pro" },
  { type: "alert_feed", labelKey: "bi.w.alertFeed", fallback: "预警事件滚动卡", w: 420, h: 240, height: 220, needsData: true, group: "screen_pro" },
  { type: "device_lamp", labelKey: "bi.w.deviceLamp", fallback: "设备状态灯牌", w: 380, h: 230, height: 210, needsData: true, group: "screen_pro" },
  // 12 种离线 Apache ECharts 炫酷高阶可视化控件
  { type: "ec_sankey", labelKey: "bi.w.ecSankey", fallback: "桑基流向图", w: 460, h: 280, height: 240, needsData: true },
  { type: "ec_sunburst", labelKey: "bi.w.ecSunburst", fallback: "旭日钻取图", w: 360, h: 280, height: 240, needsData: true },
  { type: "ec_treemap", labelKey: "bi.w.ecTreemap", fallback: "矩形树图", w: 440, h: 270, height: 230, needsData: true },
  { type: "ec_heatmap", labelKey: "bi.w.ecHeatmap", fallback: "热力矩阵图", w: 480, h: 270, height: 230, needsData: true },
  { type: "ec_graph", labelKey: "bi.w.ecGraph", fallback: "关系拓扑图", w: 460, h: 290, height: 250, needsData: true },
  { type: "ec_polar", labelKey: "bi.w.ecPolar", fallback: "极坐标玫瑰", w: 360, h: 280, height: 240, needsData: true },
  { type: "ec_boxplot", labelKey: "bi.w.ecBoxplot", fallback: "盒须分位图", w: 440, h: 270, height: 230, needsData: true },
  { type: "ec_candlestick", labelKey: "bi.w.ecCandlestick", fallback: "波动区间K线", w: 460, h: 270, height: 230, needsData: true },
  { type: "ec_pictorial", labelKey: "bi.w.ecPictorial", fallback: "象形电池柱", w: 440, h: 260, height: 220, needsData: true },
  { type: "ec_parallel", labelKey: "bi.w.ecParallel", fallback: "平行多维图", w: 500, h: 270, height: 230, needsData: true },
  { type: "ec_themeriver", labelKey: "bi.w.ecThemeRiver", fallback: "主题河流图", w: 500, h: 270, height: 230, needsData: true },
  { type: "ec_effect_scatter", labelKey: "bi.w.ecEffectScatter", fallback: "涟漪气泡图", w: 460, h: 280, height: 240, needsData: true },
  { type: "ec_waterfall", labelKey: "bi.w.ecWaterfall", fallback: "瀑布增减图", w: 460, h: 260, height: 220, needsData: true },
  { type: "ec_calendar_heat", labelKey: "bi.w.ecCalendarHeat", fallback: "年度日历热力图", w: 520, h: 220, height: 200, needsData: true },
  { type: "ec_bullet", labelKey: "bi.w.ecBullet", fallback: "目标达成子弹图", w: 440, h: 240, height: 210, needsData: true },
  // v21.3 Excel / WPS 补缺高颜值三端共享图表 (9)
  { type: "ec_histogram_pareto", labelKey: "bi.w.ecHistPareto", fallback: "直方帕累托图", w: 480, h: 260, height: 220, needsData: true },
  { type: "ec_stacked_bar", labelKey: "bi.w.ecStackedBar", fallback: "堆叠百分比柱图", w: 460, h: 260, height: 220, needsData: true },
  { type: "ec_hbar", labelKey: "bi.w.ecHbar", fallback: "水平双向对比条", w: 460, h: 260, height: 220, needsData: true },
  { type: "ec_area_stack", labelKey: "bi.w.ecAreaStack", fallback: "堆叠面积演进图", w: 480, h: 260, height: 220, needsData: true },
  { type: "ec_nested_pie", labelKey: "bi.w.ecNestedPie", fallback: "子母嵌套双环图", w: 380, h: 270, height: 230, needsData: true },
  { type: "ec_radial_bar", labelKey: "bi.w.ecRadialBar", fallback: "极坐标玉玦图", w: 360, h: 270, height: 230, needsData: true },
  { type: "ec_dumbbell", labelKey: "bi.w.ecDumbbell", fallback: "哑铃差值对比图", w: 460, h: 250, height: 220, needsData: true },
  { type: "ec_mindmap", labelKey: "bi.w.ecMindmap", fallback: "思维导图组织树", w: 520, h: 290, height: 250, needsData: true },
  { type: "ec_race_bar", labelKey: "bi.w.ecRaceBar", fallback: "动态排位图表", w: 500, h: 280, height: 240, needsData: true },
  // v24.1 开源统计与关系分析扩展图表 (4)
  { type: "ec_regression", labelKey: "bi.w.ecRegression", fallback: "回归聚类统计", w: 460, h: 270, height: 230, needsData: true },
  { type: "ec_chord", labelKey: "bi.w.ecChord", fallback: "关系流向弦图", w: 420, h: 280, height: 240, needsData: true },
  { type: "ec_violin", labelKey: "bi.w.ecViolin", fallback: "小提琴分布图", w: 460, h: 270, height: 230, needsData: true },
  { type: "ec_matrix_corr", labelKey: "bi.w.ecMatrixCorr", fallback: "相关性热力矩阵", w: 440, h: 280, height: 240, needsData: true },
  // v18.0 Qt Signal-Slot 交互控件与实时值标签 (15)
  { type: "ctrl_label", labelKey: "bi.w.ctrlLabel", fallback: "实时值标签", w: 280, h: 68, height: 80, needsData: false, group: "interactive" },
  { type: "ctrl_select", labelKey: "bi.w.ctrlSelect", fallback: "下拉列表", w: 220, h: 40, height: 48, needsData: false, group: "interactive" },
  { type: "ctrl_date", labelKey: "bi.w.ctrlDate", fallback: "日期选择器", w: 180, h: 40, height: 48, needsData: false, group: "interactive" },
  { type: "ctrl_time", labelKey: "bi.w.ctrlTime", fallback: "时刻选择器", w: 150, h: 40, height: 48, needsData: false, group: "interactive" },
  { type: "ctrl_tree", labelKey: "bi.w.ctrlTree", fallback: "多级列表树", w: 240, h: 280, height: 260, needsData: false, group: "interactive" },
  { type: "ctrl_input", labelKey: "bi.w.ctrlInput", fallback: "单行输入", w: 220, h: 38, height: 46, needsData: false, group: "interactive" },
  { type: "ctrl_textarea", labelKey: "bi.w.ctrlTextarea", fallback: "多行文本", w: 280, h: 120, height: 120, needsData: false, group: "interactive" },
  { type: "ctrl_checkbox", labelKey: "bi.w.ctrlCheckbox", fallback: "复选框", w: 180, h: 36, height: 42, needsData: false, group: "interactive" },
  { type: "ctrl_button", labelKey: "bi.w.ctrlButton", fallback: "命令按钮", w: 150, h: 38, height: 44, needsData: false, group: "interactive" },
  { type: "ctrl_switch", labelKey: "bi.w.ctrlSwitch", fallback: "拨动开关", w: 140, h: 36, height: 42, needsData: false, group: "interactive" },
  { type: "ctrl_slider", labelKey: "bi.w.ctrlSlider", fallback: "数值滑块", w: 230, h: 42, height: 48, needsData: false, group: "interactive" },
  { type: "ctrl_radio", labelKey: "bi.w.ctrlRadio", fallback: "分段单选", w: 260, h: 38, height: 46, needsData: false, group: "interactive" },
  { type: "ctrl_tabs", labelKey: "bi.w.ctrlTabs", fallback: "页签条", w: 300, h: 38, height: 44, needsData: false, group: "interactive" },
  { type: "ctrl_timer", labelKey: "bi.w.ctrlTimer", fallback: "定时器", w: 180, h: 36, height: 42, needsData: false, group: "interactive" },
  { type: "ctrl_log", labelKey: "bi.w.ctrlLog", fallback: "指令回显终端", w: 420, h: 220, height: 200, needsData: false, group: "interactive" },
  // v18.1 扩展 Qt / 工控交互控件 (5)
  { type: "ctrl_spinbox", labelKey: "bi.w.ctrlSpinbox", fallback: "数值微调", w: 190, h: 40, height: 46, needsData: false, group: "interactive" },
  { type: "ctrl_progress_bar", labelKey: "bi.w.ctrlProgressBar", fallback: "进度负荷条", w: 280, h: 52, height: 58, needsData: false, group: "interactive" },
  { type: "ctrl_led", labelKey: "bi.w.ctrlLed", fallback: "状态信号灯", w: 170, h: 48, height: 52, needsData: false, group: "interactive" },
  { type: "ctrl_lcd", labelKey: "bi.w.ctrlLcd", fallback: "数码管屏", w: 240, h: 74, height: 84, needsData: false, group: "interactive" },
  { type: "ctrl_date_range", labelKey: "bi.w.ctrlDateRange", fallback: "快捷时间范围", w: 360, h: 40, height: 46, needsData: false, group: "interactive" },
  // v21.0 P0/P1/P2 Qt 专业交互控件 (8)
  { type: "ctrl_tree_table", labelKey: "bi.w.ctrlTreeTable", fallback: "多列属性树表", w: 520, h: 280, height: 260, needsData: true, group: "interactive" },
  { type: "ctrl_split_button", labelKey: "bi.w.ctrlSplitButton", fallback: "分割菜单按钮", w: 180, h: 38, height: 44, needsData: false, group: "interactive" },
  { type: "ctrl_status_bar", labelKey: "bi.w.ctrlStatusBar", fallback: "底部状态栏", w: 900, h: 34, height: 38, needsData: false, group: "interactive" },
  { type: "ctrl_dial", labelKey: "bi.w.ctrlDial", fallback: "旋转刻度旋钮", w: 160, h: 160, height: 160, needsData: false, group: "interactive" },
  { type: "ctrl_range_slider", labelKey: "bi.w.ctrlRangeSlider", fallback: "双滑块区间条", w: 280, h: 48, height: 54, needsData: false, group: "interactive" },
  { type: "ctrl_calendar", labelKey: "bi.w.ctrlCalendar", fallback: "月历排班面板", w: 310, h: 280, height: 260, needsData: true, group: "interactive" },
  { type: "ctrl_transfer", labelKey: "bi.w.ctrlTransfer", fallback: "双列穿梭框", w: 440, h: 240, height: 230, needsData: true, group: "interactive" },
  { type: "ctrl_prop_table", labelKey: "bi.w.ctrlPropTable", fallback: "属性键值表", w: 360, h: 260, height: 250, needsData: true, group: "interactive" },
  // v18.0 + v18.1 + v21.0 Qt 容器与布局类组件 (11)
  { type: "ctrl_tab_container", labelKey: "bi.w.ctrlTabContainer", fallback: "页签容器", w: 560, h: 340, height: 320, needsData: false, group: "container" },
  { type: "ctrl_group_box", labelKey: "bi.w.ctrlGroupBox", fallback: "分组框", w: 300, h: 240, height: 220, needsData: false, group: "container" },
  { type: "ctrl_stack_container", labelKey: "bi.w.ctrlStackContainer", fallback: "堆叠容器", w: 520, h: 320, height: 300, needsData: false, group: "container" },
  { type: "ctrl_dialog", labelKey: "bi.w.ctrlDialog", fallback: "模态弹窗", w: 480, h: 260, height: 240, needsData: false, group: "container" },
  { type: "ctrl_layout_box", labelKey: "bi.w.ctrlLayoutBox", fallback: "弹性布局", w: 460, h: 240, height: 220, needsData: false, group: "container" },
  { type: "ctrl_splitter", labelKey: "bi.w.ctrlSplitter", fallback: "分割容器", w: 620, h: 320, height: 300, needsData: false, group: "container" },
  { type: "ctrl_scroll_area", labelKey: "bi.w.ctrlScrollArea", fallback: "滚动区域", w: 360, h: 280, height: 260, needsData: false, group: "container" },
  { type: "ctrl_toolbox", labelKey: "bi.w.ctrlToolBox", fallback: "手风琴抽屉", w: 340, h: 320, height: 300, needsData: false, group: "container" },
  { type: "ctrl_dock", labelKey: "bi.w.ctrlDock", fallback: "可停靠面板", w: 360, h: 300, height: 280, needsData: false, group: "container" },
  { type: "ctrl_wizard", labelKey: "bi.w.ctrlWizard", fallback: "多步向导", w: 560, h: 340, height: 320, needsData: false, group: "container" },
  { type: "ctrl_mdi", labelKey: "bi.w.ctrlMdi", fallback: "多子窗工作区", w: 720, h: 420, height: 380, needsData: false, group: "container" },
  // v19.0 Deck.gl + MapLibre 2D/3D 空间地图组件 (8)
  { type: "geo_point_2d", labelKey: "bi.w.geoPoint2d", fallback: "地图散点气泡 (2D)", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_column_3d", labelKey: "bi.w.geoColumn3d", fallback: "3D 空间柱状图", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_hex_3d", labelKey: "bi.w.geoHex3d", fallback: "3D 蜂窝聚合图", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_heatmap", labelKey: "bi.w.geoHeatmap", fallback: "地图热力图", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_arc_3d", labelKey: "bi.w.geoArc3d", fallback: "3D 空间飞线/OD", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_path_line", labelKey: "bi.w.geoPathLine", fallback: "地图轨迹/管网线", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_polygon_3d", labelKey: "bi.w.geoPolygon3d", fallback: "2D/3D 区域面/白模", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  { type: "geo_grid_3d", labelKey: "bi.w.geoGrid3d", fallback: "3D 栅格矩阵图", w: 540, h: 320, height: 280, needsData: true, group: "geo_deck" },
  // v19.0 AntV L7 地理可视化系列 (6)
  { type: "l7_point_bubble", labelKey: "bi.w.l7PointBubble", fallback: "L7 呼吸气泡点图", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  { type: "l7_point_3d", labelKey: "bi.w.l7Point3d", fallback: "L7 3D 立体柱点图", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  { type: "l7_heatmap_3d", labelKey: "bi.w.l7Heatmap3d", fallback: "L7 3D 峰峦热力图", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  { type: "l7_line_arc", labelKey: "bi.w.l7LineArc", fallback: "L7 动效飞线图", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  { type: "l7_line_path", labelKey: "bi.w.l7LinePath", fallback: "L7 路径流光图", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  { type: "l7_polygon_3d", labelKey: "bi.w.l7Polygon3d", fallback: "L7 3D 区域拔高面", w: 540, h: 320, height: 280, needsData: true, group: "geo_l7" },
  // v21.1 ECharts-GL 3D WebGL 引擎 (4)
  { type: "gl_bar3d", labelKey: "bi.w.glBar3d", fallback: "3D 立体柱状矩阵", w: 480, h: 300, height: 260, needsData: true, group: "viz_3d" },
  { type: "gl_surface3d", labelKey: "bi.w.glSurface3d", fallback: "3D 连续曲面场", w: 480, h: 300, height: 260, needsData: true, group: "viz_3d" },
  { type: "gl_scatter3d", labelKey: "bi.w.glScatter3d", fallback: "3D 空间散点气泡", w: 480, h: 300, height: 260, needsData: true, group: "viz_3d" },
  { type: "gl_globe", labelKey: "bi.w.glGlobe", fallback: "3D 科技地球飞线", w: 500, h: 340, height: 300, needsData: false, group: "viz_3d" },
  // v21.1 专业开源可视化与排程引擎 (5)
  { type: "viz_uplot_scope", labelKey: "bi.w.vizUplotScope", fallback: "uPlot 高频示波图", w: 560, h: 260, height: 230, needsData: true, group: "viz_pro" },
  { type: "viz_mermaid", labelKey: "bi.w.vizMermaid", fallback: "Mermaid 架构流程图", w: 520, h: 280, height: 250, needsData: false, group: "viz_pro" },
  { type: "viz_cyto_topo", labelKey: "bi.w.vizCytoTopo", fallback: "Cytoscape 交互拓扑", w: 520, h: 300, height: 270, needsData: true, group: "viz_pro" },
  { type: "viz_gantt", labelKey: "bi.w.vizGantt", fallback: "交互式甘特排程图", w: 560, h: 260, height: 240, needsData: true, group: "viz_pro" },
  { type: "viz_timeline", labelKey: "bi.w.vizTimeline", fallback: "多轨事件时间轴", w: 560, h: 240, height: 220, needsData: true, group: "viz_pro" },
  // v24.1 顶尖开源行情 / SCADA 组态 / 透视迷你图 / 视频监控流 (4)
  { type: "viz_tv_chart", labelKey: "bi.w.vizTvChart", fallback: "行情时序图 (TV)", w: 500, h: 270, height: 240, needsData: true, group: "viz_pro" },
  { type: "scada_flow", labelKey: "bi.w.scadaFlow", fallback: "SCADA工艺组态", w: 560, h: 300, height: 260, needsData: true, group: "viz_pro" },
  { type: "pivot_spark", labelKey: "bi.w.pivotSpark", fallback: "透视迷你图矩阵", w: 540, h: 280, height: 240, needsData: true, group: "viz_pro" },
  { type: "viz_hls_video", labelKey: "bi.w.vizHlsVideo", fallback: "视频监控流(HLS)", w: 460, h: 280, height: 240, needsData: false, group: "viz_pro" },
  // v21.3 全平台三端共享标准矢量形状（8 大类 151 种）
  { type: "shape", labelKey: "bi.w.shape", fallback: "矢量形状", w: 180, h: 90, height: 110, needsData: false, group: "shapes" },
];

/** v18.0 + v18.1 + v21.0 Qt 容器组件类型集合 */
export const CONTAINER_WIDGET_TYPES = new Set([
  "ctrl_tab_container",
  "ctrl_group_box",
  "ctrl_stack_container",
  "ctrl_dialog",
  "ctrl_layout_box",
  "ctrl_splitter",
  "ctrl_scroll_area",
  "ctrl_toolbox",
  "ctrl_dock",
  "ctrl_wizard",
  "ctrl_mdi",
]);

/** v18.0 各组件可发射的 Signal 信号元数据（供可视化信号-槽配置器下拉选择） */
export const WIDGET_SIGNALS = {
  ctrl_select: [{ id: "onChange", label: "选项变化" }],
  ctrl_date: [{ id: "onChange", label: "日期变化" }],
  ctrl_time: [{ id: "onChange", label: "时刻变化" }],
  ctrl_tree: [
    { id: "onNodeClick", label: "单击节点" },
    { id: "onNodeDblClick", label: "双击节点" },
  ],
  ctrl_input: [
    { id: "onChange", label: "输入变化" },
    { id: "onEnter", label: "回车提交" },
    { id: "onBlur", label: "失焦完成" },
    { id: "onValidityChange", label: "校验状态变化" },
  ],
  ctrl_textarea: [
    { id: "onChange", label: "文本变化" },
    { id: "onBlur", label: "失焦完成" },
  ],
  ctrl_checkbox: [{ id: "onChange", label: "勾选变化" }],
  ctrl_switch: [{ id: "onToggle", label: "开关切换" }],
  ctrl_slider: [
    { id: "onChange", label: "数值确认" },
    { id: "onInput", label: "拖动变化" },
  ],
  ctrl_radio: [{ id: "onChange", label: "选项切换" }],
  ctrl_tabs: [{ id: "onTabChange", label: "页签切换" }],
  ctrl_button: [{ id: "onClick", label: "点击按钮" }],
  ctrl_timer: [{ id: "onTick", label: "周期触发" }],
  ctrl_spinbox: [{ id: "onChange", label: "数值变化" }],
  ctrl_date_range: [{ id: "onChange", label: "范围变化" }],
  ctrl_progress_bar: [{ id: "onThresholdExceeded", label: "超限告警" }],
  ctrl_led: [{ id: "onClick", label: "点击信号灯" }],
  ctrl_splitter: [{ id: "onResize", label: "比例调整" }],
  ctrl_tab_container: [{ id: "onTabChange", label: "页签切换" }],
  ctrl_group_box: [{ id: "onToggleCollapse", label: "折叠切换" }],
  ctrl_dialog: [
    { id: "onOpen", label: "弹窗打开" },
    { id: "onAccept", label: "确认提交 (Accepted)" },
    { id: "onReject", label: "取消关闭 (Rejected)" },
    { id: "onActionButton", label: "点击自定义按钮" },
    { id: "onClose", label: "弹窗关闭（任意结果）" },
  ],
  xy_curve: [{ id: "onSeriesClick", label: "点击数据点" }],
  ctrl_tree_table: [
    { id: "onNodeClick", label: "单击树行" },
    { id: "onRowAction", label: "行内操作" },
  ],
  ctrl_split_button: [
    { id: "onClick", label: "主按钮点击" },
    { id: "onMenuSelect", label: "下拉菜单项选择" },
  ],
  ctrl_dial: [
    { id: "onInput", label: "旋钮拖动" },
    { id: "onChange", label: "旋钮确认" },
  ],
  ctrl_range_slider: [{ id: "onChange", label: "区间变化" }],
  ctrl_calendar: [{ id: "onDateClick", label: "点击日期" }],
  ctrl_transfer: [{ id: "onChange", label: "已选列表变化" }],
  ctrl_prop_table: [
    { id: "onChange", label: "单项属性修改" },
    { id: "onApply", label: "应用属性变更" },
  ],
  ctrl_toolbox: [{ id: "onTabChange", label: "抽屉切换" }],
  ctrl_dock: [{ id: "onDockChange", label: "停靠位切换" }],
  ctrl_wizard: [
    { id: "onStepChange", label: "步骤切换" },
    { id: "onFinish", label: "向导完成" },
  ],
  ctrl_mdi: [{ id: "onLayoutChange", label: "子窗排版切换" }],
  viz_cyto_topo: [{ id: "onNodeClick", label: "点击拓扑节点" }],
  viz_gantt: [{ id: "onTaskClick", label: "点击甘特任务" }],
  viz_timeline: [{ id: "onEventClick", label: "点击时间轴事件" }],
  viz_tv_chart: [{ id: "onSeriesClick", label: "点击行情数据点" }],
  scada_flow: [{ id: "onNodeClick", label: "点击工艺设备节点" }],
  pivot_spark: [{ id: "onRowClick", label: "点击透视指标行" }],
  ec_regression: [{ id: "onSeriesClick", label: "点击回归样本点" }],
  ec_chord: [{ id: "onSeriesClick", label: "点击弦图关系节点" }],
  ec_violin: [{ id: "onSeriesClick", label: "点击分布组" }],
  ec_matrix_corr: [{ id: "onSeriesClick", label: "点击相关性单元" }],
  gl_bar3d: [{ id: "onSeriesClick", label: "点击3D柱体" }],
  ec_waterfall: [{ id: "onSeriesClick", label: "点击瀑布项" }],
  ec_bullet: [{ id: "onSeriesClick", label: "点击子弹项" }],
  table: [
    { id: "onCellClick", label: "单击单元格" },
    { id: "onCellDblClick", label: "双击单元格" },
    { id: "onRowClick", label: "单击行" },
    { id: "onRowDblClick", label: "双击行" },
    { id: "onDataWriteback", label: "回写完成" },
  ],
  _chart: [
    { id: "onSeriesClick", label: "点击数据项" },
    { id: "onCurveDragEnd", label: "曲线拖拽结束" },
    { id: "onDataWriteback", label: "回写完成" },
  ],
  ts_curve: [
    { id: "onTimeRangeChange", label: "时间窗切换" },
    { id: "onCurveDragEnd", label: "曲线拖拽结束" },
    { id: "onDataWriteback", label: "回写完成" },
  ],
  __var__: [
    { id: "onVarChange", label: "内存变量变更" },
  ],
  __page__: [
    { id: "onPageEnter", label: "进入子页时" },
  ],
};

/** v18.0 可用的 Slot 响应槽动作清单 */
export const SLOT_ACTIONS = [
  { id: "set_widget_value", label: "传值刷新组件" },
  { id: "set_var", label: "更新内存变量（赋值/运算）" },
  { id: "batch_set_var", label: "批量更新内存变量" },
  { id: "reset_vars", label: "重置内存变量为初值" },
  { id: "refresh_widget", label: "刷新目标数据" },
  { id: "switch_tab", label: "切换容器页签" },
  { id: "switch_screen_page", label: "切换大屏子页（可传参）" },
  { id: "page_back", label: "返回上一子页" },
  { id: "call_page", label: "跨页调用与传参" },
  { id: "open_dialog", label: "打开弹窗容器" },
  { id: "close_dialog", label: "关闭弹窗容器（可提交/取消）" },
  { id: "confirm_branch", label: "确认/取消双分支弹窗" },
  { id: "set_widget_state", label: "显隐与启禁用" },
  { id: "exec_command", label: "执行受控指令" },
  { id: "db_mutate", label: "写入数据库表" },
  { id: "send_web_message", label: "发送消息" },
  { id: "call_report_py", label: "调用报表测算" },
  { id: "navigate", label: "页面跳转" },
  { id: "switch_state", label: "切换状态机联锁" },
  { id: "exec_action", label: "触发动作中心" },
  { id: "set_action_state", label: "启禁用动作入口" },
  { id: "filter_widget", label: "本地代理筛选" },
];

const WIDGET_META_MAP = new Map(UNIVERSAL_WIDGET_LIBRARY.map((m) => [m.type, m]));

/** 按组件类型获取元数据（兼容 "shape:<shapeId>" 三端共享矢量形状） */
export function getUniversalWidgetMeta(type) {
  if (typeof type === "string" && type.startsWith("shape:")) {
    const sm = getShapeMeta(type.slice(6));
    return { type: "shape", shapeType: sm.id, labelKey: "bi.w.shape", fallback: sm.name, w: sm.defW || 180, h: sm.defH || 90, height: Math.max(96, sm.defH || 96), needsData: false, group: "shapes" };
  }
  return WIDGET_META_MAP.get(type) || UNIVERSAL_WIDGET_LIBRARY[0];
}

/** 获取各组件类型的默认 style 预设（确保插入后立即可见、可用） */
export function getDefaultWidgetStyle(type) {
  if (type === "shape" || (typeof type === "string" && type.startsWith("shape:"))) {
    const stp = typeof type === "string" && type.startsWith("shape:") ? type.slice(6) : "rect";
    return { shapeType: stp, bg: "", borderColor: "#38BDF8", borderWidth: 2, borderStyle: "solid", color: "", text: "", rotate: 0, fontSize: 13 };
  }
  if (type === "title") return { text: "数据监控标题栏", subtitle: "实时运行指标总览", align: "center" };
  if (type === "kpi") return { agg: "sum", unit: "", variant: "standard" };
  if (type === "gauge" || type === "liquid") return { agg: "avg", max: 100, unit: "%", variant: "standard" };
  if (type === "page_nav") return { navStyle: "capsule", align: "center", showIcon: true };
  if (type === "pk_bar") return { leftLabel: "指标A", rightLabel: "指标B", leftColor: "#38BDF8", rightColor: "#F59E0B" };
  if (type === "peak_bar") return { topColor: "#F59E0B", bottomColor: "#2DD4BF", showValue: true };
  if (type === "multi_gauge") return { max: 100, unit: "%", ringCount: 3, showDetail: true };
  if (type === "quad_kpi") return { centerLabel: "核心总量", unit: "" };
  if (type === "alert_feed") return { maxRows: 8, autoScroll: true, showTime: true };
  if (type === "device_lamp") return { maxRows: 6, showRatio: true };
  if (type === "marquee") return { text: "实时数据运行正常 · Report 通用可视化组件" };
  if (type === "filter") return { label: "区域筛选", field: "region", options: ["华东", "华北", "华南", "西南"] };
  if (type === "image") return { url: "", fit: "contain" };
  if (type === "iframe") return { url: "" };
  if (type === "ctrl_label") return { valueMode: "signal", defaultText: "实时值 —", prefix: "", suffix: "", accentColor: "#38BDF8" };
  if (type === "ctrl_select") return { label: "选择项", options: ["华东", "华南", "华北", "西南"], defaultValue: "华东", multiple: false };
  if (type === "ctrl_date") return { label: "日期", defaultValue: new Date().toISOString().slice(0, 10) };
  if (type === "ctrl_time") return { label: "时刻", defaultValue: "09:00:00" };
  if (type === "ctrl_tree") return { nodes: [{ id: "n1", label: "华东片区", value: "华东", children: [{ id: "n1_1", label: "上海主站", value: "华东" }] }, { id: "n2", label: "华南片区", value: "华南", children: [{ id: "n2_1", label: "深圳前海站", value: "华南" }] }] };
  if (type === "ctrl_input") return { placeholder: "请输入文本...", defaultValue: "" };
  if (type === "ctrl_textarea") return { placeholder: "请输入多行文本或参数...", defaultValue: "" };
  if (type === "ctrl_checkbox") return { label: "启用选项", defaultValue: true };
  if (type === "ctrl_button") return { text: "执行操作", variant: "primary" };
  if (type === "ctrl_switch") return { label: "自动模式", defaultValue: true };
  if (type === "ctrl_slider") return { label: "阈值", min: 0, max: 100, step: 5, defaultValue: 75, unit: "%" };
  if (type === "ctrl_radio") return { options: [{ label: "日", value: "day" }, { label: "周", value: "week" }, { label: "月", value: "month" }], defaultValue: "day" };
  if (type === "ctrl_tabs") return { tabs: [{ key: "t1", label: "视图 1" }, { key: "t2", label: "视图 2" }], activeTab: "t1" };
  if (type === "ctrl_timer") return { intervalSec: 5, autoStart: false, label: "周期定时" };
  if (type === "ctrl_log") return { maxLines: 80 };
  if (type === "ctrl_tab_container") return { tabs: [{ key: "tab_1", label: "页签 1" }, { key: "tab_2", label: "页签 2" }], activeTab: "tab_1" };
  if (type === "ctrl_group_box") return { collapsible: true };
  if (type === "ctrl_stack_container") return { tabs: [{ key: "layer_1", label: "视图层 1" }, { key: "layer_2", label: "视图层 2" }], activeTab: "layer_1" };
  if (type === "ctrl_dialog") {
    return {
      width: 480,
      height: 280,
      showFooter: true,
      okText: "确认",
      cancelText: "取消",
      okDanger: false,
      closeOnMask: true,
      extraButtons: [],
    };
  }
  if (type === "ctrl_tree_table") return { groupField: "", labelField: "", actionLabel: "操控", columns: [] };
  if (type === "ctrl_split_button") return { text: "执行下发", variant: "primary", menuItems: [{ value: "dry_run", label: "仅预演校验" }, { value: "commit", label: "下发并固化" }, { value: "broadcast", label: "全站同步下发" }] };
  if (type === "ctrl_status_bar") return { leftText: "系统在线", centerText: "当前状态：{{var._ui_state}}", rightText: "就绪", showClock: true };
  if (type === "ctrl_dial") return { label: "定值", min: 0, max: 100, step: 5, defaultValue: 50, unit: "MW", accentColor: "#38BDF8" };
  if (type === "ctrl_range_slider") return { label: "区间", min: 0, max: 100, step: 1, low: 20, high: 80, unit: "%" };
  if (type === "ctrl_calendar") return { dateField: "", labelField: "" };
  if (type === "ctrl_transfer") return { leftTitle: "待选对象", rightTitle: "已选对象", items: ["1号机组", "2号机组", "3号机组", "储能单元A", "光伏阵列B"], selected: ["1号机组", "储能单元A"] };
  if (type === "ctrl_prop_table") return { fields: [{ key: "rated_mw", label: "额定功率(MW)", type: "number", value: 120 }, { key: "mode", label: "运行模式", type: "select", value: "自动", options: ["自动", "手动", "检修"] }, { key: "agc_on", label: "AGC投运", type: "switch", value: true }] };
  if (type === "ctrl_toolbox") return { tabs: [{ key: "sec_1", label: "运行参数" }, { key: "sec_2", label: "告警阈值" }, { key: "sec_3", label: "联锁策略" }], activeTab: "sec_1" };
  if (type === "ctrl_dock") return { dockSide: "right", collapsed: false, title: "停靠面板" };
  if (type === "ctrl_wizard") return { tabs: [{ key: "step_1", label: "1. 选择对象" }, { key: "step_2", label: "2. 配置参数" }, { key: "step_3", label: "3. 确认执行" }], activeTab: "step_1", finishText: "确认执行" };
  if (type === "ctrl_mdi") return { layoutMode: "tile" };
  if (type === "ts_curve") {
    return {
      granularity: "day",
      displayMode: "area",
      frame: "tech",
      series: [
        { field: "load_mw", title: "系统负荷(MW)", seriesType: "smooth", yAxisIndex: 0, color: "#38BDF8", lineWidth: 2.5, lineStyle: "solid", pointShape: "circle", pointSize: 3.5, pointColor: "#38BDF8", areaFill: true, stack: false, editable: true },
        { field: "plan_mw", title: "调度计划(MW)", seriesType: "line", yAxisIndex: 0, color: "#F59E0B", lineWidth: 2, lineStyle: "dashed", pointShape: "hollow", pointSize: 3.5, pointColor: "#F59E0B", areaFill: false, stack: false, editable: true },
        { field: "price_yuan", title: "实时电价(元)", seriesType: "step", yAxisIndex: 1, color: "#A855F7", lineWidth: 2, lineStyle: "solid", pointShape: "diamond", pointSize: 3.5, pointColor: "#C084FC", areaFill: false, stack: false, editable: false },
      ],
    };
  }
  if (type.startsWith("geo_") || type.startsWith("l7_")) {
    const is3d = ["geo_column_3d", "geo_hex_3d", "geo_arc_3d", "geo_polygon_3d", "geo_grid_3d", "l7_point_3d", "l7_heatmap_3d", "l7_line_arc", "l7_polygon_3d"].includes(type);
    return { basemap: "osm_carto_dark", pitch: is3d ? 45 : 0, extruded: is3d, colorScheme: "cyan_blue", frame: "tech" };
  }
  return {};
}

/** 根据组件类型从可用数据集列表中自动挑选最匹配的默认数据集 */
export function pickDefaultDatasetForWidget(datasets, widgetType) {
  const list = Array.isArray(datasets) ? datasets : [];
  const firstDs = list[0] || null;
  let ds = list.find((d) => d.code === "kpi_monthly") || list.find((d) => d.code === "region_summary") || firstDs;
  if (widgetType === "ts_curve") {
    ds = list.find((d) => d.code === "ts_curve_power") || ds;
  } else if (widgetType === "xy_curve") {
    ds = list.find((d) => /xy|diesel|curve|fuel/i.test(String(d.code || ""))) || ds;
  } else if (["geo_point_2d", "geo_column_3d", "geo_hex_3d", "geo_heatmap", "geo_grid_3d", "l7_point_bubble", "l7_point_3d", "l7_heatmap_3d"].includes(widgetType)) {
    ds = list.find((d) => d.code === "geo_points_sites") || list.find((d) => d.code === "region_geo") || ds;
  } else if (["geo_arc_3d", "geo_path_line", "l7_line_arc", "l7_line_path"].includes(widgetType)) {
    ds = list.find((d) => d.code === "geo_lines_corridor") || ds;
  } else if (["geo_polygon_3d", "l7_polygon_3d"].includes(widgetType)) {
    ds = list.find((d) => d.code === "geo_polygons_zones") || ds;
  } else if (widgetType === "map") ds = list.find((d) => d.code === "region_geo") || ds;
  else if (widgetType === "funnel") ds = list.find((d) => d.code === "funnel_stage") || ds;
  else if (widgetType === "status") ds = list.find((d) => d.code === "device_telemetry") || ds;
  else if (["bar", "pie", "progress", "wordcloud", "filter", "ec_hbar", "ec_stacked_bar", "ec_nested_pie", "ec_radial_bar", "ec_race_bar", "ec_mindmap"].includes(widgetType)) {
    ds = list.find((d) => d.code === "region_summary") || ds;
  } else if (["ec_area_stack", "ec_histogram_pareto", "ec_dumbbell"].includes(widgetType)) {
    ds = list.find((d) => d.code === "kpi_monthly") || ds;
  }
  return ds;
}

/** 34 种全平台组件专属矢量 SVG 图标与分类色系（用于纯图标矩阵 + 悬浮 Tips） */
const WIDGET_SVG_PATHS = {
  title: '<path d="M4 6h16M12 6v12M8 18h8"/>',
  kpi: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 14l3-4 3 2 4-5"/>',
  line: '<path d="M3 19h18M4 15l5-5 4 3 7-8"/>',
  bar: '<path d="M3 20h18M6 20v-7h3v7M11 20V8h3v12M16 20v-10h3v10"/>',
  pie: '<path d="M12 3a9 9 0 1 0 9 9h-9V3z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15V3.5z"/>',
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.5"/>',
  radar: '<polygon points="12 3 20 9 17 19 7 19 4 9"/><polygon points="12 7 16 10 14.5 15 9.5 15 8 10"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>',
  funnel: '<path d="M3 5h18l-6 7v6l-6 2v-8L3 5z"/>',
  scatter: '<path d="M3 19h18M3 4v15"/><circle cx="8" cy="13" r="1.6"/><circle cx="13" cy="8" r="2.2"/><circle cx="17" cy="14" r="1.4"/><circle cx="18" cy="7" r="1.6"/>',
  liquid: '<circle cx="12" cy="12" r="8"/><path d="M4.5 13c2.5-1.8 5 1.8 7.5 0s5 1.8 7.5 0"/>',
  wordcloud: '<path d="M4 10h8M6 14h12M9 6h10M7 18h7"/>',
  progress: '<path d="M4 7h16M4 12h12M4 17h8"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2V6z"/><path d="M9 4v14M15 6v14"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3.5 2"/>',
  marquee: '<rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7 12h7M12 10l2 2-2 2"/>',
  filter: '<path d="M4 5h16l-6 7v6l-4-2v-4L4 5z"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5-6 6-3-3-4 4"/>',
  iframe: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 8h18M8 14l-2-2 2-2M16 10l2 2-2 2"/>',
  status: '<circle cx="7" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="17" cy="12" r="2.2"/>',
  combo: '<path d="M3 20h18M6 20v-6h3v6M11 20v-9h3v9M16 20v-4h3v4"/><path d="M5 10l6-4 7 3"/>',
  carousel_card: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M2 9v6M22 9v6M8 12h8"/>',
  ec_sankey: '<path d="M4 5h3c4 0 5 14 10 14h3M4 12h3c4 0 5-7 10-7h3M4 19h3c4 0 5-7 10-7h3"/>',
  ec_sunburst: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3.5M20.5 7l-3 1.7M20.5 17l-3-1.7M12 18.5V22M3.5 17l3-1.7M3.5 7l3 1.7"/>',
  ec_treemap: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M12 4v16M12 12h9M3 14h9"/>',
  ec_heatmap: '<rect x="3" y="4" width="5" height="4.5" rx="0.8"/><rect x="9.5" y="4" width="5" height="4.5" rx="0.8"/><rect x="16" y="4" width="5" height="4.5" rx="0.8"/><rect x="3" y="10" width="5" height="4.5" rx="0.8"/><rect x="9.5" y="10" width="5" height="4.5" rx="0.8"/><rect x="16" y="10" width="5" height="4.5" rx="0.8"/><rect x="3" y="16" width="5" height="4" rx="0.8"/><rect x="9.5" y="16" width="5" height="4" rx="0.8"/>',
  ec_graph: '<circle cx="6" cy="6" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="12" cy="18" r="2"/><path d="M7.8 6.8l8.4 0.4M6.8 7.8l4.4 8.4M17 8.8l-4.2 7.4"/>',
  ec_polar: '<circle cx="12" cy="12" r="8"/><path d="M12 12V4a8 8 0 0 1 6.9 4L12 12z"/><path d="M12 12l5 5"/>',
  ec_boxplot: '<path d="M7 4v3M7 17v3M5 7h4v10H5zM5 12h4M17 5v3M17 16v3M15 8h4v8h-4zM15 11h4"/>',
  ec_candlestick: '<path d="M7 4v16M5 8h4v7H5zM13 3v15M11 6h4v6h-4zM19 6v14M17 10h4v6h-4z"/>',
  ec_pictorial: '<path d="M4 7h3M9 7h3M14 7h3M4 12h3M9 12h3M14 12h3M19 12h1M4 17h3M9 17h3"/>',
  ec_parallel: '<path d="M5 4v16M12 4v16M19 4v16M5 7l7 8 7-6M5 15l7-7 7 6"/>',
  ec_themeriver: '<path d="M3 10c4-4 7 4 11 0s4-3 7 0v5c-3 3-6-3-10 1s-5-3-8 0z"/>',
  ec_effect_scatter: '<circle cx="9" cy="13" r="2"/><circle cx="9" cy="13" r="5" opacity="0.5"/><circle cx="16" cy="8" r="1.8"/><circle cx="16" cy="8" r="4" opacity="0.5"/>',
  ctrl_label: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h4M14 10h3M14 14h3"/>',
  ctrl_select: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h6M15 10.5l2 2 2-2"/>',
  ctrl_date: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  ctrl_time: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  ctrl_tree: '<path d="M5 4v16M5 8h5M5 14h5M5 19h5"/><rect x="10" y="6" width="9" height="4" rx="1"/><rect x="10" y="12" width="9" height="4" rx="1"/>',
  ctrl_input: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 10v4"/>',
  ctrl_textarea: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h10M7 16h6"/>',
  ctrl_checkbox: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
  ctrl_button: '<rect x="3" y="7" width="18" height="10" rx="5"/><path d="M9 12h6"/>',
  ctrl_switch: '<rect x="3" y="8" width="18" height="8" rx="4"/><circle cx="16" cy="12" r="2.5"/>',
  ctrl_slider: '<path d="M3 12h18"/><circle cx="14" cy="12" r="3"/>',
  ctrl_radio: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M9 7v10M15 7v10"/>',
  ctrl_tabs: '<path d="M3 18h18M4 18V9a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v9M12 10h7a2 2 0 0 1 2 2v6"/>',
  ctrl_timer: '<circle cx="12" cy="13" r="7"/><path d="M9 3h6M12 13l3-3"/>',
  ctrl_log: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  ctrl_spinbox: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 12h3M14 12h3M15.5 10.5v3"/>',
  ctrl_progress_bar: '<rect x="3" y="9" width="18" height="6" rx="3"/><path d="M5 12h9" stroke-width="2.6"/>',
  ctrl_led: '<circle cx="12" cy="12" r="5"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/>',
  ctrl_lcd: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h3v6H7zM14 9h3v3h-3v3h3"/>',
  ctrl_date_range: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M7 14h4M13 14h4"/>',
  ctrl_tab_container: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M5 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M13 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  ctrl_group_box: '<rect x="3" y="5" width="18" height="15" rx="2" stroke-dasharray="3 2"/><path d="M6 5h6"/>',
  ctrl_stack_container: '<rect x="5" y="7" width="16" height="13" rx="2"/><path d="M3 15V5a2 2 0 0 1 2-2h11"/>',
  ctrl_dialog: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M17 7h1"/>',
  ctrl_layout_box: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M3 12h18"/>',
  ctrl_splitter: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M11 4v16M9 12l-2 0M15 12l2 0"/>',
  ctrl_scroll_area: '<rect x="3" y="4" width="14" height="16" rx="2"/><path d="M20 6v12M19 8l1-2 1 2M19 16l1 2 1-2"/>',
  ctrl_tree_table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M11 9v11M6 12h3M6 16h3M14 13h4M14 17h4"/>',
  ctrl_split_button: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M15 7v10M17 11l1.5 2 1.5-2M6 12h6"/>',
  ctrl_status_bar: '<rect x="2" y="14" width="20" height="6" rx="1.5"/><circle cx="6" cy="17" r="1.2" fill="currentColor"/><path d="M9 17h6M18 17h2"/>',
  ctrl_dial: '<circle cx="12" cy="12" r="8"/><path d="M12 12l4.5-4.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  ctrl_range_slider: '<path d="M3 12h18"/><circle cx="8" cy="12" r="2.6"/><circle cx="16" cy="12" r="2.6"/><path d="M8 12h8" stroke-width="2.6"/>',
  ctrl_calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><circle cx="8" cy="14" r="1.2" fill="currentColor"/><circle cx="12" cy="14" r="1.2" fill="currentColor"/><circle cx="16" cy="17" r="1.2" fill="currentColor"/>',
  ctrl_transfer: '<rect x="3" y="5" width="7" height="14" rx="1.5"/><rect x="14" y="5" width="7" height="14" rx="1.5"/><path d="M10.5 10h3M12.5 8.5l1.5 1.5-1.5 1.5M13.5 14h-3M11.5 12.5L10 14l1.5 1.5"/>',
  ctrl_prop_table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M10 4v16M3 9h18M3 14h18"/>',
  ctrl_toolbox: '<rect x="3" y="4" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="6" rx="1"/><rect x="3" y="18" width="18" height="2.5" rx="1"/>',
  ctrl_dock: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M14 4v16M16 8h3M16 12h3"/>',
  ctrl_wizard: '<circle cx="6" cy="7" r="2"/><circle cx="12" cy="7" r="2"/><circle cx="18" cy="7" r="2"/><path d="M8 7h2M14 7h2"/><rect x="4" y="12" width="16" height="8" rx="1.5"/>',
  ctrl_mdi: '<rect x="3" y="4" width="12" height="10" rx="1.5"/><path d="M3 7.5h12"/><rect x="9" y="10" width="12" height="10" rx="1.5"/><path d="M9 13.5h12"/>',
  ts_curve: '<path d="M3 19h18M4 15l4-5 4 3 4-7 4 4"/><circle cx="8" cy="10" r="1.4" fill="currentColor"/><circle cx="16" cy="6" r="1.4" fill="currentColor"/><path d="M4 5h4M10 5h3" opacity="0.6"/>',
  geo_point_2d: '<circle cx="12" cy="11" r="7"/><circle cx="9.5" cy="9.5" r="1.5" fill="currentColor"/><circle cx="14.5" cy="12.5" r="2" fill="currentColor"/><path d="M4 20h16"/>',
  geo_column_3d: '<path d="M4 19l8 3 8-3"/><path d="M7 18V9h3v9M11.5 19V5h3v14M16 18v-6h3v6"/>',
  geo_hex_3d: '<polygon points="12 3 19 7 19 15 12 19 5 15 5 7"/><path d="M12 3v8M12 11l7-4M12 11L5 7"/>',
  geo_heatmap: '<circle cx="12" cy="12" r="8" stroke-dasharray="2 2"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  geo_arc_3d: '<path d="M4 18h16"/><path d="M5 17C8 7 16 7 19 17"/><circle cx="5" cy="17" r="1.5" fill="currentColor"/><circle cx="19" cy="17" r="1.5" fill="currentColor"/>',
  geo_path_line: '<path d="M4 17l4-6 4 3 4-7 4 4"/><circle cx="4" cy="17" r="1.5"/><circle cx="20" cy="11" r="1.5"/>',
  geo_polygon_3d: '<polygon points="4 14 10 9 19 11 16 18 6 19"/><path d="M10 9V4l9 2v5M4 14V9l6-5"/>',
  geo_grid_3d: '<path d="M4 9h16M4 15h16M9 4v16M15 4v16"/><rect x="9" y="9" width="6" height="6" fill="currentColor" opacity="0.35"/>',
  l7_point_bubble: '<circle cx="12" cy="12" r="9" opacity="0.4"/><circle cx="12" cy="12" r="5.5" opacity="0.7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/>',
  l7_point_3d: '<ellipse cx="12" cy="6" rx="4" ry="1.8"/><path d="M8 6v12c0 1 1.8 1.8 4 1.8s4-.8 4-1.8V6"/>',
  l7_heatmap_3d: '<path d="M3 18c2-1 3-9 6-9s3 5 5 5 2-8 4-8 2 9 3 12H3z"/>',
  l7_line_arc: '<path d="M4 18C7 6 17 6 20 18"/><path d="M7 18c2-7 8-7 10 0" stroke-dasharray="2.5 2"/>',
  l7_line_path: '<path d="M3 16c4-8 6 4 10-4s5 2 8-5"/><path d="M17 7h4v4"/>',
  l7_polygon_3d: '<polygon points="12 3 20 8 20 16 12 21 4 16 4 8"/><path d="M4 8l8 5 8-5M12 13v8"/>',
  ec_waterfall: '<path d="M3 20h18"/><rect x="4" y="10" width="3" height="10"/><rect x="9" y="6" width="3" height="5"/><rect x="14" y="11" width="3" height="4"/><rect x="19" y="8" width="2" height="12"/>',
  ec_calendar_heat: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18"/><rect x="6" y="11" width="3" height="3" fill="currentColor" opacity="0.4"/><rect x="10.5" y="11" width="3" height="3" fill="currentColor" opacity="0.8"/><rect x="15" y="15" width="3" height="3" fill="currentColor"/>',
  ec_bullet: '<rect x="3" y="6" width="18" height="4" rx="1" opacity="0.35"/><path d="M3 8h12M16 5v6"/><rect x="3" y="14" width="18" height="4" rx="1" opacity="0.35"/><path d="M3 16h15M14 13v6"/>',
  ec_histogram_pareto: '<path d="M3 20h18M5 20v-11h3v11M10 20v-7h3v7M15 20v-4h3v4"/><path d="M5 13c4-4 8-7 14-8"/>',
  ec_stacked_bar: '<path d="M3 20h18"/><rect x="5" y="13" width="3.5" height="7"/><rect x="5" y="7" width="3.5" height="6" opacity="0.55"/><rect x="11" y="11" width="3.5" height="9"/><rect x="11" y="5" width="3.5" height="6" opacity="0.55"/><rect x="17" y="14" width="3.5" height="6"/><rect x="17" y="9" width="3.5" height="5" opacity="0.55"/>',
  ec_hbar: '<path d="M4 3v18"/><rect x="4" y="5" width="14" height="3"/><rect x="4" y="10.5" width="10" height="3"/><rect x="4" y="16" width="16" height="3"/>',
  ec_area_stack: '<path d="M3 20h18M3 15l5-4 5 2 8-6v13H3z" opacity="0.35"/><path d="M3 15l5-4 5 2 8-6M3 18l5-2 5 1 8-4"/>',
  ec_nested_pie: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><path d="M12 4v4M16 12h4M12 16v4"/>',
  ec_radial_bar: '<path d="M12 4a8 8 0 1 1-6.9 4"/><path d="M12 7a5 5 0 1 1-4.3 2.5"/><path d="M12 10a2 2 0 1 1-1.7 1"/>',
  ec_dumbbell: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="7" cy="7" r="2" fill="currentColor"/><circle cx="17" cy="7" r="2"/><circle cx="10" cy="12" r="2" fill="currentColor"/><circle cx="18" cy="12" r="2"/><circle cx="6" cy="17" r="2" fill="currentColor"/><circle cx="14" cy="17" r="2"/>',
  ec_mindmap: '<rect x="2" y="10" width="6" height="4" rx="1"/><rect x="15" y="4" width="6" height="3.5" rx="1"/><rect x="15" y="10.2" width="6" height="3.5" rx="1"/><rect x="15" y="16.5" width="6" height="3.5" rx="1"/><path d="M8 12h3.5M11.5 5.8v12.4M11.5 5.8H15M11.5 12H15M11.5 18.2H15"/>',
  ec_race_bar: '<path d="M3 5h15M3 10h11M3 15h17M3 20h8"/><path d="M18 3l3 2-3 2"/>',
  xy_curve: '<path d="M3 19h18M3 4v15"/><path d="M5 16c3-8 7-10 14-7"/><circle cx="6" cy="15" r="1.4" fill="currentColor"/><circle cx="11" cy="8.5" r="1.4" fill="currentColor"/><circle cx="18" cy="9" r="1.4" fill="currentColor"/>',
  shape: '<polygon points="12 3 15 9.5 22 10 16.8 14.5 18.4 21 12 17.5 5.6 21 7.2 14.5 2 10 9 9.5"/>',
  gl_bar3d: '<path d="M4 17l8 4 8-4M4 17V9l8-4 8 4v8"/><path d="M9 17v-5h2v5M13 17V9h2v8"/>',
  gl_surface3d: '<path d="M3 15c3-6 6 2 9-4s6 4 9-2v7c-3 4-6-2-9 2s-6-4-9 0z"/>',
  gl_scatter3d: '<path d="M4 18l8 3 8-3M12 3v18"/><circle cx="8" cy="11" r="1.8" fill="currentColor"/><circle cx="16" cy="9" r="2.2" fill="currentColor"/><circle cx="14" cy="15" r="1.5" fill="currentColor"/>',
  gl_globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3.5 9h17M3.5 15h17"/><path d="M6 8c4-4 8-4 12 0" stroke-width="2.2"/>',
  viz_uplot_scope: '<path d="M2 12h3l2-6 3 12 3-10 2 6 2-3h5"/>',
  viz_mermaid: '<rect x="3" y="4" width="6" height="4" rx="1"/><rect x="15" y="4" width="6" height="4" rx="1"/><rect x="9" y="16" width="6" height="4" rx="1"/><path d="M6 8v4h12V8M12 12v4"/>',
  viz_cyto_topo: '<circle cx="12" cy="5" r="2.2"/><circle cx="5" cy="18" r="2.2"/><circle cx="19" cy="18" r="2.2"/><path d="M10.8 6.8L6.2 16.2M13.2 6.8l4.6 9.4M7.2 18h9.6"/>',
  viz_gantt: '<path d="M4 5v14M4 8h8M8 12h10M11 16h9"/><path d="M13 4v16" stroke-dasharray="2 2"/>',
  viz_timeline: '<path d="M3 7h18M3 12h18M3 17h18" opacity="0.3"/><rect x="5" y="5.5" width="6" height="3" rx="1.5" fill="currentColor"/><rect x="12" y="10.5" width="7" height="3" rx="1.5" fill="currentColor"/><rect x="7" y="15.5" width="8" height="3" rx="1.5" fill="currentColor"/>',
  page_nav: '<rect x="2.5" y="8" width="5.5" height="8" rx="2.5"/><rect x="9.3" y="8" width="5.5" height="8" rx="2.5" fill="currentColor" opacity="0.3"/><rect x="16" y="8" width="5.5" height="8" rx="2.5"/>',
  pk_bar: '<line x1="12" y1="4" x2="12" y2="20" stroke-dasharray="2 2"/><rect x="4" y="6" width="6" height="3" rx="1.2"/><rect x="14" y="6" width="7" height="3" rx="1.2"/><rect x="6" y="11" width="4" height="3" rx="1.2"/><rect x="14" y="11" width="5" height="3" rx="1.2"/><rect x="3" y="16" width="7" height="3" rx="1.2"/><rect x="14" y="16" width="6" height="3" rx="1.2"/>',
  peak_bar: '<path d="M3 19h18"/><path d="M5 19L7.5 8 10 19M10.5 19L13 5 15.5 19M16 19L18.5 10 21 19"/>',
  multi_gauge: '<circle cx="7.5" cy="12" r="4.5" stroke-dasharray="18 10"/><circle cx="16.5" cy="12" r="4.5" stroke-dasharray="20 8"/>',
  quad_kpi: '<circle cx="12" cy="12" r="3.5"/><rect x="3" y="4" width="5" height="4" rx="1"/><rect x="16" y="4" width="5" height="4" rx="1"/><rect x="3" y="16" width="5" height="4" rx="1"/><rect x="16" y="16" width="5" height="4" rx="1"/>',
  alert_feed: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="7" cy="9" r="1.3" fill="currentColor"/><path d="M10 9h8"/><circle cx="7" cy="13" r="1.3" fill="currentColor"/><path d="M10 13h7"/><circle cx="7" cy="17" r="1.3" fill="currentColor"/><path d="M10 17h6"/>',
  device_lamp: '<rect x="3" y="5" width="18" height="4" rx="1.2"/><circle cx="6.5" cy="7" r="1" fill="currentColor"/><rect x="3" y="11" width="18" height="4" rx="1.2"/><circle cx="6.5" cy="13" r="1" fill="currentColor"/><rect x="3" y="17" width="18" height="3.5" rx="1.2"/>',
  viz_tv_chart: '<path d="M3 18h18"/><path d="M4 15l4-5 4 3 4-7 4 4"/><path d="M4 18v-3l4-5 4 3 4-7 4 4v8z" fill="currentColor" opacity="0.22"/>',
  ec_regression: '<circle cx="6" cy="16" r="1.4" fill="currentColor"/><circle cx="9" cy="13" r="1.4" fill="currentColor"/><circle cx="13" cy="11" r="1.4" fill="currentColor"/><circle cx="17" cy="7" r="1.4" fill="currentColor"/><path d="M4 18L20 5" stroke-dasharray="2.5 1.5"/>',
  ec_chord: '<circle cx="12" cy="12" r="8.5"/><path d="M6.5 6.5C11 10 13 14 17.5 17.5M17.5 6.5C13 11 11 13 6.5 17.5" opacity="0.7"/>',
  ec_violin: '<path d="M7.5 4c2.8 3 2.8 13 0 16-2.8-3-2.8-13 0-16zM16.5 4c2.8 3 2.8 13 0 16-2.8-3-2.8-13 0-16z"/><circle cx="7.5" cy="12" r="1.2" fill="currentColor"/><circle cx="16.5" cy="12" r="1.2" fill="currentColor"/>',
  ec_matrix_corr: '<rect x="4" y="4" width="4.5" height="4.5" fill="currentColor"/><rect x="9.7" y="4" width="4.5" height="4.5" fill="currentColor" opacity="0.45"/><rect x="15.5" y="4" width="4.5" height="4.5" fill="currentColor" opacity="0.2"/><rect x="4" y="9.7" width="4.5" height="4.5" fill="currentColor" opacity="0.45"/><rect x="9.7" y="9.7" width="4.5" height="4.5" fill="currentColor"/><rect x="15.5" y="9.7" width="4.5" height="4.5" fill="currentColor" opacity="0.6"/><rect x="4" y="15.5" width="4.5" height="4.5" fill="currentColor" opacity="0.2"/><rect x="9.7" y="15.5" width="4.5" height="4.5" fill="currentColor" opacity="0.6"/><rect x="15.5" y="15.5" width="4.5" height="4.5" fill="currentColor"/>',
  scada_flow: '<rect x="3" y="6" width="5" height="12" rx="1.2"/><circle cx="13" cy="12" r="3"/><rect x="18" y="8" width="3.5" height="8" rx="1"/><path d="M8 12h2M16 12h2" stroke-width="2"/>',
  pivot_spark: '<rect x="3" y="4" width="18" height="16" rx="1.8"/><path d="M3 8.5h18M9 8.5v11.5M11 13l2.5-2 2.5 1.8 3-2.5M11 17.5l2.5-1.5 2.5 1 3-2"/>',
  viz_hls_video: '<rect x="3" y="5" width="14" height="14" rx="2"/><path d="M17 10l4-2.5v9L17 14z"/><circle cx="7" cy="9" r="1.2" fill="currentColor"/>',
};

const WIDGET_SVG_COLORS = {
  title: "#475569", kpi: "#2563EB", line: "#2563EB", bar: "#0284C7", pie: "#0EA5E9",
  gauge: "#10B981", radar: "#14B8A6", table: "#3B82F6", funnel: "#F59E0B", scatter: "#6366F1",
  liquid: "#06B6D4", wordcloud: "#8B5CF6", progress: "#10B981", map: "#0284C7", clock: "#64748B",
  marquee: "#64748B", filter: "#4F46E5", image: "#0D9488", iframe: "#475569", status: "#22C55E",
  combo: "#2563EB", carousel_card: "#7C3AED",
  ec_sankey: "#8B5CF6", ec_sunburst: "#EC4899", ec_treemap: "#F97316", ec_heatmap: "#EF4444",
  ec_graph: "#6366F1", ec_polar: "#DB2777", ec_boxplot: "#D97706", ec_candlestick: "#DC2626",
  ec_pictorial: "#059669", ec_parallel: "#7C3AED", ec_themeriver: "#0891B2", ec_effect_scatter: "#4F46E5",
  ctrl_label: "#0EA5E9", ctrl_select: "#2563EB", ctrl_date: "#0284C7", ctrl_time: "#0284C7",
  ctrl_tree: "#10B981", ctrl_input: "#4F46E5", ctrl_textarea: "#4F46E5", ctrl_checkbox: "#16A34A",
  ctrl_button: "#F59E0B", ctrl_switch: "#10B981", ctrl_slider: "#EC4899", ctrl_radio: "#6366F1",
  ctrl_tabs: "#8B5CF6", ctrl_timer: "#EA580C", ctrl_log: "#0F766E",
  ctrl_spinbox: "#0284C7", ctrl_progress_bar: "#10B981", ctrl_led: "#22C55E", ctrl_lcd: "#06B6D4", ctrl_date_range: "#6366F1",
  ctrl_tab_container: "#7C3AED", ctrl_group_box: "#0284C7", ctrl_stack_container: "#9333EA", ctrl_dialog: "#DC2626",
  ctrl_layout_box: "#0EA5E9", ctrl_splitter: "#8B5CF6", ctrl_scroll_area: "#14B8A6",
  ctrl_tree_table: "#0EA5E9", ctrl_split_button: "#F59E0B", ctrl_status_bar: "#475569",
  ctrl_dial: "#38BDF8", ctrl_range_slider: "#EC4899", ctrl_calendar: "#6366F1",
  ctrl_transfer: "#10B981", ctrl_prop_table: "#0284C7",
  ctrl_toolbox: "#8B5CF6", ctrl_dock: "#0D9488", ctrl_wizard: "#2563EB", ctrl_mdi: "#7C3AED",
  ts_curve: "#38BDF8",
  geo_point_2d: "#38BDF8", geo_column_3d: "#0EA5E9", geo_hex_3d: "#6366F1", geo_heatmap: "#F97316",
  geo_arc_3d: "#F59E0B", geo_path_line: "#10B981", geo_polygon_3d: "#14B8A6", geo_grid_3d: "#8B5CF6",
  l7_point_bubble: "#A855F7", l7_point_3d: "#3B82F6", l7_heatmap_3d: "#EF4444",
  l7_line_arc: "#EC4899", l7_line_path: "#06B6D4", l7_polygon_3d: "#22C55E",
  ec_waterfall: "#10B981", ec_calendar_heat: "#3B82F6", ec_bullet: "#F59E0B",
  ec_histogram_pareto: "#0EA5E9", ec_stacked_bar: "#6366F1", ec_hbar: "#14B8A6",
  ec_area_stack: "#38BDF8", ec_nested_pie: "#EC4899", ec_radial_bar: "#8B5CF6",
  ec_dumbbell: "#F97316", ec_mindmap: "#10B981", ec_race_bar: "#EF4444",
  xy_curve: "#06B6D4", shape: "#60A5FA",
  gl_bar3d: "#38BDF8", gl_surface3d: "#8B5CF6", gl_scatter3d: "#EC4899", gl_globe: "#0EA5E9",
  viz_uplot_scope: "#22D3EE", viz_mermaid: "#A855F7", viz_cyto_topo: "#10B981", viz_gantt: "#F59E0B", viz_timeline: "#6366F1",
  page_nav: "#E8B86D", pk_bar: "#38BDF8", peak_bar: "#2DD4BF", multi_gauge: "#F59E0B", quad_kpi: "#6366F1", alert_feed: "#F97316", device_lamp: "#10B981",
  viz_tv_chart: "#22C55E", ec_regression: "#38BDF8", ec_chord: "#A855F7", ec_violin: "#EC4899",
  ec_matrix_corr: "#F59E0B", scada_flow: "#14B8A6", pivot_spark: "#3B82F6", viz_hls_video: "#EF4444",
};

/** 轻量级零延迟全局悬浮 Tips（避免原生 title 延迟与侧栏 overflow 裁剪） */
let _wlibTipEl = null;
let _wlibTipBound = false;
function _ensureWlibTooltip() {
  if (typeof document === "undefined") return;
  if (!_wlibTipEl) {
    _wlibTipEl = document.createElement("div");
    _wlibTipEl.id = "wlibFloatTip";
    _wlibTipEl.className = "wlib-float-tip";
    _wlibTipEl.setAttribute("role", "tooltip");
    document.body.appendChild(_wlibTipEl);
  }
  if (_wlibTipBound) return;
  _wlibTipBound = true;
  const hide = () => {
    if (_wlibTipEl) _wlibTipEl.classList.remove("show");
  };
  const showFor = (el) => {
    if (!el || !_wlibTipEl) return;
    const text = el.getAttribute("data-wlib-tip");
    if (!text) return hide();
    _wlibTipEl.textContent = text;
    _wlibTipEl.classList.add("show");
    const rect = el.getBoundingClientRect();
    const tw = _wlibTipEl.offsetWidth || 72;
    const th = _wlibTipEl.offsetHeight || 26;
    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
    let top = rect.top - th - 8;
    let below = false;
    if (top < 8) {
      top = rect.bottom + 8;
      below = true;
    }
    _wlibTipEl.style.left = `${Math.round(left)}px`;
    _wlibTipEl.style.top = `${Math.round(top)}px`;
    _wlibTipEl.classList.toggle("is-below", below);
  };
  document.addEventListener("pointerover", (e) => {
    const el = e.target?.closest?.("[data-wlib-tip]");
    if (el) showFor(el);
  }, true);
  document.addEventListener("pointerout", (e) => {
    const from = e.target?.closest?.("[data-wlib-tip]");
    if (!from) return;
    const to = e.relatedTarget?.closest?.("[data-wlib-tip]");
    if (to !== from) hide();
  }, true);
  document.addEventListener("focusin", (e) => {
    const el = e.target?.closest?.("[data-wlib-tip]");
    if (el) showFor(el);
  }, true);
  document.addEventListener("focusout", (e) => {
    if (e.target?.closest?.("[data-wlib-tip]")) hide();
  }, true);
  document.addEventListener("dragstart", hide, true);
  window.addEventListener("scroll", hide, true);
}

/** 统一渲染 34 种公用组件库纯图标网格（大屏 / 表单 / 文档三大设计器共用，分组 + 极速检索 + 即时悬浮 Tips） */
export function renderUniversalWidgetPalette(container, onPick, opts = {}) {
  if (!container) return;
  _ensureWlibTooltip();
  container.classList.remove("wlib-icon-grid");
  container.classList.add("wlib-palette-wrap");

  const renderBtn = (item) => {
    const label = t(item.labelKey) || item.fallback;
    const svgInner = WIDGET_SVG_PATHS[item.type] || WIDGET_SVG_PATHS.bar;
    const color = WIDGET_SVG_COLORS[item.type] || "#3B82F6";
    return `<button type="button" class="wlib-icon-btn" data-uwidget="${item.type}" data-wlib-kw="${(label + " " + item.type).toLowerCase()}" data-wlib-tip="${label}" aria-label="${label}" draggable="true" style="--wlib-c:${color};">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgInner}</svg>
    </button>`;
  };

  const basicItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => !it.type.startsWith("ec_") && !it.type.startsWith("ctrl_") && !it.type.startsWith("geo_") && !it.type.startsWith("l7_") && !it.type.startsWith("gl_") && !it.type.startsWith("viz_") && it.type !== "shape" && it.group !== "screen_pro" && it.group !== "viz_pro");
  const screenProItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "screen_pro");
  const ecItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.type.startsWith("ec_"));
  const viz3dItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "viz_3d");
  const vizProItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "viz_pro");
  const geoDeckItems = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "geo_deck");
  const geoL7Items = UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "geo_l7");
  const showInteractive = Boolean(opts.includeInteractive);
  const ctrlItems = showInteractive ? UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "interactive") : [];
  const containerItems = showInteractive ? UNIVERSAL_WIDGET_LIBRARY.filter((it) => it.group === "container") : [];

  const isGrpOpen = (k) => {
    try {
      const saved = localStorage.getItem(`report_wlib_grp_${k}`);
      if (saved === null) return k !== "shapes";
      return saved === "1";
    } catch { return k !== "shapes"; }
  };
  const GRP_ICONS = {
    interactive: { color: "#F59E0B", svg: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>' },
    container: { color: "#8B5CF6", svg: '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M7 16v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-3"/>' },
    basic: { color: "#38BDF8", svg: '<path d="M4 19h16"/><rect x="6" y="11" width="3" height="8" rx="0.6"/><rect x="11" y="7" width="3" height="12" rx="0.6"/><rect x="16" y="4" width="3" height="15" rx="0.6"/>' },
    screen_pro: { color: "#E8B86D", svg: '<polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.7 5.8 21 7 14.1 2 9.3 8.9 8.3 12 2"/>' },
    echarts: { color: "#EC4899", svg: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>' },
    viz_3d: { color: "#38BDF8", svg: '<polygon points="12 3 20 8 20 16 12 21 4 16 4 8"/><path d="M4 8l8 5 8-5M12 13v8"/>' },
    viz_pro: { color: "#A855F7", svg: '<path d="M2 12h3l2-6 3 12 3-10 2 6 2-3h5"/>' },
    geo_deck: { color: "#0EA5E9", svg: '<polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/>' },
    geo_l7: { color: "#10B981", svg: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><ellipse cx="12" cy="12" rx="4.2" ry="9"/>' },
    shapes: { color: "#60A5FA", svg: '<polygon points="12 2 15 9 22 9 16.5 13.5 18.5 21 12 16.5 5.5 21 7.5 13.5 2 9 9 9"/>' },
  };
  const renderGroup = (key, title, items) => {
    const ic = GRP_ICONS[key] || { color: "#60A5FA", svg: '<rect x="4" y="4" width="16" height="16" rx="2"/>' };
    return `
    <details class="wlib-group" data-wlib-group="${key}" ${isGrpOpen(key) ? "open" : ""}>
      <summary class="wlib-group-hd"><svg class="wlib-grp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:${ic.color};" aria-hidden="true">${ic.svg}</svg><span>${title} (${items.length})</span></summary>
      <div class="wlib-icon-grid">${items.map(renderBtn).join("")}</div>
    </details>`;
  };

  // 全平台三端共享 8 大类 151 种矢量形状分组（按需懒渲染，降低首屏 DOM 90%）
  const buildShapesInnerHtml = () => DOC_SHAPE_GROUPS.map((g) => `
      <div class="wlib-shape-sub" data-wlib-shape-sub>
        <div class="doc-shape-cat-title" style="margin:4px 2px 3px;">${g.group}（${g.items.length}）</div>
        <div class="wlib-icon-grid wlib-shape-grid">
          ${g.items.map((it) => {
            const kw = `${g.group} ${it.name} ${it.id} 形状 shape`.toLowerCase();
            const tip = `${g.group} · ${it.name}`;
            const thumb = renderDocShapeSvg({ shapeType: it.id, w: 15, h: 13, borderWidth: 1.3, bg: "rgba(56,189,248,0.18)", borderColor: "#38BDF8", thumb: true });
            return `<button type="button" class="wlib-icon-btn wlib-shape-btn" data-uwidget="shape:${it.id}" data-wlib-kw="${kw}" data-wlib-tip="${tip}" aria-label="${tip}" draggable="true">${thumb}</button>`;
          }).join("")}
        </div>
      </div>`).join("");

  const renderShapesGroup = () => {
    const ic = GRP_ICONS.shapes;
    const openNow = isGrpOpen("shapes");
    return `
    <details class="wlib-group" data-wlib-group="shapes" ${openNow ? "open" : ""}>
      <summary class="wlib-group-hd"><svg class="wlib-grp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:${ic.color};" aria-hidden="true">${ic.svg}</svg><span>矢量形状 (${DOC_SHAPE_FLAT.length})</span></summary>
      <div class="wlib-shapes-lazy" data-loaded="${openNow ? "1" : "0"}">${openNow ? buildShapesInnerHtml() : ""}</div>
    </details>`;
  };

  const ensureShapesLoaded = () => {
    const lazyHost = container.querySelector(".wlib-shapes-lazy");
    if (lazyHost && lazyHost.dataset.loaded !== "1") {
      lazyHost.innerHTML = buildShapesInnerHtml();
      lazyHost.dataset.loaded = "1";
    }
  };

  container.innerHTML = `
    <input type="search" class="ctrl-input wlib-search" placeholder="筛选组件/形状..." aria-label="筛选组件" />
    ${showInteractive ? renderGroup("interactive", "交互控件", ctrlItems) + renderGroup("container", "Qt 容器", containerItems) : ""}
    ${renderGroup("screen_pro", "精装复合微件", screenProItems)}
    ${renderGroup("basic", "基础组件", basicItems)}
    ${renderGroup("echarts", "ECharts 高阶", ecItems)}
    ${renderGroup("viz_3d", "ECharts-GL 3D", viz3dItems)}
    ${renderGroup("viz_pro", "专业引擎与排程", vizProItems)}
    ${renderGroup("geo_deck", "Deck.gl 空间地图", geoDeckItems)}
    ${renderGroup("geo_l7", "AntV L7 地图", geoL7Items)}
    ${renderShapesGroup()}
  `;

  container.querySelectorAll("details.wlib-group").forEach((det) => {
    det.addEventListener("toggle", () => {
      if (det.dataset.wlibGroup === "shapes" && det.open) ensureShapesLoaded();
      if (container.querySelector(".wlib-search")?.value?.trim()) return;
      try { localStorage.setItem(`report_wlib_grp_${det.dataset.wlibGroup}`, det.open ? "1" : "0"); } catch { /* ignore */ }
    });
  });

  const searchInp = container.querySelector(".wlib-search");
  if (searchInp) {
    searchInp.oninput = () => {
      const q = searchInp.value.trim().toLowerCase();
      if (q) ensureShapesLoaded();
      container.querySelectorAll("details.wlib-group").forEach((grp) => {
        let vis = 0;
        grp.querySelectorAll(".wlib-icon-btn").forEach((btn) => {
          const hit = !q || (btn.dataset.wlibKw || "").includes(q);
          btn.style.display = hit ? "" : "none";
          if (hit) vis += 1;
        });
        grp.querySelectorAll("[data-wlib-shape-sub]").forEach((sub) => {
          const hasSubVis = [...sub.querySelectorAll(".wlib-icon-btn")].some((b) => b.style.display !== "none");
          sub.style.display = hasSubVis ? "" : "none";
        });
        grp.style.display = vis > 0 ? "" : "none";
        if (q && vis > 0) grp.open = true;
        else if (!q) grp.open = isGrpOpen(grp.dataset.wlibGroup);
      });
    };
  }

  container.onclick = (e) => {
    const btn = e.target.closest("[data-uwidget]");
    if (btn && onPick) onPick(btn.dataset.uwidget);
  };
  container.ondragstart = (e) => {
    const btn = e.target.closest("[data-uwidget]");
    if (!btn || !e.dataTransfer) return;
    const wtype = btn.dataset.uwidget;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("application/x-report-uwidget", wtype);
    e.dataTransfer.setData("text/plain", wtype);
  };
}

function _cloneDataConfig(src) {
  const dc = src?.dataConfig && typeof src.dataConfig === "object" ? JSON.parse(JSON.stringify(src.dataConfig)) : {};
  if (src?.datasetCode !== undefined && !dc.datasetCode) dc.datasetCode = src.datasetCode;
  if (src?.xField !== undefined && !dc.xField) dc.xField = src.xField;
  if (src?.yField !== undefined && !dc.yField) dc.yField = src.yField;
  if (src?.yField2 !== undefined && !dc.yField2) dc.yField2 = src.yField2;
  if (src?.valueField !== undefined && !dc.valueField) dc.valueField = src.valueField;
  if (Array.isArray(src?.columns) && !Array.isArray(dc.columns)) dc.columns = [...src.columns];
  if (src?.geoMapCode && !dc.geoMapCode) dc.geoMapCode = src.geoMapCode;
  if (src?.linkParam && !dc.linkParam) dc.linkParam = src.linkParam;
  if (Array.isArray(src?.linkTargets) && !Array.isArray(dc.linkTargets)) dc.linkTargets = [...src.linkTargets];
  if (src?.drillReportCode && !dc.drillReportCode) dc.drillReportCode = src.drillReportCode;
  if (src?.drillParamName && !dc.drillParamName) dc.drillParamName = src.drillParamName;
  if (src?.url && !dc.url) dc.url = src.url;
  if (dc.valueField === undefined) dc.valueField = dc.yField || "";
  if (!Array.isArray(dc.columns)) dc.columns = [];
  return dc;
}

/** 将任意来源组件（大屏组件 / 表单对象 / 文档块）无损转换为标准大屏组件结构 */
export function toBiWidget(src, opts = {}) {
  if (!src) return null;
  const uid = `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const zIndex = Number(opts.zIndex || 2);

  // 1. 已是大屏组件格式（含 dataConfig 与 w/h）
  if (src.dataConfig && typeof src.w === "number" && typeof src.h === "number" && src.type !== "chart") {
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = uid;
    copy.zIndex = zIndex;
    copy.locked = false;
    copy.hidden = false;
    copy.visible = true;
    return copy;
  }

  // 2. 文档动态表格块（带 datasetCode -> 大屏数据表格组件）
  if (src.type === "table" && src.datasetCode) {
    const meta = getUniversalWidgetMeta("table");
    return {
      id: uid,
      type: "table",
      title: src.title || "数据表格",
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(240, Math.round(Number(src.w || meta.w || 480))),
      h: Math.max(120, Math.round(Number(src.height || meta.h || 260))),
      zIndex,
      dataConfig: {
        datasetCode: src.datasetCode || "",
        columns: Array.isArray(src.columns) ? [...src.columns] : [],
      },
      style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle("table"))),
    };
  }

  // 2.1 文档 KPI 指标条块 -> 大屏 KPI 翻牌器组件（自动解析首项 #{ds.agg(field)}）
  if (src.type === "kpi" && Array.isArray(src.items) && src.items.length) {
    const first = src.items[0] || {};
    const m = /#\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\.(sum|avg|max|min|count|first)\(\s*([a-zA-Z0-9_]*)\s*\)\s*\}/.exec(String(first.expr || ""));
    const meta = getUniversalWidgetMeta("kpi");
    return {
      id: uid,
      type: "kpi",
      title: first.label || src.title || "核心指标",
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(160, Math.round(Number(src.w || meta.w || 240))),
      h: Math.max(80, Math.round(Number(src.height || meta.h || 120))),
      zIndex,
      dataConfig: {
        datasetCode: m ? m[1] : "",
        valueField: m ? (m[3] || "") : "",
        agg: m ? m[2] : "sum",
      },
      style: { ...getDefaultWidgetStyle("kpi"), agg: m ? m[2] : "sum" },
    };
  }

  // 2.2 文档可视化组件块（chart）
  if (src.type === "chart" && src.chartType) {
    const wType = src.chartType === "donut" ? "pie" : src.chartType;
    const meta = getUniversalWidgetMeta(wType);
    const dc = _cloneDataConfig(src);
    return {
      id: uid,
      type: wType,
      title: src.title || t(meta.labelKey) || meta.fallback,
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(120, Math.round(Number(src.w || meta.w || 380))),
      h: Math.max(40, Math.round(Number(src.height || meta.h || 240))),
      zIndex,
      ...(Array.isArray(src.alertRules) ? { alertRules: JSON.parse(JSON.stringify(src.alertRules)) } : {}),
      ...(src.refreshSec ? { refreshSec: Number(src.refreshSec) } : {}),
      ...(src.colSpan ? { colSpan: Number(src.colSpan) } : {}),
      dataConfig: dc,
      style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle(wType))),
    };
  }
  if (src.type === "textbox" || src.type === "shape") {
    const st = src.style && typeof src.style === "object" ? src.style : {};
    return {
      id: uid,
      type: src.type,
      title: src.title || (src.type === "textbox" ? "文本框" : "形状"),
      x: Math.max(0, Math.round(Number(src.x ?? 80))),
      y: Math.max(0, Math.round(Number(src.y ?? 80))),
      w: Math.max(100, Math.round(Number(src.w || 280))),
      h: Math.max(42, Math.round(Number(src.height || src.h || 90))),
      zIndex,
      dataConfig: { datasetCode: "" },
      style: {
        text: st.text ?? src.text ?? "",
        shapeType: st.shapeType || src.shapeType || "rect",
        bg: st.bg || src.bg || (src.type === "textbox" ? "#F8FAFC" : "#EFF6FF"),
        color: st.color || src.color || "#0F172A",
        borderColor: st.borderColor || src.borderColor || "#2563EB",
        borderWidth: st.borderWidth ?? src.borderWidth ?? 1.5,
        borderStyle: st.borderStyle || src.borderStyle || "solid",
        fontSize: st.fontSize || src.fontSize || 13,
      },
    };
  }

  // 3. 表单对象（this.sheet.charts 元素）
  const rType = src.type || "bar";
  const meta = getUniversalWidgetMeta(rType);
  const dc = _cloneDataConfig(src);
  return {
    id: uid,
    type: rType,
    title: src.title || t(meta.labelKey) || meta.fallback,
    x: Math.max(0, Math.round(Number(src.x ?? 80))),
    y: Math.max(0, Math.round(Number(src.y ?? 80))),
    w: Math.max(100, Math.round(Number(src.w || meta.w || 380))),
    h: Math.max(40, Math.round(Number(src.height || src.h || meta.h || 240))),
    zIndex,
    ...(Array.isArray(src.alertRules) ? { alertRules: JSON.parse(JSON.stringify(src.alertRules)) } : {}),
    ...(src.refreshSec ? { refreshSec: Number(src.refreshSec) } : {}),
    ...(src.colSpan ? { colSpan: Number(src.colSpan) } : {}),
    dataConfig: dc,
    style: JSON.parse(JSON.stringify(src.style || getDefaultWidgetStyle(rType))),
  };
}

/** 将大屏组件无损转换为标准表单悬浮/内嵌对象（this.sheet.charts 元素） */
export function toReportWidgetFromBi(biWidget, opts = {}) {
  if (!biWidget) return null;
  const dc = _cloneDataConfig(biWidget);
  const meta = getUniversalWidgetMeta(biWidget.type || "bar");
  const w = Math.max(120, Math.min(720, Math.round(Number(biWidget.w || meta.w || 360))));
  const h = Math.max(42, Math.min(460, Math.round(Number(biWidget.h || meta.h || 220))));
  return {
    id: `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    type: biWidget.type || "bar",
    title: biWidget.title || t(meta.labelKey) || meta.fallback,
    layoutMode: opts.layoutMode || "float_front",
    x: Number(opts.x ?? Math.max(40, Math.min(420, Math.round(Number(biWidget.x ?? 60))))),
    y: Number(opts.y ?? Math.max(32, Math.min(360, Math.round(Number(biWidget.y ?? 48))))),
    w,
    height: h,
    datasetCode: dc.datasetCode || "",
    xField: dc.xField || "",
    yField: dc.yField || "",
    yField2: dc.yField2 || "",
    valueField: dc.valueField || dc.yField || "",
    columns: Array.isArray(dc.columns) ? [...dc.columns] : [],
    dataConfig: dc,
    ...(Array.isArray(biWidget.alertRules) ? { alertRules: JSON.parse(JSON.stringify(biWidget.alertRules)) } : {}),
    ...(biWidget.refreshSec ? { refreshSec: Number(biWidget.refreshSec) } : {}),
    ...(biWidget.colSpan ? { colSpan: Number(biWidget.colSpan) } : {}),
    style: JSON.parse(JSON.stringify(biWidget.style || getDefaultWidgetStyle(biWidget.type))),
  };
}

/** 将大屏组件无损转换为标准文档可视化控件/文本框/形状块 */
export function toDocBlockFromBi(biWidget) {
  if (!biWidget) return null;
  const uid = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  if (biWidget.type === "textbox") {
    const st = biWidget.style || {};
    return {
      id: uid,
      type: "textbox",
      text: st.text ?? biWidget.title ?? "在此输入文本框内容...",
      bg: st.bg || "#F8FAFC",
      color: st.color || "#0F172A",
      borderColor: st.borderColor || "#2563EB",
      borderWidth: st.borderWidth ?? 1.5,
      borderStyle: st.borderStyle || "solid",
      layoutMode: "float_front",
      x: 48,
      y: 80,
      w: Math.max(120, Math.min(620, Math.round(Number(biWidget.w || 300)))),
      height: Math.max(48, Math.min(360, Math.round(Number(biWidget.h || 90)))),
    };
  }
  if (biWidget.type === "shape") {
    const st = biWidget.style || {};
    return {
      id: uid,
      type: "shape",
      shapeType: st.shapeType || "rect",
      text: st.text ?? "",
      bg: st.bg || "#EFF6FF",
      color: st.color || "#1E3A8A",
      borderColor: st.borderColor || "#2563EB",
      borderWidth: st.borderWidth ?? 2,
      borderStyle: st.borderStyle || "solid",
      layoutMode: "float_front",
      x: 48,
      y: 80,
      w: Math.max(80, Math.min(540, Math.round(Number(biWidget.w || 180)))),
      height: Math.max(40, Math.min(360, Math.round(Number(biWidget.h || 80)))),
    };
  }
  const dc = _cloneDataConfig(biWidget);
  const meta = getUniversalWidgetMeta(biWidget.type || "bar");
  return {
    id: uid,
    type: "chart",
    chartType: biWidget.type || "bar",
    title: biWidget.title || t(meta.labelKey) || meta.fallback,
    datasetCode: dc.datasetCode || "",
    xField: dc.xField || "",
    yField: dc.yField || "",
    yField2: dc.yField2 || "",
    valueField: dc.valueField || dc.yField || "",
    columns: Array.isArray(dc.columns) ? [...dc.columns] : [],
    dataConfig: dc,
    ...(Array.isArray(biWidget.alertRules) ? { alertRules: JSON.parse(JSON.stringify(biWidget.alertRules)) } : {}),
    ...(biWidget.refreshSec ? { refreshSec: Number(biWidget.refreshSec) } : {}),
    ...(biWidget.colSpan ? { colSpan: Number(biWidget.colSpan) } : {}),
    style: JSON.parse(JSON.stringify(biWidget.style || getDefaultWidgetStyle(biWidget.type))),
    layoutMode: "inline",
    align: "center",
    x: 36,
    y: 80,
    w: Math.max(0, Math.min(680, Math.round(Number(biWidget.w || 0)))),
    height: Math.max(48, Math.min(420, Math.round(Number(biWidget.h || meta.height || 220)))),
  };
}

/** 将文档可视化块无损转换为标准表单对象 */
export function toReportWidgetFromDoc(docBlk, opts = {}) {
  const bi = toBiWidget(docBlk);
  if (!bi) return null;
  const rpt = toReportWidgetFromBi(bi, opts);
  if (docBlk?.layoutMode && docBlk.layoutMode !== "inline") {
    rpt.layoutMode = docBlk.layoutMode;
  } else if (opts.cellRow != null && opts.cellCol != null) {
    rpt.layoutMode = "inline";
    rpt.cellRow = opts.cellRow;
    rpt.cellCol = opts.cellCol;
  }
  return rpt;
}

/** 将表单对象无损转换为标准文档可视化块 */
export function toDocBlockFromReport(rptChart) {
  const bi = toBiWidget(rptChart);
  if (!bi) return null;
  const docBlk = toDocBlockFromBi(bi);
  if (rptChart?.layoutMode && rptChart.layoutMode !== "inline") {
    docBlk.layoutMode = rptChart.layoutMode;
    docBlk.x = Number(rptChart.x ?? docBlk.x);
    docBlk.y = Number(rptChart.y ?? docBlk.y);
  }
  return docBlk;
}
