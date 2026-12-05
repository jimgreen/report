"""离线智能生成引擎（5 秒生成多场景表单 / 大屏 / 分析文档与三端协同套件）、可视化 SQL 生成器与可选 AI 辅助接口。"""

from __future__ import annotations

import base64
import copy
import hashlib
import ipaddress
import json
import os
import re
import secrets
import struct
import threading
import time
from typing import Any
from urllib.parse import urlparse

import httpx

from backend.db import get_meta_conn, now_iso
from backend.services.auth_service import decrypt_secret_value, encrypt_secret_value
from backend.services.datasource_service import execute_dataset_by_code, infer_field_meta, validate_api_url_ssrf
from backend.services.formula_engine import index_to_col_letters, to_number

_DOC_AI_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_DOC_AI_CACHE_LOCK = threading.Lock()
_DOC_AI_CACHE_MAX = 256


def _validate_ai_api_url(api_url: str, provider: str = "") -> None:
    """校验 AI 接口地址安全性：阻断云元数据与非法协议，显式放行本机 Ollama，其余遵循 SSRF 策略。"""
    u = (api_url or "").strip()
    if not u:
        return
    parsed = urlparse(u)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ValueError(f"AI 接口地址仅支持 http/https 协议，当前为: {scheme or '空'}")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("AI 接口地址缺少有效主机名")

    # 无条件阻断云元数据与链路本地地址
    if host in ("169.254.169.254", "metadata.google.internal", "metadata.goog", "100.100.100.200", "fd00:ec2::254"):
        raise ValueError(f"AI 安全防护拦截：禁止访问云元数据地址 ({host})")
    try:
        ip_obj = ipaddress.ip_address(host)
        if ip_obj.is_link_local:
            raise ValueError(f"AI 安全防护拦截：禁止访问链路本地地址 ({host})")
    except ValueError as exc:
        if "AI 安全防护拦截" in str(exc):
            raise

    # 本机私有部署 Ollama 仅放行默认端口 11434（或环境变量显式允许端口），防借 ollama 探测本机其他管理服务
    if (provider or "").strip().lower() == "ollama" and host in ("127.0.0.1", "localhost", "::1"):
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        allowed_ports = {11434}
        extra_p = (os.environ.get("REPORT_OLLAMA_PORTS") or "").strip()
        for tok in extra_p.split(","):
            if tok.strip().isdigit():
                allowed_ports.add(int(tok.strip()))
        if port not in allowed_ports:
            raise ValueError(f"AI 安全防护拦截：Ollama 本机回环仅允许访问端口 {sorted(allowed_ports)}，拒绝端口 {port}")
        return

    validate_api_url_ssrf(u)

AI_PROVIDER_PRESETS: list[dict[str, str]] = [
    {"provider": "offline", "label": "内置离线智能引擎（零依赖）", "api_url": "", "model": "offline-semantic-v2", "vision_model": "offline-vision-v2"},
    {"provider": "deepseek", "label": "DeepSeek V3（deepseek-chat · 推荐工具调用）", "api_url": "https://api.deepseek.com/v1/chat/completions", "model": "deepseek-chat", "vision_model": ""},
    {"provider": "deepseek_r1", "label": "DeepSeek R1（deepseek-reasoner · 深度推理）", "api_url": "https://api.deepseek.com/v1/chat/completions", "model": "deepseek-reasoner", "vision_model": ""},
    {"provider": "ollama", "label": "本地 Ollama（私有部署）", "api_url": "http://127.0.0.1:11434/v1/chat/completions", "model": "qwen2.5:14b", "vision_model": "qwen2.5vl:7b"},
    {"provider": "qwen", "label": "通义千问 DashScope", "api_url": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", "model": "qwen-plus", "vision_model": "qwen-vl-max"},
    {"provider": "openai", "label": "OpenAI 兼容接口", "api_url": "https://api.openai.com/v1/chat/completions", "model": "gpt-4o-mini", "vision_model": "gpt-4o"},
    {"provider": "custom", "label": "自定义 OpenAI 兼容端点", "api_url": "", "model": "", "vision_model": ""},
]

_TEXT_ONLY_VISION_MODELS = {"deepseek-chat", "deepseek-reasoner", "deepseek-v3", "deepseek-r1"}


def resolve_vision_channel(cfg: dict[str, Any]) -> dict[str, Any]:
    """解析生效的多模态视觉通道（支持独立 vision_api_url/vision_api_key 或复用主通道），并判断是否支持识图。"""
    provider = str(cfg.get("provider") or "offline").strip().lower()
    v_url = str(cfg.get("vision_api_url") or "").strip()
    v_key = str(cfg.get("vision_api_key") or "").strip()
    v_model = str(cfg.get("vision_model") or "").strip()
    v_provider = str(cfg.get("vision_provider") or "").strip().lower()

    if v_url:
        eff_url = v_url
        main_url = str(cfg.get("api_url") or "").strip()
        p_v, p_m = urlparse(v_url), urlparse(main_url)
        same_origin = bool(
            main_url
            and p_v.scheme.lower() == p_m.scheme.lower()
            and p_v.netloc.lower() == p_m.netloc.lower()
        )
        eff_key = v_key or (str(cfg.get("api_key") or "").strip() if same_origin else "")
        eff_provider = v_provider or ("ollama" if ("127.0.0.1" in v_url or "localhost" in v_url) else "custom")
        eff_model = v_model or "gpt-4o"
        if eff_model.lower().startswith("offline-vision") or eff_model.lower() in _TEXT_ONLY_VISION_MODELS:
            return {"enabled": False, "reason": f"独立视觉模型名「{eff_model}」不是有效多模态模型，已降级离线 CV 引擎", "api_url": eff_url, "api_key": eff_key, "model": eff_model, "provider": eff_provider}
        return {"enabled": True, "reason": "", "api_url": eff_url, "api_key": eff_key, "model": eff_model, "provider": eff_provider, "independent": True}

    if provider == "offline":
        return {"enabled": False, "reason": "当前为内置离线模式，使用本地 CV v2 视觉解构引擎", "api_url": "", "api_key": "", "model": "offline-vision-v2", "provider": "offline", "independent": False}

    main_url = str(cfg.get("api_url") or "").strip()
    if not main_url:
        return {"enabled": False, "reason": "未配置视觉 API 地址，已使用本地 CV v2 引擎", "api_url": "", "api_key": "", "model": v_model, "provider": provider, "independent": False}

    if not v_model or v_model.lower().startswith("offline-vision"):
        if provider in ("deepseek", "deepseek_r1"):
            return {"enabled": False, "reason": "DeepSeek 为纯文本模型；可在 AI 设置中填写独立视觉通道（如 Qwen2.5-VL / GPT-4o / Ollama），当前已自动使用本地 CV v2 引擎", "api_url": "", "api_key": "", "model": "", "provider": provider, "independent": False}
        return {"enabled": False, "reason": "未指定视觉模型名称，已自动使用本地 CV v2 引擎", "api_url": "", "api_key": "", "model": "", "provider": provider, "independent": False}

    if v_model.lower() in _TEXT_ONLY_VISION_MODELS:
        return {"enabled": False, "reason": f"模型「{v_model}」仅支持文本不支持识图，请配置独立视觉通道（如 Qwen2.5-VL / GPT-4o），当前已自动降级本地 CV v2 引擎", "api_url": "", "api_key": "", "model": v_model, "provider": provider, "independent": False}

    return {
        "enabled": True,
        "reason": "",
        "api_url": main_url,
        "api_key": str(cfg.get("api_key") or "").strip(),
        "model": v_model,
        "provider": provider,
        "independent": False,
    }


def get_ai_runtime_config(*, mask_key: bool = False) -> dict[str, Any]:
    """读取持久化 AI 模型参数（数据库优先，环境变量 DEEPSEEK_API_KEY / REPORT_AI_* 兜底，api_key 自动解密/脱敏）。"""
    ds_env_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    env_url = os.environ.get("REPORT_AI_URL", "").strip() or ("https://api.deepseek.com/v1/chat/completions" if ds_env_key else "")
    env_key = os.environ.get("REPORT_AI_KEY", "").strip() or ds_env_key
    env_model = os.environ.get("REPORT_AI_MODEL", "").strip() or ("deepseek-chat" if ds_env_key else "gpt-4o-mini")
    env_vision_url = os.environ.get("REPORT_AI_VISION_URL", "").strip()
    env_vision_key = os.environ.get("REPORT_AI_VISION_KEY", "").strip()
    env_vision_model = os.environ.get("REPORT_AI_VISION_MODEL", "").strip()
    default_provider = "deepseek" if (ds_env_key and not os.environ.get("REPORT_AI_URL", "").strip()) else ("custom" if env_url else "offline")
    default_vision_model = env_vision_model or ("" if default_provider == "deepseek" else ("gpt-4o" if (env_vision_url or env_url) else "offline-vision-v2"))
    cfg: dict[str, Any] = {
        "provider": default_provider,
        "api_url": env_url,
        "api_key": env_key,
        "model": env_model if env_url else "offline-semantic-v2",
        "vision_model": default_vision_model,
        "vision_api_url": env_vision_url,
        "vision_api_key": env_vision_key,
        "vision_provider": "",
        "temperature": 0.2,
        "max_tokens": 2048,
        "timeout_sec": 20,
        "auto_table_enabled": False,
        "system_prompt": "你是企业级报表、BI大屏与动态文档智能架构师，始终返回结构化、只读安全的配置与专业中文分析。",
    }
    try:
        with get_meta_conn() as conn:
            row = conn.execute("SELECT value_json FROM system_settings WHERE key = 'ai_config'").fetchone()
        if row and row["value_json"]:
            saved = json.loads(row["value_json"])
            if isinstance(saved, dict):
                for k in ("provider", "api_url", "model", "vision_model", "vision_api_url", "vision_provider", "temperature", "max_tokens", "timeout_sec", "auto_table_enabled", "system_prompt"):
                    if k in saved and saved[k] is not None:
                        cfg[k] = saved[k]
                if saved.get("api_key"):
                    cfg["api_key"] = decrypt_secret_value(str(saved["api_key"]))
                if saved.get("vision_api_key"):
                    cfg["vision_api_key"] = decrypt_secret_value(str(saved["vision_api_key"]))
    except Exception:
        pass

    has_key = bool(str(cfg.get("api_key") or "").strip())
    has_vkey = bool(str(cfg.get("vision_api_key") or "").strip())
    if mask_key:
        cfg["api_key"] = "******" if has_key else ""
        cfg["vision_api_key"] = "******" if has_vkey else ""
    cfg["has_api_key"] = has_key
    cfg["has_vision_api_key"] = has_vkey
    cfg["presets"] = AI_PROVIDER_PRESETS
    return cfg


def save_ai_runtime_config(payload: dict[str, Any]) -> dict[str, Any]:
    """持久化保存 AI 参数配置，敏感 api_key 与 vision_api_key 自动 enc:v1: 静态加密（回传 ****** 保留原密文）。"""
    prev_raw: dict[str, Any] = {}
    with get_meta_conn() as conn:
        row = conn.execute("SELECT value_json FROM system_settings WHERE key = 'ai_config'").fetchone()
        if row and row["value_json"]:
            try:
                prev_raw = json.loads(row["value_json"])
            except Exception:
                prev_raw = {}

        provider_val = str(payload.get("provider") or "offline").strip().lower()
        api_url_val = str(payload.get("api_url") or "").strip()
        v_url_val = str(payload.get("vision_api_url") or "").strip()
        prev_api_url = str(prev_raw.get("api_url") or "").strip()
        prev_v_url = str(prev_raw.get("vision_api_url") or "").strip()

        raw_key = str(payload.get("api_key") or "").strip()
        if raw_key == "******":
            enc_key = "" if (api_url_val and prev_api_url and api_url_val != prev_api_url) else str(prev_raw.get("api_key") or "")
        elif raw_key:
            enc_key = encrypt_secret_value(raw_key)
        else:
            enc_key = ""

        if "vision_api_key" in payload:
            raw_vkey = str(payload.get("vision_api_key") or "").strip()
            if raw_vkey == "******":
                enc_vkey = "" if (v_url_val and prev_v_url and v_url_val != prev_v_url) else str(prev_raw.get("vision_api_key") or "")
            elif raw_vkey:
                enc_vkey = encrypt_secret_value(raw_vkey)
            else:
                enc_vkey = ""
        else:
            enc_vkey = "" if (v_url_val and prev_v_url and v_url_val != prev_v_url) else str(prev_raw.get("vision_api_key") or "")

        if provider_val != "offline" and api_url_val:
            _validate_ai_api_url(api_url_val, provider=provider_val)

        vision_api_url_val = str(payload.get("vision_api_url") if "vision_api_url" in payload else (prev_raw.get("vision_api_url") or "")).strip()
        vision_provider_val = str(payload.get("vision_provider") if "vision_provider" in payload else (prev_raw.get("vision_provider") or "")).strip().lower()
        if vision_api_url_val:
            eff_vp = vision_provider_val or ("ollama" if ("127.0.0.1" in vision_api_url_val or "localhost" in vision_api_url_val) else "custom")
            _validate_ai_api_url(vision_api_url_val, provider=eff_vp)

        vision_model_raw = str(payload.get("vision_model") if payload.get("vision_model") is not None else "").strip()
        if not vision_model_raw and provider_val == "offline" and not vision_api_url_val:
            vision_model_raw = "offline-vision-v2"

        to_save = {
            "provider": provider_val,
            "api_url": api_url_val,
            "api_key": enc_key,
            "model": str(payload.get("model") or "").strip() or "offline-semantic-v2",
            "vision_model": vision_model_raw,
            "vision_api_url": vision_api_url_val,
            "vision_api_key": enc_vkey,
            "vision_provider": vision_provider_val,
            "temperature": max(0.0, min(1.5, float(payload.get("temperature") if payload.get("temperature") is not None else 0.2))),
            "max_tokens": max(256, min(16384, int(payload.get("max_tokens") or 2048))),
            "timeout_sec": max(5, min(120, int(payload.get("timeout_sec") or 20))),
            "auto_table_enabled": bool(payload.get("auto_table_enabled", False)),
            "system_prompt": str(payload.get("system_prompt") or "").strip()[:1000],
        }
        conn.execute(
            "INSERT OR REPLACE INTO system_settings (key, value_json, updated_at) VALUES ('ai_config', ?, ?)",
            (json.dumps(to_save, ensure_ascii=False), now_iso()),
        )
    return get_ai_runtime_config(mask_key=True)


def _probe_vision_channel(cfg: dict[str, Any]) -> dict[str, Any]:
    """探测多模态视觉通道连通性：支持独立 vision_api_url 或主通道多模态模型。"""
    vc = resolve_vision_channel(cfg)
    if not vc.get("enabled"):
        return {
            "vision_ok": True if vc.get("provider") == "offline" else False,
            "vision_mode": "offline_cv_v2",
            "vision_model": vc.get("model") or "offline-vision-v2",
            "vision_message": vc.get("reason") or "使用本地 CV v2 视觉引擎",
        }
    try:
        _validate_ai_api_url(vc["api_url"], provider=vc["provider"])
    except Exception as exc:
        return {
            "vision_ok": False,
            "vision_mode": "vision_blocked",
            "vision_model": vc["model"],
            "vision_message": f"视觉通道地址安全校验未通过：{exc}",
        }
    # 1x1 像素极简 PNG 探测视觉端点是否接受 image_url
    tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    headers = {"Content-Type": "application/json"}
    if vc.get("api_key"):
        headers["Authorization"] = f"Bearer {vc['api_key']}"
    try:
        with httpx.Client(timeout=float(cfg.get("timeout_sec") or 15)) as client:
            resp = client.post(
                vc["api_url"],
                headers=headers,
                json={
                    "model": vc["model"],
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": "回复 OK"},
                                {"type": "image_url", "image_url": {"url": tiny_png}},
                            ],
                        }
                    ],
                    "max_tokens": 16,
                    "temperature": 0,
                },
            )
            resp.raise_for_status()
            reply = resp.json()["choices"][0]["message"]["content"].strip()
            return {
                "vision_ok": True,
                "vision_mode": "vlm_independent" if vc.get("independent") else "vlm",
                "vision_model": vc["model"],
                "vision_message": f"视觉通道连通正常（{vc['model']}）：{reply[:32]}",
            }
    except Exception as exc:
        return {
            "vision_ok": False,
            "vision_mode": "vlm_error",
            "vision_model": vc["model"],
            "vision_message": f"视觉通道探测失败（识图时将自动降级本地 CV v2）：{exc}",
        }


