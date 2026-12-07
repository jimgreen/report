"""全平台统一格式运行配置模块（workspace + runtime + scene + host + port/ports）· REPORT。

结构约定：
1. 【公共标准段】与全平台各模块格式完全一致，管理 ``WORKSPACE``、``RUNTIME``、``SCENE``、
   ``HOST``、``PORT`` 与多服务 ``PORTS``；
2. 【模块专有扩展段】保留 Report 平台独有的工作台视图/页签、数据与前端目录、内置一级业务场景
   清单、受保护场景集合及全部既有读写函数与只读常量。
"""

from __future__ import annotations

import argparse
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Callable, Mapping

# ==================== 1. 公共基础配置（统一由上级公共 config.py 下发） ====================
MODULE_NAME: str = "report"
ENV_PREFIX: str = "REPORT"

# 本模块仓库根目录（用于解析相对路径形式的 WORKSPACE）
PROJECT_ROOT: Path = Path(__file__).resolve().parent


def _load_platform_defaults(
    module_name: str,
    project_root: Path,
    fallback: Mapping[str, object],
) -> dict[str, object]:
    """优先从上级公共 config.py（如 D:\\codex\\config.py）加载公用字段，缺失时平滑回退。"""
    import importlib.util
    import sys

    shared_path = project_root.parent / "config.py"
    if shared_path.is_file():
        mod_key = "_codex_platform_config"
        shared_mod = sys.modules.get(mod_key)
        cached_file = getattr(shared_mod, "__file__", None) if shared_mod is not None else None
        if shared_mod is None or not cached_file or Path(cached_file).resolve() != shared_path.resolve():
            spec = importlib.util.spec_from_file_location(mod_key, shared_path)
            if spec is not None and spec.loader is not None:
                loaded = importlib.util.module_from_spec(spec)
                sys.modules[mod_key] = loaded
                spec.loader.exec_module(loaded)
                shared_mod = loaded
        getter = getattr(shared_mod, "get_module_config", None)
        if callable(getter):
            return dict(getter(module_name, project_root=project_root, fallback=fallback))
    return {
        "workspace": fallback["workspace"],
        "runtime": fallback["runtime"],
        "scene": fallback["scene"],
        "host": fallback["host"],
        "port": fallback["port"],
        "ports": dict(fallback["ports"]),  # type: ignore[arg-type]
    }


# 默认工作区 / 运行态 / 场景 / 监听地址 / 端口统一从公共 config.py 读取（独立部署无上级文件时使用兜底）
_PLATFORM_DEFAULTS = _load_platform_defaults(
    MODULE_NAME,
    PROJECT_ROOT,
    fallback={
        "workspace": ".",
        "runtime": "",
        "scene": "general",
        "host": "127.0.0.1",
        "port": 18085,
        "ports": {"web": 18085, "print_bridge": 18099, "standalone": 8088},
    },
)
WORKSPACE: str = str(_PLATFORM_DEFAULTS["workspace"])
RUNTIME: str = str(_PLATFORM_DEFAULTS["runtime"])
SCENE: str = str(_PLATFORM_DEFAULTS["scene"])
HOST: str = str(_PLATFORM_DEFAULTS["host"])
PORT: int = int(_PLATFORM_DEFAULTS["port"])  # type: ignore[arg-type]
PORTS: dict[str, int] = {str(k): int(v) for k, v in dict(_PLATFORM_DEFAULTS["ports"]).items()}  # type: ignore[arg-type]


# ==================== 2. 公共标准配置核心（跨模块格式完全一致） ====================
def normalize_subpath(value: str | os.PathLike[str] | None, *, field_name: str = "subpath") -> str:
    """规范化并校验相对子路径（runtime / scene），禁止绝对路径与向上穿越（..）。"""
    if value is None:
        return ""
    raw = os.fspath(value).strip()
    if not raw or raw in (".", "./", ".\\"):
        return ""
    if PureWindowsPath(raw).is_absolute() or PurePosixPath(raw).is_absolute() or raw.startswith(("/", "\\")):
        raise ValueError(f"{field_name} 必须是相对子路径，不能使用绝对路径：{raw!r}")
    parts: list[str] = []
    for part in raw.replace("\\", "/").split("/"):
        if not part or part == ".":
            continue
        if part == "..":
            raise ValueError(f"{field_name} 不能包含向上穿越路径 '..'：{raw!r}")
        parts.append(part)
    return "/".join(parts)


