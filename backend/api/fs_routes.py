"""服务器多级文件树浏览与模板文件导出子路由（从 routes.py 拆分独立维护）。"""

from __future__ import annotations

import base64
import json
import mimetypes
import struct
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

import os
import tempfile
from backend.db import get_data_dir
from backend.services.auth_service import get_runtime_mode

fs_router = APIRouter()


def _get_allowed_fs_roots() -> list[Path]:
    """返回允许文件树/导出访问的根目录白名单（prod 模式严格收敛至数据目录与显式配置）。"""
    roots: list[Path] = [get_data_dir().resolve()]
    if get_runtime_mode() != "prod":
        roots.append(Path(__file__).resolve().parent.parent.parent.resolve())
        roots.append(Path(tempfile.gettempdir()).resolve())
    extra = os.environ.get("REPORT_FS_ALLOWED_ROOTS", "").strip()
    if extra:
        for seg in extra.split(os.pathsep):
            if seg.strip():
                try:
                    roots.append(Path(seg.strip()).resolve())
                except Exception:
                    pass
    return roots


def _ensure_fs_path_allowed(raw_path: str | Path) -> Path:
    """校验目标路径处于允许的根目录沙箱之内，阻断任意路径穿越与全盘读写。"""
    p = Path(str(raw_path)).expanduser().resolve()
    allowed = _get_allowed_fs_roots()
    if any(p == r or p.is_relative_to(r) for r in allowed):
        return p
    raise HTTPException(status_code=403, detail=f"安全沙箱拦截：路径不在允许的根目录范围内 ({p})")


@fs_router.get("/fs/roots")
def list_fs_roots() -> list[dict[str, str]]:
    """返回常用快捷根目录与系统盘符，供数据源文件树选择器展开。"""
    roots: list[dict[str, str]] = []
    seen: set[str] = set()

    def _add(label: str, p: Path) -> None:
        try:
            rp = str(p.resolve())
            if rp.lower() not in seen and p.exists() and p.is_dir():
                seen.add(rp.lower())
                roots.append({"label": label, "path": rp})
        except Exception:
            pass

    data_dir = get_data_dir()
    project_dir = Path(__file__).resolve().parent.parent.parent
    _add("Report 数据目录", data_dir)
    _add("Report 项目目录", project_dir)
    _add(f"工作区上级 ({project_dir.parent.name})", project_dir.parent)

    if sys.platform == "win32":
        import string

        for drv in string.ascii_uppercase:
            dp = Path(f"{drv}:\\")
            if dp.exists():
                _add(f"磁盘 ({drv}:)", dp)
    else:
        _add("根目录 (/)", Path("/"))
    return roots


@fs_router.get("/fs/tree")
def list_fs_tree(path: str = "", ext: str = "", dirs_only: bool = False) -> dict[str, Any]:
    """按目录懒加载返回子目录与符合扩展名过滤的文件节点（用于可折叠多级文件树）。"""
    target = _ensure_fs_path_allowed(path.strip()) if path.strip() else get_data_dir().resolve()
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail=f"目录不存在: {target}")

    allowed_exts = {
        (e.strip().lower() if e.strip().startswith(".") else f".{e.strip().lower()}")
        for e in ext.split(",")
        if e.strip()
    }
    dirs: list[dict[str, Any]] = []
    files: list[dict[str, Any]] = []
    try:
        entries = sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="无权限访问该目录") from exc

    for entry in entries[:400]:
        name = entry.name
        if name.startswith(".") or name in ("__pycache__", "node_modules", "$RECYCLE.BIN", "System Volume Information"):
            continue
        try:
            if entry.is_dir():
                has_sub = False
                try:
                    for sub in entry.iterdir():
                        if sub.is_dir() or (not dirs_only and (not allowed_exts or sub.suffix.lower() in allowed_exts)):
                            has_sub = True
                            break
                except Exception:
                    has_sub = False
                dirs.append({"name": name, "path": str(entry), "type": "dir", "has_children": has_sub})
            elif not dirs_only and entry.is_file():
                if allowed_exts and entry.suffix.lower() not in allowed_exts:
                    continue
                st = entry.stat()
                files.append({
                    "name": name,
                    "path": str(entry),
                    "type": "file",
                    "ext": entry.suffix.lower(),
                    "size_kb": round(st.st_size / 1024.0, 1),
                    "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M"),
                })
        except OSError:
            continue

    parent_str = str(target.parent) if target.parent != target else ""
    return {
        "path": str(target),
        "parent": parent_str,
        "entries": dirs + files,
    }


class FsSaveJsonPayload(BaseModel):
    directory: str = Field(..., min_length=1, max_length=600)
    filename: str = Field(..., min_length=1, max_length=200)
    content: Any
    overwrite: bool = False
    create_dirs: bool = False


class FsMkdirPayload(BaseModel):
    parent: str = Field(..., min_length=1, max_length=600)
    name: str = Field(..., min_length=1, max_length=120)


