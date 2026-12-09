"""System health and read-only status diagnostics router."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.config import get_settings
from app.db.local_db import User, get_db
from app.db.oracle_repo import oracle_repo
from app.services.analyzer import studio_service
from app.services.ds_client import DsClient
from app.services.tts_service import tts_service

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/health")
def health():
    settings = get_settings()
    return {
        "status": "ok",
        "service": "wise-ivr-studio",
        "milestone": 3,
        "read_only": settings.wise_read_only,
        "deploy_mode": settings.deploy_mode,
        "ds_deploy_active": settings.ds_deploy_active,
        "oracle_writes_active": settings.oracle_writes_active,
        "allowed_deploy_servers": sorted(settings.allowed_deploy_server_codes),
    }


@router.get("/status")
def system_status(_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    settings = get_settings()
    ds = DsClient(settings)
    ds_ok, ds_ms, ds_msg = ds.ping()
    cached_xmls = len(list(studio_service.scenario_cache_dir.glob("*.xml")))
    cached_vxmls = len(list(studio_service.scenario_cache_dir.glob("*.vxml")))
    cached_voices = len(list((settings.cache_root / "voices").rglob("*.vce"))) if (settings.cache_root / "voices").exists() else 0
    tts_key, _ = tts_service.resolve_api_key(db)
    allowed_srvs = sorted(settings.allowed_deploy_server_codes)

    return {
        "service": "WISE IVR Studio",
        "version": "1.3.0",
        "milestone": 3,
        "read_only": settings.wise_read_only,
        "deploy": {
            "mode": settings.deploy_mode,
            "ds_deploy_active": settings.ds_deploy_active,
            "oracle_writes_active": settings.oracle_writes_active,
            "allowed_servers": allowed_srvs,
        },
        "oracle": oracle_repo.status(),
        "ds": {
            "host": f"{settings.ds_host}:{settings.ds_port}",
            "reachable": ds_ok,
            "latency_ms": ds_ms,
            "message": ds_msg,
            "download_path": settings.ds_download_path,
            "backup_path": settings.ds_backup_path,
            "mode": "GET+DEPLOY" if settings.ds_deploy_active else "GET_ONLY",
        },
        "cache": {
            "scenarios_xml": cached_xmls,
            "scenarios_vxml": cached_vxmls,
            "voices_vce": cached_voices,
        },
        "tts": {
            "provider": settings.tts_provider,
            "ready": bool(tts_key),
        },
    }