def normalize_host(value: str | None, *, default: str = HOST) -> str:
    if value is None:
        return str(default).strip() or "127.0.0.1"
    text = str(value).strip()
    return text if text else (str(default).strip() or "127.0.0.1")


def normalize_port(value: int | str | None, *, default: int = PORT) -> int:
    if value is None or (isinstance(value, str) and not value.strip()):
        port = int(default)
    elif isinstance(value, bool):
        raise ValueError(f"port 必须为 1..65535 的整数，不能为布尔值：{value!r}")
    else:
        try:
            port = int(str(value).strip())
        except (TypeError, ValueError) as exc:
            raise ValueError(f"port 必须为 1..65535 的整数：{value!r}") from exc
    if not (1 <= port <= 65535):
        raise ValueError(f"port 超出合法范围（1..65535）：{port}")
    return port


def _normalize_service_key(service: str) -> str:
    key = str(service).strip().lower()
    if not key:
        raise ValueError("service 标识不能为空")
    return key


def _service_env_token(service: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", _normalize_service_key(service)).strip("_").upper()


def _resolve_workspace_path(
    value: str | os.PathLike[str],
    *,
    base_dir: Path | None = None,
) -> Path:
    path = Path(os.fspath(value)).expanduser()
    if not path.is_absolute():
        anchor = base_dir.resolve() if base_dir is not None else PROJECT_ROOT
        path = anchor / path
    return Path(os.path.abspath(path))


@dataclass(frozen=True)
class BaseRuntimeConfig:
    """全平台统一运行配置基类（workspace / runtime / scene / host / port + 多服务 ports）。"""

    workspace: Path
    runtime: str
    scene: str
    host: str
    port: int
    ports: tuple[tuple[str, int], ...] = ()
    overridden: bool = False
    path_overridden: bool = False

    @property
    def ports_dict(self) -> dict[str, int]:
        return dict(self.ports)

    def get_port(self, service: str | None = None) -> int:
        if service is None or not str(service).strip():
            return self.port
        key = _normalize_service_key(service)
        return self.ports_dict.get(key, self.port)

    @property
    def scene_root_dir(self) -> Path:
        """当前场景共享根目录（``<workspace>/<scene>``；``scene`` 为空时等于 ``workspace``）。"""
        target = Path(os.path.abspath(self.workspace / self.scene)) if self.scene else self.workspace
        try:
            target.relative_to(self.workspace)
        except ValueError as exc:
            raise ValueError(f"scene 路径不能超出 workspace 根目录：{self.scene!r}") from exc
        return target

    @property
    def runtime_dir(self) -> Path:
        """当前场景运行态目录（``<workspace>[/<scene>][/<runtime>]``）。"""
        base = self.scene_root_dir
        target = Path(os.path.abspath(base / self.runtime)) if self.runtime else base
        try:
            target.relative_to(self.workspace)
        except ValueError as exc:
            raise ValueError(f"runtime 路径不能超出 workspace 根目录：{self.runtime!r}") from exc
        return target

    @property
    def scene_dir(self) -> Path:
        """当前场景生效根目录（``<workspace>[/<scene>][/<runtime>]``，等同于 ``runtime_dir``）。"""
        return self.runtime_dir

    @property
    def sqldb_dir(self) -> Path:
        return self.scene_dir / "sqldb"

    def to_dict(self) -> dict[str, object]:
        return {
            "module": MODULE_NAME,
            "workspace": str(self.workspace),
            "runtime": self.runtime,
            "scene": self.scene,
            "host": self.host,
            "port": self.port,
            "ports": self.ports_dict,
            "scene_dir": str(self.scene_dir),
            "sqldb_dir": str(self.sqldb_dir),
        }


# ==================== 3. 模块专有配置与路径扩展区（REPORT 专有工作台与业务场景） ====================
@dataclass(frozen=True)
class RuntimeConfig(BaseRuntimeConfig):
    """Report 模块运行配置。"""


WORKSPACE_SETTINGS: dict[str, Any] = {
    "code": "default",
    "name": "Report",
    "data_dir": None,
    "frontend_dir": None,
    "default_view": "workspace",
    "default_tab": "reports",
    "reload": False,
}

SCENE_SETTINGS: dict[str, Any] = {
    "default_name": "通用经营与办公",
    "protected_codes": ("general",),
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


def get_workspace_dir() -> Path:
    """获取当前工作空间根目录（联动统一 get_workspace 与 REPORT_WORKSPACE）。"""
    return get_workspace()


def get_data_dir() -> Path:
    """获取数据存储根目录（优先读取 REPORT_DATA_DIR，其次 WORKSPACE_SETTINGS['data_dir']，默认 <workspace>/data）。"""
    env_dir = (os.environ.get("REPORT_DATA_DIR") or "").strip()
    if env_dir:
        path = Path(env_dir).expanduser()
    elif WORKSPACE_SETTINGS.get("data_dir"):
        path = Path(str(WORKSPACE_SETTINGS["data_dir"])).expanduser()
    else:
        path = get_workspace_dir() / "data"
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_frontend_dir() -> Path:
    """获取前端静态资源目录。"""
    raw = WORKSPACE_SETTINGS.get("frontend_dir")
    return Path(str(raw)).expanduser().resolve() if raw else (get_workspace_dir() / "frontend")


def get_workspace_code() -> str:
    """获取工作空间唯一标识。"""
    return (os.environ.get("REPORT_WORKSPACE_CODE") or str(WORKSPACE_SETTINGS.get("code") or "default")).strip() or "default"


def get_workspace_name() -> str:
    """获取工作空间显示名称。"""
    return (os.environ.get("REPORT_WORKSPACE_NAME") or str(WORKSPACE_SETTINGS.get("name") or "Report")).strip() or "Report"


def get_default_workspace_view() -> str:
    """获取前端默认进入的视图标识。"""
    return (os.environ.get("REPORT_DEFAULT_VIEW") or str(WORKSPACE_SETTINGS.get("default_view") or "workspace")).strip() or "workspace"


def get_default_workspace_tab() -> str:
    """获取工作台默认激活的模板页签。"""
    return (os.environ.get("REPORT_DEFAULT_TAB") or str(WORKSPACE_SETTINGS.get("default_tab") or "reports")).strip() or "reports"


def get_server_host() -> str:
    """获取 Web 服务监听主机（联动统一 get_host）。"""
    return get_host()


def get_server_port() -> int:
    """获取 Web 服务监听端口（联动统一 get_port('web')）。"""
    try:
        return get_port("web")
    except ValueError:
        return int(PORT)


def get_server_reload() -> bool:
    """获取 Web 服务是否启用热重载。"""
    env_r = os.environ.get("REPORT_RELOAD") or os.environ.get("THREPORT_RELOAD")
    if env_r is not None:
        return env_r.strip() == "1"
    return bool(WORKSPACE_SETTINGS.get("reload", False))


def get_default_scene_code() -> str:
    """获取全局默认业务场景编码（联动统一 get_scene）。"""
    return get_scene() or str(SCENE or "general").strip() or "general"


def get_default_scene_name() -> str:
    """获取全局默认业务场景名称。"""
    code = get_default_scene_code()
    for item in get_builtin_scenes():
        if item["code"] == code:
            return item["name"]
    return str(SCENE_SETTINGS.get("default_name") or code)


def get_protected_scene_codes() -> tuple[str, ...]:
    """获取受保护、不允许删除的场景编码集合（始终包含默认场景）。"""
    codes = [str(c).strip() for c in (SCENE_SETTINGS.get("protected_codes") or ()) if str(c).strip()]
    default_c = get_default_scene_code()
    if default_c not in codes:
        codes.insert(0, default_c)
    return tuple(codes)


def get_builtin_scenes() -> list[dict[str, Any]]:
    """返回内置一级业务场景配置副本列表。"""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for idx, item in enumerate(SCENE_SETTINGS.get("builtin_scenes") or (), start=1):
        if not isinstance(item, dict):
            continue
        code = str(item.get("code") or "").strip()
        if not code or code in seen:
            continue
        seen.add(code)
        out.append(
            {
                "code": code,
                "name": str(item.get("name") or code).strip(),
                "description": str(item.get("description") or "").strip(),
                "sort_order": int(item.get("sort_order") or idx * 10),
            }
        )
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
    """向后兼容：为命令行程序注册 `--workspace`、`--runtime`、`--scene` 与 `--data-dir` 参数。"""
    add_config_arguments(parser, include_server=False)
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
    runtime: str | None = None,
    apply_env: bool = True,
) -> dict[str, Any]:
    """按优先级解析并可选应用运行时 workspace / runtime / scene 配置。"""
    ws_arg = str(workspace).strip() if workspace is not None else ""
    rt_arg = str(runtime).strip() if runtime is not None else ""
    sc_arg = str(scene).strip() if scene is not None else ""
    dd_arg = str(data_dir).strip() if data_dir is not None else ""

    if apply_env:
        if ws_arg:
            p = Path(ws_arg).expanduser()
            is_path_like = any(sep in ws_arg for sep in ("/", "\\", ":")) or ws_arg in (".", "..") or p.exists()
            if is_path_like:
                os.environ["REPORT_WORKSPACE"] = str(p.resolve())
            else:
                os.environ["REPORT_WORKSPACE_CODE"] = ws_arg
        if runtime is not None:
            os.environ["REPORT_RUNTIME"] = rt_arg
        if sc_arg:
            os.environ["REPORT_DEFAULT_SCENE"] = sc_arg
            os.environ["REPORT_SCENE"] = sc_arg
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
        "runtime": rt_arg if runtime is not None else get_runtime(),
        "data_dir": Path(dd_arg).expanduser().resolve() if (dd_arg and not apply_env) else get_data_dir(),
        "frontend_dir": get_frontend_dir() if apply_env else (eff_ws_dir / "frontend"),
        "scene": eff_scene,
    }


