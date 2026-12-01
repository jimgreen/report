"""SQLite3 元数据库与内置示例业务库管理模块（V3.0：版本快照、定时调度、填报与可选 RBAC）。"""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def get_data_dir() -> Path:
    """获取数据存储目录（支持通过 REPORT_DATA_DIR 覆盖以便测试隔离）。"""
    env_dir = os.environ.get("REPORT_DATA_DIR")
    path = Path(env_dir) if env_dir else (PROJECT_ROOT / "data")
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_snapshots_dir() -> Path:
    """获取定时任务历史报表归档快照目录。"""
    p = get_data_dir() / "snapshots"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_doc_templates_dir() -> Path:
    """获取用户上传的 Word/WPS 原生标准模板存储目录。"""
    p = get_data_dir() / "doc_templates"
    p.mkdir(parents=True, exist_ok=True)
    return p


def get_meta_db_path() -> Path:
    return get_data_dir() / "report.db"


def get_sample_db_path() -> Path:
    return get_data_dir() / "sample_business.db"


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def get_meta_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(get_meta_db_path()), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA cache_size=-16000;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, col_ddl: str) -> None:
    """幂等为老表补充新列，保证跨版本无缝平滑升级。"""
    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {col_ddl}")


def init_meta_db() -> None:
    """初始化 Report V3.0 元数据表结构（幂等迁移）。"""
    with get_meta_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS datasources (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                config_json TEXT NOT NULL DEFAULT '{}',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS datasets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                datasource_id INTEGER,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                type TEXT NOT NULL,
                query_text TEXT NOT NULL DEFAULT '',
                params_json TEXT NOT NULL DEFAULT '[]',
                fields_json TEXT NOT NULL DEFAULT '[]',
                config_json TEXT NOT NULL DEFAULT '{}',
                realtime_json TEXT NOT NULL DEFAULT '{}',
                field_meta_json TEXT NOT NULL DEFAULT '{}',
                model_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (datasource_id) REFERENCES datasources(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'general',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dashboards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'screen',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL DEFAULT 'report_doc',
                description TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dictionaries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                type TEXT NOT NULL DEFAULT 'static',
                datasource_id INTEGER,
                items_json TEXT NOT NULL DEFAULT '[]',
                sql_text TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (datasource_id) REFERENCES datasources(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS share_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token TEXT NOT NULL UNIQUE,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                expires_at TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL DEFAULT '',
                watermark_text TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                version_no INTEGER NOT NULL,
                name TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                config_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS scheduled_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                job_type TEXT NOT NULL DEFAULT 'snapshot',
                target_id INTEGER NOT NULL DEFAULT 0,
                dataset_code TEXT NOT NULL DEFAULT '',
                interval_minutes INTEGER NOT NULL DEFAULT 60,
                export_format TEXT NOT NULL DEFAULT 'xlsx',
                webhook_url TEXT NOT NULL DEFAULT '',
                alert_field TEXT NOT NULL DEFAULT '',
                alert_op TEXT NOT NULL DEFAULT 'gt',
                alert_threshold REAL NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT NOT NULL DEFAULT '',
                last_status TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS job_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                job_id INTEGER NOT NULL,
                status TEXT NOT NULL,
                message TEXT NOT NULL DEFAULT '',
                artifact_file TEXT NOT NULL DEFAULT '',
                elapsed_ms REAL NOT NULL DEFAULT 0,
                ran_at TEXT NOT NULL,
                FOREIGN KEY (job_id) REFERENCES scheduled_jobs(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'viewer',
                display_name TEXT NOT NULL DEFAULT '',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS portals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                layout TEXT NOT NULL DEFAULT 'sidebar',
                nav_items_json TEXT NOT NULL DEFAULT '[]',
                description TEXT NOT NULL DEFAULT '',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                owner_id TEXT NOT NULL DEFAULT 'admin',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS geo_maps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                code TEXT NOT NULL UNIQUE,
                parent_code TEXT NOT NULL DEFAULT '',
                geojson_text TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL DEFAULT 'anonymous',
                role TEXT NOT NULL DEFAULT 'viewer',
                tenant_id TEXT NOT NULL DEFAULT 'default',
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                status_code INTEGER NOT NULL DEFAULT 200,
                summary TEXT NOT NULL DEFAULT '',
                client_ip TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS writeback_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id TEXT NOT NULL,
                table_name TEXT NOT NULL,
                pk_field TEXT NOT NULL,
                pk_value TEXT NOT NULL DEFAULT '',
                action TEXT NOT NULL,
                before_json TEXT NOT NULL DEFAULT '{}',
                after_json TEXT NOT NULL DEFAULT '{}',
                username TEXT NOT NULL DEFAULT 'anonymous',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS query_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                target_type TEXT NOT NULL,
                target_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                params_json TEXT NOT NULL DEFAULT '{}',
                is_default INTEGER NOT NULL DEFAULT 0,
                username TEXT NOT NULL DEFAULT 'anonymous',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_datasets_code ON datasets(code);
            CREATE INDEX IF NOT EXISTS idx_reports_code ON reports(code);
            CREATE INDEX IF NOT EXISTS idx_dashboards_code ON dashboards(code);
            CREATE INDEX IF NOT EXISTS idx_documents_code ON documents(code);
            CREATE INDEX IF NOT EXISTS idx_dictionaries_code ON dictionaries(code);
            CREATE INDEX IF NOT EXISTS idx_portals_code ON portals(code);
            CREATE INDEX IF NOT EXISTS idx_geo_maps_code ON geo_maps(code);
            CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_share_token ON share_links(token);
            CREATE INDEX IF NOT EXISTS idx_versions_target ON versions(target_type, target_id, version_no DESC);
            CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job_id, id DESC);
            CREATE INDEX IF NOT EXISTS idx_wb_hist_batch ON writeback_history(batch_id, id DESC);
            CREATE INDEX IF NOT EXISTS idx_query_presets_target ON query_presets(target_type, target_id, id DESC);
            """
        )

        # 为旧表幂等补齐字段
        _ensure_column(conn, "share_links", "password_hash", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "watermark_text", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "passcode", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "share_links", "allow_export", "INTEGER NOT NULL DEFAULT 1")
        _ensure_column(conn, "share_links", "max_views", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "share_links", "view_count", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "datasets", "realtime_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "datasets", "field_meta_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "datasets", "model_json", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "users", "tenant_id", "TEXT NOT NULL DEFAULT 'default'")
        _ensure_column(conn, "scheduled_jobs", "cron_expr", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "scheduled_jobs", "mail_to", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "scheduled_jobs", "params_json", "TEXT NOT NULL DEFAULT '{}'")
        for _tbl in ("datasources", "datasets", "reports", "dashboards", "documents", "portals"):
            _ensure_column(conn, _tbl, "tenant_id", "TEXT NOT NULL DEFAULT 'default'")
            _ensure_column(conn, _tbl, "owner_id", "TEXT NOT NULL DEFAULT 'admin'")
        for _soft_tbl in ("reports", "dashboards", "documents", "portals"):
            _ensure_column(conn, _soft_tbl, "deleted_at", "TEXT NOT NULL DEFAULT ''")
            _ensure_column(conn, _soft_tbl, "is_favorite", "INTEGER NOT NULL DEFAULT 0")


def init_sample_business_db() -> None:
    """初始化内置业务示例库（含销售、KPI、出库、设备、转化漏斗、大区节点与预算填报表）。"""
    sample_path = get_sample_db_path()
    conn = sqlite3.connect(str(sample_path), timeout=15.0)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS sales_orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                order_no TEXT NOT NULL,
                order_date TEXT NOT NULL,
                quarter TEXT NOT NULL,
                region TEXT NOT NULL,
                category TEXT NOT NULL,
                product_name TEXT NOT NULL,
                customer TEXT NOT NULL,
                salesperson TEXT NOT NULL,
                quantity INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                amount REAL NOT NULL,
                cost REAL NOT NULL,
                profit REAL NOT NULL,
                margin_pct REAL NOT NULL,
                status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS monthly_kpi (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                month TEXT NOT NULL,
                revenue REAL NOT NULL,
                target REAL NOT NULL,
                achieve_rate REAL NOT NULL,
                orders_count INTEGER NOT NULL,
                new_customers INTEGER NOT NULL,
                on_time_rate REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS warehouse_dispatch (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dispatch_no TEXT NOT NULL,
                dispatch_date TEXT NOT NULL,
                warehouse TEXT NOT NULL,
                customer TEXT NOT NULL,
                receiver TEXT NOT NULL,
                phone TEXT NOT NULL,
                sku_code TEXT NOT NULL,
                item_name TEXT NOT NULL,
                spec TEXT NOT NULL,
                unit TEXT NOT NULL,
                qty INTEGER NOT NULL,
                unit_price REAL NOT NULL,
                line_total REAL NOT NULL,
                remark TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS equipment_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                station TEXT NOT NULL,
                device_code TEXT NOT NULL,
                device_type TEXT NOT NULL,
                load_kw REAL NOT NULL,
                efficiency_pct REAL NOT NULL,
                temp_c REAL NOT NULL,
                uptime_hrs REAL NOT NULL,
                health_status TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sales_funnel (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stage TEXT NOT NULL,
                count INTEGER NOT NULL,
                conversion_pct REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS region_geo_nodes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                region TEXT NOT NULL,
                city TEXT NOT NULL,
                lon REAL NOT NULL,
                lat REAL NOT NULL,
                revenue REAL NOT NULL,
                orders_cnt INTEGER NOT NULL,
                load_mw REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS budget_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dept TEXT NOT NULL,
                quarter TEXT NOT NULL,
                budget_amount REAL NOT NULL,
                actual_amount REAL NOT NULL,
                owner TEXT NOT NULL,
                remark TEXT NOT NULL DEFAULT ''
            );

            CREATE INDEX IF NOT EXISTS idx_sales_region_q ON sales_orders(region, quarter);
            CREATE INDEX IF NOT EXISTS idx_sales_date ON sales_orders(order_date);
            CREATE INDEX IF NOT EXISTS idx_sales_cat ON sales_orders(category);
            """
        )

        if conn.execute("SELECT COUNT(*) FROM sales_orders").fetchone()[0] == 0:
            sales_rows = [
                ("SO-20260101", "2026-01-12", "Q1", "华东", "智能终端", "边缘算力网关 EG-400", "沪能电力科技", "林致远", 18, 4200.0, 75600.0, 48600.0, 27000.0, 35.71, "已回款"),
                ("SO-20260102", "2026-02-08", "Q1", "华东", "传感仪表", "高精度三相电表 PM-90", "苏控自动化", "林致远", 65, 1150.0, 74750.0, 46800.0, 27950.0, 37.39, "已回款"),
                ("SO-20260103", "2026-04-15", "Q2", "华东", "储能控制", "储能 BMS 主控模块", "浙电新能源", "陈嘉禾", 24, 6800.0, 163200.0, 108000.0, 55200.0, 33.82, "已回款"),
                ("SO-20260104", "2026-05-22", "Q2", "华东", "软件平台", "SCADA 监控授权包", "宁港物流集团", "陈嘉禾", 3, 38000.0, 114000.0, 29000.0, 85000.0, 74.56, "已回款"),
                ("SO-20260105", "2026-07-19", "Q3", "华东", "智能终端", "边缘算力网关 EG-400", "杭城轨交装备", "林致远", 32, 4150.0, 132800.0, 86400.0, 46400.0, 34.94, "已发货"),
                ("SO-20260106", "2026-08-28", "Q3", "华东", "传感仪表", "红外测温在线探头", "无锡精工制造", "林致远", 45, 1680.0, 75600.0, 51300.0, 24300.0, 32.14, "已回款"),
                ("SO-20260107", "2026-10-14", "Q4", "华东", "储能控制", "储能 BMS 主控模块", "常州光储电站", "陈嘉禾", 28, 6750.0, 189000.0, 126000.0, 63000.0, 33.33, "待回款"),
                ("SO-20260108", "2026-11-09", "Q4", "华东", "软件平台", "报表与大屏企业版", "沪能电力科技", "林致远", 4, 26000.0, 104000.0, 24000.0, 80000.0, 76.92, "已回款"),
                ("SO-20260201", "2026-01-20", "Q1", "华北", "传感仪表", "高精度三相电表 PM-90", "京津冀热力总公司", "赵明哲", 50, 1180.0, 59000.0, 36000.0, 23000.0, 38.98, "已回款"),
                ("SO-20260202", "2026-03-11", "Q1", "华北", "智能终端", "工业协议转换器 GT-20", "冀北风电运维", "赵明哲", 40, 2450.0, 98000.0, 66000.0, 32000.0, 32.65, "已回款"),
                ("SO-20260203", "2026-04-26", "Q2", "华北", "储能控制", "微网能量管理器 EMS", "津门智慧园区", "周静宜", 12, 9200.0, 110400.0, 79200.0, 31200.0, 28.26, "已回款"),
                ("SO-20260204", "2026-06-15", "Q2", "华北", "软件平台", "SCADA 监控授权包", "太原重工能源", "周静宜", 2, 39000.0, 78000.0, 21000.0, 57000.0, 73.08, "已发货"),
                ("SO-20260205", "2026-07-25", "Q3", "华北", "智能终端", "边缘算力网关 EG-400", "张家口绿电基地", "赵明哲", 26, 4200.0, 109200.0, 70200.0, 39000.0, 35.71, "已回款"),
                ("SO-20260206", "2026-09-10", "Q3", "华北", "传感仪表", "局部放电监测终端", "保定输变电公司", "周静宜", 15, 5400.0, 81000.0, 66000.0, 15000.0, 18.52, "待回款"),
                ("SO-20260207", "2026-10-21", "Q4", "华北", "储能控制", "微网能量管理器 EMS", "京津冀热力总公司", "赵明哲", 16, 9100.0, 145600.0, 102400.0, 43200.0, 29.67, "已回款"),
                ("SO-20260208", "2026-11-18", "Q4", "华北", "软件平台", "报表与大屏企业版", "津门智慧园区", "周静宜", 3, 28000.0, 84000.0, 19500.0, 64500.0, 76.79, "待回款"),
                ("SO-20260301", "2026-01-27", "Q1", "华南", "储能控制", "储能 BMS 主控模块", "深南电池系统", "黄启明", 20, 6850.0, 137000.0, 90000.0, 47000.0, 34.31, "已回款"),
                ("SO-20260302", "2026-02-24", "Q1", "华南", "智能终端", "边缘算力网关 EG-400", "穗港智慧水务", "黄启明", 22, 4180.0, 91960.0, 59400.0, 32560.0, 35.41, "已回款"),
                ("SO-20260303", "2026-05-06", "Q2", "华南", "传感仪表", "红外测温在线探头", "佛山陶业集团", "陆思远", 60, 1650.0, 99000.0, 71400.0, 27600.0, 27.88, "已回款"),
                ("SO-20260304", "2026-06-19", "Q2", "华南", "软件平台", "SCADA 监控授权包", "东莞智能工厂", "陆思远", 3, 37500.0, 112500.0, 28500.0, 84000.0, 74.67, "已回款"),
                ("SO-20260305", "2026-08-03", "Q3", "华南", "储能控制", "微网能量管理器 EMS", "珠海海岛微网", "黄启明", 14, 9300.0, 130200.0, 91000.0, 39200.0, 30.11, "已发货"),
                ("SO-20260306", "2026-09-17", "Q3", "华南", "智能终端", "工业协议转换器 GT-20", "南宁轨道能源", "陆思远", 35, 2400.0, 84000.0, 65100.0, 18900.0, 22.50, "已回款"),
                ("SO-20260307", "2026-10-28", "Q4", "华南", "传感仪表", "高精度三相电表 PM-90", "惠州石化园区", "黄启明", 80, 1120.0, 89600.0, 57600.0, 32000.0, 35.71, "已回款"),
                ("SO-20260308", "2026-11-22", "Q4", "华南", "储能控制", "储能 BMS 主控模块", "深南电池系统", "黄启明", 30, 6700.0, 201000.0, 138000.0, 63000.0, 31.34, "待回款"),
                ("SO-20260401", "2026-02-14", "Q1", "西南", "传感仪表", "水电站振动传感器", "川西水电开发", "唐志恒", 30, 2900.0, 87000.0, 57000.0, 30000.0, 34.48, "已回款"),
                ("SO-20260402", "2026-03-26", "Q1", "西南", "智能终端", "工业协议转换器 GT-20", "渝江智慧配网", "唐志恒", 28, 2500.0, 70000.0, 49000.0, 21000.0, 30.00, "已回款"),
                ("SO-20260403", "2026-05-14", "Q2", "西南", "软件平台", "报表与大屏企业版", "滇能调度中心", "宋雅雯", 2, 27500.0, 55000.0, 13000.0, 42000.0, 76.36, "已回款"),
                ("SO-20260404", "2026-06-27", "Q2", "西南", "储能控制", "微网能量管理器 EMS", "贵阳算力枢纽", "宋雅雯", 10, 9150.0, 91500.0, 76000.0, 15500.0, 16.94, "待回款"),
                ("SO-20260405", "2026-08-12", "Q3", "西南", "传感仪表", "水电站振动传感器", "金沙江梯级电站", "唐志恒", 42, 2850.0, 119700.0, 79800.0, 39900.0, 33.33, "已回款"),
                ("SO-20260406", "2026-09-25", "Q3", "西南", "智能终端", "边缘算力网关 EG-400", "成都高新产城", "宋雅雯", 19, 4220.0, 80180.0, 51300.0, 28880.0, 36.02, "已发货"),
                ("SO-20260407", "2026-10-30", "Q4", "西南", "储能控制", "储能 BMS 主控模块", "雅砻江光储项目", "唐志恒", 22, 6800.0, 149600.0, 101200.0, 48400.0, 32.35, "已回款"),
                ("SO-20260408", "2026-11-25", "Q4", "西南", "软件平台", "SCADA 监控授权包", "渝江智慧配网", "宋雅雯", 2, 38500.0, 77000.0, 19000.0, 58000.0, 75.32, "待回款"),
            ]
            conn.executemany(
                """
                INSERT INTO sales_orders (
                    order_no, order_date, quarter, region, category, product_name,
                    customer, salesperson, quantity, unit_price, amount, cost,
                    profit, margin_pct, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                sales_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM monthly_kpi").fetchone()[0] == 0:
            kpi_rows = [
                ("2026-01", 271600.0, 260000.0, 104.46, 38, 6, 97.4),
                ("2026-02", 253710.0, 250000.0, 101.48, 34, 5, 96.8),
                ("2026-03", 289400.0, 280000.0, 103.36, 42, 8, 98.1),
                ("2026-04", 312600.0, 300000.0, 104.20, 46, 9, 97.9),
                ("2026-05", 298500.0, 310000.0, 96.29, 41, 7, 95.6),
                ("2026-06", 346800.0, 330000.0, 105.09, 51, 11, 98.5),
                ("2026-07", 331900.0, 320000.0, 103.72, 49, 8, 97.2),
                ("2026-08", 358400.0, 350000.0, 102.40, 54, 10, 98.0),
                ("2026-09", 342100.0, 360000.0, 95.03, 48, 7, 94.8),
                ("2026-10", 424200.0, 400000.0, 106.05, 62, 13, 98.7),
                ("2026-11", 466000.0, 430000.0, 108.37, 67, 15, 99.1),
                ("2026-12", 492500.0, 460000.0, 107.07, 71, 16, 99.3),
            ]
            conn.executemany(
                "INSERT INTO monthly_kpi (month, revenue, target, achieve_rate, orders_count, new_customers, on_time_rate) VALUES (?, ?, ?, ?, ?, ?, ?)",
                kpi_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM warehouse_dispatch").fetchone()[0] == 0:
            disp_rows = [
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "EG-400-STD", "边缘算力网关 EG-400", "4G/RS485/导轨式", "台", 12, 4200.0, 50400.0, "含电源适配器"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "PM-90-PRO", "高精度三相电表 PM-90", "0.2S级/互感接入", "只", 30, 1150.0, 34500.0, "出厂检定报告随箱"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "BMS-M100", "储能 BMS 主控模块", "1500V/CAN-FD", "套", 6, 6800.0, 40800.0, "防静电木箱封装"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "IR-T20", "红外测温在线探头", "-20~200°C/IP67", "支", 20, 1680.0, 33600.0, "标配 5m 屏蔽线"),
                ("CK-20261128-001", "2026-11-28", "苏州一号智能仓", "沪能电力科技有限公司", "张文博", "138-0021-4589", "SW-LIC-01", "SCADA 监控授权加密狗", "2000点/永久版", "个", 2, 18500.0, 37000.0, "含纸质授权证书"),
            ]
            conn.executemany(
                "INSERT INTO warehouse_dispatch (dispatch_no, dispatch_date, warehouse, customer, receiver, phone, sku_code, item_name, spec, unit, qty, unit_price, line_total, remark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                disp_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM equipment_metrics").fetchone()[0] == 0:
            eq_rows = [
                ("华东主站", "INV-101", "逆变器", 482.5, 97.8, 41.2, 4120.5, "正常"),
                ("华东主站", "PCS-102", "储能变流器", 620.0, 96.4, 44.8, 3890.0, "正常"),
                ("华北主站", "TRF-201", "主变压器", 845.2, 98.6, 58.3, 5210.2, "预警"),
                ("华北主站", "PCS-202", "储能变流器", 510.4, 95.9, 46.1, 3640.8, "正常"),
                ("华南主站", "INV-301", "逆变器", 538.9, 97.2, 43.5, 4310.0, "正常"),
                ("华南主站", "BMS-302", "电池簇控制器", 295.0, 94.1, 52.6, 2980.4, "预警"),
                ("西南主站", "TUR-401", "水轮机组", 1120.8, 93.8, 49.0, 6120.0, "正常"),
                ("西南主站", "TRF-402", "升压变压器", 968.4, 98.1, 61.7, 5780.6, "告警"),
            ]
            conn.executemany(
                "INSERT INTO equipment_metrics (station, device_code, device_type, load_kw, efficiency_pct, temp_c, uptime_hrs, health_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                eq_rows,
            )

        if conn.execute("SELECT COUNT(*) FROM sales_funnel").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO sales_funnel (stage, count, conversion_pct) VALUES (?, ?, ?)",
                [
                    ("线索触达", 1420, 100.0), ("技术交流", 860, 60.6), ("方案报价", 490, 34.5),
                    ("商务评审", 268, 18.9), ("合同签约", 164, 11.5), ("全款回款", 138, 9.7),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM region_geo_nodes").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO region_geo_nodes (region, city, lon, lat, revenue, orders_cnt, load_mw) VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    ("华东", "上海", 121.47, 31.23, 928950.0, 8, 184.5),
                    ("华北", "北京", 116.40, 39.90, 765200.0, 8, 162.0),
                    ("华南", "深圳", 114.06, 22.54, 945260.0, 8, 198.4),
                    ("西南", "成都", 104.07, 30.67, 729980.0, 8, 146.2),
                    ("华中", "武汉", 114.31, 30.59, 412000.0, 5, 112.8),
                    ("西北", "西安", 108.94, 34.34, 326000.0, 4, 94.6),
                ],
            )

        if conn.execute("SELECT COUNT(*) FROM budget_entries").fetchone()[0] == 0:
            conn.executemany(
                "INSERT INTO budget_entries (dept, quarter, budget_amount, actual_amount, owner, remark) VALUES (?, ?, ?, ?, ?, ?)",
                [
                    ("研发中心", "Q4", 480000.0, 452000.0, "王晨曦", "算力平台研发"),
                    ("华东大区", "Q4", 360000.0, 381000.0, "林致远", "电网大客户交付"),
                    ("华北大区", "Q4", 280000.0, 265000.0, "赵明哲", "冬季供热扩容"),
                    ("华南大区", "Q4", 340000.0, 356000.0, "黄启明", "储能站并网"),
                    ("西南大区", "Q4", 240000.0, 228000.0, "唐志恒", "水电巡检项目"),
                ],
            )

        conn.commit()
    finally:
        conn.close()
