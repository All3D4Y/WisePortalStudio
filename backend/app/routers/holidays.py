"""MASTER_HOLIDAY 22-site comparison matrix + local SQLite overlay CRUD & bulk-fill router."""
from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.db.local_db import IvrSiteHolidayConfig, LocalHolidayOverride, User, get_db, iso_utc, utcnow
from app.db.oracle_repo import oracle_repo
from app.services.audit_service import write_audit_log

router = APIRouter(prefix="/api/holidays", tags=["holidays"])

_YYYYMMDD_RE = re.compile(r"^\d{8}$")


def _normalize_yyyymmdd(raw: str) -> str:
    digits = re.sub(r"[^0-9]", "", (raw or "").strip())
    if not _YYYYMMDD_RE.match(digits):
        raise HTTPException(status_code=400, detail="날짜는 YYYY-MM-DD 또는 YYYYMMDD 형식이어야 합니다.")
    try:
        datetime.strptime(digits, "%Y%m%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="유효하지 않은 달력 날짜입니다.")
    return digits


def _normalize_holiday_type(raw: str) -> str:
    val = (raw or "2").strip()
    if val not in ("1", "2"):
        raise HTTPException(status_code=400, detail="휴일 유형은 '1'(공휴일) 또는 '2'(지정휴일)만 허용됩니다.")
    return val


def _type_label(htype: str) -> str:
    return "공휴일" if htype == "1" else ("지정휴일" if htype == "2" else htype)


class LocalHolidayCellRequest(BaseModel):
    site_code: int = Field(..., ge=1)
    holiday_date: str = Field(..., min_length=8, max_length=12)
    holiday_type: str = Field(default="2")
    holiday_desc: str = Field(default="", max_length=256)
    delete: bool = False


class LocalHolidayBulkRequest(BaseModel):
    holiday_date: str = Field(..., min_length=8, max_length=12)
    end_date: Optional[str] = Field(default=None, min_length=8, max_length=12)
    holiday_type: str = Field(default="2")
    holiday_desc: str = Field(default="", max_length=256)
    site_codes: List[int] = Field(..., min_length=1)


class IvrSiteConfigUpdateRequest(BaseModel):
    is_active: Optional[bool] = None
    default_holiday_policy: Optional[str] = None  # HOLIDAY_OFF | ALWAYS_OPEN
    note: Optional[str] = Field(default=None, max_length=512)


def _disabled_ivr_site_set(db: Session) -> set[int]:
    return {
        int(r.site_code)
        for r in db.query(IvrSiteHolidayConfig)
        .filter(IvrSiteHolidayConfig.is_active.is_(False))
        .all()
    }


@router.get("/matrix")
def holiday_matrix(
    year: Optional[str] = Query(default=None),
    refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if refresh:
        oracle_repo.clear_cache()
    raw_year = (year or "all").strip()
    is_all_years = raw_year.lower() == "all"
    target_year = "all" if is_all_years else raw_year
    if not oracle_repo.is_configured:
        return {
            "oracle_connected": False,
            "year": target_year,
            "sites": [],
            "dates": [],
            "message": "ORACLE_PASSWORD 설정 시 MASTER_HOLIDAY 매트릭스가 실시간 표시됩니다.",
        }

    sites_raw, rows = oracle_repo.get_holidays(year=None if is_all_years else target_year)
    available_years = list(oracle_repo.get_holiday_years() or [])
    cfg_by_site = {
        int(c.site_code): c for c in db.query(IvrSiteHolidayConfig).all()
    }
    sites = []
    for s in sites_raw:
        sc = int(s.get("site_code") or 0)
        if sc <= 0:
            continue
        cfg = cfg_by_site.get(sc)
        sites.append(
            {
                "site_code": sc,
                "site_name": s.get("site_name") or f"Site {sc}",
                "is_active": True if cfg is None else bool(cfg.is_active),
                "default_holiday_policy": (cfg.default_holiday_policy if cfg else "HOLIDAY_OFF") or "HOLIDAY_OFF",
                "note": (cfg.note if cfg else "") or "",
            }
        )
    site_codes = [s["site_code"] for s in sites]
    valid_site_set = set(site_codes)
    active_site_set = {s["site_code"] for s in sites if s["is_active"]}
    disabled_site_count = len(sites) - len(active_site_set)

    # Also surface any year present in local overrides
    local_all = db.query(LocalHolidayOverride).filter(LocalHolidayOverride.is_deleted.is_(False)).all()
    for ov in local_all:
        y = (ov.holiday_date or "")[:4]
        if y and y not in available_years:
            available_years.append(y)
    if not is_all_years and target_year not in available_years:
        available_years.append(target_year)
    available_years.sort(reverse=True)

    by_date: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        d = str(r.get("holiday_date") or "").strip()
        if not d:
            continue
        sc = int(r.get("site_code") or 0)
        if sc <= 0 or (valid_site_set and sc not in valid_site_set):
            continue
        htype = str(r.get("holiday_type") or "")
        desc = (r.get("holiday_desc") or "").strip()
        entry = by_date.setdefault(
            d,
            {
                "date": d,
                "formatted_date": f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else d,
                "cells": {},
            },
        )
        entry["cells"][str(sc)] = {
            "holiday_type": htype,  # 1=공휴일, 2=지정휴일
            "type_label": _type_label(htype),
            "desc": desc,
            "is_local": False,
        }

    # Overlay local edits / additions / soft-deletes (all years or target_year)
    local_q = db.query(LocalHolidayOverride)
    if not is_all_years:
        local_q = local_q.filter(LocalHolidayOverride.holiday_date.like(f"{target_year}%"))
    local_year_rows = local_q.all()
    local_change_count = 0
    for ov in local_year_rows:
        d = (ov.holiday_date or "").strip()
        sc = int(ov.site_code)
        if not d or sc <= 0 or (valid_site_set and sc not in valid_site_set) or sc not in active_site_set:
            continue
        if ov.is_deleted:
            if d in by_date and str(sc) in by_date[d]["cells"]:
                by_date[d]["cells"].pop(str(sc), None)
                local_change_count += 1
        else:
            local_change_count += 1
            entry = by_date.setdefault(
                d,
                {
                    "date": d,
                    "formatted_date": f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else d,
                    "cells": {},
                },
            )
            entry["cells"][str(sc)] = {
                "holiday_type": ov.holiday_type,
                "type_label": _type_label(ov.holiday_type),
                "desc": (ov.holiday_desc or "").strip(),
                "is_local": True,
            }

    dates_list: List[Dict[str, Any]] = []
    for d in sorted(by_date.keys(), reverse=True):
        item = by_date[d]
        if not item["cells"]:
            continue
        descs = sorted({c["desc"] for c in item["cells"].values() if c.get("desc")})
        present = len(item["cells"])
        missing_sites = [sc for sc in site_codes if str(sc) not in item["cells"]]
        dates_list.append(
            {
                "date": item["date"],
                "formatted_date": item["formatted_date"],
                "summary_desc": " / ".join(descs)[:120],
                "present_count": present,
                "missing_count": len(missing_sites),
                "missing_sites": missing_sites,
                "cells": item["cells"],
            }
        )

    return {
        "oracle_connected": True,
        "year": target_year,
        "available_years": available_years,
        "site_count": len(active_site_set),
        "all_site_count": len(sites),
        "disabled_site_count": disabled_site_count,
        "date_count": len(dates_list),
        "local_change_count": local_change_count,
        "sites": sites,
        "dates": dates_list,
    }


@router.put("/sites/{site_code}/config")
def update_ivr_site_config(
    site_code: int,
    payload: IvrSiteConfigUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if site_code <= 0:
        raise HTTPException(status_code=400, detail="유효하지 않은 사이트 코드입니다.")

    row = db.query(IvrSiteHolidayConfig).filter(IvrSiteHolidayConfig.site_code == site_code).first()
    was_active = True if row is None else bool(row.is_active)

    if payload.default_holiday_policy is not None:
        pol = payload.default_holiday_policy.strip().upper()
        if pol not in ("HOLIDAY_OFF", "ALWAYS_OPEN"):
            raise HTTPException(status_code=400, detail="기본 정책은 HOLIDAY_OFF 또는 ALWAYS_OPEN만 허용됩니다.")
    else:
        pol = None

    if row is None:
        row = IvrSiteHolidayConfig(
            site_code=site_code,
            is_active=True if payload.is_active is None else bool(payload.is_active),
            default_holiday_policy=pol or "HOLIDAY_OFF",
            note=(payload.note or "").strip()[:512],
            updated_by=user.username,
        )
        db.add(row)
    else:
        if payload.is_active is not None:
            row.is_active = bool(payload.is_active)
        if pol is not None:
            row.default_holiday_policy = pol
        if payload.note is not None:
            row.note = payload.note.strip()[:512]
        row.updated_by = user.username
        row.updated_at = utcnow()

    cleared_pending = 0
    if was_active and not row.is_active:
        cleared_pending = (
            db.query(LocalHolidayOverride)
            .filter(LocalHolidayOverride.site_code == site_code)
            .delete()
        )
    db.commit()
    db.refresh(row)

    write_audit_log(
        db,
        user=user,
        action="HOLIDAY_SITE_CONFIG_UPDATE",
        target_type="holiday_site",
        target_id=str(site_code),
        summary=(
            f"IVR 휴일 사이트 #{site_code} 설정 변경: "
            f"{'활성' if row.is_active else '비활성(기능중지)'} · 정책={row.default_holiday_policy}"
            + (f" · 대기정리 {cleared_pending}건" if cleared_pending else "")
        ),
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "site_code": row.site_code,
        "is_active": bool(row.is_active),
        "default_holiday_policy": row.default_holiday_policy,
        "note": row.note or "",
        "cleared_pending_count": cleared_pending,
        "updated_by": row.updated_by,
        "updated_at": iso_utc(row.updated_at),
    }


@router.put("/local/cell")
def upsert_local_holiday_cell(
    payload: LocalHolidayCellRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if payload.site_code in _disabled_ivr_site_set(db):
        raise HTTPException(
            status_code=400,
            detail=f"사이트 #{payload.site_code} 은(는) 비활성화 상태여서 휴일을 등록/편집할 수 없습니다. 사이트 관리에서 활성화 후 진행하세요.",
        )
    ymd = _normalize_yyyymmdd(payload.holiday_date)
    htype = _normalize_holiday_type(payload.holiday_type)
    desc = payload.holiday_desc.strip()

    row = (
        db.query(LocalHolidayOverride)
        .filter(
            LocalHolidayOverride.site_code == payload.site_code,
            LocalHolidayOverride.holiday_date == ymd,
        )
        .first()
    )
    exists_in_oracle = True
    if payload.delete and oracle_repo.is_configured:
        try:
            _, live_rows = oracle_repo.get_holidays(year=ymd[:4])
            exists_in_oracle = any(
                int(r.get("site_code") or 0) == payload.site_code and str(r.get("holiday_date") or "").strip() == ymd
                for r in live_rows
            )
        except Exception:
            exists_in_oracle = True

    if payload.delete and not exists_in_oracle:
        # Local-only holiday that does not exist in Oracle -> remove row directly (no phantom badge!)
        if row is not None:
            db.delete(row)
    elif not row:
        row = LocalHolidayOverride(
            site_code=payload.site_code,
            holiday_date=ymd,
            holiday_type=htype,
            holiday_desc=desc,
            is_deleted=bool(payload.delete),
            updated_by=user.username,
        )
        db.add(row)
    else:
        row.holiday_type = htype
        row.holiday_desc = desc
        row.is_deleted = bool(payload.delete)
        row.updated_by = user.username
        row.updated_at = utcnow()
    db.commit()

    action = "HOLIDAY_LOCAL_DELETE" if payload.delete else "HOLIDAY_LOCAL_EDIT"
    summary = (
        f"휴일 로컬 삭제: Site #{payload.site_code} · {ymd}"
        if payload.delete
        else f"휴일 로컬 수정: Site #{payload.site_code} · {ymd} ({_type_label(htype)}: {desc or '-'})"
    )
    write_audit_log(
        db,
        user=user,
        action=action,
        target_type="holiday",
        target_id=f"{payload.site_code}:{ymd}",
        summary=summary,
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "site_code": payload.site_code,
        "holiday_date": ymd,
        "holiday_type": htype,
        "holiday_desc": desc,
        "deleted": bool(payload.delete),
    }


@router.post("/local/bulk")
def bulk_upsert_local_holidays(
    payload: LocalHolidayBulkRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    start_ymd = _normalize_yyyymmdd(payload.holiday_date)
    end_ymd = _normalize_yyyymmdd(payload.end_date) if payload.end_date else start_ymd
    start_dt = datetime.strptime(start_ymd, "%Y%m%d")
    end_dt = datetime.strptime(end_ymd, "%Y%m%d")
    if end_dt < start_dt:
        raise HTTPException(status_code=400, detail="종료일은 시작일과 같거나 이후여야 합니다.")

    day_span = (end_dt - start_dt).days + 1
    if day_span > 62:
        raise HTTPException(status_code=400, detail="기간 일괄 등록은 1회 최대 62일까지 지원합니다.")

    target_dates = [(start_dt + timedelta(days=i)).strftime("%Y%m%d") for i in range(day_span)]
    htype = _normalize_holiday_type(payload.holiday_type)
    desc = payload.holiday_desc.strip()
    disabled_sites = _disabled_ivr_site_set(db)
    unique_sites = sorted({int(sc) for sc in payload.site_codes if int(sc) > 0 and int(sc) not in disabled_sites})
    if not unique_sites:
        raise HTTPException(status_code=400, detail="적용할 활성 사이트를 1개 이상 선택하세요. (비활성화된 사이트는 제외됩니다)")

    existing = {
        (int(r.site_code), str(r.holiday_date)): r
        for r in db.query(LocalHolidayOverride)
        .filter(
            LocalHolidayOverride.holiday_date.in_(target_dates),
            LocalHolidayOverride.site_code.in_(unique_sites),
        )
        .all()
    }
    for ymd in target_dates:
        for sc in unique_sites:
            row = existing.get((sc, ymd))
            if not row:
                db.add(
                    LocalHolidayOverride(
                        site_code=sc,
                        holiday_date=ymd,
                        holiday_type=htype,
                        holiday_desc=desc,
                        is_deleted=False,
                        updated_by=user.username,
                    )
                )
            else:
                row.holiday_type = htype
                row.holiday_desc = desc
                row.is_deleted = False
                row.updated_by = user.username
                row.updated_at = utcnow()
    db.commit()

    range_label = f"{start_ymd}~{end_ymd} ({day_span}일)" if day_span > 1 else start_ymd
    write_audit_log(
        db,
        user=user,
        action="HOLIDAY_LOCAL_BULK",
        target_type="holiday",
        target_id=f"{start_ymd}-{end_ymd}" if day_span > 1 else start_ymd,
        summary=f"휴일 일괄 등록: {range_label} ({_type_label(htype)}: {desc or '-'}) · {len(unique_sites)}개 사이트",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "holiday_date": start_ymd,
        "end_date": end_ymd,
        "date_count": day_span,
        "dates": target_dates,
        "applied_count": len(unique_sites),
        "total_cells": day_span * len(unique_sites),
        "site_codes": unique_sites,
    }


@router.delete("/local/pending")
def discard_all_local_holidays(
    request: Request,
    year: Optional[str] = Query(default=None),
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    """Discard staged local IVR holiday changes before Oracle sync (zero Oracle writes)."""
    norm_year = None if (not year or year.strip().lower() == "all") else year.strip()
    q = db.query(LocalHolidayOverride)
    if norm_year:
        q = q.filter(LocalHolidayOverride.holiday_date.like(f"{norm_year}%"))
    deleted_count = q.delete(synchronize_session=False)
    db.commit()

    write_audit_log(
        db,
        user=user,
        action="HOLIDAY_LOCAL_DISCARD_ALL",
        target_type="holiday",
        target_id=f"pending:{norm_year or 'ALL'}",
        summary=f"IVR 휴일 미반영 로컬 변경점 전체 취소 ({norm_year or '전체'}): {deleted_count}건 삭제",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "year": norm_year or "all",
        "deleted_count": int(deleted_count),
    }