def apply_cli_overrides(args: argparse.Namespace) -> dict[str, Any]:
    """向后兼容：将 argparse 解析结果中的 workspace / runtime / scene / data_dir 应用到当前运行环境。"""
    return resolve_workspace_scene(
        workspace=getattr(args, "workspace", None),
        runtime=getattr(args, "runtime", None),
        scene=getattr(args, "scene", None),
        data_dir=getattr(args, "data_dir", None),
        apply_env=True,
    )


# ==================== 4. 公共运行时管理与统一 CLI 参数接口 ====================
ConfigListener = Callable[[RuntimeConfig], None]

_CONFIG_LOCK = threading.RLock()
_LISTENERS: list[ConfigListener] = []


def _read_env(*names: str) -> str | None:
    for name in names:
        if name in os.environ:
            return os.environ[name]
    return None


def _default_ports_map() -> dict[str, int]:
    merged: dict[str, int] = {}
    for key, val in PORTS.items():
        merged[_normalize_service_key(key)] = normalize_port(val, default=PORT)
    if not merged:
        merged["default"] = normalize_port(PORT, default=PORT)
    return merged


def resolve_config(
    workspace: str | os.PathLike[str] | None = None,
    runtime: str | os.PathLike[str] | None = None,
    scene: str | os.PathLike[str] | None = None,
    host: str | None = None,
    port: int | str | None = None,
    *,
    service: str | None = None,
    ports: Mapping[str, int | str] | None = None,
    use_env: bool = True,
    base_dir: Path | None = None,
) -> RuntimeConfig:
    """无副作用地解析生效配置：显式参数 > 环境变量 > 本模块默认常量。"""
    prefix = ENV_PREFIX.strip().upper()
    ws_override = workspace is not None and bool(os.fspath(workspace).strip())
    rt_override = runtime is not None
    sc_override = scene is not None
    host_override = host is not None and bool(str(host).strip())
    port_override = port is not None and (not isinstance(port, str) or bool(port.strip()))
    ports_override = bool(ports)

    if ws_override:
        ws_raw: str | os.PathLike[str] = workspace  # type: ignore[assignment]
    else:
        env_ws = _read_env(f"{prefix}_WORKSPACE", f"{prefix}_WORKSPACE_ROOT") if (use_env and prefix) else None
        ws_raw = env_ws.strip() if (env_ws is not None and env_ws.strip()) else WORKSPACE

    if rt_override:
        rt_raw = runtime
    else:
        env_rt = _read_env(f"{prefix}_RUNTIME", f"{prefix}_RUNTIME_NAME") if (use_env and prefix) else None
        rt_raw = env_rt if env_rt is not None else RUNTIME

    if sc_override:
        sc_raw = scene
    else:
        env_sc = _read_env(f"{prefix}_SCENE", f"{prefix}_DEFAULT_SCENE", f"{prefix}_SCENE_NAME") if (use_env and prefix) else None
        sc_raw = env_sc if env_sc is not None else SCENE

    if host_override:
        host_raw: str | None = host
    else:
        env_host = _read_env(f"{prefix}_HOST", "THREPORT_HOST") if (use_env and prefix) else None
        host_raw = env_host if (env_host is not None and env_host.strip()) else HOST

    resolved_ports = _default_ports_map()
    if use_env and prefix:
        for svc_key, default_p in list(resolved_ports.items()):
            env_names = [f"{prefix}_{_service_env_token(svc_key)}_PORT"]
            if svc_key == "web":
                env_names.extend([f"{prefix}_PORT", "THREPORT_PORT"])
            elif svc_key == "print_bridge":
                env_names.append("PRINT_BRIDGE_PORT")
            env_svc_port = _read_env(*env_names)
            if env_svc_port is not None and env_svc_port.strip():
                resolved_ports[svc_key] = normalize_port(env_svc_port, default=default_p)
    if ports:
        for svc_key, val in ports.items():
            norm_key = _normalize_service_key(svc_key)
            resolved_ports[norm_key] = normalize_port(val, default=resolved_ports.get(norm_key, PORT))

    svc_key = _normalize_service_key(service) if (service is not None and str(service).strip()) else None
    if svc_key is not None:
        default_svc_port = resolved_ports.get(svc_key, normalize_port(PORT, default=PORT))
        if port_override:
            active_port = normalize_port(port, default=default_svc_port)
        elif use_env and prefix:
            env_names = [f"{prefix}_{_service_env_token(svc_key)}_PORT"]
            if svc_key == "web":
                env_names.extend([f"{prefix}_PORT", "THREPORT_PORT"])
            elif svc_key == "print_bridge":
                env_names.append("PRINT_BRIDGE_PORT")
            env_specific = _read_env(*env_names)
            active_port = normalize_port(env_specific, default=default_svc_port) if (env_specific is not None and env_specific.strip()) else default_svc_port
        else:
            active_port = default_svc_port
        resolved_ports[svc_key] = active_port
    else:
        if port_override:
            active_port = normalize_port(port, default=PORT)
        else:
            env_port = _read_env(f"{prefix}_PORT", "THREPORT_PORT") if (use_env and prefix) else None
            active_port = normalize_port(env_port, default=PORT) if (env_port is not None and env_port.strip()) else normalize_port(PORT, default=PORT)
        if port_override and not ports_override:
            for k, v in PORTS.items():
                if v == PORT:
                    resolved_ports[_normalize_service_key(k)] = active_port
                    break

    path_overridden = ws_override or rt_override or sc_override
    return RuntimeConfig(
        workspace=_resolve_workspace_path(ws_raw, base_dir=base_dir),
        runtime=normalize_subpath(rt_raw, field_name="runtime"),
        scene=normalize_subpath(sc_raw, field_name="scene"),
        host=normalize_host(host_raw, default=HOST),
        port=active_port,
        ports=tuple(resolved_ports.items()),
        overridden=path_overridden or host_override or port_override or ports_override,
        path_overridden=path_overridden,
    )


