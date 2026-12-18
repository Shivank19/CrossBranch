"""Bounded reuse of completed and stage-level analyses (memory + optional SQLite)."""
from collections import OrderedDict
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
from threading import RLock
from time import monotonic, time

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CACHE_PATH = ROOT / "AD_Data" / "cache" / "analysis_cache.sqlite3"


def analysis_key(*, question, model, context, evidence, version):
    payload = {"question": question, "model": model, "context": context,
               "evidence": evidence, "version": version}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _disk_cache_path():
    explicit = os.getenv("CROSSBRANCH_CACHE_PATH", "").strip()
    if explicit:
        return Path(explicit)
    flag = os.getenv("CROSSBRANCH_DISK_CACHE", "").strip().lower()
    if flag in {"0", "false", "no", "off"}:
        return None
    if flag not in {"1", "true", "yes", "on"} and ("unittest" in sys.modules or os.getenv("PYTEST_CURRENT_TEST")):
        return None
    return DEFAULT_CACHE_PATH


class AnalysisCache:
    def __init__(self, max_entries=64, db_path=None):
        self.max_entries = max_entries
        self._explicit_db_path = db_path
        self._disk_disabled = False
        self.entries = OrderedDict()
        self.lock = RLock()

    def _connect(self):
        if self._disk_disabled:
            return None
        path = self._explicit_db_path if self._explicit_db_path is not None else _disk_cache_path()
        if path is None:
            return None
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(str(path), timeout=2.0)
            conn.execute(
                "CREATE TABLE IF NOT EXISTS qa_cache ("
                "cache_key TEXT PRIMARY KEY, saved_at REAL NOT NULL, payload TEXT NOT NULL)"
            )
            return conn
        except (sqlite3.Error, OSError):
            self._disk_disabled = True
            return None

    def get_raw(self, key, ttl):
        if ttl <= 0:
            return None
        with self.lock:
            item = self.entries.get(key)
            if item is not None:
                saved, result = item
                if monotonic() - saved < ttl:
                    self.entries.move_to_end(key)
                    return deepcopy(result)
                del self.entries[key]
            conn = self._connect()
            if conn is None:
                return None
            try:
                row = conn.execute(
                    "SELECT saved_at, payload FROM qa_cache WHERE cache_key = ?", (key,)
                ).fetchone()
                if row is None:
                    return None
                saved_at, payload = row
                if time() - saved_at >= ttl:
                    conn.execute("DELETE FROM qa_cache WHERE cache_key = ?", (key,))
                    conn.commit()
                    return None
                result = json.loads(payload)
                self.entries[key] = (monotonic(), deepcopy(result))
                while len(self.entries) > self.max_entries:
                    self.entries.popitem(last=False)
                return result
            except (sqlite3.Error, OSError, ValueError):
                return None
            finally:
                conn.close()

    def put_raw(self, key, value):
        with self.lock:
            self.entries[key] = (monotonic(), deepcopy(value))
            self.entries.move_to_end(key)
            while len(self.entries) > self.max_entries:
                self.entries.popitem(last=False)
            conn = self._connect()
            if conn is None:
                return
            try:
                conn.execute(
                    "INSERT OR REPLACE INTO qa_cache (cache_key, saved_at, payload) VALUES (?, ?, ?)",
                    (key, time(), json.dumps(value, ensure_ascii=False)),
                )
                conn.execute(
                    "DELETE FROM qa_cache WHERE cache_key NOT IN ("
                    "SELECT cache_key FROM qa_cache ORDER BY saved_at DESC LIMIT ?)",
                    (max(self.max_entries * 4, 256),),
                )
                conn.commit()
            except (sqlite3.Error, OSError, TypeError):
                pass
            finally:
                conn.close()

    def get(self, key, ttl):
        return self.get_raw(key, ttl)

    def put(self, key, result):
        graph_status = result.get("relationship_graph", {}).get("extraction_status")
        discovery_status = result.get("discovery", {}).get("state")
        if graph_status not in {"available", "empty"} or discovery_status not in {"identified", "not_identified", "withheld"}:
            return  # Provider/validation failures must remain retryable.
        self.put_raw(key, result)


ANALYSIS_CACHE = AnalysisCache()