def test_ai_runtime_config(override: dict[str, Any] | None = None) -> dict[str, Any]:
    """探测 AI 模型连通性（文本通道 + 多模态视觉通道双探测，offline 模式立即返回就绪）。"""
    cfg = get_ai_runtime_config(mask_key=False)
    orig_api_url = str(cfg.get("api_url") or "").strip()
    orig_vision_url = str(cfg.get("vision_api_url") or "").strip()
    if override:
        for k in ("provider", "api_url", "model", "vision_model", "vision_api_url", "vision_provider", "timeout_sec"):
            if k in override and override.get(k) is not None:
                if override.get(k) != "" or k in ("vision_model", "vision_api_url", "vision_provider"):
                    cfg[k] = override[k]
        if override.get("api_key") not in (None, "", "******"):
            cfg["api_key"] = str(override["api_key"]).strip()
        elif str(cfg.get("api_url") or "").strip() != orig_api_url:
            # 目标 URL 发生变更时严禁沿用已保存的旧明文 API Key（防止指向第三方域名窃取密钥）
            cfg["api_key"] = ""
        if override.get("vision_api_key") not in (None, "", "******"):
            cfg["vision_api_key"] = str(override["vision_api_key"]).strip()
        elif str(cfg.get("vision_api_url") or "").strip() != orig_vision_url:
            cfg["vision_api_key"] = ""

    provider = str(cfg.get("provider") or "offline").lower()
    api_url = str(cfg.get("api_url") or "").strip()
    vision_info = _probe_vision_channel(cfg)

    if provider == "offline" or not api_url:
        return {
            "ok": True,
            "mode": "offline",
            "provider": "offline",
            "model": "offline-semantic-v2",
            "message": "内置离线智能引擎已就绪（零外网依赖，支持一句话建表、截图结构识别、Chat2BI 与对话式模板优化）",
            **vision_info,
        }
    _validate_ai_api_url(api_url, provider=provider)
    headers = {"Content-Type": "application/json"}
    if cfg.get("api_key"):
        headers["Authorization"] = f"Bearer {cfg['api_key']}"
    try:
        with httpx.Client(timeout=float(cfg.get("timeout_sec") or 12)) as client:
            resp = client.post(
                api_url,
                headers=headers,
                json={
                    "model": cfg.get("model") or "gpt-4o-mini",
                    "messages": [{"role": "user", "content": "回复 OK"}],
                    "max_tokens": 16,
                    "temperature": 0,
                },
            )
            resp.raise_for_status()
            reply = resp.json()["choices"][0]["message"]["content"].strip()
            return {
                "ok": True,
                "mode": "llm",
                "provider": provider,
                "model": cfg.get("model"),
                "message": f"模型连通正常：{reply[:40]}",
                **vision_info,
            }
    except Exception as exc:
        return {
            "ok": False,
            "mode": "llm_error",
            "provider": provider,
            "model": cfg.get("model"),
            "message": f"连接失败（可切回离线引擎兜底）：{exc}",
            **vision_info,
        }


def _classify_fields(fields: list[str], rows: list[dict[str, Any]], fmeta: dict[str, Any] | None = None) -> dict[str, list[str]]:
    """结合语义元数据与样例数据识别维度字段、时间字段、地理字段与数值度量字段。"""
    dims: list[str] = []
    dates: list[str] = []
    metrics: list[str] = []
    geos: list[str] = []
    meta = fmeta if isinstance(fmeta, dict) else {}

    date_re = re.compile(r"^\d{4}[-/]\d{2}([-/]\d{2})?")
    for f in fields:
        fl = f.lower()
        fm = meta.get(f) if isinstance(meta.get(f), dict) else {}
        role = str(fm.get("role") or "").lower()
        if role == "key" or (not role and (fl == "id" or fl.endswith("_id"))):
            continue
        if role == "time":
            dates.append(f)
            continue
        if role == "geo":
            geos.append(f)
            dims.append(f)
            continue
        if role == "metric":
            metrics.append(f)
            continue
        if role == "dim":
            dims.append(f)
            continue

        samples = [r.get(f) for r in rows[:30] if r.get(f) not in (None, "")]
        if not samples:
            dims.append(f)
            continue
        if any(k in fl for k in ("date", "month", "time", "quarter", "year")) or all(
            date_re.match(str(v)) for v in samples[:5]
        ):
            dates.append(f)
            continue
        if any(k in fl for k in ("region", "province", "city", "area", "station")):
            geos.append(f)
        num_cnt = sum(1 for v in samples if to_number(v) is not None and not isinstance(v, bool))
        if num_cnt >= max(1, len(samples) * 0.8):
            metrics.append(f)
        else:
            dims.append(f)
    return {"dims": dims, "dates": dates, "metrics": metrics, "geos": geos}


def _load_dataset_with_meta(dataset_code: str, limit: int = 60) -> tuple[dict[str, Any], dict[str, dict[str, Any]], dict[str, Any]]:
    """查询数据集记录、自动补齐字段语义元数据并返回样例结果。"""
    res = execute_dataset_by_code(dataset_code, runtime_params={}, limit=limit)
    fields = list(res.get("fields") or [])
    rows = list(res.get("rows") or [])
    if not fields:
        raise ValueError(f"数据集 '{dataset_code}' 无可用字段")
    ds_info: dict[str, Any] = {"code": dataset_code, "name": dataset_code, "query_text": "", "datasource_id": None}
    stored_meta: dict[str, Any] = {}
    with get_meta_conn() as conn:
        row = conn.execute("SELECT name, code, query_text, datasource_id, field_meta_json FROM datasets WHERE code = ?", (dataset_code,)).fetchone()
        if row:
            ds_info = dict(row)
            stored_meta = json.loads(row["field_meta_json"] or "{}")
    meta = infer_field_meta(fields, rows, existing_meta=stored_meta)
    return ds_info, meta, res


def _f_label(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("label") or f


def _f_unit(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("unit") or ""


def _f_agg(meta: dict[str, dict[str, Any]], f: str) -> str:
    return (meta.get(f) or {}).get("agg") or "sum"


def _f_fmt(meta: dict[str, dict[str, Any]], f: str) -> str:
    fmt = (meta.get(f) or {}).get("format") or "number2"
    return "number2" if fmt in ("currency", "number2") else fmt


def _build_single_report_sheet(
    dataset_code: str,
    ds_info: dict[str, Any],
    meta: dict[str, dict[str, Any]],
    res: dict[str, Any],
    title: str = "",
    style: str = "summary",
) -> dict[str, Any]:
    fields = res["fields"]
    rows = res["rows"]
    cls = _classify_fields(fields, rows, meta)
    style = (style or "summary").lower()
    ds_title = title or ds_info.get("name") or dataset_code

    if style == "fill":
        ordered = fields[:10]
        from backend.services.realtime_service import extract_tables_from_sql

        tbls = extract_tables_from_sql(str(ds_info.get("query_text") or ""))
        wb_table = tbls[0] if tbls else ""
        pk_col = next((f for f in fields if f.lower() == "id" or f.lower().endswith("_no") or f.lower().endswith("_code")), fields[0])
    else:
        ordered = (cls["dims"][:3] + cls["dates"][:2] + cls["metrics"][:5])[:10]
        if not ordered:
            ordered = fields[:8]
        wb_table = ""
        pk_col = ""

    ncols = len(ordered)
    cells: dict[str, Any] = {
        "0,0": {
            "value": ds_title,
            "style": {"bold": True, "fontSize": 15, "align": "center", "bg": "#1E3A8A", "color": "#FFFFFF"},
        }
    }
    col_widths: dict[str, int] = {}
    sub_aggs: dict[str, str] = {}
    first_metric_idx: int | None = None

    # 交叉透视模式：首维度纵向分组，次维度/时间横向扩展，首指标作为值单元格
    if style == "crosstab" and len(cls["dims"]) >= 1 and (len(cls["dims"]) + len(cls["dates"]) >= 2) and cls["metrics"]:
        row_f = cls["dims"][0]
        col_f = (cls["dates"][0] if cls["dates"] else cls["dims"][1])
        val_f = cls["metrics"][0]
        cells["1,0"] = {"value": f"{_f_label(meta, row_f)} \\ {_f_label(meta, col_f)}", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}}
        cells["1,1"] = {"value": f"#{{{dataset_code}.across({col_f})}}", "style": {"bold": True, "bg": "#E2E8F0", "align": "center", "border": True}}
        cells["2,0"] = {"value": f"#{{{dataset_code}.group({row_f})}}", "style": {"bold": True, "border": True, "align": "center"}}
        cells["2,1"] = {"value": f"#{{{dataset_code}.{val_f}}}", "style": {"border": True, "align": "right", "format": _f_fmt(meta, val_f)}}
        cells["3,0"] = {"value": "合计", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}}
        cells["3,1"] = {"value": "=SUM(B3:B3)", "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": _f_fmt(meta, val_f), "border": True}}
        return {
            "name": f"{ds_info.get('name', dataset_code)}·交叉表"[:30],
            "rows": 12,
            "cols": 8,
            "freeze": {"row": 2, "col": 1},
            "colWidths": {"0": 150, "1": 125},
            "rowHeights": {"0": 36, "1": 28, "2": 26, "3": 28},
            "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": 5}],
            "groupSubtotal": {"enabled": False, "label": "小计", "labelCol": 0, "bg": "#F1F5F9", "aggregations": {}},
            "conditionalFormats": [],
            "charts": [],
            "cells": cells,
        }

    for c, f in enumerate(ordered):
        is_metric = f in cls["metrics"]
        lbl = _f_label(meta, f)
        unit = _f_unit(meta, f)
        head_txt = f"{lbl}({unit})" if unit and is_metric else lbl
        col_widths[str(c)] = 120 if is_metric else 128
        cells[f"1,{c}"] = {
            "value": head_txt,
            "style": {"bold": True, "bg": "#E2E8F0", "align": "right" if is_metric else "center", "border": True},
        }
        if style != "fill" and c == 0 and f in cls["dims"]:
            expr = f"#{{{dataset_code}.group({f})}}"
        else:
            expr = f"#{{{dataset_code}.{f}}}"
        st: dict[str, Any] = {"align": "right" if is_metric else "center", "border": True}
        if is_metric:
            st["format"] = _f_fmt(meta, f)
            if style == "summary" and first_metric_idx is None:
                first_metric_idx = c
                st["dataBar"] = True
            sub_aggs[str(c)] = _f_agg(meta, f)
        cell_obj: dict[str, Any] = {"value": expr, "style": st}
        if style == "fill" and wb_table and f != pk_col:
            cell_obj["writeback"] = {
                "enabled": True,
                "datasourceId": ds_info.get("datasource_id"),
                "table": wb_table,
                "pkCol": pk_col,
                "pkField": pk_col,
                "targetCol": f,
                "inputType": "number" if is_metric else "text",
            }
        cells[f"2,{c}"] = cell_obj

        col_let = index_to_col_letters(c)
        if c == 0:
            cells[f"3,{c}"] = {"value": "合计", "style": {"bold": True, "bg": "#DBEAFE", "align": "center", "border": True}}
        elif is_metric:
            fn_name = "AVERAGE" if _f_agg(meta, f) == "avg" else "SUM"
            cells[f"3,{c}"] = {
                "value": f"={fn_name}({col_let}3:{col_let}3)",
                "style": {"bold": True, "bg": "#DBEAFE", "align": "right", "format": _f_fmt(meta, f), "border": True},
            }
        else:
            cells[f"3,{c}"] = {"value": "", "style": {"bg": "#DBEAFE", "border": True}}

    if style == "slip":
        # 套打单据在右上角附二维码追溯字段
        cells[f"0,{max(0, ncols - 1)}"] = {"value": f"#{{qrcode({dataset_code}.{ordered[0]})}}", "style": {"align": "center"}}

    embedded_charts = []
    if style in ("summary",) and (cls["dims"] or cls["dates"]) and cls["metrics"]:
        m0 = cls["metrics"][0]
        embedded_charts.append({
            "id": "rc_auto_1",
            "type": "bar",
            "title": f"{_f_label(meta, m0)} 分布图",
            "height": 220,
            "datasetCode": dataset_code,
            "xField": (cls["dims"] or cls["dates"])[0],
            "yField": m0,
        })

    sheet_title = {"summary": "智能汇总表", "fill": "在线填报表", "slip": "套打单据"}.get(style, "数据表")
    return {
        "name": (f"{ds_info.get('name', dataset_code)}·{sheet_title}")[:30],
        "rows": 14,
        "cols": max(ncols, 6),
        "freeze": {"row": 2, "col": 1},
        "colWidths": col_widths,
        "rowHeights": {"0": 36, "1": 28, "2": 26, "3": 28},
        "merges": [{"r1": 0, "c1": 0, "r2": 0, "c2": max(0, ncols - 2 if style == "slip" else ncols - 1)}],
        "groupSubtotal": {
            "enabled": bool(style == "summary" and cls["dims"] and sub_aggs),
            "label": "小计",
            "labelCol": 1 if ncols > 1 else 0,
            "bg": "#F1F5F9",
            "aggregations": sub_aggs,
        },
        "conditionalFormats": [],
        "charts": embedded_charts,
        "cells": cells,
    }