_ACTIVE_CONFIG: RuntimeConfig = resolve_config()


def get_config() -> RuntimeConfig:
    with _CONFIG_LOCK:
        return _ACTIVE_CONFIG


def get_workspace(
    workspace: str | os.PathLike[str] | None = None,
    *,
    root: str | os.PathLike[str] | None = None,
) -> Path:
    """获取生效的 workspace 根目录（兼容 ``root`` 基准目录参数、环境变量与动态修改 WORKSPACE）。"""
    base = Path(root).resolve() if root is not None else PROJECT_ROOT
    if workspace is not None and os.fspath(workspace).strip():
        return _resolve_workspace_path(workspace, base_dir=base)
    if root is not None or not get_config().path_overridden:
        return resolve_config(base_dir=base).workspace
    return get_config().workspace


def get_runtime(override: str | os.PathLike[str] | None = None) -> str:
    if override is not None:
        return normalize_subpath(override, field_name="runtime")
    return resolve_config().runtime if not get_config().path_overridden else get_config().runtime


def get_scene(override: str | os.PathLike[str] | None = None) -> str:
    if override is not None:
        return normalize_subpath(override, field_name="scene")
    return resolve_config().scene if not get_config().path_overridden else get_config().scene


def get_host(override: str | None = None) -> str:
    if override is not None and str(override).strip():
        return normalize_host(override, default=HOST)
    return resolve_config().host if not get_config().overridden else get_config().host


