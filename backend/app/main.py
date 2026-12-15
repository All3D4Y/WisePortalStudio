"""WISE IVR Studio FastAPI application entrypoint with Milestone 1 Read-Only hard lock."""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.db.local_db import init_local_db
from app.routers import audit, auth, deploy, genesys_holidays, holidays, internal_wise, masters, presets, scenarios, system, tts, users, voices
from app.services.ds_client import ReadOnlyViolationError

# Paths explicitly allowed to use POST/PATCH/PUT/DELETE in Read-Only mode
# (local SQLite auth/presets/drafts/tts/voices/holidays & read-only DS GET/scan/preview/preflight)
_M1_ALLOWED_MUTATION_PREFIXES = (
    "/api/auth/",
    "/api/users",
    "/api/presets",
    "/api/tts",
    "/api/voices/local",
    "/api/holidays/local",
    "/api/holidays/sites",
    "/api/holidays/genesys/local",
    "/api/holidays/genesys/profiles",
    "/api/holidays/genesys/sync/preflight",
    "/api/scenarios/local",
    "/api/scenarios/fetch-ds",
    "/api/scenarios/scan",
    "/api/scenarios/preview-compile",
    "/api/deploy/scenario/preflight",
    "/api/deploy/voices/preflight",
    "/api/deploy/holidays/preflight",
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_local_db()
    yield


app = FastAPI(
    title="WISE IVR Studio API",
    version="1.0.0-m1",
    description="디오티스 WISEPORTAL 차세대 웹 비주얼 시나리오 뷰어 & 음성/휴일 통합 관리 (Milestone 1 Read-Only)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def read_only_hard_lock_middleware(request: Request, call_next):
    """CRITICAL: Hard-block any non-whitelisted mutating HTTP request while WISE_READ_ONLY=true."""
    settings = get_settings()
    if settings.wise_read_only and request.method in ("POST", "PUT", "PATCH", "DELETE"):
        path = request.url.path
        if not any(path.startswith(prefix) for prefix in _M1_ALLOWED_MUTATION_PREFIXES):
            return JSONResponse(
                status_code=403,
                content={
                    "detail": "WISE_READ_ONLY=true: 마일스톤 1 읽기 전용 모드에서는 Oracle/DS 쓰기 및 배포 요청이 차단됩니다.",
                    "code": "READ_ONLY_HARD_LOCK",
                },
            )
    return await call_next(request)


@app.exception_handler(ReadOnlyViolationError)
async def handle_read_only_violation(_request: Request, exc: ReadOnlyViolationError):
    return JSONResponse(
        status_code=403,
        content={"detail": str(exc), "code": "READ_ONLY_HARD_LOCK"},
    )


app.include_router(system.router)
app.include_router(auth.router)
app.include_router(users.router)
app.include_router(scenarios.router)
app.include_router(presets.router)
app.include_router(voices.router)
app.include_router(tts.router)
app.include_router(holidays.router)
app.include_router(genesys_holidays.router)
app.include_router(internal_wise.router)
app.include_router(masters.router)
app.include_router(audit.router)
app.include_router(deploy.router)
