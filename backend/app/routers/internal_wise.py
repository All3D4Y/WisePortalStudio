"""Bidirectional localhost-only internal REST API exposing WISE Oracle MASTER_HOLIDAY for sibling services (TelOps).

Security invariants:
- External Nginx blocks `/api/internal/` with 404.
- App enforces direct loopback (`127.0.0.1` / `::1`) without reverse-proxy forwarding headers.
- Constant-time `X-Internal-Api-Key` verification against `WISE_INTERNAL_API_KEY`.
- Write endpoint enforces `effective_deploy_state()` (`WISE_READ_ONLY`, `deploy_test_mode`, `WISE_ORACLE_WRITE_ENABLED`) -> 403.
"""
from __future__ import annotations

import hmac
import re
from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.local_db import AuditLog, get_db
from app.db.oracle_repo import oracle_repo
from app.services.runtime_mode import effective_deploy_state

router = APIRouter(prefix="/api/internal/wise", tags=["internal-wise"])

_YYYYMMDD_RE = re.compile(r"^\d{8}$")


def _require_internal_api_key(
    request: Request,
    x_internal_api_key: Optional[str] = Header(default=None, alias="X-Internal-Api-Key"),
    x_actor: Optional[str] = Header(default=None, alias="X-Actor"),
) -> str:
    client_host = request.client.host if request.client else ""
    is_loopback = client_host in ("127.0.0.1", "::1", "testclient")
    xff = (request.headers.get("x-forwarded-for") or "").strip()
    xri = (request.headers.get("x-real-ip") or "").strip()
    if not is_loopback or xff or xri:
        raise HTTPException(
            status_code=403,
            detail="내부 API는 로컬 루프백(127.0.0.1) 직접 호출만 허용됩니다.",
        )

    settings = get_settings()
    configured = (settings.wise_internal_api_key or "").strip()
    if not configured:
        raise HTTPException(
            status_code=503,
            detail="WISE_INTERNAL_API_KEY가 설정되지 않았습니다.",
        )
    provided = (x_internal_api_key or "").strip()
    if not provided:
        raise HTTPException(status_code=401, detail="X-Internal-Api-Key 헤더가 필요합니다.")
    if not hmac.compare_digest(configured.encode("utf-8"), provided.encode("utf-8")):
        raise HTTPException(status_code=403, detail="유효하지 않은 X-Internal-Api-Key 입니다.")

    raw_actor = re.sub(r"[^a-zA-Z0-9._@-]", "", (x_actor or "").strip())[:60]
    return raw_actor or "telops-internal"


def _norm_ymd(raw: str) -> str:
    digits = re.sub(r"[^0-9]", "", (raw or "").strip())
    if not _YYYYMMDD_RE.match(digits):
        raise HTTPException(status_code=400, detail=f"유효하지 않은 날짜 형식: {raw}")
    try:
        datetime.strptime(digits, "%Y%m%d")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"유효하지 않은 달력 날짜: {raw}") from exc
    return digits


class WiseInternalHolidaySyncItem(BaseModel):
    date: str = Field(..., min_length=8, max_length=12)
    name: str = Field(default="", max_length=256)
    holiday_type: str = Field(default="2")
    enabled_site_codes: List[int] = Field(default_factory=list)
    disabled_site_codes: List[int] = Field(default_factory=list)


class WiseInternalHolidaySyncRequest(BaseModel):
    date: Optional[str] = None
    name: str = Field(default="", max_length=256)
    holiday_type: str = Field(default="2")
    enabled_site_codes: List[int] = Field(default_factory=list)
    disabled_site_codes: List[int] = Field(default_factory=list)
    items: List[WiseInternalHolidaySyncItem] = Field(default_factory=list)