def get_port(service: str | None = None, *, override: int | str | None = None) -> int:
    base_cfg = resolve_config(service=service) if not get_config().overridden else get_config()
    base_port = base_cfg.get_port(service)
    if override is not None and (not isinstance(override, str) or override.strip()):
        return normalize_port(override, default=base_port)
    return base_port


def get_ports() -> dict[str, int]:
    return resolve_config().ports_dict if not get_config().overridden else get_config().ports_dict


def get_scene_dir(
    workspace: str | os.PathLike[str] | None = None,
    runtime: str | os.PathLike[str] | None = None,
    scene: str | os.PathLike[str] | None = None,
) -> Path:
    if workspace is None and runtime is None and scene is None:
        return resolve_config().scene_dir if not get_config().path_overridden else get_config().scene_dir
    current = resolve_config() if not get_config().path_overridden else get_config()
    return RuntimeConfig(
        workspace=get_workspace(workspace) if workspace is not None else current.workspace,
        runtime=get_runtime(runtime) if runtime is not None else current.runtime,
        scene=get_scene(scene) if scene is not None else current.scene,
        host=current.host,
        port=current.port,
        ports=current.ports,
        overridden=True,
        path_overridden=True,
    ).scene_dir


def get_sqldb_dir(
    workspace: str | os.PathLike[str] | None = None,
    runtime: str | os.PathLike[str] | None = None,
    scene: str | os.PathLike[str] | None = None,
) -> Path:
    return get_scene_dir(workspace=workspace, runtime=runtime, scene=scene) / "sqldb"


