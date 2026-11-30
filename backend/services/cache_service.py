"""轻量级内存 LRU + TTL 查询缓存模块（极低内存占用，支持命中率与耗时监控）。"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from typing import Any


class QueryCache:
    """线程安全的 LRU + TTL 内存查询缓存。"""

    def __init__(self, max_entries: int = 256) -> None:
        self._max_entries = max_entries
        self._store: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0
        self.last_elapsed_ms = 0.0

    @staticmethod
    def make_key(namespace: str, payload: Any) -> str:
        raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]
        return f"{namespace}:{digest}"

    def get(self, key: str) -> tuple[bool, Any]:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if not entry:
                self.misses += 1
                return False, None
            expires_at, value = entry
            if expires_at < now:
                self._store.pop(key, None)
                self.misses += 1
                return False, None
            self._store.move_to_end(key)
            self.hits += 1
            return True, value

    def set(self, key: str, value: Any, ttl_sec: int = 30) -> None:
        if ttl_sec <= 0:
            return
        expires_at = time.monotonic() + ttl_sec
        with self._lock:
            self._store[key] = (expires_at, value)
            self._store.move_to_end(key)
            while len(self._store) > self._max_entries:
                self._store.popitem(last=False)

    def invalidate_prefix(self, prefix: str = "") -> int:
        with self._lock:
            if not prefix:
                cnt = len(self._store)
                self._store.clear()
                return cnt
            keys = [k for k in self._store if k.startswith(prefix)]
            for k in keys:
                self._store.pop(k, None)
            return len(keys)

    def record_elapsed(self, elapsed_ms: float) -> None:
        with self._lock:
            self.last_elapsed_ms = round(elapsed_ms, 2)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            total = self.hits + self.misses
            hit_rate = round((self.hits / total) * 100.0, 1) if total > 0 else 0.0
            return {
                "entries": len(self._store),
                "max_entries": self._max_entries,
                "hits": self.hits,
                "misses": self.misses,
                "hit_rate_pct": hit_rate,
                "last_elapsed_ms": self.last_elapsed_ms,
            }


query_cache = QueryCache(max_entries=256)
