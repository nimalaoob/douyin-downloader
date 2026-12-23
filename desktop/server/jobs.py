"""Desktop job runner: wraps the CLI engine with per-job progress reporting.

The CLI's own REST server (``server/app.py``) is intentionally minimal and
returns counts only after a URL finishes. The desktop UI needs live progress
(steps, item totals, per-item outcomes, byte counters, author/output dir),
cancellation and persisted terminal jobs. Rather than rewriting the engine we
reuse ``cli.main.download_url`` and attach a reporter that mirrors the
``ProgressDisplay`` surface the engine already expects.
"""
from __future__ import annotations

import asyncio
import threading
import time
import traceback
from typing import Any, Dict, List, Optional

from cli.desktop_hint import DesktopHints
from cli.progress_display import ProgressDisplay
from config import ConfigLoader
from utils.logger import setup_logger

from .deps import DesktopState, now_iso

logger = setup_logger("DesktopJobs")


class _Cancelled(Exception):
    pass


class JobReporter(ProgressDisplay):
    """ProgressDisplay subclass that forwards every engine event to a job dict.

    Inherits all the bookkeeping (step/item counters, formatting) so the
    engine sees the exact same interface as in CLI mode; overlays the event
    hooks (output dir / author / saved video / byte progress) and mirrors the
    public counters onto the shared job record after each call.
    """

    def __init__(self, job: Dict[str, Any], state: DesktopState):
        super().__init__()
        # rich.Console at import time is harmless, but we never start the live
        # progress for desktop jobs so nothing is drawn to the sidecar stdout.
        self._job = job
        self._state = state

    # ------------------------------------------------------------ mirroring
    def _sync(self) -> None:
        j = self._job
        j["step"] = getattr(self, "_url_step_label", "") or j.get("step", "")
        j["step_detail"] = getattr(self, "_url_step_detail", "") or j.get("step_detail", "")
        j["item_total"] = int(getattr(self, "_item_total", 0) or 0)
        stats = getattr(self, "_item_stats", {}) or {}
        j["item_done"] = int(sum(int(v or 0) for v in stats.values()))
        j["success"] = int(stats.get("success", j.get("success", 0)) or 0)
        j["failed"] = int(stats.get("failed", j.get("failed", 0)) or 0)
        j["skipped"] = int(stats.get("skipped", j.get("skipped", 0)) or 0)
        j["updated_at"] = now_iso()

    # ---------------------------------------------- ProgressDisplay surface
    def _record_step(self, step: str, detail: str = "") -> None:
        self._url_step_label = step
        self._url_step_detail = detail or ""
        self._job["step"] = step
        self._job["step_detail"] = detail or ""
        self._job["updated_at"] = now_iso()
        self._state.push_activity(self._job["job_id"], "step", f"{step} {detail}".strip())

    def update_step(self, step: str, detail: str = "") -> None:
        self._record_step(step, detail)
        self._sync()

    def advance_step(self, step: str, detail: str = "") -> None:
        self._record_step(step, detail)
        cur = int(self._job.get("steps_done") or 0) + 1
        self._job["steps_done"] = min(cur, 6)
        self._sync()

    def set_item_total(self, total: int, detail: str = "") -> None:
        self._item_total = max(int(total or 0), 0)
        self._item_completed = 1 if self._item_total == 0 else 0
        self._item_stats = {"success": 0, "failed": 0, "skipped": 0}
        self._job["item_total"] = self._item_total
        self._job["item_detail"] = detail or ""
        if detail:
            self._state.push_activity(self._job["job_id"], "info", detail)
        self._sync()

    def advance_item(self, status: str, detail: str = "", reason: str = "") -> None:
        stats = self._item_stats
        if status in stats:
            stats[status] = int(stats.get(status, 0)) + 1
        if status in ("success", "failed", "skipped"):
            entry = {"status": status, "id": str(detail or ""), "reason": reason or "", "at": now_iso()}
            items = self._job.setdefault("items", [])
            items.append(entry)
            if len(items) > 500:
                del items[: len(items) - 500]
            if status != "success":
                self._state.push_activity(
                    self._job["job_id"], status, f"{detail} {reason}".strip()
                )
        self._sync()

    # --------------------------------------------------------- extra hooks
    def on_item_start(self, aweme_id: str = "", index: int = 0, total: int = 0, title: str = "") -> None:
        self._job["current_item"] = {"id": str(aweme_id), "title": title or "", "at": now_iso()}
        self._sync()

    def on_item_progress(self, aweme_id: str = "", bytes_read: int = 0, bytes_total: int = 0) -> None:
        self._job["bytes"] = {"id": str(aweme_id), "read": int(bytes_read or 0), "total": int(bytes_total or 0)}
        self._job["updated_at"] = now_iso()

    def on_output_dir(self, path: str = "") -> None:
        dirs = self._job.setdefault("output_dirs", [])
        if path and path not in dirs:
            dirs.append(path)
            if len(dirs) > 100:
                del dirs[: len(dirs) - 100]
            try:
                self._state.update_job_meta(self._job["job_id"], output_dirs=list(dirs))
            except Exception:  # noqa: BLE001
                pass

    def on_author(self, nickname: Optional[str] = None, sec_uid: Optional[str] = None) -> None:
        if nickname:
            self._job["author_nickname"] = nickname
        if sec_uid:
            self._job["author_sec_uid"] = sec_uid

    def on_video_saved(self, aweme_id: str, saved: Any) -> None:
        try:
            payload = saved.to_dict() if hasattr(saved, "to_dict") else saved
            if not isinstance(payload, dict):
                payload = {"value": str(payload)}
        except Exception:  # noqa: BLE001
            payload = None
        self._job["saved_video"] = {"id": str(aweme_id), "data": payload}
        self._sync()


