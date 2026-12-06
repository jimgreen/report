"""Report 平台全局配置模块（集中管理 Workspace 工作区与 Scene 业务场景配置）。

程序各模块（后端启动入口、数据库层、预置种子、REST API 路由及前端运行时初始化）
均直接从本模块读取配置，避免在业务代码中分散硬编码。
支持通过环境变量在不改文件的情况下按部署环境动态覆盖：
- `REPORT_WORKSPACE`       覆盖工作空间根目录
- `REPORT_WORKSPACE_CODE`  覆盖工作空间标识
- `REPORT_WORKSPACE_NAME`  覆盖工作空间名称
- `REPORT_DATA_DIR`        覆盖数据存储根目录
- `REPORT_DEFAULT_VIEW`    覆盖默认进入的前端视图（workspace / sheetDesigner / screenDesigner / docDesigner / dataCenter / webDesigner）
- `REPORT_DEFAULT_TAB`     覆盖工作台默认标签页（reports / dashboards / documents / portals）
- `REPORT_DEFAULT_SCENE`   覆盖默认激活的业务场景编码
- `REPORT_HOST` / `REPORT_PORT` / `REPORT_RELOAD` 覆盖服务监听地址、端口与热重载开关
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
from typing import Any

# ==================== 1. Workspace 工作空间配置 ====================

WORKSPACE: dict[str, Any] = {
    # 工作空间唯一标识与显示名称
    "code": "default",
    "name": "Report",
    # 工作空间根目录（默认锚定 config.py 所在目录，也可直接修改为绝对路径）
    "root_dir": Path(__file__).resolve().parent,
    # 数据存储目录（None 表示默认使用 <root_dir>/data，也可改为任意绝对路径）
    "data_dir": None,
    # 前端静态资源目录（None 表示默认使用 <root_dir>/frontend）
    "frontend_dir": None,
    # 打开系统后默认进入的视图与工作台标签页
    "default_view": "workspace",
    "default_tab": "reports",
    # Web 服务默认监听配置
    "host": "127.0.0.1",
    "port": 18085,
    "reload": False,
}

# ==================== 2. Scene 业务场景配置 ====================

SCENE: dict[str, Any] = {
    # 全局默认业务场景编码（新资源归属、未指定场景回退、删除其他场景后的默认迁移目标）
    "default_code": "general",
    "default_name": "通用经营与办公",
    # 不可被删除的受保护内置场景编码集合
    "protected_codes": ("general",),
    # 系统启动幂等预置的一级业务场景列表：(code, name, description, sort_order)
    "builtin_scenes": [
        {
            "code": "general",
            "name": "通用经营与办公",
            "description": "销售、财务预算、仓库套打、经营大屏与综合分析报告",
            "sort_order": 10,
        },
        {
            "code": "power_grid",
            "name": "电力系统在线监控",
            "description": "220kV/110kV变电站在线遥测、重载预警、线损治理与供电可靠性分析",
            "sort_order": 20,
        },
        {
            "code": "microgrid",
            "name": "新能源微电网监控",
            "description": "源网荷储24小时运行、储能SOC、峰谷套利与离网保电分析",
            "sort_order": 30,
        },
        {
            "code": "city_energy",
            "name": "城市能源互联网",
            "description": "城区电/热/冷/气多能耦合、虚拟电厂VPP响应与绿色交通碳效分析",
            "sort_order": 40,
        },
        {
            "code": "zero_carbon",
            "name": "多能互补零碳园区",
            "description": "屋顶光伏/地源热泵/冰蓄冷多能互补、绿电占比与ESG碳账单核算",
            "sort_order": 50,
        },
        {
            "code": "antarctic_cluster",
            "name": "南极考察站集群微网",
            "description": "南极多座考察站极昼极夜风光氢储协同与节油分析",
            "sort_order": 60,
        },
        {
            "code": "antarctic_qinling",
            "name": "南极某考察站",
            "description": "南极某考察站10套发电/储能/负载单元设备级实时监视、余热回收与值班保电",
            "sort_order": 70,
        },
    ],
}


# ==================== 3. 运行时读取接口（支持环境变量覆盖） ====================

def get_workspace_dir() -> Path:
    """获取当前工作空间根目录。"""
    env_ws = (os.environ.get("REPORT_WORKSPACE") or "").strip()
    if env_ws:
        return Path(env_ws).expanduser().resolve()
    raw = WORKSPACE.get("root_dir")
    return Path(raw).expanduser().resolve() if raw else Path(__file__).resolve().parent


def get_data_dir() -> Path:
    """获取数据存储根目录（优先读取 REPORT_DATA_DIR，其次读取 WORKSPACE['data_dir']，默认 <workspace>/data）。"""
    env_dir = (os.environ.get("REPORT_DATA_DIR") or "").strip()
    if env_dir:
        path = Path(env_dir).expanduser()
    elif WORKSPACE.get("data_dir"):
        path = Path(str(WORKSPACE["data_dir"])).expanduser()
    else:
        path = get_workspace_dir() / "data"
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_frontend_dir() -> Path:
    """获取前端静态资源目录。"""
    raw = WORKSPACE.get("frontend_dir")
    return Path(str(raw)).expanduser().resolve() if raw else (get_workspace_dir() / "frontend")


def get_workspace_code() -> str:
    """获取工作空间唯一标识。"""
    return (os.environ.get("REPORT_WORKSPACE_CODE") or str(WORKSPACE.get("code") or "default")).strip() or "default"


def get_workspace_name() -> str:
    """获取工作空间显示名称。"""
    return (os.environ.get("REPORT_WORKSPACE_NAME") or str(WORKSPACE.get("name") or "Report")).strip() or "Report"


def get_default_workspace_view() -> str:
    """获取前端默认进入的视图标识。"""
    return (os.environ.get("REPORT_DEFAULT_VIEW") or str(WORKSPACE.get("default_view") or "workspace")).strip() or "workspace"


def get_default_workspace_tab() -> str:
    """获取工作台默认激活的模板页签。"""
    return (os.environ.get("REPORT_DEFAULT_TAB") or str(WORKSPACE.get("default_tab") or "reports")).strip() or "reports"


def get_server_host() -> str:
    """获取 Web 服务监听主机。"""
    return (os.environ.get("REPORT_HOST") or os.environ.get("THREPORT_HOST") or str(WORKSPACE.get("host") or "127.0.0.1")).strip()


def get_server_port() -> int:
    """获取 Web 服务监听端口。"""
    raw = os.environ.get("REPORT_PORT") or os.environ.get("THREPORT_PORT") or str(WORKSPACE.get("port") or 18085)
    try:
        return int(raw)
    except ValueError:
        return int(WORKSPACE.get("port") or 18085)


def get_server_reload() -> bool:
    """获取 Web 服务是否启用热重载。"""
    env_r = os.environ.get("REPORT_RELOAD") or os.environ.get("THREPORT_RELOAD")
    if env_r is not None:
        return env_r.strip() == "1"
    return bool(WORKSPACE.get("reload", False))


def get_default_scene_code() -> str:
    """获取全局默认业务场景编码。"""
    return (os.environ.get("REPORT_DEFAULT_SCENE") or str(SCENE.get("default_code") or "general")).strip() or "general"


def get_default_scene_name() -> str:
    """获取全局默认业务场景名称。"""
    code = get_default_scene_code()
    for item in get_builtin_scenes():
        if item["code"] == code:
            return item["name"]
    return str(SCENE.get("default_name") or code)


def get_protected_scene_codes() -> tuple[str, ...]:
    """获取受保护、不允许删除的场景编码集合（始终包含默认场景）。"""
    codes = [str(c).strip() for c in (SCENE.get("protected_codes") or ()) if str(c).strip()]
    default_c = get_default_scene_code()
    if default_c not in codes:
        codes.insert(0, default_c)
    return tuple(codes)


def get_builtin_scenes() -> list[dict[str, Any]]:
    """返回内置一级业务场景配置副本列表。"""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for idx, item in enumerate(SCENE.get("builtin_scenes") or (), start=1):
        if not isinstance(item, dict):
            continue
        code = str(item.get("code") or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        out.append({
            "code": code,
            "name": str(item.get("name") or code).strip(),
            "description": str(item.get("description") or "").strip(),
            "sort_order": int(item.get("sort_order") or idx * 10),
        })
    return out


def get_workspace_config() -> dict[str, Any]:
    """返回序列化友好的工作空间配置摘要。"""
    return {
        "code": get_workspace_code(),
        "name": get_workspace_name(),
        "root_dir": str(get_workspace_dir()),
        "data_dir": str(get_data_dir()),
        "default_view": get_default_workspace_view(),
        "default_tab": get_default_workspace_tab(),
        "host": get_server_host(),
        "port": get_server_port(),
    }


def get_scene_config() -> dict[str, Any]:
    """返回序列化友好的业务场景配置摘要。"""
    return {
        "default_code": get_default_scene_code(),
        "default_name": get_default_scene_name(),
        "protected_codes": list(get_protected_scene_codes()),
        "builtin_scenes": get_builtin_scenes(),
    }


def get_runtime_config() -> dict[str, Any]:
    """返回供前后端共同消费的运行时 Workspace 与 Scene 配置。"""
    return {
        "workspace": {
            "code": get_workspace_code(),
            "name": get_workspace_name(),
            "root_dir": str(get_workspace_dir()),
            "default_view": get_default_workspace_view(),
            "default_tab": get_default_workspace_tab(),
        },
        "scene": get_scene_config(),
    }


def add_workspace_scene_args(parser: argparse.ArgumentParser) -> argparse.ArgumentParser:
    """为任意命令行程序统一注册 `--workspace`、`--scene` 与 `--data-dir` 参数。"""
    parser.add_argument(
        "--workspace",
        "--workspace-dir",
        dest="workspace",
        default=None,
        help="可选：指定工作空间目录路径或工作空间标识（未指定时使用 config.py 中的配置）",
    )
    parser.add_argument(
        "--scene",
        dest="scene",
        default=None,
        help="可选：指定默认业务场景编码（未指定时使用 config.py 中的配置）",
    )
    parser.add_argument(
        "--data-dir",
        dest="data_dir",
        default=None,
        help="可选：指定数据存储目录（未指定时使用 config.py 中的配置）",
    )
    return parser


def resolve_workspace_scene(
    workspace: str | Path | None = None,
    scene: str | None = None,
    data_dir: str | Path | None = None,
    *,
    apply_env: bool = True,
) -> dict[str, Any]:
    """按优先级解析并可选应用运行时 workspace / scene 配置：显式入参 > 环境变量 > config.py 默认值。"""
    ws_arg = str(workspace).strip() if workspace is not None else ""
    sc_arg = str(scene).strip() if scene is not None else ""
    dd_arg = str(data_dir).strip() if data_dir is not None else ""

    if apply_env:
        if ws_arg:
            p = Path(ws_arg).expanduser()
            is_path_like = (
                any(sep in ws_arg for sep in ("/", "\\", ":"))
                or ws_arg in (".", "..")
                or p.exists()
            )
            if is_path_like:
                os.environ["REPORT_WORKSPACE"] = str(p.resolve())
            else:
                os.environ["REPORT_WORKSPACE_CODE"] = ws_arg
        if sc_arg:
            os.environ["REPORT_DEFAULT_SCENE"] = sc_arg
        if dd_arg:
            os.environ["REPORT_DATA_DIR"] = str(Path(dd_arg).expanduser().resolve())

    eff_ws_dir = get_workspace_dir()
    eff_ws_code = get_workspace_code()
    eff_scene = get_default_scene_code()
    if not apply_env:
        if ws_arg:
            p = Path(ws_arg).expanduser()
            if any(sep in ws_arg for sep in ("/", "\\", ":")) or ws_arg in (".", "..") or p.exists():
                eff_ws_dir = p.resolve()
            else:
                eff_ws_code = ws_arg
        if sc_arg:
            eff_scene = sc_arg

    return {
        "workspace_code": eff_ws_code,
        "workspace_dir": eff_ws_dir,
        "data_dir": Path(dd_arg).expanduser().resolve() if (dd_arg and not apply_env) else get_data_dir(),
        "frontend_dir": get_frontend_dir() if apply_env else (eff_ws_dir / "frontend"),
        "scene": eff_scene,
    }


def apply_cli_overrides(args: argparse.Namespace) -> dict[str, Any]:
    """将 argparse 解析结果中的 workspace / scene / data_dir 应用到当前运行环境并返回生效配置。"""
    return resolve_workspace_scene(
        workspace=getattr(args, "workspace", None),
        scene=getattr(args, "scene", None),
        data_dir=getattr(args, "data_dir", None),
        apply_env=True,
    )


# ==================== 4. 便捷只读常量（供各模块直接 import 使用） ====================

WORKSPACE_DIR: Path = get_workspace_dir()
FRONTEND_DIR: Path = get_frontend_dir()
WORKSPACE_CODE: str = get_workspace_code()
WORKSPACE_NAME: str = get_workspace_name()
DEFAULT_WORKSPACE_VIEW: str = get_default_workspace_view()
DEFAULT_WORKSPACE_TAB: str = get_default_workspace_tab()
SERVER_HOST: str = get_server_host()
SERVER_PORT: int = get_server_port()
SERVER_RELOAD: bool = get_server_reload()

DEFAULT_SCENE_CODE: str = get_default_scene_code()
DEFAULT_SCENE_NAME: str = get_default_scene_name()
PROTECTED_SCENE_CODES: tuple[str, ...] = get_protected_scene_codes()
BUILTIN_SCENES: list[dict[str, Any]] = get_builtin_scenes()
