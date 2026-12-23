"""Shared per-process state for the desktop backend."""
from __future__ import annotations

import asyncio
import json
import os
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import ConfigLoader
from utils.logger import setup_logger

logger = setup_logger("DesktopDeps")


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class DesktopState:
    """Holds config, cookie storage, and the active desktop jobs table."""

    def __init__(self, config: ConfigLoader):
        self.config = config
        cfg_path = getattr(config, "config_path", None)
        self.data_dir = Path(cfg_path).resolve().parent if cfg_path else Path.cwd()
        self.cookie_file = self.data_dir / ".cookies.json"
        self.db_path = str(self.data_dir / "douzy.db")
        self.jobs: Dict[str, Dict[str, Any]] = {}
        self.jobs_lock = asyncio.Lock()
        self.activity: List[Dict[str, Any]] = []
        self._db = None
        # Persistent caches for synced account data (following / my-content)
        # and per-job metadata (output dirs) so they survive page switches and
        # sidecar restarts.
        self.cache_dir = self.data_dir / "cache"
        self.jobs_meta_file = self.data_dir / "jobs-meta.json"
        self.sync_running: Dict[str, bool] = {}

    # ------------------------------------------------------------------ files
    def read_cookies(self) -> Dict[str, str]:
        if not self.cookie_file.exists():
            return {}
        try:
            data = json.loads(self.cookie_file.read_text(encoding="utf-8"))
            return {str(k): str(v) for k, v in data.items() if v is not None} if isinstance(data, dict) else {}
        except Exception as exc:  # noqa: BLE001
            logger.warning("read cookies failed: %s", exc)
            return {}

    def write_cookies(self, cookies: Dict[str, str]) -> None:
        self.cookie_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.cookie_file.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cookies, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, self.cookie_file)

    def clear_cookies(self) -> None:
        try:
            self.cookie_file.unlink(missing_ok=True)
        except Exception as exc:  # noqa: BLE001
            logger.warning("clear cookies failed: %s", exc)

    # ----------------------------------------------------------- json caches
    def _cache_path(self, name: str) -> Path:
        safe = "".join(ch for ch in str(name) if ch.isalnum() or ch in ("-", "_"))
        return self.cache_dir / f"{safe}.json"

    @staticmethod
    def _read_json(path: Path) -> Optional[Dict[str, Any]]:
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except Exception as exc:  # noqa: BLE001
            logger.warning("read json %s failed: %s", path.name, exc)
            return None

    @staticmethod
    def _write_json(path: Path, data: Dict[str, Any], *, indent: Optional[int] = 2) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=indent), encoding="utf-8")
        os.replace(tmp, path)

    def read_cache(self, name: str) -> Optional[Dict[str, Any]]:
        return self._read_json(self._cache_path(name))

    def write_cache(self, name: str, data: Dict[str, Any]) -> None:
        self._write_json(self._cache_path(name), data)

    def clear_cache(self, name: str) -> bool:
        path = self._cache_path(name)
        try:
            path.unlink(missing_ok=True)
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("clear cache %s failed: %s", name, exc)
            return False

    # -------------------------------------------------------------- job meta
    def read_jobs_meta(self) -> Dict[str, Any]:
        data = self._read_json(self.jobs_meta_file)
        return data if isinstance(data, dict) else {}

    def get_job_meta(self, job_id: str) -> Dict[str, Any]:
        entry = self.read_jobs_meta().get(job_id)
        return entry if isinstance(entry, dict) else {}

    def update_job_meta(self, job_id: str, **fields: Any) -> None:
        meta = self.read_jobs_meta()
        entry = meta.get(job_id) if isinstance(meta.get(job_id), dict) else {}
        entry.update(fields)
        entry["updated_at"] = now_iso()
        meta[job_id] = entry
        if len(meta) > 500:
            ordered = sorted(
                meta.items(), key=lambda kv: str(kv[1].get("updated_at") or ""), reverse=True
            )[:500]
            meta = dict(ordered)
        try:
            self._write_json(self.jobs_meta_file, meta, indent=None)
        except Exception as exc:  # noqa: BLE001
            logger.warning("write jobs meta failed: %s", exc)

    def delete_jobs_meta(self, job_ids: List[str]) -> None:
        meta = self.read_jobs_meta()
        if not meta:
            return
        changed = False
        for jid in job_ids or []:
            if jid in meta:
                del meta[jid]
                changed = True
        if changed:
            try:
                self._write_json(self.jobs_meta_file, meta, indent=None)
            except Exception as exc:  # noqa: BLE001
                logger.warning("write jobs meta failed: %s", exc)

    # ---------------------------------------------------------------- database
    async def db(self):
        if self._db is None:
            from storage import Database

            db = Database(self.db_path)
            await db.initialize()
            self._db = db
        return self._db

    # ------------------------------------------------------------------- jobs
    async def add_job(self, job: Dict[str, Any]) -> None:
        async with self.jobs_lock:
            self.jobs[job["job_id"]] = job

    async def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        async with self.jobs_lock:
            return self.jobs.get(job_id)

    async def list_jobs(self) -> List[Dict[str, Any]]:
        async with self.jobs_lock:
            return list(self.jobs.values())

    async def delete_jobs(self, job_ids: List[str]) -> int:
        n = 0
        async with self.jobs_lock:
            for jid in job_ids:
                if jid in self.jobs:
                    del self.jobs[jid]
                    n += 1
        self.delete_jobs_meta(job_ids)
        return n

    def new_job_id(self) -> str:
        return uuid.uuid4().hex[:12]

    def push_activity(self, job_id: str, kind: str, text: str) -> None:
        self.activity.append({"job_id": job_id, "kind": kind, "text": text, "at": time.time()})
        if len(self.activity) > 500:
            del self.activity[: len(self.activity) - 500]
