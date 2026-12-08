"""FastAPI auth and RBAC dependencies."""
from __future__ import annotations

from typing import Callable, Optional

from fastapi import Depends, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.auth.security import decode_token
from app.db.local_db import User, get_db

bearer_scheme = HTTPBearer(auto_error=False)


def _resolve_user_from_token(token: str, db: Session) -> User:
    try:
        payload = decode_token(token, expected_type="access")
        user_id = int(payload["sub"])
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="인증 토큰이 유효하지 않거나 만료되었습니다.",
        )

    user = db.query(User).filter(User.id == user_id).first()
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="비활성화되었거나 존재하지 않는 계정입니다.",
        )
    return user


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if not credentials or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="로그인이 필요합니다.",
        )
    return _resolve_user_from_token(credentials.credentials, db)


def get_current_user_or_query_token(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    token: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> User:
    """Allows Authorization Bearer header OR `?token=` for native HTML5 <audio> playback."""
    raw = credentials.credentials if credentials and credentials.credentials else token
    if not raw:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="오디오 스트림 인증 토큰이 필요합니다.",
        )
    return _resolve_user_from_token(raw, db)


def require_roles(*allowed_roles: str) -> Callable[[User], User]:
    allowed = {r.upper() for r in allowed_roles}

    def _checker(user: User = Depends(get_current_user)) -> User:
        if user.role.upper() not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"권한이 부족합니다 (필요 권한: {', '.join(sorted(allowed))}).",
            )
        return user

    return _checker
