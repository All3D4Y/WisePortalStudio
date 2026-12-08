"""Authentication router (JWT Access/Refresh + password change)."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.auth.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.db.local_db import User, get_db
from app.services.audit_service import write_audit_log

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: str


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=6, max_length=128)


def _user_dto(u: User) -> dict:
    return {
        "id": u.id,
        "username": u.username,
        "display_name": u.display_name,
        "role": u.role,
        "is_active": u.is_active,
        "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


@router.post("/login")
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == payload.username.strip()).first()
    client_ip = request.client.host if request.client else None

    if not user or not verify_password(payload.password, user.password_hash):
        write_audit_log(
            db,
            action="AUTH_LOGIN_FAIL",
            target_type="user",
            target_id=payload.username,
            username=payload.username,
            status="FAIL",
            summary="아이디 또는 비밀번호 불일치",
            client_ip=client_ip,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="아이디 또는 비밀번호가 올바르지 않습니다.",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="비활성화된 계정입니다. 관리자에게 문의하세요.",
        )

    user.last_login_at = datetime.now(timezone.utc)
    db.commit()

    access = create_access_token(user.id, user.username, user.role)
    refresh = create_refresh_token(user.id, user.username, user.role)

    write_audit_log(
        db,
        user=user,
        action="AUTH_LOGIN",
        target_type="user",
        target_id=user.username,
        summary=f"로그인 성공 ({user.role})",
        client_ip=client_ip,
    )
    return {
        "access_token": access,
        "refresh_token": refresh,
        "token_type": "bearer",
        "user": _user_dto(user),
    }


@router.post("/refresh")
def refresh_token(payload: RefreshRequest, db: Session = Depends(get_db)):
    try:
        claims = decode_token(payload.refresh_token, expected_type="refresh")
        uid = int(claims["sub"])
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="리프레시 토큰이 유효하지 않거나 만료되었습니다.",
        )
    user = db.query(User).filter(User.id == uid).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="유효하지 않은 계정입니다.")

    return {
        "access_token": create_access_token(user.id, user.username, user.role),
        "refresh_token": create_refresh_token(user.id, user.username, user.role),
        "token_type": "bearer",
        "user": _user_dto(user),
    }


@router.get("/me")
def me(user: User = Depends(get_current_user)):
    return _user_dto(user)


@router.post("/password")
def change_password(
    payload: PasswordChangeRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=400, detail="현재 비밀번호가 일치하지 않습니다.")
    user.password_hash = hash_password(payload.new_password)
    db.commit()
    write_audit_log(
        db,
        user=user,
        action="AUTH_PASSWORD_CHANGE",
        target_type="user",
        target_id=user.username,
        summary="본인 비밀번호 변경",
        client_ip=request.client.host if request.client else None,
    )
    return {"ok": True}
