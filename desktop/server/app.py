"""Douzy Personal desktop backend.

Run with:  python -m desktop.server.app --serve-port 0 --config <userData>/config.yml

A superset of ``server/app.py``: the desktop UI needs settings persistence,
cookie status, link resolution/preview, live job progress, history and the
account-content sync surfaces. Everything here reuses the repository engine.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import socket
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from auth import CookieManager
from cli.main import download_url  # noqa: F401  (re-exported for tests)
from config import ConfigLoader
from core import UNSUPPORTED_URL_TYPE_DETAIL, DouyinAPIClient, URLParser
from utils.logger import setup_logger
from utils.validators import is_short_url, normalize_short_url

from .deps import DesktopState, now_iso
from .jobs import DesktopJobManager

logger = setup_logger("DesktopApp")

VERSION = "0.1.1"
REQUIRED_COOKIES = ("sessionid_ss", "ttwid", "passport_csrf_token")
FRESH_LOGIN_COOKIES = ("sessionid", "sessionid_ss", "sid_guard", "sid_tt")
MY_CONTENT_KINDS = ("likes", "collects", "collectmixes")


# --------------------------------------------------------------------- models
class CookiesPayload(BaseModel):
    cookies: Dict[str, str] = Field(default_factory=dict)
    action: str = "capture"  # capture | import | confirm


class SettingsPatch(BaseModel):
    path: Optional[str] = None
    thread: Optional[int] = None
    rate_limit: Optional[float] = None
    retry_times: Optional[int] = None
    proxy: Optional[str] = None
    video: Optional[bool] = None
    cover: Optional[bool] = None
    music: Optional[bool] = None
    avatar: Optional[bool] = None
    json_output: Optional[bool] = Field(default=None, alias="json")
    comments: Optional[Dict[str, Any]] = None
    live: Optional[Dict[str, Any]] = None
    transcript: Optional[Dict[str, Any]] = None
    notifications: Optional[Dict[str, Any]] = None
    video_quality: Optional[str] = None
    folderstyle: Optional[bool] = None
    filename_template: Optional[str] = None
    folder_template: Optional[str] = None
    download_pinned: Optional[bool] = None
    author_url: Optional[bool] = None
    homepage_screenshot: Optional[bool] = None


class UrlPayload(BaseModel):
    url: str
    urls: List[str] = Field(default_factory=list)


class JobIdsPayload(BaseModel):
    job_ids: List[str] = Field(default_factory=list)


class HistoryDeletePayload(BaseModel):
    aweme_ids: List[str] = Field(default_factory=list)


class SyncPayload(BaseModel):
    pages: int = 5
    max_cursor: int = 0


class UserActionPayload(BaseModel):
    sec_uid: str = ""
    url: str = ""
    mode: str = "post"


# -------------------------------------------------------------------- helpers
class DesktopDeps:
    def __init__(self, config: ConfigLoader):
        self.config = config
        self.state = DesktopState(config)
        config_dir = Path(config.config_path).resolve().parent if config.config_path else Path.cwd()
        self.cookie_manager = CookieManager(cookie_file=str(self.state.cookie_file))
        cookies = self.state.read_cookies() or config.get_cookies()
        if cookies:
            self.cookie_manager.set_cookies(cookies)
        # The packaged sidecar runs with its cwd inside the install directory,
        # so a relative download root (the default "./Downloaded/") would land
        # in an unwritable/obscure place and produce relative file_path values
        # that the desktop shell cannot open. Anchor relative roots to the
        # per-user data directory and persist the absolute path.
        try:
            raw_path = str(config.get("path") or "").strip()
            if raw_path and not Path(raw_path).expanduser().is_absolute():
                anchored = str((self.state.data_dir / raw_path).resolve())
                config.update(path=anchored)
                config.save()
                logger.info("anchored relative download path to %s", anchored)
        except Exception as exc:  # noqa: BLE001
            logger.warning("anchor download path failed: %s", exc)

    # fresh cookies always come from the state file written by Electron
    def cookies(self) -> Dict[str, str]:
        disk = self.state.read_cookies()
        if disk:
            self.cookie_manager.cookies = disk
            return disk
        return self.cookie_manager.get_cookies()


def _public_settings(config: ConfigLoader) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for key in ConfigLoader._UI_PERSISTED_KEYS:
        if key in ("transcript", "notifications"):
            continue
        out[key] = config.get(key)
    tr = dict(config.get("transcript") or {})
    tr.pop("api_key", None)  # never hand the key back to the renderer
    out["transcript"] = tr
    out["notifications"] = config.get("notifications")
    out["has_transcript_key"] = bool((config.get("transcript") or {}).get("api_key"))
    out["proxy"] = config.get("proxy") or ""
    return out


async def _api_client(deps: DesktopDeps) -> DouyinAPIClient:
    return DouyinAPIClient(deps.cookies(), proxy=deps.config.get("proxy"))


def _normalize_aweme(item: Dict[str, Any]) -> Dict[str, Any]:
    """Best-effort flattening of raw douyin aweme payloads for previews."""
    if not isinstance(item, dict):
        return {}
    stats = item.get("statistics") or {}
    video = item.get("video") or {}
    author = item.get("author") or {}
    cover = ""
    for key in ("cover", "origin_cover", "dynamic_cover"):
        v = video.get(key) or {}
        urls = (v or {}).get("url_list") or []
        if urls:
            cover = urls[0]
            break
    return {
        "aweme_id": str(item.get("aweme_id") or ""),
        "mix_id": str(item.get("mix_id") or ""),
        "mix_name": str(item.get("mix_name") or ""),
        "desc": item.get("desc") or "",
        "create_time": item.get("create_time") or 0,
        "author": {
            "nickname": author.get("nickname") or "",
            "sec_uid": author.get("sec_uid") or "",
            "unique_id": author.get("unique_id") or "",
            "avatar": ((author.get("avatar_thumb") or {}).get("url_list") or [""])[0],
        },
        "statistics": {
            "digg_count": stats.get("digg_count") or 0,
            "comment_count": stats.get("comment_count") or 0,
            "collect_count": stats.get("collect_count") or 0,
            "share_count": stats.get("share_count") or 0,
        },
        "duration": video.get("duration") or 0,
        "cover": cover,
        "is_gallery": bool(item.get("images")),
    }


def _normalize_mix(item: Dict[str, Any]) -> Dict[str, Any]:
    """Flatten one ``mix_infos`` entry from mix/listcollection."""
    if not isinstance(item, dict):
        return {}
    if isinstance(item.get("mix_info"), dict):
        item = {**item, **(item.get("mix_info") or {})}
    statis = item.get("statis") if isinstance(item.get("statis"), dict) else {}
    author = item.get("author") if isinstance(item.get("author"), dict) else {}
    cover = ""
    for key in ("mix_cover", "cover"):
        block = item.get(key) or {}
        urls = block.get("url_list") if isinstance(block, dict) else None
        if isinstance(urls, list) and urls and isinstance(urls[0], str):
            cover = urls[0]
            break
    return {
        "mix_id": str(item.get("mix_id") or ""),
        "mix_name": str(item.get("mix_name") or ""),
        "desc": str(item.get("desc") or item.get("mix_desc") or ""),
        "item_count": int(statis.get("updated_to_episode") or item.get("item_count") or 0),
        "cover": cover,
        "author": {
            "nickname": author.get("nickname") or "",
            "sec_uid": author.get("sec_uid") or "",
        },
    }


def build_app(config: ConfigLoader) -> FastAPI:
    deps = DesktopDeps(config)
    state = deps.state
    jobs = DesktopJobManager(state, config)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # restore persisted terminal jobs into the in-memory table so the
        # task center is not empty right after a sidecar restart
        try:
            db = await state.db()
            for row in await db.load_terminal_jobs(limit=200):
                job = _restore_job(row)
                dirs = list(job.get("output_dirs") or [])
                if not dirs and job.get("job_id"):
                    # jobs that predate the sidecar job-meta file: recover the
                    # output folders from the aweme history rows written by
                    # that same job.
                    try:
                        hist = await db.get_aweme_history(job_id=job["job_id"], size=200)
                        for item in hist.get("items") or []:
                            fp = item.get("file_path")
                            if fp and fp not in dirs:
                                dirs.append(fp)
                    except Exception:  # noqa: BLE001
                        pass
                job["output_dirs"] = dirs
                if dirs:
                    job["last_output_dir"] = dirs[-1]
                await state.add_job(job)
        except Exception as exc:  # noqa: BLE001
            logger.warning("restore jobs failed: %s", exc)
        yield
        await jobs.shutdown()
        try:
            db = state._db
            if db is not None:
                await db.close()
        except Exception:  # noqa: BLE001
            pass

    app = FastAPI(title="Douzy Personal Desktop API", version=VERSION, lifespan=lifespan)
    # The renderer runs on the app:// scheme and talks to this loopback
    # service with a per-launch bearer token handed over by the Electron main
    # process. No cookies are used for API auth, so a permissive CORS policy
    # does not widen exposure beyond the loopback interface.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def _bearer_guard(request: Request, call_next):
        expected = os.environ.get("DOUYIN_SIDECAR_TOKEN") or ""
        # CORS preflight carries no Authorization header; let CORSMiddleware answer it.
        if expected and request.url.path.startswith("/api/") and request.method != "OPTIONS":
            auth = request.headers.get("authorization") or ""
            if auth != f"Bearer {expected}":
                from fastapi.responses import JSONResponse

                return JSONResponse({"detail": "unauthorized"}, status_code=401)
        return await call_next(request)

    app.state.deps = deps
    app.state.jobs = jobs

    def _restore_job(row: Dict[str, Any]) -> Dict[str, Any]:
        meta = state.get_job_meta(str(row.get("job_id") or "")) or {}
        dirs = [d for d in (meta.get("output_dirs") or []) if isinstance(d, str) and d]
        return {
            "job_id": row.get("job_id"),
            "url": row.get("url"),
            "status": row.get("status"),
            "created_at": row.get("created_at"),
            "updated_at": row.get("finished_at") or row.get("created_at"),
            "started_at": row.get("started_at"),
            "finished_at": row.get("finished_at"),
            "step": "完成" if row.get("status") == "success" else "已结束",
            "step_detail": row.get("error") or "",
            "item_total": int(row.get("total") or 0),
            "item_done": int(row.get("total") or 0),
            "success": int(row.get("success") or 0),
            "failed": int(row.get("failed") or 0),
            "skipped": int(row.get("skipped") or 0),
            "total": int(row.get("total") or 0),
            "error": row.get("error"),
            "author_nickname": row.get("author_nickname"),
            "author_sec_uid": row.get("author_sec_uid"),
            "items": [],
            "output_dirs": dirs,
        }

    # ------------------------------------------------------------------ meta
    @app.get("/api/v1/health")
    async def health() -> Dict[str, Any]:
        return {"status": "ok", "version": VERSION, "time": now_iso(), "data_dir": str(state.data_dir)}

    @app.get("/api/v1/capabilities")
    async def capabilities() -> Dict[str, Any]:
        return {
            "platform": "douyin",
            "features": [
                "download", "batch", "progress", "history", "settings",
                "following", "likes", "collects", "collect_mixes",
            ],
            "login_modes": ["qr"],
            "version": VERSION,
        }

    # --------------------------------------------------------------- cookies
    @app.get("/api/v1/cookies/status")
    async def cookie_status() -> Dict[str, Any]:
        cookies = deps.cookies()
        present = {name: name in cookies for name in REQUIRED_COOKIES}
        logged_in = all(present.values()) and bool(cookies.get("sessionid") or cookies.get("sessionid_ss"))
        return {
            "logged_in": logged_in,
            "present": present,
            "count": len(cookies),
            "cookie_names": sorted(cookies.keys()),
            "required": list(REQUIRED_COOKIES),
            "fresh_keys": list(FRESH_LOGIN_COOKIES),
        }

    @app.post("/api/v1/cookies")
    async def set_cookies(payload: CookiesPayload) -> Dict[str, Any]:
        incoming = payload.cookies or {}
        # Electron's login window sends the full cookie jar; strip empty bits.
        incoming = {str(k): str(v) for k, v in incoming.items() if v is not None and str(v) != ""}
        if not incoming:
            raise HTTPException(status_code=400, detail="cookies is required")
        merged = deps.cookies() if payload.action == "capture" else {}
        merged.update(incoming)
        state.write_cookies(merged)
        deps.cookie_manager.set_cookies(merged)
        present = {name: name in merged for name in REQUIRED_COOKIES}
        return {"ok": True, "logged_in": all(present.values()), "count": len(merged)}

    @app.delete("/api/v1/cookies")
    async def clear_cookies() -> Dict[str, Any]:
        state.clear_cookies()
        deps.cookie_manager.cookies = {}
        try:
            deps.cookie_manager.cookie_file.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
        return {"ok": True}

    # -------------------------------------------------------------- settings
    @app.get("/api/v1/settings")
    async def get_settings() -> Dict[str, Any]:
        return {"settings": _public_settings(config), "config_path": config.config_path}

    @app.patch("/api/v1/settings")
    @app.post("/api/v1/settings")
    async def patch_settings(patch: SettingsPatch) -> Dict[str, Any]:
        data = patch.model_dump(exclude_none=True, by_alias=True)
        if "transcript" in data:
            current = dict(config.get("transcript") or {})
            new_tr = data["transcript"]
            if not new_tr.get("api_key"):
                new_tr.pop("api_key", None)
            current.update(new_tr)
            data["transcript"] = current
        for key, value in data.items():
            if key not in ConfigLoader._UI_PERSISTED_KEYS and key not in ("video_quality",):
                continue
            if key == "json_output":
                key = "json"
            config.update(**{key: value})
        saved = config.save()
        return {"ok": True, "saved": bool(saved), "settings": _public_settings(config)}

    @app.post("/api/v1/settings/reset")
    async def reset_settings() -> Dict[str, Any]:
        from config.default_config import DEFAULT_CONFIG

        for key in ("path", "thread", "rate_limit", "video", "cover", "music", "avatar", "json",
                    "download_pinned", "author_url", "homepage_screenshot", "proxy", "retry_times",
                    "folderstyle", "filename_template", "folder_template", "video_quality",
                    "comments", "live", "transcript", "notifications"):
            if key in DEFAULT_CONFIG:
                config.update(**{key: DEFAULT_CONFIG[key]})
        config.save()
        return {"ok": True, "settings": _public_settings(config)}

    # ---------------------------------------------------------------- resolve
    @app.post("/api/v1/resolve")
    async def resolve(payload: UrlPayload) -> Dict[str, Any]:
        url = (payload.url or "").strip()
        if not url:
            raise HTTPException(status_code=400, detail="url is required")
        try:
            async with await _api_client(deps) as api_client:
                if is_short_url(url):
                    resolved = await api_client.resolve_short_url(normalize_short_url(url))
                    if not resolved:
                        return {"ok": False, "error": "短链解析失败"}
                    url = resolved
            parsed = URLParser.parse(url)
            if not parsed:
                return {"ok": False, "error": "不支持的链接", "resolved_url": url}
            gated = UNSUPPORTED_URL_TYPE_DETAIL.get(str(parsed.get("type") or ""))
            if gated:
                return {"ok": False, "error": gated, "resolved_url": url}
            return {"ok": True, "resolved_url": url, "type": parsed.get("type"), "parsed": parsed}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}", "resolved_url": url}

    @app.post("/api/v1/preview")
    async def preview(payload: UrlPayload) -> Dict[str, Any]:
        url = (payload.url or "").strip()
        if not url:
            raise HTTPException(status_code=400, detail="url is required")
        try:
            async with await _api_client(deps) as api_client:
                if is_short_url(url):
                    resolved = await api_client.resolve_short_url(normalize_short_url(url))
                    if resolved:
                        url = resolved
                parsed = URLParser.parse(url)
                if not parsed:
                    return {"ok": False, "error": "不支持的链接", "resolved_url": url}
                url_type = parsed.get("type")
                items: List[Dict[str, Any]] = []
                extra: Dict[str, Any] = {}
                if url_type in ("video", "gallery") and parsed.get("aweme_id"):
                    detail = await api_client.get_video_detail(parsed["aweme_id"])
                    aweme = (detail or {}).get("aweme_detail") if isinstance(detail, dict) else None
                    if aweme:
                        items = [_normalize_aweme(aweme)]
                elif url_type == "user" and parsed.get("sec_uid"):
                    info = await api_client.get_user_info(parsed["sec_uid"])
                    if info:
                        extra["user"] = {
                            "nickname": info.get("nickname") or "",
                            "sec_uid": info.get("sec_uid") or parsed.get("sec_uid"),
                            "unique_id": info.get("unique_id") or "",
                            "signature": info.get("signature") or "",
                            "follower_count": info.get("follower_count") or 0,
                            "aweme_count": info.get("aweme_count") or 0,
                            "avatar": ((info.get("avatar_thumb") or {}).get("url_list") or [""])[0],
                        }
                    page = await api_client.get_user_post(parsed["sec_uid"], max_cursor=0, count=12)
                    items = [_normalize_aweme(a) for a in (page.get("items") or [])[:12]]
                    extra["has_more"] = bool(page.get("has_more"))
                elif url_type == "collection" and parsed.get("mix_id"):
                    detail = await api_client.get_mix_detail(parsed["mix_id"])
                    if detail:
                        extra["mix"] = {
                            "mix_name": detail.get("mix_name") or "",
                            "desc": detail.get("desc") or "",
                            "aweme_count": detail.get("statistics", {}).get("updated_to_episode")
                            if isinstance(detail.get("statistics"), dict) else detail.get("aweme_count"),
                        }
                    page = await api_client.get_mix_aweme(parsed["mix_id"], cursor=0, count=12)
                    items = [_normalize_aweme(a) for a in (page.get("items") or page.get("aweme_list") or [])[:12]]
                return {"ok": True, "resolved_url": url, "type": url_type, "parsed": parsed, "items": items, **extra}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}", "resolved_url": url}

    # ---------------------------------------------------------------- self
    @app.get("/api/v1/self")
    async def self_info() -> Dict[str, Any]:
        try:
            async with await _api_client(deps) as api_client:
                user = await api_client.get_self_info()
            if not user:
                return {"ok": False, "logged_in": False, "error": "未登录或登录已过期"}
            return {
                "ok": True,
                "logged_in": True,
                "user": {
                    "nickname": user.get("nickname") or "",
                    "sec_uid": user.get("sec_uid") or "",
                    "uid": user.get("uid") or "",
                    "unique_id": user.get("unique_id") or "",
                    "signature": user.get("signature") or "",
                    "follower_count": user.get("follower_count") or 0,
                    "following_count": user.get("following_count") or 0,
                    "aweme_count": user.get("aweme_count") or 0,
                    "avatar": ((user.get("avatar_thumb") or {}).get("url_list") or [""])[0],
                },
            }
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "logged_in": False, "error": f"{type(exc).__name__}: {exc}"}

    # ------------------------------------------------------------------ jobs
    @app.get("/api/v1/jobs")
    async def list_jobs() -> Dict[str, Any]:
        items = await state.list_jobs()
        items.sort(key=lambda j: j.get("created_at") or "", reverse=True)
        return {"jobs": items}

    @app.get("/api/v1/jobs/activity")
    async def job_activity(limit: int = 100) -> Dict[str, Any]:
        return {"activity": state.activity[-max(1, min(limit, 500)):]}

    @app.get("/api/v1/jobs/summary")
    async def jobs_summary() -> Dict[str, Any]:
        items = await state.list_jobs()
        running = sum(1 for j in items if j.get("status") in ("pending", "running"))
        success = sum(1 for j in items if j.get("status") == "success")
        failed = sum(1 for j in items if j.get("status") == "failed")
        return {
            "total": len(items), "running": running, "success": success, "failed": failed,
            "cancelled": sum(1 for j in items if j.get("status") == "cancelled"),
        }

    @app.get("/api/v1/jobs/failure-counts")
    async def job_failure_counts() -> Dict[str, Any]:
        counts: Dict[str, int] = {}
        for j in await state.list_jobs():
            for it in j.get("items") or []:
                if it.get("status") in ("failed", "skipped"):
                    reason = it.get("reason") or "未知原因"
                    counts[reason] = counts.get(reason, 0) + 1
        return {"counts": counts}

    @app.get("/api/v1/jobs/{job_id}")
    async def get_job(job_id: str) -> Dict[str, Any]:
        job = await state.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="job not found")
        return job

    @app.post("/api/v1/jobs/{job_id}/cancel")
    @app.post("/api/v1/jobs/{job_id}/stop")
    async def cancel_job(job_id: str) -> Dict[str, Any]:
        job = await state.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="job not found")
        ok = await jobs.cancel(job_id)
        if ok:
            job["status"] = "cancelled"
            job["error"] = job.get("error") or "已取消"
            job["finished_at"] = job.get("finished_at") or now_iso()
        return {"ok": ok, "job": job}

    @app.post("/api/v1/jobs/{job_id}/retry")
    async def retry_job(job_id: str) -> Dict[str, Any]:
        new_job = await jobs.retry(job_id)
        if new_job is None:
            raise HTTPException(status_code=404, detail="job not found")
        return {"ok": True, "job": new_job}

    @app.post("/api/v1/jobs/delete-batch")
    async def delete_jobs(payload: JobIdsPayload) -> Dict[str, Any]:
        removed = await state.delete_jobs(payload.job_ids)
        try:
            db = await state.db()
            await db.delete_jobs(payload.job_ids)
        except Exception as exc:  # noqa: BLE001
            logger.warning("delete persisted jobs failed: %s", exc)
        return {"ok": True, "removed": removed}

    @app.post("/api/v1/jobs/reset")
    async def reset_jobs() -> Dict[str, Any]:
        ids = [j["job_id"] for j in await state.list_jobs()]
        await state.delete_jobs(ids)
        try:
            db = await state.db()
            await db.delete_jobs(ids)
        except Exception:  # noqa: BLE001
            pass
        return {"ok": True, "removed": len(ids)}

    # -------------------------------------------------------------- download
    @app.post("/api/v1/download")
    async def download(payload: UrlPayload) -> Dict[str, Any]:
        urls: List[str] = []
        for u in list(payload.urls or []) + ([payload.url] if payload.url else []):
            u = (u or "").strip()
            if u and u not in urls:
                urls.append(u)
        if not urls:
            raise HTTPException(status_code=400, detail="url is required")
        created = []
        for u in urls:
            job = await jobs.submit(u)
            created.append({"job_id": job["job_id"], "status": job["status"], "url": job["url"]})
        first = created[0]
        return {"job_id": first["job_id"], "status": first["status"], "url": first["url"], "jobs": created}

    # --------------------------------------------------------------- history
    @app.get("/api/v1/history")
    async def history(
        page: int = 1,
        size: int = 50,
        author: Optional[str] = None,
        title: Optional[str] = None,
        aweme_type: Optional[str] = None,
        job_id: Optional[str] = None,
        author_sec_uid: Optional[str] = None,
        date_from: Optional[int] = None,
        date_to: Optional[int] = None,
        sort: str = "download_time",
    ) -> Dict[str, Any]:
        db = await state.db()
        return await db.get_aweme_history(
            page=max(1, page), size=max(1, min(size, 200)), author=author, title=title,
            aweme_type=aweme_type, job_id=job_id, author_sec_uid=author_sec_uid,
            date_from=date_from, date_to=date_to, sort=sort,
        )

    @app.get("/api/v1/history/recent")
    async def history_recent(size: int = 12) -> Dict[str, Any]:
        db = await state.db()
        data = await db.get_aweme_history(page=1, size=max(1, min(size, 100)))
        return data

    @app.get("/api/v1/history/top-authors")
    async def history_top_authors(days: int = 30, limit: int = 20) -> Dict[str, Any]:
        db = await state.db()
        return {"authors": await db.get_top_authors(days=max(1, days), limit=max(1, min(limit, 100)))}

    @app.post("/api/v1/history/delete")
    async def history_delete(payload: HistoryDeletePayload) -> Dict[str, Any]:
        db = await state.db()
        n = await db.delete_aweme_by_ids(payload.aweme_ids)
        return {"ok": True, "deleted": n}

    @app.post("/api/v1/history/reset")
    async def history_reset() -> Dict[str, Any]:
        db = await state.db()
        await db.truncate_history()
        return {"ok": True}

    # --------------------------------------------------------- following etc.
    def _read_sync_cache(key: str) -> Dict[str, Any]:
        data = state.read_cache(key) or {}
        items = data.get("items") if isinstance(data.get("items"), list) else []
        return {
            "items": items,
            "count": len(items),
            "cached": bool(data.get("synced_at")),
            "synced_at": data.get("synced_at"),
        }

    def _write_sync_cache(key: str, items: List[Dict[str, Any]], extra: Optional[Dict[str, Any]] = None) -> str:
        synced_at = now_iso()
        payload: Dict[str, Any] = {"items": items, "synced_at": synced_at}
        if extra:
            payload.update(extra)
        try:
            state.write_cache(key, payload)
        except Exception as exc:  # noqa: BLE001
            logger.warning("write cache %s failed: %s", key, exc)
        return synced_at

    async def _sync_following(pages: int = 5) -> Dict[str, Any]:
        async with await _api_client(deps) as api_client:
            me = await api_client.get_self_info()
            if not me or not me.get("sec_uid"):
                return {"ok": False, "error": "未登录或登录已过期"}
            sec_uid = me["sec_uid"]
            items: List[Dict[str, Any]] = []
            max_time = 0
            for _ in range(max(1, min(pages, 50))):
                page = await api_client.get_following_page(sec_uid, max_time=max_time, count=20)
                batch = page.get("items") or []
                for it in batch:
                    if isinstance(it, dict):
                        user = it.get("user") or it.get("user_info") or it
                        items.append({
                            "nickname": user.get("nickname") or "",
                            "sec_uid": user.get("sec_uid") or it.get("sec_uid") or "",
                            "unique_id": user.get("unique_id") or "",
                            "signature": user.get("signature") or "",
                            "avatar": ((user.get("avatar_thumb") or {}).get("url_list") or [""])[0],
                        })
                if not page.get("has_more"):
                    break
                nxt = int(page.get("min_time") or 0)
                if nxt <= max_time or nxt == 0:
                    break
                max_time = nxt
            synced_at = _write_sync_cache(
                "following", items, {"self": {"nickname": me.get("nickname") or "", "sec_uid": sec_uid}}
            )
            return {
                "ok": True, "items": items, "count": len(items), "cached": True, "synced_at": synced_at,
                "self": {"nickname": me.get("nickname") or "", "sec_uid": sec_uid},
            }

    @app.get("/api/v1/following/sync/status")
    async def following_sync_status() -> Dict[str, Any]:
        cached = state.read_cache("following") or {}
        return {"running": bool(state.sync_running.get("following")), "last_sync": cached.get("synced_at")}

    @app.get("/api/v1/following")
    async def get_following() -> Dict[str, Any]:
        return _read_sync_cache("following")

    @app.post("/api/v1/following/sync")
    @app.post("/api/v1/following/sync-browser")
    async def following_sync(payload: Optional[SyncPayload] = None) -> Dict[str, Any]:
        pages = payload.pages if payload else 5
        state.sync_running["following"] = True
        try:
            return await _sync_following(pages)
        finally:
            state.sync_running["following"] = False

    @app.post("/api/v1/following/clear-cache")
    @app.delete("/api/v1/following/cache")
    async def following_clear() -> Dict[str, Any]:
        return {"ok": True, "cleared": state.clear_cache("following")}

    # --------------------------------------------- my content (likes etc.)
    def _my_content_key(kind: str) -> str:
        return f"mycontent-{kind}"

    async def _sync_my_content(kind: str, pages: int) -> Dict[str, Any]:
        if kind not in MY_CONTENT_KINDS:
            return {"ok": False, "error": "unknown kind"}
        async with await _api_client(deps) as api_client:
            items: List[Dict[str, Any]] = []
            cursor = 0
            for _ in range(max(1, min(pages, 20))):
                if kind == "likes":
                    page = await api_client.get_user_like("self", max_cursor=cursor, count=20)
                elif kind == "collects":
                    page = await api_client.get_user_collection("self", max_cursor=cursor, count=20)
                else:
                    page = await api_client.get_user_collect_mix("self", max_cursor=cursor, count=12)
                batch = page.get("items") or []
                if kind == "collectmixes":
                    items.extend(_normalize_mix(m) for m in batch if isinstance(m, dict))
                else:
                    items.extend(_normalize_aweme(a) for a in batch)
                if not page.get("has_more"):
                    break
                nxt = int(page.get("max_cursor") or 0)
                if nxt == cursor:
                    break
                cursor = nxt
            # de-duplicate by aweme_id (or mix_id for collections) keeping order
            seen: set = set()
            unique: List[Dict[str, Any]] = []
            for it in items:
                key = it.get("aweme_id") or it.get("mix_id") or id(it)
                if not key or key in seen:
                    continue
                seen.add(key)
                unique.append(it)
            synced_at = _write_sync_cache(_my_content_key(kind), unique, {"kind": kind})
            return {
                "ok": True, "kind": kind, "items": unique, "count": len(unique),
                "cached": True, "synced_at": synced_at,
            }

    @app.get("/api/v1/my-content/{kind}")
    async def my_content(kind: str) -> Dict[str, Any]:
        if kind not in MY_CONTENT_KINDS:
            raise HTTPException(status_code=400, detail="unknown kind")
        return _read_sync_cache(_my_content_key(kind))

    @app.post("/api/v1/my-content/{kind}/sync")
    async def my_content_sync(kind: str, payload: Optional[SyncPayload] = None) -> Dict[str, Any]:
        if kind not in MY_CONTENT_KINDS:
            raise HTTPException(status_code=400, detail="unknown kind")
        state.sync_running[_my_content_key(kind)] = True
        try:
            return await _sync_my_content(kind, payload.pages if payload else 3)
        finally:
            state.sync_running[_my_content_key(kind)] = False

    @app.get("/api/v1/my-content/{kind}/sync/status")
    async def my_content_sync_status(kind: str) -> Dict[str, Any]:
        cached = state.read_cache(_my_content_key(kind)) or {}
        return {
            "running": bool(state.sync_running.get(_my_content_key(kind))),
            "kind": kind,
            "last_sync": cached.get("synced_at"),
        }

    @app.post("/api/v1/my-content/{kind}/clear-cache")
    @app.delete("/api/v1/my-content/{kind}/cache")
    async def my_content_clear(kind: str) -> Dict[str, Any]:
        if kind not in MY_CONTENT_KINDS:
            raise HTTPException(status_code=400, detail="unknown kind")
        return {"ok": True, "cleared": state.clear_cache(_my_content_key(kind))}

    return app


async def run_server(config: ConfigLoader, *, host: str, port: int) -> int:
    import uvicorn

    app = build_app(config)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))
    bound_port = sock.getsockname()[1]
    sock.listen(128)
    # Electron waits for this line on stdout to learn the assigned port.
    print(json.dumps({"event": "listening", "port": bound_port, "host": host}), flush=True)
    cfg = uvicorn.Config(app, host=host, port=bound_port, log_level="warning", access_log=False)
    server = uvicorn.Server(cfg)
    await server.serve(sockets=[sock])
    return bound_port


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="douzy-sidecar")
    parser.add_argument("--serve", action="store_true", help="run the REST sidecar (default)")
    parser.add_argument("--serve-host", default="127.0.0.1")
    parser.add_argument("--serve-port", type=int, default=0)
    parser.add_argument("--config", default="config.yml")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)

    path = args.config
    if not Path(path).exists():
        config = ConfigLoader(path)  # keeps the path so save() creates it
    else:
        config = ConfigLoader(path)
    if args.verbose:
        from utils.logger import set_console_log_level
        import logging
        set_console_log_level(logging.INFO)

    asyncio.run(run_server(config, host=args.serve_host, port=args.serve_port))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
