"""Stage 3 Guarded Deployment, Backup Snapshot & Rollback API Router."""
from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.db.local_db import User, get_db
from app.services.deploy_service import (
    DeployGuardError,
    DeployValidationError,
    deploy_service,
)
from app.services.ds_client import DsProtocolError, ReadOnlyViolationError

router = APIRouter(prefix="/api/deploy", tags=["deploy"])


class ScenarioPreflightRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=0, le=99999)
    server_codes: List[int] = Field(default_factory=lambda: [2], min_length=1)


class ScenarioDeployExecuteRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=0, le=99999)
    server_codes: List[int] = Field(default_factory=lambda: [2], min_length=1)
    memo: str = Field(default="", max_length=300)
    confirm_text: str = Field(..., min_length=1, max_length=64)
    include_linked_voices: bool = True


class ScenarioRollbackRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=0, le=99999)
    server_codes: List[int] = Field(default_factory=lambda: [2], min_length=1)
    deploy_history_id: Optional[int] = None
    backup_name: Optional[str] = Field(default=None, max_length=128)
    memo: str = Field(default="", max_length=300)
    confirm_text: str = Field(..., min_length=1, max_length=64)


class VoicePreflightRequest(BaseModel):
    server_codes: List[int] = Field(default_factory=lambda: [2], min_length=1)


class VoiceSyncExecuteRequest(BaseModel):
    server_codes: List[int] = Field(default_factory=lambda: [2], min_length=1)
    memo: str = Field(default="", max_length=300)
    confirm_text: str = Field(..., min_length=1, max_length=64)


class HolidayPreflightRequest(BaseModel):
    year: Optional[str] = Field(default=None, max_length=4)


class HolidaySyncExecuteRequest(BaseModel):
    year: Optional[str] = Field(default=None, max_length=4)
    memo: str = Field(default="", max_length=300)
    confirm_text: str = Field(..., min_length=1, max_length=64)


@router.get("/config")
def get_deploy_config(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return deploy_service.get_deploy_config(user, db=db)


@router.get("/history")
def list_deploy_history(
    target_id: Optional[str] = Query(default=None),
    deploy_type: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=300),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    items = deploy_service.list_deploy_history(
        db=db, target_id=target_id, deploy_type=deploy_type, limit=limit
    )
    return {"total": len(items), "items": items}


@router.post("/scenario/preflight")
def preflight_scenario(
    payload: ScenarioPreflightRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return deploy_service.preflight_scenario(
            db=db,
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            server_codes=payload.server_codes,
            user=user,
        )
    except DeployValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=502, detail=f"DS 시나리오 조회 실패: {exc}")


@router.post("/scenario/execute")
def execute_scenario_deploy(
    payload: ScenarioDeployExecuteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        return deploy_service.execute_scenario_deploy(
            db=db,
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            server_codes=payload.server_codes,
            memo=payload.memo,
            confirm_text=payload.confirm_text,
            include_linked_voices=payload.include_linked_voices,
            user=user,
            client_ip=request.client.host if request.client else None,
        )
    except ReadOnlyViolationError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployGuardError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=502, detail=f"DS 업로드·동기화 오류: {exc}")


@router.post("/scenario/rollback")
def rollback_scenario(
    payload: ScenarioRollbackRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        return deploy_service.rollback_scenario(
            db=db,
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            server_codes=payload.server_codes,
            confirm_text=payload.confirm_text,
            memo=payload.memo,
            user=user,
            deploy_history_id=payload.deploy_history_id,
            backup_name=payload.backup_name,
            client_ip=request.client.host if request.client else None,
        )
    except ReadOnlyViolationError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployGuardError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=502, detail=f"DS 롤백 동기화 오류: {exc}")


@router.post("/voices/preflight")
def preflight_voices(
    payload: VoicePreflightRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return deploy_service.preflight_voices(
        db=db, server_codes=payload.server_codes, user=user
    )


@router.post("/voices/execute")
def execute_voice_sync(
    payload: VoiceSyncExecuteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        return deploy_service.execute_voice_sync(
            db=db,
            server_codes=payload.server_codes,
            confirm_text=payload.confirm_text,
            memo=payload.memo,
            user=user,
            client_ip=request.client.host if request.client else None,
        )
    except ReadOnlyViolationError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployGuardError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=502, detail=f"DS 음성 동기화 오류: {exc}")


@router.post("/holidays/preflight")
def preflight_holidays(
    payload: HolidayPreflightRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return deploy_service.preflight_holidays(
        db=db, year=payload.year, user=user
    )


@router.post("/holidays/execute")
def execute_holiday_sync(
    payload: HolidaySyncExecuteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    try:
        return deploy_service.execute_holiday_sync(
            db=db,
            year=payload.year,
            confirm_text=payload.confirm_text,
            memo=payload.memo,
            user=user,
            client_ip=request.client.host if request.client else None,
        )
    except ReadOnlyViolationError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployGuardError as exc:
        raise HTTPException(status_code=403, detail=str(exc))
    except DeployValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
