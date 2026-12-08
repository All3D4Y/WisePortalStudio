"""ADMIN user management router (RBAC: ADMIN only)."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import require_roles
from app.auth.security import hash_password
from app.db.local_db import User, get_db
from app.services.audit_service import write_audit_log

router = APIRouter(prefix="/api/users", tags=["users"])
VALID_ROLES = {"ADMIN", "EDITOR", "VIEWER"}


class UserCreateRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=64)
    display_name: str = Field(default="", max_length=128)
    password: str = Field(..., min_length=6, max_length=128)
    role: str = Field(default="VIEWER")


class UserUpdateRequest(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=128)
    role: Optional[str] = None
    is_active: Optional[bool] = None
    password: Optional[str] = Field(default=None, min_length=6, max_length=128)


def _dto(u: User) -> dict:
    return {
        "id": u.id,
        "username": u.username,
        "display_name": u.display_name,
        "role": u.role,
        "is_active": u.is_active,
        "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    }


@router.get("")
def list_users(
    _admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    rows = db.query(User).order_by(User.id.asc()).all()
    return {"items": [_dto(u) for u in rows], "total": len(rows)}


@router.post("")
def create_user(
    payload: UserCreateRequest,
    request: Request,
    admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    role = payload.role.upper()
    if role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"허용되지 않은 역할: {role}")

    uname = payload.username.strip()
    if db.query(User).filter(User.username == uname).first():
        raise HTTPException(status_code=409, detail=f"이미 존재하는 계정: {uname}")

    u = User(
        username=uname,
        display_name=payload.display_name.strip() or uname,
        password_hash=hash_password(payload.password),
        role=role,
        is_active=True,
    )
    db.add(u)
    db.commit()
    db.refresh(u)

    write_audit_log(
        db,
        user=admin,
        action="USER_CREATE",
        target_type="user",
        target_id=u.username,
        summary=f"계정 생성 ({u.role})",
        diff={"role": u.role, "display_name": u.display_name},
        client_ip=request.client.host if request.client else None,
    )
    return _dto(u)


@router.patch("/{user_id}")
def update_user(
    user_id: int,
    payload: UserUpdateRequest,
    request: Request,
    admin: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    u = db.query(User).filter(User.id == user_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="계정을 찾을 수 없습니다.")

    changes = {}
    if payload.display_name is not None:
        changes["display_name"] = {"from": u.display_name, "to": payload.display_name.strip()}
        u.display_name = payload.display_name.strip()
    if payload.role is not None:
        r = payload.role.upper()
        if r not in VALID_ROLES:
            raise HTTPException(status_code=400, detail=f"허용되지 않은 역할: {r}")
        if u.id == admin.id and r != "ADMIN":
            raise HTTPException(status_code=400, detail="본인의 ADMIN 권한은 제거할 수 없습니다.")
        changes["role"] = {"from": u.role, "to": r}
        u.role = r
    if payload.is_active is not None:
        if u.id == admin.id and not payload.is_active:
            raise HTTPException(status_code=400, detail="본인 계정은 비활성화할 수 없습니다.")
        changes["is_active"] = {"from": u.is_active, "to": payload.is_active}
        u.is_active = payload.is_active
    if payload.password:
        u.password_hash = hash_password(payload.password)
        changes["password"] = "reset"

    db.commit()
    db.refresh(u)

    write_audit_log(
        db,
        user=admin,
        action="USER_UPDATE",
        target_type="user",
        target_id=u.username,
        summary=f"계정 수정 ({', '.join(changes.keys()) or '변경없음'})",
        diff=changes,
        client_ip=request.client.host if request.client else None,
    )
    return _dto(u)