class DesktopJobManager:
    """Runs one download per job, sequentially per job, tracks cancellation."""

    def __init__(self, state: DesktopState, config: ConfigLoader):
        self.state = state
        self.config = config
        self._sem = asyncio.Semaphore(int(config.get("thread", 5) or 5))
        self._tasks: Dict[str, asyncio.Task] = {}

    # ---------------------------------------------------------------- submit
    async def submit(self, url: str) -> Dict[str, Any]:
        job_id = self.state.new_job_id()
        job: Dict[str, Any] = {
            "job_id": job_id,
            "url": url,
            "status": "pending",
            "created_at": now_iso(),
            "updated_at": now_iso(),
            "started_at": None,
            "finished_at": None,
            "step": "排队",
            "step_detail": "",
            "steps_done": 0,
            "item_total": 0,
            "item_done": 0,
            "item_detail": "",
            "success": 0,
            "failed": 0,
            "skipped": 0,
            "error": None,
            "author_nickname": None,
            "author_sec_uid": None,
            "items": [],
            "output_dirs": [],
            "current_item": None,
            "bytes": None,
            "saved_video": None,
        }
        await self.state.add_job(job)
        self._tasks[job_id] = asyncio.create_task(self._run(job))
        return job

    # ------------------------------------------------------------- execution
    async def _run(self, job: Dict[str, Any]) -> None:
        from auth import CookieManager
        from cli.main import download_url

        async with self._sem:
            job["status"] = "running"
            job["started_at"] = now_iso()
            job["step"] = "初始化"
            reporter = JobReporter(job, self.state)
            try:
                cookie_file = str(self.state.cookie_file)
                cookie_manager = CookieManager(cookie_file=cookie_file)
                cookies = self.state.read_cookies()
                if not cookies:
                    cookies = self.config.get_cookies()
                if cookies:
                    cookie_manager.set_cookies(cookies)
                if not cookie_manager.get_cookies():
                    job["error"] = "尚未登录抖音：请在客户端左上角登录后再试"
                    job["status"] = "failed"
                    job["finished_at"] = now_iso()
                    return
                database = await self.state.db()
                result = await download_url(
                    job["url"],
                    self.config,
                    cookie_manager,
                    database,
                    progress_reporter=reporter,
                    desktop_hints=DesktopHints(),
                    job_id=job["job_id"],
                )
                if result is None:
                    job["status"] = "failed"
                    job["error"] = job.get("step_detail") or "下载失败"
                else:
                    job["total"] = int(getattr(result, "total", 0) or 0)
                    job["success"] = int(getattr(result, "success", 0) or 0)
                    job["failed"] = int(getattr(result, "failed", 0) or 0)
                    job["skipped"] = int(getattr(result, "skipped", 0) or 0)
                    if job["failed"] and not (job["success"] or job["skipped"]):
                        job["status"] = "failed"
                        job["error"] = job.get("step_detail") or job.get("error") or "下载失败"
                    else:
                        job["status"] = "success"
                job["step"] = "完成"
            except asyncio.CancelledError:
                job["status"] = "cancelled"
                job["error"] = job.get("error") or "已取消"
                job["step"] = "已取消"
                raise
            except Exception as exc:  # noqa: BLE001
                job["status"] = "failed"
                job["error"] = f"{type(exc).__name__}: {exc}"
                logger.warning("job %s failed: %s\n%s", job["job_id"], exc, traceback.format_exc())
            finally:
                job["finished_at"] = now_iso()
                job["updated_at"] = now_iso()
                self._tasks.pop(job["job_id"], None)
                if job.get("output_dirs"):
                    try:
                        self.state.update_job_meta(job["job_id"], output_dirs=list(job["output_dirs"]))
                    except Exception:  # noqa: BLE001
                        pass
                await self._persist(job)

    async def _persist(self, job: Dict[str, Any]) -> None:
        try:
            database = await self.state.db()
            await database.upsert_job(job)
        except Exception as exc:  # noqa: BLE001
            logger.warning("persist job %s failed: %s", job.get("job_id"), exc)
        finally:
            # aiosqlite keeps a worker thread alive; the HTTP response should
            # not wait on it at process shutdown.
            pass

    # ------------------------------------------------------------- control
    async def cancel(self, job_id: str) -> bool:
        task = self._tasks.get(job_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    async def retry(self, job_id: str) -> Optional[Dict[str, Any]]:
        job = await self.state.get_job(job_id)
        if job is None:
            return None
        return await self.submit(job["url"])

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for t in tasks:
            t.cancel()
        for t in tasks:
            try:
                await t
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