def generate_smart_report_config(
    dataset_code: str,
    title: str = "",
    style: str = "summary",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据数据集语义特征与场景版式（汇总/交叉/填报/套打），离线生成多工作表报表配置。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    sheets: list[dict[str, Any]] = []
    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = _load_dataset_with_meta(code, limit=50)
        sh_title = title if (idx == 0 and title) else ds_info.get("name", code)
        sheets.append(_build_single_report_sheet(code, ds_info, meta, res, title=sh_title, style=style))

    return {
        "datasetCodes": codes[:4],
        "params": [],
        "printConfig": {
            "paper": "A4",
            "orientation": "landscape",
            "marginMm": 10,
            "showPageBreak": True,
            "fixedRowsPerPage": 12 if style == "slip" else 0,
            "headerText": title or codes[0],
            "footerText": "第 &P 页 / 共 &N 页 · Report",
            "watermarkText": "",
            "bgImageUrl": "",
            "bgOpacity": 0.18,
        },
        "sheets": sheets,
    }


def _build_dashboard_page_widgets(
    dataset_code: str,
    ds_info: dict[str, Any],
    meta: dict[str, dict[str, Any]],
    res: dict[str, Any],
    title: str = "",
    style: str = "overview",
    id_prefix: str = "auto",
) -> list[dict[str, Any]]:
    fields = res["fields"]
    rows = res["rows"]
    cls = _classify_fields(fields, rows, meta)
    dim_f = (cls["dims"] or cls["dates"] or fields)[0]
    time_f = (cls["dates"] or cls["dims"] or fields)[0]
    geo_f = (cls["geos"] or cls["dims"] or fields)[0]
    metrics = cls["metrics"] or [fields[-1]]
    m1 = metrics[0]
    m2 = metrics[1] if len(metrics) > 1 else m1
    m3 = metrics[2] if len(metrics) > 2 else m1

    accents = ["#2563EB", "#0D9488", "#D97706", "#7C3AED"]
    ds_title = title or ds_info.get("name") or dataset_code
    widgets: list[dict[str, Any]] = [
        {
            "id": f"{id_prefix}_title", "type": "title", "title": ds_title,
            "x": 16, "y": 10, "w": 1052, "h": 42, "zIndex": 1, "visible": True, "locked": False,
            "style": {"fontSize": 18, "align": "left", "frame": "tech"},
            "dataConfig": {"text": f"{ds_title} · 智能监控大屏"},
        },
        {
            "id": f"{id_prefix}_clock", "type": "clock", "title": "时钟",
            "x": 1080, "y": 10, "w": 184, "h": 42, "zIndex": 2, "visible": True, "locked": False,
            "style": {"frame": "tech"}, "dataConfig": {},
        },
    ]

    l_m1, u_m1 = _f_label(meta, m1), _f_unit(meta, m1)
    l_m2, u_m2 = _f_label(meta, m2), _f_unit(meta, m2)
    kpi_defs = [
        (f"{l_m1}总计", m1, "sum", u_m1),
        (f"{l_m1}均值", m1, "avg", u_m1),
        (f"{l_m2}峰值", m2, "max", u_m2),
        ("记录总数", m3, "count", "条"),
    ]
    for i, (kt, kf, agg, unit) in enumerate(kpi_defs):
        widgets.append({
            "id": f"{id_prefix}_kpi_{i+1}", "type": "kpi", "title": kt,
            "x": 16 + i * 316, "y": 62, "w": 300, "h": 88, "zIndex": 2, "visible": True, "locked": False,
            "style": {"accent": accents[i], "agg": agg, "unit": unit, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "valueField": kf},
        })

    l_dim = _f_label(meta, dim_f)
    style = (style or "overview").lower()
    if style == "monitor":
        widgets.extend([
            {
                "id": f"{id_prefix}_gauge", "type": "gauge", "title": f"{l_m1} 实时水位",
                "x": 16, "y": 162, "w": 320, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"agg": _f_agg(meta, m1), "unit": u_m1, "max": 100, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "valueField": m1},
            },
            {
                "id": f"{id_prefix}_line", "type": "line", "title": f"{l_m1} 实时走势",
                "x": 348, "y": 162, "w": 600, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"area": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": time_f, "yField": m1, "yField2": m2 if m2 != m1 else ""},
            },
            {
                "id": f"{id_prefix}_status", "type": "status", "title": "运行状态分布",
                "x": 960, "y": 162, "w": 304, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "valueField": m1},
            },
        ])
    elif style == "geo":
        widgets.extend([
            {
                "id": f"{id_prefix}_map", "type": "map", "title": f"{_f_label(meta, geo_f)} · {l_m1} 分布",
                "x": 16, "y": 162, "w": 616, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"flyLines": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": geo_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_bar", "type": "bar", "title": f"{_f_label(meta, geo_f)} × {l_m1}",
                "x": 648, "y": 162, "w": 360, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": geo_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_pie", "type": "pie", "title": f"{l_dim} 占比",
                "x": 1020, "y": 162, "w": 244, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"donut": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
        ])
    else:
        widgets.extend([
            {
                "id": f"{id_prefix}_line", "type": "line", "title": f"{l_m1} 趋势分布",
                "x": 16, "y": 162, "w": 616, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"area": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": time_f, "yField": m1, "yField2": m2 if m2 != m1 else ""},
            },
            {
                "id": f"{id_prefix}_bar", "type": "bar", "title": f"{l_dim} × {l_m1} 对比",
                "x": 648, "y": 162, "w": 360, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
            {
                "id": f"{id_prefix}_pie", "type": "pie", "title": f"{l_dim} 占比结构",
                "x": 1020, "y": 162, "w": 244, "h": 270, "zIndex": 3, "visible": True, "locked": False,
                "style": {"donut": True, "frame": "tech"},
                "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
            },
        ])

    widgets.extend([
        {
            "id": f"{id_prefix}_prog", "type": "progress", "title": f"{l_m1} 排行进度",
            "x": 16, "y": 444, "w": 410, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "xField": dim_f, "yField": m1},
        },
        {
            "id": f"{id_prefix}_table", "type": "table", "title": f"{ds_title} 实时明细表",
            "x": 438, "y": 444, "w": 826, "h": 280, "zIndex": 3, "visible": True, "locked": False,
            "style": {"maxRows": 10, "autoScroll": True, "frame": "tech"},
            "dataConfig": {"datasetCode": dataset_code, "columns": fields[:7]},
        },
    ])
    return widgets


def generate_smart_dashboard_config(
    dataset_code: str,
    title: str = "",
    style: str = "overview",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据数据集语义特征与场景模式，离线生成高密度 1280x740 单页或多数据集分页 BI 监控大屏配置。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    pages: list[dict[str, Any]] = []
    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = _load_dataset_with_meta(code, limit=60)
        pg_title = title if (idx == 0 and title) else ds_info.get("name", code)
        wlist = _build_dashboard_page_widgets(
            code,
            ds_info,
            meta,
            res,
            title=pg_title,
            style=style,
            id_prefix=f"auto_p{idx}",
        )
        pages.append({"name": (ds_info.get("name") or code)[:16], "widgets": wlist})

    return {
        "canvas": {"width": 1280, "height": 740, "gridSize": 10, "refreshSec": 0, "carouselSec": 0},
        "pages": pages,
        "widgets": pages[0]["widgets"] if pages else [],
    }


def generate_smart_document_config(
    dataset_code: str,
    title: str = "",
    style: str = "report",
    dataset_codes: list[str] | None = None,
) -> dict[str, Any]:
    """根据模型字段语义自动拼装分析报告（report）或批量邮件合并通知函（letter）。"""
    codes = [c for c in (dataset_codes or [dataset_code]) if str(c).strip()] or [dataset_code]
    primary_info, primary_meta, primary_res = _load_dataset_with_meta(codes[0], limit=60)
    doc_title = title or f"{primary_info.get('name', codes[0])} 分析报告"
    style = (style or "report").lower()

    if style == "letter":
        cls = _classify_fields(primary_res["fields"], primary_res["rows"], primary_meta)
        dim_f = (cls["dims"] or cls["dates"] or primary_res["fields"])[0]
        m0 = (cls["metrics"] or [primary_res["fields"][-1]])[0]
        dim_lbl = _f_label(primary_meta, dim_f)
        m_lbl = _f_label(primary_meta, m0)
        blocks = [
            {"id": "b_title", "type": "heading", "level": 1, "align": "center", "text": title or f"{primary_info.get('name', codes[0])} 通知函"},
            {"id": "b_p1", "type": "paragraph", "text": f"致 #{{{codes[0]}.{dim_f}}}（{dim_lbl}）："},
            {"id": "b_p2", "type": "paragraph", "text": f"截至 #{{_today}}，您所在维度统计的「{m_lbl}」为 #{{{codes[0]}.{m0}}}（大写：=RMBUPPER(#{{{codes[0]}.{m0}}})）。请核对以下关键明细："},
            {"id": "b_tbl", "type": "table", "datasetCode": codes[0], "maxRows": 8, "columns": [{"field": f, "label": _f_label(primary_meta, f)} for f in primary_res["fields"][:6]]},
            {"id": "b_sign", "type": "paragraph", "align": "right", "text": "Report 数据中心自动签发 · #{_today}"},
        ]
        return {
            "mode": "blocks",
            "page": {"paper": "A4", "headerText": doc_title, "footerText": "第 &P 页 / 共 &N 页 · #{_today}", "showPageNumbers": True, "oddEvenHeaders": False},
            "mergeConfig": {"enabled": True, "datasetCode": codes[0], "fileNameField": dim_f},
            "blocks": blocks,
        }

    blocks: list[dict[str, Any]] = [
        {"id": "doc_h0", "type": "heading", "level": 1, "align": "center", "text": doc_title},
        {"id": "doc_meta", "type": "paragraph", "align": "center", "text": f"生成日期：#{{_today}} · 绑定数据集：{', '.join(codes[:4])}"},
    ]

    for idx, code in enumerate(codes[:4]):
        ds_info, meta, res = (primary_info, primary_meta, primary_res) if idx == 0 else _load_dataset_with_meta(code, limit=60)
        fields = res["fields"]
        rows = res["rows"]
        cls = _classify_fields(fields, rows, meta)
        dim_f = (cls["dims"] or cls["dates"] or fields)[0]
        time_f = (cls["dates"] or cls["dims"] or fields)[0]
        metrics = cls["metrics"] or [fields[-1]]
        m1 = metrics[0]
        m2 = metrics[1] if len(metrics) > 1 else m1
        ds_name = ds_info.get("name") or code
        l_m1 = _f_label(meta, m1)
        u_m1 = _f_unit(meta, m1)
        l_m2 = _f_label(meta, m2)

        blocks.append({"id": f"doc_sec_{idx}", "type": "heading", "level": 2, "text": f"{idx + 1}. {ds_name} 核心指标与明细分析"})
        blocks.append({
            "id": f"doc_sum_{idx}",
            "type": "callout",
            "datasetCode": code,
            "text": (
                f"「{ds_name}」共纳入 #{{{code}.count({dim_f})}} 条有效样本。"
                f"{l_m1}累计 #{{{code}.sum({m1})}}{u_m1}，均值 #{{{code}.avg({m1})}}{u_m1}，"
                f"峰值达 #{{{code}.max({m1})}}{u_m1}；{l_m2}累计 #{{{code}.sum({m2})}}。"
            ),
        })
        blocks.append({
            "id": f"doc_kpi_{idx}",
            "type": "kpi",
            "datasetCode": code,
            "items": [
                {"label": f"{l_m1}合计", "expr": f"#{{{code}.sum({m1})}}", "unit": u_m1},
                {"label": f"{l_m1}均值", "expr": f"#{{{code}.avg({m1})}}", "unit": u_m1},
                {"label": f"{l_m2}合计", "expr": f"#{{{code}.sum({m2})}}", "unit": _f_unit(meta, m2)},
                {"label": "样本行数", "expr": f"#{{{code}.count({dim_f})}}", "unit": "条"},
            ],
        })
        blocks.append({
            "id": f"doc_ch_{idx}",
            "type": "chart",
            "chartType": "line" if cls["dates"] else "bar",
            "title": f"{ds_name} · {l_m1} 趋势分布",
            "datasetCode": code,
            "xField": time_f if cls["dates"] else dim_f,
            "yField": m1,
            "height": 260,
        })
        blocks.append({
            "id": f"doc_tbl_{idx}",
            "type": "table",
            "datasetCode": code,
            "maxRows": 20,
            "columns": [{"field": f, "label": _f_label(meta, f)} for f in fields[:7]],
        })

    return {
        "mode": "blocks",
        "page": {
            "paper": "A4",
            "headerText": doc_title,
            "footerText": "第 &P 页 / 共 &N 页 · #{_today}",
            "showPageNumbers": True,
            "oddEvenHeaders": False,
        },
        "blocks": blocks,
    }


def generate_smart_suite(
    dataset_codes: list[str],
    title: str = "",
    scenario: str = "business",
) -> dict[str, Any]:
    """以数据集模型为中心，一次协同构建口径与标题统一的 表单 + 大屏 + 文档 配置。"""
    codes = [str(c).strip() for c in dataset_codes if str(c).strip()]
    if not codes:
        raise ValueError("请至少选择一个数据集")
    primary = codes[0]
    scen = (scenario or "business").lower()
    rpt_style = "fill" if scen == "fill" else ("crosstab" if scen == "crosstab" else "summary")
    bi_style = "monitor" if scen == "monitor" else ("geo" if scen == "geo" else "overview")

    ds_info, _, _ = _load_dataset_with_meta(primary, limit=10)
    base_title = title or ds_info.get("name") or primary

    report_cfg = generate_smart_report_config(primary, title=f"{base_title} · 明细报表", style=rpt_style, dataset_codes=codes)
    dashboard_cfg = generate_smart_dashboard_config(primary, title=f"{base_title} · 监控大屏", style=bi_style, dataset_codes=codes)
    document_cfg = generate_smart_document_config(primary, title=f"{base_title} · 分析报告", style="report", dataset_codes=codes)
    return {
        "base_title": base_title,
        "dataset_codes": codes[:4],
        "report_config": report_cfg,
        "dashboard_config": dashboard_cfg,
        "document_config": document_cfg,
    }


def build_visual_sql(spec: dict[str, Any]) -> str:
    """可视化 SQL 生成器：由表名、列、聚合、分组、筛选与排序拼装安全只读 SELECT 语句。"""
    ident_re = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
    table = str(spec.get("table") or "").strip()
    if not ident_re.match(table):
        raise ValueError("非法的表名标识")

    select_parts: list[str] = []
    dims = [c for c in (spec.get("columns") or []) if ident_re.match(str(c))]
    aggs = spec.get("aggregations") or []
    valid_ops = {"SUM", "AVG", "COUNT", "MAX", "MIN"}

    for d in dims:
        select_parts.append(d)
    for ag in aggs:
        col = str(ag.get("column") or "").strip()
        op = str(ag.get("op") or "SUM").upper()
        alias = str(ag.get("alias") or f"{op.lower()}_{col}").strip()
        if op in valid_ops and (col == "*" or ident_re.match(col)) and ident_re.match(alias):
            expr = f"ROUND({op}({col}), 2)" if op in ("SUM", "AVG") else f"{op}({col})"
            select_parts.append(f"{expr} AS {alias}")

    if not select_parts:
        select_parts = ["*"]

    where_parts: list[str] = []
    valid_cmp = {"=", "!=", ">", ">=", "<", "<=", "LIKE"}
    for flt in spec.get("filters") or []:
        col = str(flt.get("column") or "").strip()
        op = str(flt.get("op") or "=").upper()
        val = str(flt.get("value") or "").strip()
        if not (ident_re.match(col) and op in valid_cmp):
            continue
        if val.startswith(":") and ident_re.match(val[1:]):
            where_parts.append(f"({val} = '' OR {col} {op} {val})")
        else:
            escaped = val.replace("'", "''")
            where_parts.append(f"{col} {op} '{escaped}'")

    sql = f"SELECT {', '.join(select_parts)} FROM {table}"
    if where_parts:
        sql += " WHERE " + " AND ".join(where_parts)
    if aggs and dims:
        sql += " GROUP BY " + ", ".join(dims)

    order_col = str(spec.get("orderBy") or "").strip()
    order_dir = "DESC" if str(spec.get("orderDir") or "ASC").upper() == "DESC" else "ASC"
    if order_col and ident_re.match(order_col):
        sql += f" ORDER BY {order_col} {order_dir}"

    limit = int(spec.get("limit") or 200)
    sql += f" LIMIT {max(1, min(limit, 5000))}"
    return sql


def ai_suggest_sql(prompt: str, schema_summary: str) -> dict[str, Any]:
    """可选 AI SQL 辅助：优先使用持久化 AI 参数（支持 Ollama/DeepSeek/千问/OpenAI），未配置时自动离线语义匹配。"""
    cfg = get_ai_runtime_config(mask_key=False)
    api_url = str(cfg.get("api_url") or "").strip() if cfg.get("provider") != "offline" else ""
    if api_url:
        api_key = str(cfg.get("api_key") or "").strip()
        model = str(cfg.get("model") or "gpt-4o-mini")
        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        try:
            _validate_ai_api_url(api_url, provider=str(cfg.get("provider") or ""))
            with httpx.Client(timeout=float(cfg.get("timeout_sec") or 15.0)) as client:
                resp = client.post(
                    api_url,
                    headers=headers,
                    json={
                        "model": model,
                        "messages": [
                            {"role": "system", "content": f"仅返回一条 SQLite 只读 SELECT 语句，不要解释。库表结构:\n{schema_summary}"},
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": float(cfg.get("temperature") or 0.1),
                    },
                )
                resp.raise_for_status()
                content = resp.json()["choices"][0]["message"]["content"].strip()
                sql = re.sub(r"^```sql\s*|\s*```$", "", content, flags=re.IGNORECASE).strip()
                return {"sql": sql, "mode": "llm", "provider": cfg.get("provider"), "model": model}
        except Exception as exc:
            return {"sql": _offline_prompt_to_sql(prompt), "mode": "offline_fallback", "note": str(exc)}

    return {"sql": _offline_prompt_to_sql(prompt), "mode": "offline"}


def _offline_prompt_to_sql(prompt: str) -> str:
    p = prompt or ""
    if "设备" in p or "能耗" in p or "温度" in p:
        return "SELECT station, device_code, device_type, load_kw, efficiency_pct, temp_c, health_status FROM equipment_metrics ORDER BY load_kw DESC"
    if "漏斗" in p or "转化" in p:
        return "SELECT stage, count, conversion_pct FROM sales_funnel ORDER BY id"
    if "预算" in p:
        return "SELECT dept, quarter, budget_amount, actual_amount, ROUND(actual_amount * 100.0 / budget_amount, 2) AS rate, owner FROM budget_entries ORDER BY id"
    if "月" in p or "趋势" in p or "kpi" in p.lower():
        return "SELECT month, revenue, target, achieve_rate, orders_count, on_time_rate FROM monthly_kpi ORDER BY month"
    if "区域" in p and ("汇总" in p or "统计" in p or "排行" in p):
        return "SELECT region, ROUND(SUM(amount), 2) AS total_amount, ROUND(SUM(profit), 2) AS total_profit, COUNT(*) AS order_cnt FROM sales_orders GROUP BY region ORDER BY total_amount DESC"
    return "SELECT order_no, order_date, quarter, region, category, product_name, quantity, amount, margin_pct, status FROM sales_orders ORDER BY order_date DESC LIMIT 50"


def ai_generate_template_plan(prompt: str, target_type: str = "auto") -> dict[str, Any]:
    """AI 一句话规划生成目标（支持可选 REPORT_AI_URL LLM 规划，未配置时基于数据集语义自动打分离线规划）。"""
    text = (prompt or "").strip()
    if not text:
        raise ValueError("请输入生成描述")
    with get_meta_conn() as conn:
        ds_rows = [dict(r) for r in conn.execute("SELECT code, name, fields_json, field_meta_json FROM datasets ORDER BY id").fetchall()]
    if not ds_rows:
        raise ValueError("当前系统暂无可用数据集，请先创建数据集")

    # 1. 推断目标类型
    tt = (target_type or "auto").strip().lower()
    if tt == "auto":
        if any(k in text for k in ("三端", "套件", "全套", "联动")):
            tt = "suite"
        elif any(k in text for k in ("文档", "报告", "总结", "Word", "通知函", "信函")):
            tt = "document"
        elif any(k in text for k in ("大屏", "驾驶舱", "看板", "监控", "态势", "地图")):
            tt = "dashboard"
        else:
            tt = "report"

    # 2. 推断版式
    style = ""
    if tt == "report":
        if any(k in text for k in ("填报", "录入", "编辑")):
            style = "fill"
        elif any(k in text for k in ("交叉", "透视", "二维")):
            style = "crosstab"
        elif any(k in text for k in ("套打", "单据", "发货", "快递")):
            style = "slip"
        else:
            style = "summary"
    elif tt == "dashboard":
        if any(k in text for k in ("设备", "监控", "温度", "告警", "态势")):
            style = "monitor"
        elif any(k in text for k in ("地图", "地理", "区域分布", "全国")):
            style = "geo"
        else:
            style = "overview"
    elif tt == "document":
        style = "letter" if any(k in text for k in ("通知", "信函", "合并", "回执")) else "report"
    else:
        style = "monitor" if any(k in text for k in ("设备", "监控")) else ("fill" if "填报" in text else "business")

    # 3. 结合数据集名、编码及语义中文名打分挑选最匹配的数据集
    scored: list[tuple[int, str]] = []
    low_txt = text.lower()
    for ds in ds_rows:
        score = 0
        code = ds["code"]
        name = ds["name"] or ""
        if code.lower() in low_txt:
            score += 20
        for kw in re.findall(r"[\u4e00-\u9fa5]{2,}|[a-z0-9_]{3,}", name.lower()):
            if kw in low_txt:
                score += 8
        fm = json.loads(ds.get("field_meta_json") or "{}")
        for f, m in (fm.items() if isinstance(fm, dict) else []):
            lbl = str((m or {}).get("label") or "").lower()
            if lbl and len(lbl) >= 2 and lbl in low_txt:
                score += 5
            if f.lower() in low_txt:
                score += 4
        # 领域词加权
        if ("设备" in text or "温度" in text or "负载" in text) and "equip" in code:
            score += 15
        if ("预算" in text or "填报" in text) and "budget" in code:
            score += 15
        if ("漏斗" in text or "转化" in text) and "funnel" in code:
            score += 15
        if ("区域" in text or "地图" in text or "大区" in text) and ("region" in code or "geo" in code):
            score += 15
        if ("kpi" in low_txt or "月度" in text or "营收" in text or "趋势" in text) and "kpi" in code:
            score += 15
        if ("销售" in text or "订单" in text) and "sales" in code:
            score += 12
        scored.append((score, code))
    scored.sort(key=lambda x: x[0], reverse=True)
    picked = [c for s, c in scored if s > 0][:2] or [ds_rows[0]["code"]]
    title = text[:28].rstrip("。！？.,")
    return {
        "target_type": tt,
        "dataset_codes": picked,
        "style": style,
        "title": title,
        "mode": "offline",
    }


def chat2bi_analyze(
    question: str,
    dataset_code: str | None = None,
    *,
    limit: int = 500,
    history: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Chat2BI 对话式智能分析（纯离线精准语义统计 + 多轮上下文继承 + 可选外部 LLM 摘要润色）。

    结合数据集语义元数据自动识别维度、度量、聚合意图与 Top-N，在安全沙箱内执行查询，
    返回自然语言结论、等价只读 SQL、聚合数据、推荐图表组件配置与后续追问建议。
    """
    q = (question or "").strip()
    if not q:
        raise ValueError("请输入分析问题")

    hist_list = [h for h in (history or []) if isinstance(h, dict)][-6:]
    is_followup_q = any(
        k in q for k in ("改成", "换成", "改为", "只看", "前", "top", "降序", "升序", "折线", "柱状", "饼图", "漏斗", "表格", "明细", "再看看", "刚才", "上面")
    )

    picked_code = (dataset_code or "").strip()
    if not picked_code and is_followup_q and hist_list:
        for h in reversed(hist_list):
            hc = str(h.get("dataset_code") or "").strip()
            if hc:
                picked_code = hc
                break
    if not picked_code:
        plan = ai_generate_template_plan(q, target_type="dashboard")
        picked_code = (plan.get("dataset_codes") or [""])[0]
    if not picked_code and hist_list:
        for h in reversed(hist_list):
            hc = str(h.get("dataset_code") or "").strip()
            if hc:
                picked_code = hc
                break
    if not picked_code:
        raise ValueError("未找到匹配的分析数据集")

    ds_info, meta, res = _load_dataset_with_meta(picked_code, limit=max(50, min(int(limit), 2000)))
    fields = list(res.get("fields") or [])
    rows = list(res.get("rows") or [])
    cls = _classify_fields(fields, rows, meta)

    # 0. 自动识别提问中的维度枚举值筛选（如“只看华东区”“筛选北京”），执行真实 WHERE 行级过滤
    applied_filters: list[tuple[str, str]] = []
    if rows and cls["dims"]:
        for df in cls["dims"]:
            distinct_vals: list[str] = []
            seen_v: set[str] = set()
            for r in rows:
                sv = str(r.get(df) or "").strip()
                if len(sv) >= 2 and sv not in seen_v:
                    seen_v.add(sv)
                    distinct_vals.append(sv)
            # 优先匹配更长的枚举名避免子串冲突
            matched_vals = [v for v in sorted(distinct_vals, key=len, reverse=True) if v in q]
            if matched_vals and len(matched_vals) < len(distinct_vals):
                keep_set = set(matched_vals)
                rows = [r for r in rows if str(r.get(df) or "").strip() in keep_set]
                for mv in matched_vals:
                    applied_filters.append((df, mv))
    where_sql = ""
    where_note = ""
    if applied_filters:
        where_sql = " WHERE " + " AND ".join(f"{col} = '{val}'" for col, val in applied_filters)
        where_note = "（已筛选 " + "、".join(f"{_f_label(meta, col)}={val}" for col, val in applied_filters) + "）"

    q_low = q.lower()

    # 显式图表类型覆盖（便于多轮追问“改成折线图/换成饼图/看柱状图”）
    explicit_chart = ""
    if any(k in q for k in ("折线图", "折线", "曲线图", "曲线")):
        explicit_chart = "line"
    elif any(k in q for k in ("饼图", "环形图", "圆环图")):
        explicit_chart = "pie"
    elif any(k in q for k in ("柱状图", "柱图", "条形图")):
        explicit_chart = "bar"
    elif any(k in q for k in ("漏斗图", "漏斗")):
        explicit_chart = "funnel"
    elif any(k in q for k in ("表格", "明细表")):
        explicit_chart = "table"

    # 1. 匹配提问中显式提到的维度与度量字段
    def _pick_field(candidates: list[str], fallback: list[str]) -> str:
        for f in candidates:
            lbl = _f_label(meta, f).lower()
            if f.lower() in q_low or (lbl and len(lbl) >= 2 and lbl in q_low):
                return f
        return candidates[0] if candidates else (fallback[0] if fallback else (fields[0] if fields else ""))

    is_trend = any(k in q for k in ("趋势", "走势", "变化", "按月", "每月", "逐月", "按日", "时间", "同比", "环比"))
    is_pie = any(k in q for k in ("占比", "比例", "分布", "构成", "份额"))
    is_funnel = any(k in q for k in ("漏斗", "转化"))
    is_detail = (explicit_chart == "table") or any(k in q for k in ("明细", "列表", "清单", "全部记录"))
    is_asc = any(k in q for k in ("最低", "最小", "倒数", "垫底", "升序"))
    is_avg = any(k in q for k in ("平均", "均值", "均价", "平均率"))

    top_n = 0
    m_top = re.search(r"(?:top\s*|前|最高|最低|倒数)\s*(\d{1,2})", q_low)
    if m_top:
        top_n = max(1, min(int(m_top.group(1)), 50))

    dim_pool = (cls["dates"] + cls["dims"]) if is_trend else (cls["dims"] + cls["dates"])
    dim_field = _pick_field(dim_pool, fields)
    metric_field = _pick_field(cls["metrics"], [f for f in fields if f != dim_field])

    if is_detail or not metric_field:
        out_rows = rows[: (top_n or 50)]
        chart_type = "table"
        agg_op = "raw"
        sql_preview = f"SELECT * FROM {picked_code} LIMIT {len(out_rows)}"
        answer = f"数据集「{ds_info.get('name') or picked_code}」共检索到 {len(rows)} 条明细记录，当前展示前 {len(out_rows)} 条。"
        rec_chart = {
            "type": "table",
            "title": q[:24],
            "datasetCode": picked_code,
            "columns": fields[:8],
        }
        out_fields = fields
    else:
        agg_op = "avg" if (is_avg or _f_agg(meta, metric_field) == "avg") else "sum"
        grouped: dict[str, list[float]] = {}
        order_keys: list[str] = []
        for r in rows:
            k_raw = r.get(dim_field)
            k = "未分类" if k_raw in (None, "") else str(k_raw)
            v = to_number(r.get(metric_field))
            if v is None:
                continue
            if k not in grouped:
                grouped[k] = []
                order_keys.append(k)
            grouped[k].append(v)

        agg_rows: list[dict[str, Any]] = []
        for k in order_keys:
            vals = grouped[k]
            agg_v = (sum(vals) / len(vals)) if agg_op == "avg" else sum(vals)
            agg_rows.append({dim_field: k, metric_field: round(agg_v, 2), "_cnt": len(vals)})

        if not is_trend:
            agg_rows.sort(key=lambda x: x[metric_field], reverse=not is_asc)
        else:
            agg_rows.sort(key=lambda x: str(x[dim_field]))

        if top_n > 0:
            agg_rows = agg_rows[:top_n]

        out_fields = [dim_field, metric_field]
        out_rows = [{dim_field: r[dim_field], metric_field: r[metric_field]} for r in agg_rows]

        if explicit_chart in ("line", "bar", "pie", "funnel"):
            chart_type = explicit_chart
        elif is_funnel:
            chart_type = "funnel"
        elif is_pie:
            chart_type = "pie"
        elif is_trend:
            chart_type = "line"
        else:
            chart_type = "bar"

        dim_lbl = _f_label(meta, dim_field)
        met_lbl = _f_label(meta, metric_field)
        met_unit = _f_unit(meta, metric_field)
        agg_cn = "平均值" if agg_op == "avg" else "合计"
        agg_sql_fn = "AVG" if agg_op == "avg" else "SUM"
        order_dir = "ASC" if (is_trend or is_asc) else "DESC"
        lim_sql = f" LIMIT {top_n}" if top_n > 0 else ""
        sql_preview = (
            f"SELECT {dim_field}, ROUND({agg_sql_fn}({metric_field}), 2) AS {metric_field} "
            f"FROM {picked_code}{where_sql} GROUP BY {dim_field} ORDER BY "
            f"{dim_field if is_trend else metric_field} {order_dir}{lim_sql}"
        )

        if out_rows:
            total_val = sum(float(r[metric_field]) for r in out_rows)
            avg_val = total_val / len(out_rows)
            lead = max(out_rows, key=lambda x: x[metric_field]) if not is_asc else min(out_rows, key=lambda x: x[metric_field])
            share_pct = (float(lead[metric_field]) / total_val * 100.0) if (total_val > 0 and agg_op == "sum") else 0.0
            lead_word = "最低" if is_asc else "最高"
            share_txt = f"（占比 {share_pct:.1f}%）" if share_pct > 0 else ""
            answer = (
                f"基于「{ds_info.get('name') or picked_code}」{where_note}按{dim_lbl}统计{met_lbl}（{agg_cn}），"
                f"共 {len(out_rows)} 个分组；总值 {total_val:,.2f}{met_unit}，均值 {avg_val:,.2f}{met_unit}；"
                f"{lead_word}项为「{lead[dim_field]}」（{float(lead[metric_field]):,.2f}{met_unit}{share_txt}）。"
            )
        else:
            answer = f"数据集「{ds_info.get('name') or picked_code}」当前无可聚合的有效数值记录。"

        rec_chart = {
            "type": chart_type,
            "title": f"{dim_lbl} · {met_lbl}{agg_cn}",
            "datasetCode": picked_code,
            "xField": dim_field,
            "yField": metric_field,
            "yFields": [metric_field],
            "agg": agg_op,
        }

    # 2. 生成推荐追问建议
    follow_ups: list[str] = []
    if cls["dims"] and cls["metrics"]:
        d0 = _f_label(meta, cls["dims"][0])
        m0 = _f_label(meta, cls["metrics"][0])
        follow_ups.append(f"按{d0}统计{m0}占比分布")
        follow_ups.append(f"查看{m0}排名前5的{d0}")
    if cls["dates"] and cls["metrics"]:
        follow_ups.append(f"分析{_f_label(meta, cls['metrics'][0])}的月度变化趋势")

    return {
        "question": q,
        "dataset_code": picked_code,
        "dataset_name": ds_info.get("name") or picked_code,
        "answer": answer,
        "sql": sql_preview,
        "fields": out_fields,
        "rows": out_rows,
        "total": len(out_rows),
        "recommended_chart": rec_chart,
        "follow_ups": follow_ups[:3],
        "mode": "offline",
    }


_SCREEN_SKIN_SPECS: dict[str, dict[str, Any]] = {
    "deep_blue": {
        "bg": "#071226", "bgPattern": "grid_blue", "frame": "tech", "color": "#38BDF8", "accent": "#0EA5E9",
        "textColor": "#E2E8F0", "decoTitle": "title_bar_wing", "navStyle": "capsule",
        "palette": ["#38BDF8", "#0EA5E9", "#6366F1", "#22D3EE", "#F59E0B", "#10B981"],
    },
    "cyber_cyan": {
        "bg": "#05131A", "bgPattern": "grid_blue", "frame": "tech", "color": "#22D3EE", "accent": "#A855F7",
        "textColor": "#ECFEFF", "decoTitle": "title_bar_wing", "navStyle": "capsule",
        "palette": ["#22D3EE", "#06B6D4", "#A855F7", "#38BDF8", "#34D399", "#F472B6"],
    },
    "black_gold": {
        "bg": "#0E0C0A", "bgPattern": "dots_gold", "frame": "gold", "color": "#E8B86D", "accent": "#C58B32",
        "textColor": "#FDF6E9", "decoTitle": "title_bar_gold", "navStyle": "gold_chamfer",
        "palette": ["#F5C77E", "#D99B43", "#FDE68A", "#FB923C", "#B45309", "#A8A29E"],
    },
    "carbon_amber": {
        "bg": "#111214", "bgPattern": "dots_gold", "frame": "industrial", "color": "#F59E0B", "accent": "#FB7185",
        "textColor": "#F8FAFC", "decoTitle": "title_bar_gold", "navStyle": "industrial_pill",
        "palette": ["#F59E0B", "#FB7185", "#FBBF24", "#38BDF8", "#A3E635", "#94A3B8"],
    },
    "emerald_industrial": {
        "bg": "#071412", "bgPattern": "grid_green", "frame": "industrial", "color": "#2DD4BF", "accent": "#F59E0B",
        "textColor": "#ECFDF5", "decoTitle": "title_bar_nav", "navStyle": "industrial_pill",
        "palette": ["#2DD4BF", "#F59E0B", "#10B981", "#38BDF8", "#FBBF24", "#34D399"],
    },
    "clean_light": {
        "bg": "#F1F5F9", "bgPattern": "grid_light", "frame": "glass_light", "color": "#2563EB", "accent": "#4F46E5",
        "textColor": "#0F172A", "decoTitle": "title_bar_nav", "navStyle": "light_pill",
        "palette": ["#2563EB", "#0EA5E9", "#10B981", "#F59E0B", "#8B5CF6", "#EC4899"],
    },
}


def _probe_image_signature(image_b64: str, im_rgb: Any = None, img_meta: dict[str, Any] | None = None) -> dict[str, Any]:
    """解析 PNG/JPEG/WebP 截图真实尺寸（含 EXIF 方向矫正）、画幅方向、MedianCut 色板与 6 皮肤倾向（支持复用已解码 im_rgb 免二次解码）。"""
    raw_s = (image_b64 or "").strip()
    if "," in raw_s and raw_s.startswith("data:"):
        raw_s = raw_s.split(",", 1)[1]
    raw = b""
    if im_rgb is None:
        try:
            raw = base64.b64decode(raw_s, validate=False)
        except Exception:
            raw = b""
    w, h, fmt = 1280, 720, "unknown"
    if len(raw) >= 24 and raw[:8] == b"\x89PNG\r\n\x1a\n":
        fmt = "png"
        w, h = struct.unpack(">II", raw[16:24])
    elif len(raw) >= 4 and raw[:2] == b"\xff\xd8":
        fmt = "jpeg"
        i = 2
        while i + 9 < len(raw):
            if raw[i] != 0xFF:
                break
            marker = raw[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", raw[i + 5 : i + 9])
                break
            seg_len = struct.unpack(">H", raw[i + 2 : i + 4])[0]
            if seg_len < 2:
                break
            i += 2 + seg_len
    elif len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        fmt = "webp"

    detected_skin = "deep_blue"
    avg_luma = 36.0
    palette_hex: list[str] = []
    exif_transposed = False
    if im_rgb is not None or raw:
        try:
            import io
            from PIL import Image, ImageOps

            Image.MAX_IMAGE_PIXELS = 40_000_000
            if im_rgb is not None:
                rgb = im_rgb
                w, h = rgb.size
                fmt = str((img_meta or {}).get("format") or "png").lower()
                exif_transposed = bool((img_meta or {}).get("exif_transposed", False))
            else:
                with Image.open(io.BytesIO(raw)) as im_raw:
                    if im_raw.format:
                        fmt = str(im_raw.format).lower()
                    im = ImageOps.exif_transpose(im_raw)
                    if im.size != im_raw.size:
                        exif_transposed = True
                    w, h = im.size
                    # 处理透明通道：先按可见像素均亮选择干净合成底色，避免 RGBA 转 RGB 变黑底
                    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
                        rgba = im.convert("RGBA")
                        bg_rgb = Image.new("RGBA", rgba.size, (15, 23, 42, 255))
                        rgb = Image.alpha_composite(bg_rgb, rgba).convert("RGB")
                    else:
                        rgb = im.convert("RGB")

            if True:
                small = rgb.resize((64, 36), Image.Resampling.BILINEAR)
                # Pillow 13+ 优先使用 get_flattened_data()，彻底消除 Pillow 14 getdata() 弃用警告
                getter = getattr(small, "get_flattened_data", None)
                px = list(getter()) if callable(getter) else list(small.getdata())
                if px:
                    n = len(px)
                    avg_luma = round(sum(0.299 * r + 0.587 * g + 0.114 * b for r, g, b in px) / n, 1)
                    # MedianCut 6 色聚类提取显著色板
                    try:
                        quant = small.quantize(colors=6, method=Image.Quantize.MEDIANCUT)
                        pal = quant.getpalette() or []
                        hist = quant.histogram()[:6]
                        ranked = sorted(enumerate(hist), key=lambda kv: kv[1], reverse=True)
                        for ci, cnt in ranked:
                            if cnt <= 0 or ci * 3 + 2 >= len(pal):
                                continue
                            r0, g0, b0 = pal[ci * 3], pal[ci * 3 + 1], pal[ci * 3 + 2]
                            palette_hex.append(f"#{r0:02X}{g0:02X}{b0:02X}")
                    except Exception:
                        pass

                    if avg_luma >= 165:
                        detected_skin = "clean_light"
                    else:
                        gold_cnt = sum(1 for r, g, b in px if r > 120 and g > 80 and b < 95 and (r - b) > 48)
                        amber_red_cnt = sum(1 for r, g, b in px if r > 150 and 60 <= g <= 165 and b < 90 and (r - g) >= 20)
                        cyan_cnt = sum(1 for r, g, b in px if g > 130 and b > 150 and r < 95 and abs(g - b) < 55)
                        green_cnt = sum(1 for r, g, b in px if g > 95 and g >= r + 18 and g >= b + 15 and r < 110)
                        blue_cnt = sum(1 for r, g, b in px if b > 95 and b >= r + 25)
                        dark_neutral = sum(1 for r, g, b in px if max(r, g, b) < 42 and (max(r, g, b) - min(r, g, b)) < 12)
                        if gold_cnt >= max(24, int(n * 0.03)) and gold_cnt > blue_cnt * 0.7:
                            if dark_neutral >= int(n * 0.45) and amber_red_cnt >= max(16, int(n * 0.02)):
                                detected_skin = "carbon_amber"
                            else:
                                detected_skin = "black_gold"
                        elif cyan_cnt >= max(20, int(n * 0.025)) and cyan_cnt >= green_cnt:
                            detected_skin = "cyber_cyan"
                        elif green_cnt >= max(22, int(n * 0.028)) and green_cnt > blue_cnt * 0.8:
                            detected_skin = "emerald_industrial"
                        else:
                            detected_skin = "deep_blue"
        except Exception:
            pass

    aspect = round(w / max(1, h), 2)
    orientation = "landscape" if aspect >= 1.35 else ("portrait" if aspect <= 0.85 else "square")
    is_ultrawide = aspect >= 2.2

    return {
        "format": fmt,
        "width": int(w),
        "height": int(h),
        "aspect": aspect,
        "orientation": orientation,
        "is_ultrawide": is_ultrawide,
        "avg_luma": avg_luma,
        "detected_skin": detected_skin,
        "palette_hex": palette_hex[:5],
        "exif_transposed": exif_transposed,
        "size_bytes": len(raw),
    }


def _apply_skin_and_pro_upgrades(gen_cfg: dict[str, Any], skin_key: str, title: str, is_ultrawide: bool = False) -> None:
    """为 AI 截图还原生成的大屏自动套用精装皮肤、纯 SVG 顶栏、超宽画幅适配与富状态监控列。"""
    spec = _SCREEN_SKIN_SPECS.get(skin_key) or _SCREEN_SKIN_SPECS["deep_blue"]
    canvas = gen_cfg.setdefault("canvas", {"width": 1280, "height": 740, "layoutMode": "fixed"})
    canvas["bgColor"] = spec["bg"]
    canvas["bgPattern"] = spec["bgPattern"]
    canvas["skinKey"] = skin_key
    if is_ultrawide and int(canvas.get("width") or 1280) < 1600:
        old_w = max(1, int(canvas.get("width") or 1280))
        canvas["width"] = 1920
        scale_x = 1920.0 / old_w
        for pg in (gen_cfg.get("pages") or [{"widgets": gen_cfg.get("widgets") or []}]):
            for w in (pg.get("widgets") or []):
                w["x"] = int(round(int(w.get("x") or 0) * scale_x))
                w["w"] = int(round(int(w.get("w") or 320) * scale_x))

    def _upgrade_list(wlist: list[dict[str, Any]]) -> None:
        has_deco_top = any(w.get("type") == "decoration" for w in wlist)
        for idx, w in enumerate(wlist):
            wtype = str(w.get("type") or "")
            st = w.setdefault("style", {})
            st["color"] = spec["color"]
            st["accentColor"] = spec["accent"]
            st["textColor"] = spec["textColor"]
            st["palette"] = list(spec["palette"])
            if wtype not in ("decoration", "page_nav"):
                st["frame"] = spec["frame"]
            if wtype == "title" and not has_deco_top and skin_key != "clean_light":
                w["type"] = "decoration"
                st["decoKind"] = spec["decoTitle"]
                st["text"] = title
                st["fontSize"] = 20
                st["frame"] = ""
                has_deco_top = True
            elif wtype in ("bar", "line", "pie", "combo"):
                st["renderer"] = "echarts"
            elif wtype == "kpi":
                if skin_key == "black_gold":
                    st["variant"] = "gold_badge"
                elif skin_key == "emerald_industrial":
                    st["variant"] = "industrial_tile"
                else:
                    st["variant"] = "glow_card"
            elif wtype == "gauge":
                st["variant"] = "black_gold" if skin_key == "black_gold" else "arc_tick"
            elif wtype == "liquid":
                st["variant"] = "pedestal3d"
            elif wtype == "table":
                st["richCells"] = True
            elif wtype == "progress" and idx % 2 == 1:
                w["type"] = "pk_bar"

    if gen_cfg.get("pages"):
        for pg in gen_cfg["pages"]:
            _upgrade_list(pg.get("widgets") or [])
        gen_cfg["widgets"] = gen_cfg["pages"][0].get("widgets") or []
    elif gen_cfg.get("widgets"):
        _upgrade_list(gen_cfg["widgets"])


def ai_generate_from_screenshot(
    image_b64: str,
    prompt: str = "",
    target_type: str = "auto",
    dataset_code: str | None = None,
) -> dict[str, Any]:
    """AI 截图逆向建表/建大屏/建文档：统一路由至 v24.0 三端识图引擎，支持 SSRF 校验、12MB 限流与透明降级提示。"""
    from backend.services.photo_deconstruct import (
        _MAX_PHOTO_UPLOAD_BYTES,
        _decode_image_bytes,
        deconstruct_photo_to_dashboard,
        deconstruct_photo_to_document,
        deconstruct_photo_to_report,
    )

    raw = _decode_image_bytes(image_b64)
    if len(raw) < 32:
        raise ValueError("无效的图片数据，请重新上传 PNG/JPG/WebP 截图")
    if len(raw) > _MAX_PHOTO_UPLOAD_BYTES:
        raise ValueError("图片体积超过 12MB 上限，请压缩或裁剪后重新上传")

    sig = _probe_image_signature(image_b64)
    hint = (prompt or "").strip()

    tt = (target_type or "auto").strip().lower()
    if tt == "auto":
        if any(k in hint for k in ("文档", "报告", "Word", "通知", "公文", "红头")):
            tt = "document"
        elif any(k in hint for k in ("报表", "表格", "明细", "填报", "Excel")):
            tt = "report"
        elif any(k in hint for k in ("大屏", "仪表盘", "看板", "驾驶舱")):
            tt = "dashboard"
        elif sig["orientation"] == "portrait":
            tt = "document"
        elif sig["aspect"] >= 1.5 and sig.get("avg_luma", 128) < 165:
            tt = "dashboard"
        else:
            tt = "report"

    if tt == "dashboard":
        dec = deconstruct_photo_to_dashboard(
            image_b64,
            prompt=hint,
            bg_mode="clean_blur",
            bind_mode="auto_sample" if dataset_code else "unbound",
            dataset_code=dataset_code,
        )
        return {
            "target_type": "dashboard",
            "title": dec["title"],
            "dataset_code": (dataset_code or "").strip() or "kpi_monthly",
            "skin_key": dec["skin_key"],
            "config": dec["config"],
            "detected": dec["detected"],
            "mode": dec["mode"],
            "engine_used": dec.get("engine_used", "local_cv_v2"),
            "vlm_fallback_reason": dec.get("vlm_fallback_reason", ""),
            "note": dec.get("vlm_fallback_reason", ""),
        }
    if tt == "document":
        doc_res = deconstruct_photo_to_document(image_b64, prompt=hint, dataset_code=dataset_code)
        return {
            "target_type": "document",
            "title": doc_res["title"],
            "dataset_code": doc_res["dataset_code"],
            "skin_key": "clean_light",
            "config": doc_res["config"],
            "detected": doc_res["detected"],
            "mode": doc_res["mode"],
            "engine_used": doc_res.get("engine_used", "local_cv_v2"),
            "vlm_fallback_reason": doc_res.get("vlm_fallback_reason", ""),
            "note": doc_res.get("vlm_fallback_reason", ""),
        }

    rpt_res = deconstruct_photo_to_report(image_b64, prompt=hint, dataset_code=dataset_code)
    return {
        "target_type": "report",
        "title": rpt_res["title"],
        "dataset_code": rpt_res["dataset_code"],
        "skin_key": "clean_light",
        "config": rpt_res["config"],
        "detected": rpt_res["detected"],
        "mode": rpt_res["mode"],
        "engine_used": rpt_res.get("engine_used", "local_cv_v2"),
        "vlm_fallback_reason": rpt_res.get("vlm_fallback_reason", ""),
        "note": rpt_res.get("vlm_fallback_reason", ""),
    }


def ai_refine_template(
    target_type: str,
    current_config: dict[str, Any],
    instruction: str,
    current_name: str = "",
) -> dict[str, Any]:
    """对话式 AI 修改优化：对已有报表/大屏/文档配置执行增量编辑并返回变更明细列表。"""
    ins = (instruction or "").strip()
    if not ins:
        raise ValueError("请输入修改优化指令")
    cfg = copy.deepcopy(current_config or {})
    new_name = current_name
    changes: list[str] = []

    # 1. 通用改名/改标题识别（如：把标题改为xxx / 改名为「xxx」）
    m_title = re.search(r"(?:标题|名称)(?:改为|修改为|换成|设为)\s*[「《\"']?([^」》\"'，。,;；\n]{2,40})[」》\"']?", ins)
    if m_title:
        t_val = m_title.group(1).strip()
        new_name = t_val
        changes.append(f"模板名称/主标题已更新为「{t_val}」")

    tt = target_type.lower()
    if tt == "dashboard":
        canvas = cfg.setdefault("canvas", {"width": 1280, "height": 720, "theme": "scifi"})
        pages = cfg.get("pages") or [{"name": "主屏", "widgets": cfg.get("widgets") or []}]
        widgets = pages[0].setdefault("widgets", [])

        # 主题/配色切换
        palette_kw = [
            ("交通", "traffic", "#061322"), ("通信", "telecom", "#090A1F"), ("体育", "sports", "#160914"),
            ("娱乐", "entertainment", "#17081C"), ("医院", "hospital", "#05191A"), ("医疗", "hospital", "#05191A"),
            ("建筑", "construction", "#121008"), ("教育", "education", "#0A0D24"), ("深色", "power", "#071122"),
            ("科技", "power", "#071122"), ("暗黑", "power", "#071122"), ("绿色", "carbon", "#071614"),
        ]
        for kw, pal_k, bg_hex in palette_kw:
            if kw in ins:
                canvas["theme"] = "scifi"
                canvas["palette"] = pal_k
                canvas["bg"] = bg_hex
                canvas["bgColor"] = bg_hex
                canvas["skinKey"] = "deep_blue"
                changes.append(f"画布主题与配色已切换为「{pal_k}」({bg_hex})")
                break
        if any(k in ins for k in ("浅色", "亮色", "白底")):
            canvas["theme"] = "light"
            canvas["bg"] = "#F8FAFC"
            canvas["bgColor"] = "#F8FAFC"
            canvas["skinKey"] = "clean_light"
            changes.append("画布已切换为极简浅色风格")

        # 改大屏标题栏文字
        if m_title:
            for w in widgets:
                if w.get("type") == "title" or (w.get("type") == "decoration" and (w.get("style") or {}).get("decoKind") == "title_bar"):
                    w.setdefault("style", {})["text"] = m_title.group(1).strip()
                    w["title"] = m_title.group(1).strip()

        # 启用 ECharts 炫酷渲染
        if any(k in ins.lower() for k in ("echarts", "炫酷", "渐变", "升级图表")):
            cnt = 0
            for w in widgets:
                if w.get("type") in ("line", "bar", "pie", "gauge", "radar", "funnel", "scatter", "combo"):
                    w.setdefault("style", {})["renderer"] = "echarts"
                    cnt += 1
            if cnt:
                changes.append(f"已将大屏中 {cnt} 个图表升级为离线 ECharts 5 炫酷渐变渲染")

        # 新增指定 ECharts 高阶组件
        ec_add_map = [
            ("桑基", "ec_sankey", "AI 新增桑基流向图"),
            ("旭日", "ec_sunburst", "AI 新增旭日钻取图"),
            ("矩形树", "ec_treemap", "AI 新增矩形树图"),
            ("热力", "ec_heatmap", "AI 新增热力矩阵图"),
            ("拓扑", "ec_graph", "AI 新增关系拓扑图"),
            ("玫瑰", "ec_polar", "AI 新增极坐标玫瑰图"),
            ("箱线", "ec_boxplot", "AI 新增盒须分位图"),
            ("盒须", "ec_boxplot", "AI 新增盒须分位图"),
            ("k线", "ec_candlestick", "AI 新增波动区间 K 线"),
            ("象形", "ec_pictorial", "AI 新增象形电池柱"),
            ("平行坐标", "ec_parallel", "AI 新增平行坐标多维图"),
            ("河流", "ec_themeriver", "AI 新增主题河流图"),
            ("涟漪", "ec_effect_scatter", "AI 新增涟漪特效气泡"),
        ]
        # 复用当前大屏已有数据集
        exist_ds = next(((w.get("dataConfig") or {}).get("datasetCode") for w in widgets if (w.get("dataConfig") or {}).get("datasetCode")), "sales")
        for kw, ec_t, ec_title in ec_add_map:
            if kw in ins.lower():
                new_w = {
                    "id": f"w_ai_{secrets.token_hex(3)}",
                    "type": ec_t,
                    "title": ec_title,
                    "x": 40 + (len(widgets) % 3) * 380,
                    "y": 380,
                    "w": 420,
                    "h": 280,
                    "zIndex": 3,
                    "visible": True,
                    "locked": False,
                    "style": {"renderer": "echarts", "frame": "tech"},
                    "dataConfig": {"datasetCode": exist_ds},
                }
                widgets.append(new_w)
                changes.append(f"已新增离线 ECharts 控件「{ec_title}」({ec_t})，自动绑定数据集 {exist_ds}")

        # 开启自动轮播 / 定时刷新
        m_ref = re.search(r"刷新.*?(\d+)\s*秒", ins)
        if m_ref:
            sec = max(5, min(3600, int(m_ref.group(1))))
            canvas["refreshSec"] = sec
            changes.append(f"已开启大屏自动定时刷新（每 {sec} 秒）")
        if "轮播" in ins:
            canvas["carouselSec"] = 15
            changes.append("已开启大屏多页 15 秒自动轮播")

        cfg["pages"] = pages
        cfg["widgets"] = widgets

    elif tt == "report":
        sheets = cfg.get("sheets") or []
        if sheets:
            sh = sheets[0]
            cells = sh.setdefault("cells", {})
            if m_title and "0,0" in cells:
                cells["0,0"]["value"] = m_title.group(1).strip()
            if any(k in ins for k in ("预警", "标红", "高亮", "条件格式")):
                cf = sh.setdefault("conditionalFormats", [])
                m_th = re.search(r"(\d+(?:\.\d+)?)", ins)
                th = float(m_th.group(1)) if m_th else 80.0
                c_idx = max(1, int(sh.get("cols") or 3) - 1)
                r_end = max(2, int(sh.get("rows") or 20) - 1)
                from backend.services.formula_engine import format_a1
                rng_s = f"{format_a1(1, c_idx)}:{format_a1(r_end, c_idx)}"
                cf.append({"range": rng_s, "r1": 1, "c1": c_idx, "r2": r_end, "c2": c_idx, "operator": "gte", "op": "gte", "value": th, "bg": "#fee2e2", "color": "#b91c1c", "bold": True})
                changes.append(f"已追加条件格式预警规则（>= {th} 自动红底粗体高亮）")
            if any(k in ins for k in ("冻结", "表头固定")):
                sh["freeze"] = {"row": 2, "col": 1}
                changes.append("已开启首 2 行与首列冻结窗格")
            if any(k in ins for k in ("横向", "横版")):
                cfg.setdefault("printConfig", {})["orientation"] = "landscape"
                changes.append("已切换打印纸张为 A4 横向")
            if any(k in ins for k in ("套打", "固定行")):
                m_fr = re.search(r"(\d+)\s*行", ins)
                fr = int(m_fr.group(1)) if m_fr else 10
                cfg.setdefault("printConfig", {})["fixedRowsPerPage"] = fr
                changes.append(f"已启用每页固定 {fr} 行自动补空行套打模式")
            if any(k in ins for k in ("水印",)):
                m_wm = re.search(r"水印[改为设为叫：:]?\s*[「\"']?([^」\"'，。\n]{2,20})", ins)
                wm_txt = m_wm.group(1).strip() if m_wm else "内部机密 · 禁止外传"
                cfg.setdefault("printConfig", {})["watermarkText"] = wm_txt
                changes.append(f"已添加报表防伪平铺水印「{wm_txt}」")

    elif tt == "document":
        blocks = cfg.setdefault("blocks", [])
        if m_title:
            for b in blocks:
                if b.get("type") == "heading" and int(b.get("level") or 1) == 1:
                    b["text"] = m_title.group(1).strip()
                    break
        if any(k in ins for k in ("摘要", "高亮", "导语")):
            blocks.insert(1 if blocks else 0, {
                "id": f"ai_call_{secrets.token_hex(2)}",
                "type": "callout",
                "text": f"AI 执行摘要：本报告聚焦核心运行指标与趋势变化，辅助管理层快速决策（生成指令：{ins[:40]}）。",
            })
            changes.append("已在文档顶部插入执行摘要高亮框")
        if any(k in ins for k in ("签字", "审批", "落款")):
            blocks.append({
                "id": f"ai_sign_{secrets.token_hex(2)}",
                "type": "signature",
                "left": "编制人：___________",
                "center": "审核人：___________",
                "right": "日期：#{_today}",
            })
            changes.append("已在文档末尾追加三栏签字审批栏")
        if any(k in ins.lower() for k in ("ai分析", "ai插件", "智能分析", "自动分析")):
            blocks.append({
                "id": f"ai_plug_{secrets.token_hex(2)}",
                "type": "ai_analysis",
                "title": "AI 智能诊断与决策建议",
                "style": "executive",
                "prompt": ins,
            })
            changes.append("已在文档中插入 AI 智能分析插件块（渲染/导出时自动结合全文数据生成结论）")
        if "水印" in ins:
            m_wm = re.search(r"水印[改为设为叫：:]?\s*[「\"']?([^」\"'，。\n]{2,20})", ins)
            wm_txt = m_wm.group(1).strip() if m_wm else "内部资料 · 严禁外传"
            cfg.setdefault("page", {})["watermarkText"] = wm_txt
            changes.append(f"已设置文档页面防伪水印「{wm_txt}」")
        if any(k in ins for k in ("横向", "横版")):
            cfg.setdefault("page", {})["orientation"] = "landscape"
            changes.append("已将文档页面切换为 A4 横向排版")

    # 若离线规则未命中且已配置外部 LLM，尝试由 LLM 返回受控 JSON Patch 并校验落库
    mode_used = "offline_refine"
    if not changes:
        ai_cfg = get_ai_runtime_config(mask_key=False)
        api_url = str(ai_cfg.get("api_url") or "").strip() if ai_cfg.get("provider") != "offline" else ""
        if api_url:
            try:
                _validate_ai_api_url(api_url, provider=str(ai_cfg.get("provider") or ""))
                headers = {"Content-Type": "application/json"}
                if ai_cfg.get("api_key"):
                    headers["Authorization"] = f"Bearer {ai_cfg['api_key']}"
                sys_p = (
                    "你是报表/大屏/文档模板编辑助手。根据用户指令输出严格 JSON 对象（不要多余文本），"
                    "仅允许以下可选字段：{\"rename\": str, \"watermark\": str, \"orientation\": \"portrait\"|\"landscape\", "
                    "\"theme\": \"scifi\"|\"light\", \"add_sign_footer\": bool, \"add_ai_block\": bool, \"toggle_echarts\": bool}。"
                    "若指令超出以上受控操作，请返回 {\"unsupported\": true}。"
                )
                with httpx.Client(timeout=float(ai_cfg.get("timeout_sec") or 18.0)) as client:
                    resp = client.post(
                        api_url,
                        headers=headers,
                        json={
                            "model": ai_cfg.get("model") or "gpt-4o-mini",
                            "messages": [
                                {"role": "system", "content": sys_p},
                                {"role": "user", "content": f"模板类型：{tt}；当前名称：{current_name}；指令：{ins}"},
                            ],
                            "temperature": 0.1,
                            "max_tokens": 512,
                        },
                    )
                    resp.raise_for_status()
                    raw_txt = resp.json()["choices"][0]["message"]["content"]
                    m_js = re.search(r"\{.*\}", raw_txt, re.DOTALL)
                    if m_js:
                        patch = json.loads(m_js.group(0))
                        if isinstance(patch, dict) and not patch.get("unsupported"):
                            if isinstance(patch.get("rename"), str) and patch["rename"].strip():
                                new_name = patch["rename"].strip()[:40]
                                changes.append(f"LLM 精修：模板名称已更新为「{new_name}」")
                            if isinstance(patch.get("watermark"), str) and patch["watermark"].strip():
                                wm_v = patch["watermark"].strip()[:24]
                                if tt == "document":
                                    cfg.setdefault("page", {})["watermarkText"] = wm_v
                                elif tt == "report":
                                    cfg.setdefault("printConfig", {})["watermarkText"] = wm_v
                                    if cfg.get("sheets"):
                                        cfg["sheets"][0].setdefault("pageSetup", {})["watermarkText"] = wm_v
                                changes.append(f"LLM 精修：已设置防伪水印「{wm_v}」")
                            if patch.get("orientation") in ("portrait", "landscape"):
                                ori = patch["orientation"]
                                if tt == "document":
                                    cfg.setdefault("page", {})["orientation"] = ori
                                elif tt == "report":
                                    cfg.setdefault("printConfig", {})["orientation"] = ori
                                    if cfg.get("sheets"):
                                        cfg["sheets"][0].setdefault("pageSetup", {})["orientation"] = ori
                                changes.append(f"LLM 精修：已切换页面方向为 {ori}")
                            if patch.get("theme") in ("scifi", "light") and tt == "dashboard":
                                th = patch["theme"]
                                bg_hex = "#071122" if th == "scifi" else "#F8FAFC"
                                cfg.setdefault("canvas", {})["theme"] = th
                                cfg["canvas"]["bg"] = bg_hex
                                cfg["canvas"]["bgColor"] = bg_hex
                                cfg["canvas"]["skinKey"] = "deep_blue" if th == "scifi" else "clean_light"
                                changes.append(f"LLM 精修：画布主题已切换为 {th}")
                            if patch.get("add_ai_block") and tt == "document":
                                cfg.setdefault("blocks", []).append({
                                    "id": f"ai_plug_{secrets.token_hex(2)}",
                                    "type": "ai_analysis",
                                    "title": "AI 智能诊断与决策建议",
                                    "style": "executive",
                                    "prompt": ins,
                                })
                                changes.append("LLM 精修：已追加 AI 智能分析块")
                            if patch.get("add_sign_footer") and tt == "document":
                                cfg.setdefault("blocks", []).append({
                                    "id": f"sign_{secrets.token_hex(2)}",
                                    "type": "signature",
                                    "left": "制表人：___________",
                                    "center": "审核人：___________",
                                    "right": "日期：#{_today}",
                                })
                                changes.append("LLM 精修：已追加三栏签字审批栏")
                            if patch.get("toggle_echarts") and tt == "dashboard":
                                pages = cfg.get("pages") or [{"name": "主屏", "widgets": cfg.get("widgets") or []}]
                                for w in (pages[0].get("widgets") or []):
                                    if w.get("type") in ("line", "bar", "pie", "gauge", "radar", "funnel", "scatter", "combo"):
                                        w.setdefault("style", {})["renderer"] = "echarts"
                                changes.append("LLM 精修：已将图表切换为离线 ECharts 渲染")
                            if changes:
                                mode_used = "llm_refine"
            except Exception:
                pass

    if not changes:
        suggest_map = {
            "report": "支持指令示例：「把标题改为季度销售汇总」「开启首行冻结」「设置水印 内部机密」「切换为横向排版」",
            "dashboard": "支持指令示例：「切换为科技深色主题」「切换为浅色主题」「把所有图表升级为 ECharts 渲染」「把标题改为运营监控大屏」",
            "document": "支持指令示例：「在文档末尾增加签字栏」「插入 AI 智能分析块」「设置水印 内部资料」「切换为 A4 横向排版」",
        }
        return {
            "config": current_config,
            "name": current_name,
            "changes": [],
            "applied": False,
            "mode": "unsupported",
            "suggestion": suggest_map.get(tt, "请明确指定要修改的属性（如标题、主题配色、水印、方向、签字栏或 AI 分析块）。"),
        }

    return {"config": cfg, "name": new_name, "changes": changes, "applied": True, "mode": mode_used}


def ai_auto_create_table_and_dataset(prompt: str) -> dict[str, Any]:
    """AI 自动建表并填充仿真示例数据（需显式开启 auto_table_enabled=True），仅在本地示例 SQLite 沙箱库执行。"""
    import sqlite3
    from backend.db import get_sample_db_path

    cfg = get_ai_runtime_config(mask_key=False)
    if not cfg.get("auto_table_enabled"):
        raise PermissionError("AI 自动建表开关未开启，请先在「AI 助手 → 模型与参数配置」中开启 autoTableEnabled 后再使用")

    text = (prompt or "").strip()
    if not text:
        raise ValueError("请输入建表与报表需求描述")

    # 根据业务语义匹配高质量仿真表结构与数据
    if any(k in text for k in ("工资", "薪酬", "薪资", "人事", "员工")):
        tbl_base = "ai_payroll"
        title = "按部门分组工资统计"
        cols = [
            ("dept", "TEXT", "部门"), ("emp_name", "TEXT", "姓名"), ("role_level", "TEXT", "职级"),
            ("base_salary", "REAL", "基本工资"), ("bonus", "REAL", "绩效奖金"), ("social_ins", "REAL", "社保公积金"), ("net_pay", "REAL", "实发工资"),
        ]
        sample_rows = [
            ("研发中心", "张明", "P7", 24000, 6500, 3800, 26700),
            ("研发中心", "李航", "P6", 19000, 4800, 3100, 20700),
            ("研发中心", "王静", "P8", 31000, 9200, 4600, 35600),
            ("产品设计部", "赵蕾", "P6", 18000, 4200, 2900, 19300),
            ("产品设计部", "陈昊", "P7", 22500, 5600, 3500, 24600),
            ("市场营销部", "周洁", "P6", 16500, 7400, 2700, 21200),
            ("市场营销部", "吴峰", "P7", 20000, 9800, 3200, 26600),
            ("财务行政部", "孙芳", "P5", 13500, 2600, 2200, 13900),
            ("财务行政部", "郑强", "P6", 16000, 3200, 2600, 16600),
        ]
    elif any(k in text for k in ("物流", "仓储", "运单", "快递", "配送")):
        tbl_base = "ai_logistics"
        title = "智慧物流运单监控"
        cols = [
            ("hub", "TEXT", "分拨中心"), ("route", "TEXT", "干线线路"), ("orders", "INTEGER", "运单量"),
            ("ontime_pct", "REAL", "准点率(%)"), ("cost_w", "REAL", "运输成本(万)"), ("damage_pct", "REAL", "货损率(%)"), ("status", "TEXT", "状态"),
        ]
        sample_rows = [
            ("华东枢纽", "沪杭干线", 14200, 98.4, 86.2, 0.12, "畅通"),
            ("华东枢纽", "沪宁干线", 12800, 97.6, 79.4, 0.15, "畅通"),
            ("华北枢纽", "京津干线", 11600, 96.2, 74.8, 0.18, "繁忙"),
            ("华南枢纽", "广深干线", 15900, 98.9, 92.5, 0.09, "畅通"),
            ("华中枢纽", "汉郑干线", 9800, 94.5, 63.1, 0.24, "预警"),
            ("西南枢纽", "成渝干线", 10400, 96.8, 68.4, 0.16, "畅通"),
        ]
    else:
        tbl_base = "ai_custom_biz"
        title = text[:20] or "AI 仿真业务指标"
        cols = [
            ("region", "TEXT", "区域"), ("category", "TEXT", "业务分类"), ("period", "TEXT", "周期"),
            ("volume", "INTEGER", "业务量"), ("amount", "REAL", "金额(万)"), ("rate_pct", "REAL", "达成率(%)"),
        ]
        sample_rows = [
            ("华东大区", "核心产品A", "2026-Q1", 420, 1280.5, 106.4),
            ("华东大区", "创新服务B", "2026-Q2", 380, 1140.2, 102.8),
            ("华北大区", "核心产品A", "2026-Q1", 310, 960.0, 98.2),
            ("华南大区", "核心产品A", "2026-Q2", 460, 1410.8, 112.5),
            ("华南大区", "创新服务B", "2026-Q3", 350, 1050.4, 104.1),
            ("西南大区", "基础方案C", "2026-Q3", 260, 740.6, 94.6),
        ]

    suffix = secrets.token_hex(2)
    table_name = f"{tbl_base}_{suffix}"
    ds_code = f"ds_{table_name}"
    sample_db = get_sample_db_path()
    sconn = sqlite3.connect(str(sample_db), timeout=15.0)
    try:
        col_ddl = ", ".join(f'"{c[0]}" {c[1]}' for c in cols)
        sconn.execute(f'CREATE TABLE "{table_name}" (id INTEGER PRIMARY KEY AUTOINCREMENT, {col_ddl})')
        ph = ", ".join("?" for _ in cols)
        col_names = ", ".join(f'"{c[0]}"' for c in cols)
        sconn.executemany(f'INSERT INTO "{table_name}" ({col_names}) VALUES ({ph})', sample_rows)
        sconn.commit()
    finally:
        sconn.close()

    # 注册为 SQL 数据集并附完整中文语义元数据
    ts = now_iso()
    fields = [c[0] for c in cols]
    fmeta = {c[0]: {"label": c[2]} for c in cols}
    sql_text = f'SELECT {", ".join(fields)} FROM "{table_name}"'
    with get_meta_conn() as mconn:
        src = mconn.execute("SELECT id FROM datasources WHERE type = 'sqlite' ORDER BY id LIMIT 1").fetchone()
        src_id = src["id"] if src else None
        cur = mconn.execute(
            """
            INSERT INTO datasets (datasource_id, name, code, type, scene_code, query_text, params_json, fields_json, field_meta_json, config_json, created_at, updated_at)
            VALUES (?, ?, ?, 'sql', 'general', ?, '[]', ?, ?, '{"cacheTtl":30}', ?, ?)
            """,
            (src_id, f"AI建表·{title}", ds_code, sql_text, json.dumps(fields, ensure_ascii=False), json.dumps(fmeta, ensure_ascii=False), ts, ts),
        )
        ds_id = int(cur.lastrowid)

    return {
        "table_name": table_name,
        "dataset_id": ds_id,
        "dataset_code": ds_code,
        "title": title,
        "row_count": len(sample_rows),
        "fields": fields,
        "sql": sql_text,
    }


def ai_analyze_document_context(
    prompt: str,
    rendered_blocks: list[dict[str, Any]],
    *,
    title: str = "AI 智能分析与决策建议",
    style: str = "executive",
    extra_rows: list[dict[str, Any]] | None = None,
    dataset_code: str = "",
    force_refresh: bool = False,
    cache_ttl: int = 600,
) -> dict[str, Any]:
    """文档模板内嵌 AI 分析插件核心引擎：
    根据用户预设提示词 + 自动汇总整篇文档已渲染内容（标题、正文、KPI 数值、明细表格与预警状态），
    优先调用已配置的外部 LLM，未配置或断网时自动执行离线精准数据洞察与建议生成，直接输出到文档。
    """
    user_prompt = (prompt or "").strip() or "请结合整篇文档的核心指标与明细数据，提炼运行亮点、指出异常预警项，并给出3条可落地的优化建议。"
    headings: list[str] = []
    kpis: list[str] = []
    table_stats: list[str] = []
    alerts: list[str] = []
    para_snips: list[str] = []

    for rb in rendered_blocks:
        bt = str(rb.get("type") or "")
        if bt == "heading" and rb.get("text"):
            headings.append(str(rb["text"]).strip())
        elif bt in ("paragraph", "callout") and rb.get("text"):
            txt = str(rb["text"]).strip()
            if txt:
                para_snips.append(txt[:160])
        elif bt == "kpi":
            for it in (rb.get("items") or []):
                lbl = str(it.get("label") or "").strip()
                val = str(it.get("value") or "").strip()
                if lbl or val:
                    kpis.append(f"{lbl}={val}")
        elif bt == "table":
            t_title = str(rb.get("title") or "明细表").strip()
            t_rows = list(rb.get("rows") or [])
            t_cols = list(rb.get("columns") or [])
            if t_rows:
                # 自动扫描数值列合计/均值及含“预警/拥堵/高压/疲劳/异常”的告警行
                num_summaries: list[str] = []
                for col in t_cols[:8]:
                    vals = [to_number(r.get(col)) for r in t_rows if isinstance(r, dict)]
                    nums = [v for v in vals if v is not None]
                    if nums and len(nums) >= max(1, len(t_rows) // 2):
                        num_summaries.append(f"{col}(均{sum(nums)/len(nums):.1f}/高{max(nums):.1f})")
                for r in t_rows:
                    if not isinstance(r, dict):
                        continue
                    row_txt = " ".join(str(v) for v in r.values())
                    if any(w in row_txt for w in ("预警", "拥堵", "告警", "异常", "超载", "疲劳")):
                        first_v = str(next((r.get(c) for c in t_cols if r.get(c) not in (None, "")), "条目"))
                        alerts.append(f"「{first_v}」存在异常/预警状态")
                table_stats.append(f"{t_title}（共 {len(t_rows)} 行；{', '.join(num_summaries[:3]) or '文本台账'}）")

    if extra_rows:
        for r in extra_rows[:30]:
            if isinstance(r, dict):
                row_txt = " ".join(str(v) for v in r.values())
                if any(w in row_txt for w in ("预警", "拥堵", "告警", "异常", "超载", "疲劳")):
                    first_v = str(next(iter(r.values()), "记录"))
                    alerts.append(f"数据集 {dataset_code} 中「{first_v}」触发预警")

    # 去重告警
    uniq_alerts: list[str] = []
    for a in alerts:
        if a not in uniq_alerts:
            uniq_alerts.append(a)

    context_digest = "\n".join(
        part for part in [
            f"文档章节：{' / '.join(headings[:6])}" if headings else "",
            f"核心指标：{'; '.join(kpis[:10])}" if kpis else "",
            f"数据明细：{'; '.join(table_stats[:4])}" if table_stats else "",
            f"风险预警：{'; '.join(uniq_alerts[:5])}" if uniq_alerts else "风险预警：当前未发现明显异常告警项。",
            f"正文摘录：{' '.join(para_snips[:3])[:320]}" if para_snips else "",
        ] if part
    )

    # 0. 读取运行配置并按 (provider + model + prompt + style + dataset + 内容摘要) 做 SHA-256 哈希缓存
    cfg = get_ai_runtime_config(mask_key=False)
    provider = str(cfg.get("provider") or "offline")
    model_name = str(cfg.get("model") or "offline-semantic-v2")
    cache_raw = f"{provider}|{model_name}|{title}|{style}|{dataset_code}|{user_prompt}|{context_digest}"
    cache_key = hashlib.sha256(cache_raw.encode("utf-8")).hexdigest()
    now_ts = time.monotonic()
    if not force_refresh and cache_ttl > 0:
        with _DOC_AI_CACHE_LOCK:
            hit = _DOC_AI_CACHE.get(cache_key)
            if hit and (now_ts - hit[0]) <= float(cache_ttl):
                cached_res = copy.deepcopy(hit[1])
                cached_res["cached"] = True
                return cached_res

    def _store_and_return(res_obj: dict[str, Any]) -> dict[str, Any]:
        res_obj["cached"] = False
        if cache_ttl > 0:
            with _DOC_AI_CACHE_LOCK:
                if len(_DOC_AI_CACHE) >= _DOC_AI_CACHE_MAX:
                    oldest_k = min(_DOC_AI_CACHE.items(), key=lambda kv: kv[1][0])[0]
                    _DOC_AI_CACHE.pop(oldest_k, None)
                _DOC_AI_CACHE[cache_key] = (time.monotonic(), copy.deepcopy(res_obj))
        return res_obj

    # 1. 若已配置外部 LLM，调用外部大模型基于整篇文档上下文深度生成
    api_url = str(cfg.get("api_url") or "").strip() if provider != "offline" else ""
    if api_url:
        headers = {"Content-Type": "application/json"}
        if cfg.get("api_key"):
            headers["Authorization"] = f"Bearer {cfg['api_key']}"
        try:
            _validate_ai_api_url(api_url, provider=provider)
            with httpx.Client(timeout=float(cfg.get("timeout_sec") or 20.0)) as client:
                resp = client.post(
                    api_url,
                    headers=headers,
                    json={
                        "model": cfg.get("model") or "gpt-4o-mini",
                        "messages": [
                            {"role": "system", "content": f"{cfg.get('system_prompt') or ''}\n请根据用户提示词和以下文档上下文，输出精炼、专业的中文分析结论（直接返回正文段落，不要 Markdown 代码块）。"},
                            {"role": "user", "content": f"【用户预设提示词】\n{user_prompt}\n\n【文档实时内容摘要】\n{context_digest}"},
                        ],
                        "temperature": float(cfg.get("temperature") or 0.2),
                        "max_tokens": min(1024, int(cfg.get("max_tokens") or 1024)),
                    },
                )
                resp.raise_for_status()
                ai_txt = resp.json()["choices"][0]["message"]["content"].strip()
                if ai_txt:
                    return _store_and_return({
                        "title": title,
                        "text": ai_txt,
                        "mode": "llm",
                        "provider": provider,
                        "context_blocks": len(rendered_blocks),
                    })
        except Exception:
            pass

    # 2. 零依赖离线智能分析引擎：严格结合文档内真实数值与预警行生成结构化分析正文
    lines: list[str] = []
    if kpis:
        lines.append(f"【核心态势提炼】结合本文档实时数据，关键运行指标表现为：{'，'.join(kpis[:6])}。")
    elif headings:
        lines.append(f"【文档核心综述】围绕「{headings[0]}」等 {len(headings)} 项章节内容完成了全量数据核验。")
    if table_stats:
        lines.append(f"【明细核查发现】已自动交叉校验 {'；'.join(table_stats[:3])}。")
    if uniq_alerts:
        lines.append(f"【异常与风险定位】系统扫描到 {len(uniq_alerts)} 项需重点关注对象：{'；'.join(uniq_alerts[:4])}。")
    else:
        lines.append("【运行健康诊断】全篇明细扫描未发现超限或异常预警项，整体运行平稳受控。")

    st_low = (style or "executive").lower()
    if st_low == "diagnostic":
        lines.append("【根因排查与闭环建议】建议优先对高负荷/预警条目开展现场复核，并在表单中设置自动阈值告警与定时快照追踪。")
    elif st_low == "action":
        lines.append("【下阶段行动清单】1）针对峰值指标制定削峰/分流预案；2）固化异常条目责任人按周销号；3）将关键指标同步至大屏实时监控。")
    else:
        lines.append(f"【响应预设分析指令（{user_prompt[:36]}）】建议保持高频数据自动同步机制，对波动率前 20% 的关键单元实施重点跟踪与周期复盘。")

    return _store_and_return({
        "title": title,
        "text": "\n".join(lines),
        "mode": "offline_analysis",
        "provider": "offline",
        "context_blocks": len(rendered_blocks),
    })
