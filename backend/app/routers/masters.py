"""Read-Only WISEPORTAL Master tables explorer router."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.deps import get_current_user
from app.db.local_db import User
from app.db.oracle_repo import oracle_repo

router = APIRouter(prefix="/api/masters", tags=["masters"])

ALLOWED_MASTER_KINDS = {
    "devices": "MASTER_DEVICE",
    "dnis": "MASTER_DNIS",
    "uui": "MASTER_UUI",
    "variables": "MASTER_VARIABLE",
    "packets": "MASTER_PACKET",
    "service-codes": "MASTER_SERVICE_CODE",
    "backups": "MASTER_SCENARIO_BACKUP",
    "db-history": "DATA_DB_HISTORY",
}


@router.get("/{kind}")
def get_master_table(
    kind: str,
    search: str = Query(default=""),
    site_code: Optional[int] = Query(default=None),
    scenario_code: Optional[int] = Query(default=None),
    refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user),
):
    if kind not in ALLOWED_MASTER_KINDS:
        raise HTTPException(status_code=404, detail=f"지원하지 않는 마스터 테이블: {kind}")

    if refresh:
        oracle_repo.clear_cache()

    table_name = ALLOWED_MASTER_KINDS[kind]
    if kind == "devices":
        rows = oracle_repo.get_devices()
    elif not oracle_repo.is_configured:
        return {
            "kind": kind,
            "table_name": table_name,
            "oracle_connected": False,
            "total": 0,
            "items": [],
            "message": f"ORACLE_PASSWORD 설정 시 {table_name} 데이터를 실시간 조회합니다.",
        }
    elif kind == "dnis":
        rows = oracle_repo.get_dnis()
    elif kind == "uui":
        rows = oracle_repo.get_uuis()
    elif kind == "variables":
        rows = oracle_repo.get_variables()
    elif kind == "packets":
        rows = oracle_repo.get_packets()
    elif kind == "service-codes":
        rows = oracle_repo.get_service_codes()
    elif kind == "backups":
        rows = oracle_repo.get_scenario_backups(site_code=site_code, scenario_code=scenario_code)
    elif kind == "db-history":
        rows = oracle_repo.get_db_history()
    else:
        rows = []

    q = search.strip().lower()
    if q:
        rows = [
            r for r in rows
            if any(q in str(v).lower() for v in r.values() if v is not None)
        ]

    return {
        "kind": kind,
        "table_name": table_name,
        "oracle_connected": oracle_repo.is_configured or kind == "devices",
        "total": len(rows),
        "items": rows,
    }