def register_config_listener(listener: ConfigListener) -> None:
    with _CONFIG_LOCK:
        if listener not in _LISTENERS:
            _LISTENERS.append(listener)


def configure(
    workspace: str | os.PathLike[str] | None = None,
    runtime: str | os.PathLike[str] | None = None,
    scene: str | os.PathLike[str] | None = None,
    host: str | None = None,
    port: int | str | None = None,
    *,
    service: str | None = None,
    ports: Mapping[str, int | str] | None = None,
    use_env: bool = True,
) -> RuntimeConfig:
    global _ACTIVE_CONFIG
    cfg = resolve_config(
        workspace=workspace,
        runtime=runtime,
        scene=scene,
        host=host,
        port=port,
        service=service,
        ports=ports,
        use_env=use_env,
    )
    with _CONFIG_LOCK:
        _ACTIVE_CONFIG = cfg
        listeners = tuple(_LISTENERS)
    for listener in listeners:
        listener(cfg)
    return cfg


def reset_config(*, use_env: bool = True) -> RuntimeConfig:
    return configure(workspace=None, runtime=None, scene=None, host=None, port=None, use_env=use_env)


def add_config_arguments(
    parser: argparse.ArgumentParser,
    *,
    service: str | None = None,
    include_server: bool = True,
) -> argparse.ArgumentParser:
    parser.add_argument(
        "--workspace", "--workspace-root", "--workspace-dir",
        dest="workspace", default=None,
        help=f"工作区根目录路径（未指定时默认使用 config.WORKSPACE: {WORKSPACE}）",
    )
    parser.add_argument(
        "--runtime", "--runtime-name",
        dest="runtime", default=None,
        help=f"运行态目录名称，空串表示跳过（默认 config.RUNTIME: {RUNTIME!r}）",
    )
    parser.add_argument(
        "--scene", "--scene-name", "--scenario",
        dest="scene", default=None,
        help=f"场景名称或子路径，空串表示跳过（默认 config.SCENE: {SCENE!r}）",
    )
    if include_server:
        default_port = _default_ports_map().get(_normalize_service_key(service), PORT) if service else PORT
        port_label = f"config.PORTS[{service!r}]: {default_port}" if service else f"config.PORT: {default_port}"
        parser.add_argument("--host", dest="host", default=None, help=f"服务监听主机地址（默认 config.HOST: {HOST}）")
        parser.add_argument("--port", dest="port", type=int, default=None, help=f"服务监听端口（默认 {port_label}）")
    return parser


def apply_cli_config(args: argparse.Namespace, *, service: str | None = None) -> RuntimeConfig:
    return configure(
        workspace=getattr(args, "workspace", None),
        runtime=getattr(args, "runtime", None),
        scene=getattr(args, "scene", None),
        host=getattr(args, "host", None),
        port=getattr(args, "port", None),
        service=service,
    )


# ==================== 5. Report 既有只读常量（保持 100% 向后兼容） ====================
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