@router.get("/holidays")
def internal_get_wise_holidays(
    year: Optional[str] = Query(default="all"),
    refresh: bool = Query(default=False),
    _actor: str = Depends(_require_internal_api_key),
):
    if refresh:
        oracle_repo.clear_cache()
    raw_year = (year or "all").strip()
    is_all = raw_year.lower() == "all"
    if not oracle_repo.is_configured:
        return {"oracle_connected": False, "year": raw_year, "sites": [], "rows": []}

    sites_raw, rows = oracle_repo.get_holidays(year=None if is_all else raw_year)
    sites = [
        {"site_code": int(s["site_code"]), "site_name": s.get("site_name") or f"Site {s['site_code']}"}
        for s in sites_raw
        if int(s.get("site_code") or 0) > 0
    ]
    return {
        "oracle_connected": True,
        "year": "all" if is_all else raw_year,
        "sites": sites,
        "rows": rows,
    }


@router.post("/holidays/sync")
def internal_sync_wise_holidays(
    payload: WiseInternalHolidaySyncRequest,
    actor: str = Depends(_require_internal_api_key),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    eff = effective_deploy_state(settings, db)
    if eff["read_only"] or eff["test_mode"] or not eff["oracle_writes_active"]:
        raise HTTPException(
            status_code=403,
            detail=f"WISE Oracle 쓰기가 차단된 상태입니다 (mode={eff['mode']}, read_only={eff['read_only']}, test_mode={eff['test_mode']}).",
        )
    if not oracle_repo.is_configured:
        raise HTTPException(status_code=503, detail="Oracle DB 연결 정보가 설정되지 않았습니다.")

    items = list(payload.items)
    if not items and payload.date:
        items = [
            WiseInternalHolidaySyncItem(
                date=payload.date,
                name=payload.name,
                holiday_type=payload.holiday_type,
                enabled_site_codes=payload.enabled_site_codes,
                disabled_site_codes=payload.disabled_site_codes,
            )
        ]
    if not items:
        raise HTTPException(status_code=400, detail="동기화할 휴일 항목이 비어 있습니다.")

    # Inspect live Oracle state to construct accurate INSERT / UPDATE / DELETE ops
    _, live_rows = oracle_repo.get_holidays(year=None)
    live_keys = {
        (int(r["site_code"]), str(r["holiday_date"]).strip())
        for r in live_rows
        if int(r.get("site_code") or 0) > 0
    }

    changes: List[Dict[str, Any]] = []
    for item in items:
        ymd = _norm_ymd(item.date)
        htype = (item.holiday_type or "2").strip()
        if htype not in ("1", "2"):
            raise HTTPException(status_code=400, detail="holiday_type은 '1' 또는 '2'만 허용됩니다.")
        desc = (item.name or "").strip()

        enabled_set = {int(sc) for sc in item.enabled_site_codes if int(sc) > 0}
        disabled_set = {int(sc) for sc in item.disabled_site_codes if int(sc) > 0} - enabled_set

        for sc in sorted(enabled_set):
            op = "UPDATE" if (sc, ymd) in live_keys else "INSERT"
            changes.append(
                {
                    "op": op,
                    "site_code": sc,
                    "holiday_date": ymd,
                    "holiday_type": htype,
                    "holiday_desc": desc,
                    "is_deleted": False,
                }
            )
        for sc in sorted(disabled_set):
            if (sc, ymd) not in live_keys:
                continue
            changes.append(
                {
                    "op": "DELETE",
                    "site_code": sc,
                    "holiday_date": ymd,
                    "holiday_type": htype,
                    "holiday_desc": "",
                    "is_deleted": True,
                }
            )

    if not changes:
        return {"ok": True, "inserted": 0, "updated": 0, "deleted": 0, "skipped": True}

    res = oracle_repo.apply_holiday_changes(changes, actor=actor)
    db.add(
        AuditLog(
            username=actor,
            role="INTERNAL_API",
            action="INTERNAL_WISE_HOLIDAY_SYNC",
            target_type="holiday",
            target_id="wise-internal",
            status="OK",
            summary=f"내부 API WISE 휴일 동기화: 추가 {res['inserted']} · 수정 {res['updated']} · 삭제 {res['deleted']}",
        )
    )
    db.commit()
    return {"ok": True, **res}
