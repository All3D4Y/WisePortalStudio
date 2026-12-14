"""Audit log viewer & CSV export router."""
from __future__ import annotations

import csv
import io
from typing import Optional

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user
from app.db.local_db import AuditLog, User, get_db

router = APIRouter(prefix="/api/audit", tags=["audit"])


def _row_dto(r: AuditLog) -> dict:
    return {
        "id": r.id,
        "created_at": r.created_at.isoformat() if r.created_at else None,
        "username": r.username,
        "role": r.role,
        "action": r.action,
        "target_type": r.target_type,
        "target_id": r.target_id,
        "status": r.status,
        "summary": r.summary,
        "diff_json": r.diff_json,
        "client_ip": r.client_ip,
    }


def _filtered_query(
    db: Session,
    username: Optional[str],
    action: Optional[str],
    status: Optional[str],
    keyword: Optional[str],
):
    q = db.query(AuditLog)
    if username:
        q = q.filter(AuditLog.username == username.strip())
    if action:
        q = q.filter(AuditLog.action == action.strip())
    if status:
        st = status.strip().upper()
        if st == "ERROR":
            q = q.filter(AuditLog.status != "OK")
        else:
            q = q.filter(AuditLog.status == status.strip())
    if keyword:
        kw = f"%{keyword.strip()}%"
        q = q.filter(
            or_(
                AuditLog.summary.ilike(kw),
                AuditLog.target_id.ilike(kw),
                AuditLog.username.ilike(kw),
                AuditLog.action.ilike(kw),
            )
        )
    return q.order_by(AuditLog.id.desc())


@router.get("")
def list_audit_logs(
    username: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    keyword: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = _filtered_query(db, username, action, status, keyword)
    total = q.count()
    rows = q.offset(offset).limit(limit).all()
    actions = [r[0] for r in db.query(AuditLog.action).distinct().order_by(AuditLog.action).all()]
    return {
        "total": total,
        "actions": actions,
        "items": [_row_dto(r) for r in rows],
    }


@router.get("/export.csv")
def export_audit_csv(
    username: Optional[str] = Query(default=None),
    action: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    keyword: Optional[str] = Query(default=None),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = _filtered_query(db, username, action, status, keyword).limit(5000).all()
    buf = io.StringIO()
    buf.write("\ufeff")  # UTF-8 BOM for Excel
    writer = csv.writer(buf)
    writer.writerow(["ID", "시각(UTC)", "작업자", "권한", "액션", "대상유형", "대상ID", "상태", "요약", "IP"])
    for r in rows:
        writer.writerow([
            r.id,
            r.created_at.isoformat() if r.created_at else "",
            r.username,
            r.role,
            r.action,
            r.target_type,
            r.target_id,
            r.status,
            r.summary,
            r.client_ip or "",
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="wise_ivr_audit_logs.csv"'},
    )