def _sanitize_export_filename(raw_name: str) -> str:
    """过滤非法路径字符并确保导出模板文件名为合法 .json 文件。"""
    cleaned = Path(raw_name.strip()).name
    if not cleaned or cleaned in (".", ".."):
        raise ValueError("文件名不能为空或非法")
    for bad in ("/", "\\", "\x00", ":", "*", "?", '"', "<", ">", "|"):
        if bad in cleaned:
            raise ValueError(f"文件名不能包含非法字符: {bad}")
    if not cleaned.lower().endswith(".json"):
        cleaned = f"{cleaned}.json"
    return cleaned


def _probe_image_size(raw: bytes, ext: str) -> tuple[int, int]:
    """零依赖解析 PNG / GIF / JPEG 像素宽高。"""
    try:
        if ext == ".png" and len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", raw[16:24])
            return int(w), int(h)
        if ext == ".gif" and len(raw) >= 10 and raw[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", raw[6:10])
            return int(w), int(h)
        if ext in (".jpg", ".jpeg") and len(raw) > 4 and raw[:2] == b"\xff\xd8":
            i = 2
            while i < len(raw) - 9:
                if raw[i] != 0xFF:
                    i += 1
                    continue
                marker = raw[i + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3):
                    h, w = struct.unpack(">HH", raw[i + 5 : i + 9])
                    return int(w), int(h)
                if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                    i += 2
                else:
                    seg_len = struct.unpack(">H", raw[i + 2 : i + 4])[0]
                    i += 2 + max(2, seg_len)
    except Exception:
        pass
    return 0, 0


@fs_router.post("/fs/read-image-base64")
def read_local_image_as_base64(payload: dict[str, Any]) -> dict[str, Any]:
    """根据用户指定的本机图片路径读取并转为 Base64 DataURL 供保存在文档/报表中。"""
    raw_path = str(payload.get("path") or "").strip().strip('"').strip("'")
    if not raw_path:
        raise HTTPException(status_code=400, detail="请指定本地图片文件路径")
    fp = _ensure_fs_path_allowed(raw_path)
    if not fp.exists() or not fp.is_file():
        raise HTTPException(status_code=404, detail=f"图片文件不存在: {raw_path}")
    ext = fp.suffix.lower()
    allowed = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".svg": "image/svg+xml",
        ".ico": "image/x-icon",
    }
    if ext not in allowed:
        raise HTTPException(status_code=400, detail=f"不支持的图片格式: {ext}（支持 png/jpg/gif/webp/bmp/svg）")
    size = fp.stat().st_size
    if size > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="图片文件超过 15MB 限制")
    try:
        raw_bytes = fp.read_bytes()
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"读取图片失败: {exc}") from exc
    mime = allowed.get(ext) or mimetypes.types_map.get(ext, "image/png")
    w, h = _probe_image_size(raw_bytes, ext)
    data_url = f"data:{mime};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
    return {
        "ok": True,
        "filename": fp.name,
        "path": str(fp.resolve()),
        "mime": mime,
        "sizeBytes": size,
        "width": w,
        "height": h,
        "dataUrl": data_url,
    }


@fs_router.post("/fs/mkdir")
def create_fs_directory(payload: FsMkdirPayload) -> dict[str, Any]:
    """在用户选定的目录下创建新子目录，方便归类导出模板。"""
    parent = _ensure_fs_path_allowed(payload.parent.strip())
    if not parent.exists() or not parent.is_dir():
        raise HTTPException(status_code=404, detail=f"父目录不存在: {parent}")
    folder = payload.name.strip()
    if not folder or folder in (".", "..") or any(ch in folder for ch in ("/", "\\", "\x00", ":", "*", "?", '"', "<", ">", "|")):
        raise HTTPException(status_code=400, detail="目录名称包含非法字符")
    target = parent / folder
    try:
        target.mkdir(parents=False, exist_ok=True)
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"创建目录失败: {exc}") from exc
    return {"ok": True, "path": str(target.resolve()), "name": folder}


@fs_router.post("/fs/save-json")
def save_json_to_directory(payload: FsSaveJsonPayload) -> dict[str, Any]:
    """将模板 JSON 保存到用户指定的目录与文件名，支持同名冲突检测与确认覆盖。"""
    target_dir = _ensure_fs_path_allowed(payload.directory.strip())
    if not target_dir.exists():
        if payload.create_dirs:
            try:
                target_dir.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise HTTPException(status_code=400, detail=f"无法创建目标目录: {exc}") from exc
        else:
            raise HTTPException(status_code=404, detail=f"目标目录不存在: {target_dir}")
    if not target_dir.is_dir():
        raise HTTPException(status_code=400, detail="目标路径不是文件夹")
    try:
        safe_name = _sanitize_export_filename(payload.filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    target_file = target_dir / safe_name
    if target_file.exists() and not payload.overwrite:
        raise HTTPException(
            status_code=409,
            detail={"code": "FILE_EXISTS", "message": f"目标文件已存在: {target_file}", "path": str(target_file)},
        )

    try:
        text = payload.content if isinstance(payload.content, str) else json.dumps(payload.content, ensure_ascii=False, indent=2)
        target_file.write_text(text, encoding="utf-8")
        st = target_file.stat()
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"写入文件失败: {exc}") from exc

    return {
        "ok": True,
        "path": str(target_file.resolve()),
        "directory": str(target_dir.resolve()),
        "filename": safe_name,
        "size_kb": round(st.st_size / 1024.0, 2),
    }
