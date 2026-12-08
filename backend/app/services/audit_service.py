"""Audit logging service for all views, logins, scans, user management, and future writes."""
from __future__ import annotations

import json
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.db.local_db import AuditLog, User


def write_audit_log(
    db: Session,
    *,
    action: str,
    target_type: str = "",
    target_id: str = "",
    summary: str = "",
    user: Optional[User] = None,
    username: Optional[str] = None,
    role: Optional[str] = None,
    status: str = "OK",
    diff: Optional[Any] = None,
    client_ip: Optional[str] = None,
) -> AuditLog:
    entry = AuditLog(
        user_id=user.id if user else None,
        username=(user.username if user else username) or "anonymous",
        role=(user.role if user else role) or "",
        action=action,
        target_type=target_type,
        target_id=str(target_id),
        status=status,
        summary=summary[:512],
        diff_json=json.dumps(diff, ensure_ascii=False, default=str) if diff is not None else None,
        client_ip=client_ip,
    )
    db.add(entry)
    db.commit()
    return entry
