"""System health, runtime deploy mode switch, and read-only status diagnostics router."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.config import get_settings
from app.db.local_db import User, get_db
from app.db.oracle_repo import oracle_repo
from app.services.analyzer import studio_service
from app.services.audit_service import write_audit_log
from app.services.ds_client import DsClient
from app.services.runtime_mode import effective_deploy_state, set_deploy_test_mode
from app.services.telops_holiday_client import telops_holiday_client
from app.services.tts_service import tts_service

router = APIRouter(prefix="/api/system", tags=["system"])


class DeployModeToggleRequest(BaseModel):
    test_mode: bool


@router.get("/health")
def health():
    settings = get_settings()
    st = effective_deploy_state(settings)
    return {
        "status": "ok",
        "service": "wise-ivr-studio",
        "milestone": 3,
        "read_only": st["read_only"],
        "deploy_mode": st["mode"],
        "test_mode": st["test_mode"],
        "can_toggle_test_mode": st["can_toggle_test_mode"],
        "ds_deploy_active": st["ds_deploy_active"],
        "oracle_writes_active": st["oracle_writes_active"],
        "allowed_deploy_servers": sorted(st["allowed_servers"]),
    }


@router.get("/status")
def system_status(_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    settings = get_settings()
    st = effective_deploy_state(settings, db)
    ds = DsClient(settings)
    ds_ok, ds_ms, ds_msg = ds.ping()
    cached_xmls = len(list(studio_service.scenario_cache_dir.glob("*.xml")))
    cached_vxmls = len(list(studio_service.scenario_cache_dir.glob("*.vxml")))
    cached_voices = len(list((settings.cache_root / "voices").rglob("*.vce"))) if (settings.cache_root / "voices").exists() else 0
    tts_key, _ = tts_service.resolve_api_key(db)
    allowed_srvs = sorted(st["allowed_servers"])

    return {
        "service": "WISE IVR Studio",
        "version": "1.3.0",
        "milestone": 3,
        "read_only": st["read_only"],
        "deploy": {
            "mode": st["mode"],
            "test_mode": st["test_mode"],
            "can_toggle_test_mode": st["can_toggle_test_mode"],
            "ds_deploy_active": st["ds_deploy_active"],
            "oracle_writes_active": st["oracle_writes_active"],
            "allowed_servers": allowed_srvs,
            "env_allowed_servers": sorted(st["env_allowed_servers"]),
        },
        "oracle": oracle_repo.status(),
        "ds": {
            "host": f"{settings.ds_host}:{settings.ds_port}",
            "reachable": ds_ok,
            "latency_ms": ds_ms,
            "message": ds_msg,
            "download_path": settings.ds_download_path,
            "backup_path": settings.ds_backup_path,
            "mode": "GET+DEPLOY" if st["ds_deploy_active"] else "GET_ONLY",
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
        "telops": telops_holiday_client.ping(),
    }


@router.put("/deploy-mode")
def toggle_deploy_test_mode(
    payload: DeployModeToggleRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    """Toggle runtime Test Mode ON (IVR#TEST only, Oracle writes blocked) / OFF (full `.env` deploy)."""
    settings = get_settings()
    if settings.wise_read_only:
        raise HTTPException(
            status_code=403,
            detail="WISE_READ_ONLY=true 환경 잠금 상태에서는 배포 모드를 전환할 수 없습니다.",
        )

    set_deploy_test_mode(db, enabled=payload.test_mode, actor=user.username)
    st = effective_deploy_state(settings, db)

    write_audit_log(
        db,
        user=user,
        action="SYSTEM_DEPLOY_MODE_CHANGE",
        target_type="system",
        target_id="deploy_test_mode",
        status="OK",
        summary=(
            "테스트 모드 ON (IVR#TEST 전용 · 운영 서버 및 Oracle 쓰기 차단)"
            if payload.test_mode
            else f"테스트 모드 OFF (운영 배포 개방 · 허용 서버 {sorted(st['allowed_servers'])} · Oracle {'허용' if st['oracle_writes_active'] else '차단'})"
        ),
        diff={"test_mode": payload.test_mode, "effective_mode": st["mode"], "allowed_servers": sorted(st["allowed_servers"])},
        client_ip=request.client.host if request.client else None,
    )

    return {
        "ok": True,
        "deploy": {
            "mode": st["mode"],
            "test_mode": st["test_mode"],
            "can_toggle_test_mode": st["can_toggle_test_mode"],
            "ds_deploy_active": st["ds_deploy_active"],
            "oracle_writes_active": st["oracle_writes_active"],
            "allowed_servers": sorted(st["allowed_servers"]),
            "env_allowed_servers": sorted(st["env_allowed_servers"]),
        },
    }
