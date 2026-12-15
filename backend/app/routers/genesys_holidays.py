"""Genesys CfgStatTable/CfgStatDay holiday matrix, center profiles, 2-stage sync & past-day cleanup router."""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.config import get_settings
from app.db.local_db import (
    CenterHolidayProfile,
    DeployHistory,
    LocalGenesysHolidayOverride,
    SystemSetting,
    User,
    get_db,
    iso_utc,
    utcnow,
)
from app.db.oracle_repo import oracle_repo
from app.services.audit_service import write_audit_log
from app.services.runtime_mode import effective_deploy_state
from app.services.telops_holiday_client import (
    TelOpsClientError,
    TelOpsNotConfiguredError,
    telops_holiday_client,
)

router = APIRouter(prefix="/api/holidays/genesys", tags=["genesys-holidays"])

_YYYYMMDD_RE = re.compile(r"^\d{8}$")
_VALID_POLICIES = ("HOLIDAY_OFF", "ALWAYS_OPEN")
_SEED_FLAG_KEY = "genesys_profiles_seeded"


def _normalize_yyyymmdd(raw: str) -> str:
    digits = re.sub(r"[^0-9]", "", (raw or "").strip())
    if not _YYYYMMDD_RE.match(digits):
        raise HTTPException(status_code=400, detail="날짜는 YYYY-MM-DD 또는 YYYYMMDD 형식이어야 합니다.")
    try:
        datetime.strptime(digits, "%Y%m%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="유효하지 않은 달력 날짜입니다.")
    return digits


def _normalize_policy(raw: Optional[str]) -> str:
    val = (raw or "HOLIDAY_OFF").strip().upper()
    if val not in _VALID_POLICIES:
        raise HTTPException(status_code=400, detail="기본 정책은 HOLIDAY_OFF 또는 ALWAYS_OPEN만 허용됩니다.")
    return val


def _suggest_stat_table_name(center_name: str) -> str:
    cleaned = re.sub(r"[\s/\\:*?\"<>|]+", "_", (center_name or "").strip()).strip("_")
    if not cleaned:
        return ""
    up = cleaned.upper()
    if up.startswith("ST_") or up.startswith("SD_") or up.startswith("HOLIDAY_"):
        return cleaned
    return f"ST_{cleaned}"


def _is_test_stat_table(table_name: Optional[str]) -> bool:
    u = (table_name or "").strip().upper()
    return (
        u in ("ST_TEST", "SD_TEST", "HOLIDAY_TEST")
        or u.startswith("ST_TEST_")
        or u.startswith("SD_TEST_")
        or u.startswith("HOLIDAY_TEST_")
        or u.startswith("TEST_")
    )


def _is_test_stat_day_name(day_name: Optional[str]) -> bool:
    u = (day_name or "").strip().upper()
    return (
        u in ("TEST", "SD_TEST", "HOLIDAY_TEST")
        or u.startswith("TEST_")
        or u.startswith("SD_TEST_")
        or u.startswith("HOLIDAY_TEST_")
    )


def _is_stat_day_allowed_in_test_mode(day_item: Dict[str, Any]) -> bool:
    linked = [str(t or "").strip() for t in (day_item.get("linked_tables") or []) if str(t or "").strip()]
    if linked:
        return all(_is_test_stat_table(t) for t in linked)
    return _is_test_stat_day_name(day_item.get("name"))


def _norm_center_token(raw: Optional[str]) -> str:
    s = re.sub(r"^\d+\.\s*", "", (raw or "").strip())
    return re.sub(r"[\s_\-()]+", "", s).lower()


def _load_wise_sites_safe() -> List[Dict[str, Any]]:
    if not oracle_repo.is_configured:
        return []
    try:
        sites_raw, _ = oracle_repo.get_holidays(year="2026")
        return [
            {
                "site_code": int(s.get("site_code") or 0),
                "site_name": str(s.get("site_name") or "").strip(),
            }
            for s in (sites_raw or [])
            if int(s.get("site_code") or 0) > 0
        ]
    except Exception:
        return []


def _match_wise_ivr_site(
    center_name: str,
    explicit_site_code: Optional[int],
    wise_sites: List[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    if not wise_sites:
        return None
    if explicit_site_code:
        for s in wise_sites:
            if s["site_code"] == int(explicit_site_code):
                return s

    cn = _norm_center_token(center_name)
    if not cn or cn in ("테스트", "test") or "holidaytest" in cn:
        return None

    # Pass 1: exact normalized match or prefix/base split (e.g. 롯데GFR_AS -> 롯데GFR, 세종텔레콤_CCTV -> 세종텔레콤)
    cn_base = _norm_center_token((center_name or "").split("_")[0])
    for s in wise_sites:
        sn = _norm_center_token(s["site_name"])
        if not sn:
            continue
        if cn == sn or (cn_base and len(cn_base) >= 3 and cn_base == sn):
            return s

    # Pass 2: multi-site combined WISE names (split by '_' to avoid broad brand-prefix false positives
    # such as LX하우시스_영업지점견적센터 matching 8.LX하우시스SCM_AJ오토파킹)
    for s in wise_sites:
        raw_sn = re.sub(r"^\d+\.\s*", "", s["site_name"].strip())
        sn = _norm_center_token(raw_sn)
        if not sn:
            continue
        sn_tokens = {_norm_center_token(tok) for tok in raw_sn.split("_") if _norm_center_token(tok)}
        if (cn in sn_tokens) or (cn_base and len(cn_base) >= 3 and cn_base in sn_tokens):
            return s
        if len(cn) >= 4 and (cn in sn or sn in cn):
            return s
        # Special case: LX하우시스_창호SCM <-> 8.LX하우시스SCM_AJ오토파킹
        if "하우시스" in cn and "scm" in cn and "하우시스" in sn and "scm" in sn:
            return s
    return None


def _profile_to_dict(
    p: CenterHolidayProfile,
    live_tables_by_lower: Optional[Dict[str, Dict[str, Any]]] = None,
    wise_sites: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    tbl = (p.genesys_stat_table_name or "").strip()
    live_info = (live_tables_by_lower or {}).get(tbl.lower()) if tbl else None
    ivr_match = _match_wise_ivr_site(p.center_name, p.wise_site_code, wise_sites or [])
    return {
        "id": p.id,
        "center_name": p.center_name,
        "telops_center_code": p.telops_center_code,
        "wise_site_code": p.wise_site_code,
        "genesys_stat_table_name": tbl or None,
        "default_holiday_policy": p.default_holiday_policy or "HOLIDAY_OFF",
        "has_ap": bool(p.has_ap),
        "ap_url": p.ap_url or "",
        "location": p.location or "",
        "sort_order": int(p.sort_order or 0),
        "is_active": bool(p.is_active),
        "note": p.note or "",
        "table_exists_in_cme": bool(live_info),
        "stat_table_dbid": int(live_info["table_dbid"]) if live_info else None,
        "is_test_table": _is_test_stat_table(tbl),
        "ivr_overlap": bool(ivr_match),
        "ivr_site_code": ivr_match["site_code"] if ivr_match else None,
        "ivr_site_name": ivr_match["site_name"] if ivr_match else None,
        "updated_by": p.updated_by,
        "updated_at": iso_utc(p.updated_at),
    }


def _seed_profiles_from_telops(db: Session, actor: str, only_if_empty: bool = False) -> Dict[str, Any]:
    """Pull all Config Manager (cm_customers) centers (plus any existing CME SpecialDayTables) from TelOps without overwriting user edits."""
    if only_if_empty:
        seeded = db.query(SystemSetting).filter(SystemSetting.key == _SEED_FLAG_KEY).first()
        if seeded or db.query(CenterHolidayProfile).count() > 0:
            return {"seeded": False, "added": 0, "skipped": 0}

    if not telops_holiday_client.is_configured:
        return {"seeded": False, "added": 0, "skipped": 0, "noop": True}

    try:
        ap_resp = telops_holiday_client.list_centers(ap_only=False, actor=actor)
    except TelOpsClientError:
        if only_if_empty:
            return {"seeded": False, "added": 0, "skipped": 0, "error": True}
        raise

    live_tables: List[str] = []
    try:
        hol = telops_holiday_client.get_holidays(year="all", actor=actor)
        live_tables = list(hol.get("stat_table_names") or [])
    except TelOpsClientError:
        live_tables = []

    existing_rows = db.query(CenterHolidayProfile).all()
    existing_codes = {(r.telops_center_code or "").strip().lower() for r in existing_rows if r.telops_center_code}
    existing_names = {(r.center_name or "").strip().lower() for r in existing_rows if r.center_name}
    existing_tables = {(r.genesys_stat_table_name or "").strip().lower() for r in existing_rows if r.genesys_stat_table_name}

    live_tables_by_lower = {t.strip().lower(): t.strip() for t in live_tables if t and t.strip()}
    next_order = max((int(r.sort_order or 0) for r in existing_rows if int(r.sort_order or 0) < 9000), default=0) + 1

    added = 0
    skipped = 0
    for c in ap_resp.get("centers") or []:
        code = (c.get("center_code") or "").strip()
        name = (c.get("center_name") or code).strip()
        if not name:
            continue
        if code.lower() in existing_codes or name.lower() in existing_names:
            skipped += 1
            continue
        suggested = _suggest_stat_table_name(name)
        matched_live = live_tables_by_lower.get(suggested.lower())
        tbl_name = matched_live or suggested
        prof = CenterHolidayProfile(
            center_name=name,
            telops_center_code=code or name,
            wise_site_code=None,
            genesys_stat_table_name=tbl_name,
            default_holiday_policy="HOLIDAY_OFF",
            has_ap=bool(c.get("has_ap", False)),
            ap_url=(c.get("ap_url") or "")[:320],
            location=(c.get("location") or "")[:120],
            sort_order=next_order,
            is_active=True,
            note=(c.get("note") or "")[:512],
            created_by=actor,
            updated_by=actor,
        )
        db.add(prof)
        next_order += 1
        added += 1
        existing_codes.add((code or name).lower())
        existing_names.add(name.lower())
        if tbl_name:
            existing_tables.add(tbl_name.lower())

    # Also surface any live CME SpecialDayTable not yet mapped (e.g., HOLIDAY_TEST)
    for t_low, t_name in live_tables_by_lower.items():
        if t_low in existing_tables:
            continue
        is_test = _is_test_stat_table(t_name)
        disp_name = f"테스트 ({t_name})" if is_test else t_name
        prof = CenterHolidayProfile(
            center_name=disp_name,
            telops_center_code=None,
            wise_site_code=None,
            genesys_stat_table_name=t_name,
            default_holiday_policy="ALWAYS_OPEN" if is_test else "HOLIDAY_OFF",
            has_ap=False,
            ap_url="",
            location="CME" if not is_test else "TEST",
            sort_order=9999 if is_test else next_order,
            is_active=True,
            note="Genesys CME 기존 StatTable 자동 감지" if not is_test else "테스트 전용 CfgStatTable (기본 해제)",
            created_by=actor,
            updated_by=actor,
        )
        db.add(prof)
        if not is_test:
            next_order += 1
        added += 1
        existing_tables.add(t_low)

    flag = db.query(SystemSetting).filter(SystemSetting.key == _SEED_FLAG_KEY).first()
    if not flag:
        db.add(SystemSetting(key=_SEED_FLAG_KEY, value="true", updated_by=actor))
    db.commit()
    return {"seeded": True, "added": added, "skipped": skipped}


# -------------------- Request Schemas --------------------


class CenterProfileCreateRequest(BaseModel):
    center_name: str = Field(..., min_length=1, max_length=160)
    telops_center_code: Optional[str] = Field(default=None, max_length=160)
    wise_site_code: Optional[int] = Field(default=None, ge=1)
    genesys_stat_table_name: Optional[str] = Field(default=None, max_length=160)
    default_holiday_policy: str = Field(default="HOLIDAY_OFF")
    has_ap: bool = False
    ap_url: str = Field(default="", max_length=320)
    location: str = Field(default="", max_length=120)
    sort_order: Optional[int] = None
    is_active: bool = True
    note: str = Field(default="", max_length=512)


class CenterProfileUpdateRequest(BaseModel):
    center_name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    telops_center_code: Optional[str] = Field(default=None, max_length=160)
    wise_site_code: Optional[int] = Field(default=None)
    genesys_stat_table_name: Optional[str] = Field(default=None, max_length=160)
    default_holiday_policy: Optional[str] = None
    has_ap: Optional[bool] = None
    ap_url: Optional[str] = Field(default=None, max_length=320)
    location: Optional[str] = Field(default=None, max_length=120)
    sort_order: Optional[int] = None
    is_active: Optional[bool] = None
    note: Optional[str] = Field(default=None, max_length=512)


class CenterProfileBulkActiveRequest(BaseModel):
    is_active: bool
    profile_ids: Optional[List[int]] = None
    target: Optional[str] = None  # "ivr_overlap" | None


class GenesysLocalCellRequest(BaseModel):
    profile_id: int = Field(..., ge=1)
    holiday_date: str = Field(..., min_length=8, max_length=12)
    holiday_desc: str = Field(default="", max_length=256)
    delete: bool = False


class GenesysLocalBulkRequest(BaseModel):
    holiday_date: str = Field(..., min_length=8, max_length=12)
    end_date: Optional[str] = Field(default=None, min_length=8, max_length=12)
    holiday_desc: str = Field(default="", max_length=256)
    profile_ids: List[int] = Field(..., min_length=1)


class GenesysSyncPreflightRequest(BaseModel):
    year: Optional[str] = None


class GenesysSyncExecuteRequest(BaseModel):
    year: Optional[str] = None
    memo: str = Field(default="", max_length=512)
    confirm_text: str = Field(..., min_length=1, max_length=64)
    auto_create_missing_tables: bool = True
    only_change_keys: Optional[List[str]] = None  # ["{profile_id}:{YYYYMMDD}", ...] for Retry


class GenesysCleanupConfigRequest(BaseModel):
    enabled: bool = False
    retention_days: int = Field(default=365, ge=1, le=3650)


class GenesysCleanupExecuteRequest(BaseModel):
    older_than_days: Optional[int] = Field(default=None, ge=1, le=3650)
    dry_run: bool = True
    confirm_text: str = Field(default="", max_length=64)


class GenesysStatDayCreateRequest(BaseModel):
    date: str = Field(..., min_length=8, max_length=12)
    desc: str = Field(default="", max_length=256)
    name: str = Field(default="", max_length=160)
    enabled: bool = True


class GenesysStatDayUpdateRequest(BaseModel):
    date: Optional[str] = Field(default=None, min_length=8, max_length=12)
    desc: Optional[str] = Field(default=None, max_length=256)
    name: Optional[str] = Field(default=None, max_length=160)
    enabled: Optional[bool] = None


# -------------------- Matrix & Profiles --------------------


@router.get("/matrix")
def genesys_holiday_matrix(
    year: Optional[str] = Query(default="all"),
    refresh: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    raw_year = (year or "all").strip()
    is_all_years = raw_year.lower() == "all"
    target_year = "all" if is_all_years else raw_year

    # First-time automatic AP center seed (never overwrites subsequent user edits)
    _seed_profiles_from_telops(db, actor=user.username, only_if_empty=True)

    all_profiles = (
        db.query(CenterHolidayProfile)
        .order_by(CenterHolidayProfile.sort_order.asc(), CenterHolidayProfile.center_name.asc(), CenterHolidayProfile.id.asc())
        .all()
    )
    active_profiles = [p for p in all_profiles if p.is_active]
    active_id_set = {p.id for p in active_profiles}
    wise_sites = _load_wise_sites_safe()

    telops_error = ""
    if telops_holiday_client.is_configured:
        try:
            hol = telops_holiday_client.get_holidays(year=target_year, actor=user.username)
        except TelOpsClientError as exc:
            telops_error = str(exc)
            hol = {
                "connected": False,
                "noop": False,
                "year": target_year,
                "available_years": [],
                "tables": [],
                "all_stat_days": [],
                "stat_table_names": [],
                "message": telops_error,
            }
    else:
        hol = telops_holiday_client.get_holidays(year=target_year, actor=user.username)

    live_tables_by_lower: Dict[str, Dict[str, Any]] = {}
    for t in hol.get("tables") or []:
        tname = (t.get("table_name") or "").strip()
        if tname:
            live_tables_by_lower[tname.lower()] = t

    available_years = list(hol.get("available_years") or [])
    local_all = db.query(LocalGenesysHolidayOverride).filter(LocalGenesysHolidayOverride.is_deleted.is_(False)).all()
    for ov in local_all:
        y = (ov.holiday_date or "")[:4]
        if y and y not in available_years:
            available_years.append(y)
    if not is_all_years and target_year not in available_years:
        available_years.append(target_year)
    available_years.sort(reverse=True)

    # Map live CME holidays across all listed profiles (disabled ones remain visible read-only/locked)
    by_date: Dict[str, Dict[str, Any]] = {}
    profile_by_id = {p.id: p for p in all_profiles}

    for p in all_profiles:
        tbl_name = (p.genesys_stat_table_name or "").strip()
        if not tbl_name:
            continue
        t_info = live_tables_by_lower.get(tbl_name.lower())
        if not t_info:
            continue
        for day in t_info.get("days") or []:
            d = str(day.get("date") or "").strip()
            if not d:
                continue
            entry = by_date.setdefault(
                d,
                {
                    "date": d,
                    "formatted_date": f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else d,
                    "cells": {},
                },
            )
            entry["cells"][str(p.id)] = {
                "desc": (day.get("desc") or "").strip(),
                "stat_day_dbid": day.get("dbid"),
                "stat_day_name": day.get("name") or "",
                "state": day.get("state") or "",
                "is_local": False,
                "local_op": None,
            }

    # Overlay local staged overrides ONLY for active profiles (disabled centers are completely locked)
    ov_q = db.query(LocalGenesysHolidayOverride)
    if not is_all_years:
        ov_q = ov_q.filter(LocalGenesysHolidayOverride.holiday_date.like(f"{target_year}%"))
    local_rows = ov_q.all()
    local_change_count = 0
    for ov in local_rows:
        if ov.profile_id not in active_id_set:
            continue
        d = (ov.holiday_date or "").strip()
        if not d:
            continue
        pid_str = str(ov.profile_id)
        if ov.is_deleted:
            if d in by_date and pid_str in by_date[d]["cells"]:
                by_date[d]["cells"].pop(pid_str, None)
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
            prev_cell = entry["cells"].get(pid_str)
            entry["cells"][pid_str] = {
                "desc": (ov.holiday_desc or "").strip(),
                "stat_day_dbid": prev_cell.get("stat_day_dbid") if prev_cell else None,
                "stat_day_name": prev_cell.get("stat_day_name") if prev_cell else "",
                "state": "STAGED",
                "is_local": True,
                "local_op": "UPDATE" if prev_cell else "ADD",
            }

    # Total pending local changes across all years for ACTIVE profiles only
    total_local_pending = (
        db.query(LocalGenesysHolidayOverride)
        .filter(LocalGenesysHolidayOverride.profile_id.in_(active_id_set))
        .count()
        if active_id_set
        else 0
    )

    dates_list: List[Dict[str, Any]] = []
    for d in sorted(by_date.keys(), reverse=True):
        item = by_date[d]
        if not item["cells"]:
            continue
        descs = sorted({c["desc"] for c in item["cells"].values() if c.get("desc")})
        dates_list.append(
            {
                "date": item["date"],
                "formatted_date": item["formatted_date"],
                "summary_desc": " / ".join(descs)[:120],
                "present_count": len(item["cells"]),
                "cells": item["cells"],
            }
        )

    return {
        "telops_connected": bool(hol.get("connected")),
        "noop_mode": bool(hol.get("noop")),
        "year": target_year,
        "available_years": available_years,
        "profile_count": len(active_profiles),
        "disabled_profile_count": len(all_profiles) - len(active_profiles),
        "all_profile_count": len(all_profiles),
        "date_count": len(dates_list),
        "local_change_count": local_change_count,
        "total_local_pending": total_local_pending,
        "live_stat_tables": list(hol.get("stat_table_names") or []),
        "profiles": [_profile_to_dict(p, live_tables_by_lower, wise_sites) for p in all_profiles],
        "dates": dates_list,
        "message": telops_error or hol.get("message") or "",
    }


@router.get("/profiles")
def list_center_profiles(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _seed_profiles_from_telops(db, actor=user.username, only_if_empty=True)

    all_profiles = (
        db.query(CenterHolidayProfile)
        .order_by(CenterHolidayProfile.sort_order.asc(), CenterHolidayProfile.center_name.asc(), CenterHolidayProfile.id.asc())
        .all()
    )
    telops_centers: List[Dict[str, Any]] = []
    live_tables_by_lower: Dict[str, Dict[str, Any]] = {}
    live_stat_tables: List[Dict[str, Any]] = []
    telops_connected = False
    if telops_holiday_client.is_configured:
        try:
            c_res = telops_holiday_client.list_centers(ap_only=False, actor=user.username)
            telops_centers = c_res.get("centers") or []
            telops_connected = True
        except TelOpsClientError:
            telops_connected = False
        try:
            live_stat_tables = telops_holiday_client.list_stat_tables(actor=user.username)
            for t in live_stat_tables:
                name = (t.get("name") or "").strip()
                if name:
                    live_tables_by_lower[name.lower()] = {"table_dbid": t.get("dbid", 0), "table_name": name}
        except TelOpsClientError:
            live_stat_tables = []

    wise_sites = _load_wise_sites_safe()
    return {
        "telops_connected": telops_connected,
        "noop_mode": not telops_holiday_client.is_configured,
        "total": len(all_profiles),
        "profiles": [_profile_to_dict(p, live_tables_by_lower, wise_sites) for p in all_profiles],
        "telops_centers": telops_centers,
        "live_stat_tables": live_stat_tables,
    }


@router.post("/profiles")
def create_center_profile(
    payload: CenterProfileCreateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    cname = payload.center_name.strip()
    if not cname:
        raise HTTPException(status_code=400, detail="센터명을 입력하세요.")
    policy = _normalize_policy(payload.default_holiday_policy)
    tbl = (payload.genesys_stat_table_name or "").strip() or _suggest_stat_table_name(cname)

    if tbl:
        dup = (
            db.query(CenterHolidayProfile)
            .filter(CenterHolidayProfile.genesys_stat_table_name.ilike(tbl))
            .first()
        )
        if dup:
            raise HTTPException(
                status_code=409,
                detail=f"CfgStatTable '{tbl}' 은(는) 이미 '{dup.center_name}' 센터에 매핑되어 있습니다.",
            )

    existing_max = db.query(CenterHolidayProfile).count()
    prof = CenterHolidayProfile(
        center_name=cname,
        telops_center_code=(payload.telops_center_code or "").strip() or None,
        wise_site_code=payload.wise_site_code,
        genesys_stat_table_name=tbl or None,
        default_holiday_policy=policy,
        has_ap=bool(payload.has_ap),
        ap_url=(payload.ap_url or "").strip()[:320],
        location=(payload.location or "").strip()[:120],
        sort_order=payload.sort_order if payload.sort_order is not None else (existing_max + 1),
        is_active=bool(payload.is_active),
        note=(payload.note or "").strip()[:512],
        created_by=user.username,
        updated_by=user.username,
    )
    db.add(prof)
    db.commit()
    db.refresh(prof)

    write_audit_log(
        db,
        user=user,
        action="GENESYS_PROFILE_CREATE",
        target_type="center_holiday_profile",
        target_id=str(prof.id),
        summary=f"Genesys 휴일 센터 추가: {prof.center_name} (Table={prof.genesys_stat_table_name or '-'}, 정책={prof.default_holiday_policy})",
        client_ip=request.client.host if request.client else None,
    )
    return _profile_to_dict(prof)


@router.put("/profiles/{profile_id}")
def update_center_profile(
    profile_id: int,
    payload: CenterProfileUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    prof = db.query(CenterHolidayProfile).filter(CenterHolidayProfile.id == profile_id).first()
    if not prof:
        raise HTTPException(status_code=404, detail="센터 프로필을 찾을 수 없습니다.")

    if payload.center_name is not None:
        cname = payload.center_name.strip()
        if not cname:
            raise HTTPException(status_code=400, detail="센터명은 비어 있을 수 없습니다.")
        prof.center_name = cname
    if payload.telops_center_code is not None:
        prof.telops_center_code = payload.telops_center_code.strip() or None
    if payload.wise_site_code is not None:
        prof.wise_site_code = payload.wise_site_code if payload.wise_site_code > 0 else None
    if payload.genesys_stat_table_name is not None:
        tbl = payload.genesys_stat_table_name.strip()
        if tbl:
            dup = (
                db.query(CenterHolidayProfile)
                .filter(
                    CenterHolidayProfile.id != profile_id,
                    CenterHolidayProfile.genesys_stat_table_name.ilike(tbl),
                )
                .first()
            )
            if dup:
                raise HTTPException(
                    status_code=409,
                    detail=f"CfgStatTable '{tbl}' 은(는) 이미 '{dup.center_name}' 센터에 매핑되어 있습니다.",
                )
        prof.genesys_stat_table_name = tbl or None
    if payload.default_holiday_policy is not None:
        prof.default_holiday_policy = _normalize_policy(payload.default_holiday_policy)
    if payload.has_ap is not None:
        prof.has_ap = bool(payload.has_ap)
    if payload.ap_url is not None:
        prof.ap_url = payload.ap_url.strip()[:320]
    if payload.location is not None:
        prof.location = payload.location.strip()[:120]
    if payload.sort_order is not None:
        prof.sort_order = int(payload.sort_order)
    was_active = bool(prof.is_active)
    if payload.is_active is not None:
        prof.is_active = bool(payload.is_active)
    if payload.note is not None:
        prof.note = payload.note.strip()[:512]
    prof.updated_by = user.username
    prof.updated_at = utcnow()
    cleared_pending = 0
    if was_active and not prof.is_active:
        cleared_pending = (
            db.query(LocalGenesysHolidayOverride)
            .filter(LocalGenesysHolidayOverride.profile_id == prof.id)
            .delete()
        )
    db.commit()
    db.refresh(prof)

    write_audit_log(
        db,
        user=user,
        action="GENESYS_PROFILE_UPDATE",
        target_type="center_holiday_profile",
        target_id=str(prof.id),
        summary=f"Genesys 휴일 센터 수정: {prof.center_name} (Table={prof.genesys_stat_table_name or '-'}, 정책={prof.default_holiday_policy}, 활성={prof.is_active})",
        client_ip=request.client.host if request.client else None,
    )
    out = _profile_to_dict(prof, wise_sites=_load_wise_sites_safe())
    out["cleared_pending_count"] = cleared_pending
    return out


@router.post("/profiles/bulk-active")
def bulk_toggle_center_profiles_active(
    payload: CenterProfileBulkActiveRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    """Bulk enable or disable Genesys holiday profiles (e.g., disable all IVR-overlapping centers in 1 click)."""
    wise_sites = _load_wise_sites_safe()
    all_profiles = db.query(CenterHolidayProfile).all()

    targets: List[CenterHolidayProfile] = []
    if (payload.target or "").strip().lower() == "ivr_overlap":
        for p in all_profiles:
            if _match_wise_ivr_site(p.center_name, p.wise_site_code, wise_sites):
                targets.append(p)
    elif payload.profile_ids:
        id_set = {int(pid) for pid in payload.profile_ids if int(pid) > 0}
        targets = [p for p in all_profiles if p.id in id_set]
    else:
        raise HTTPException(status_code=400, detail="대상 센터 목록 또는 target='ivr_overlap'을 지정하세요.")

    updated_count = 0
    cleared_pending = 0
    disabled_ids: List[int] = []
    for p in targets:
        if bool(p.is_active) != bool(payload.is_active):
            p.is_active = bool(payload.is_active)
            p.updated_by = user.username
            p.updated_at = utcnow()
            updated_count += 1
        if not payload.is_active:
            disabled_ids.append(p.id)

    if disabled_ids:
        cleared_pending = (
            db.query(LocalGenesysHolidayOverride)
            .filter(LocalGenesysHolidayOverride.profile_id.in_(disabled_ids))
            .delete(synchronize_session=False)
        )
    db.commit()

    action_label = "일괄 활성화" if payload.is_active else "일괄 비활성화"
    scope_label = "IVR 중복 센터" if (payload.target or "").strip().lower() == "ivr_overlap" else f"선택 {len(targets)}개 센터"
    write_audit_log(
        db,
        user=user,
        action="GENESYS_PROFILE_BULK_ACTIVE",
        target_type="center_holiday_profile",
        target_id=payload.target or "selected",
        summary=f"Genesys 휴일 {scope_label} {action_label}: 변경 {updated_count}개 (미반영 대기 정리 {cleared_pending}건)",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "matched_count": len(targets),
        "updated_count": updated_count,
        "cleared_pending_count": cleared_pending,
        "is_active": bool(payload.is_active),
    }


@router.delete("/profiles/{profile_id}")
def delete_center_profile(
    profile_id: int,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    prof = db.query(CenterHolidayProfile).filter(CenterHolidayProfile.id == profile_id).first()
    if not prof:
        raise HTTPException(status_code=404, detail="센터 프로필을 찾을 수 없습니다.")
    cname = prof.center_name
    db.query(LocalGenesysHolidayOverride).filter(LocalGenesysHolidayOverride.profile_id == profile_id).delete()
    db.delete(prof)
    db.commit()

    write_audit_log(
        db,
        user=user,
        action="GENESYS_PROFILE_DELETE",
        target_type="center_holiday_profile",
        target_id=str(profile_id),
        summary=f"Genesys 휴일 센터 프로필 삭제: {cname}",
        client_ip=request.client.host if request.client else None,
    )
    return {"ok": True, "id": profile_id}


@router.post("/profiles/sync-ap")
def sync_ap_profiles_from_telops(
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = _seed_profiles_from_telops(db, actor=user.username, only_if_empty=False)
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    write_audit_log(
        db,
        user=user,
        action="GENESYS_PROFILE_SYNC_CENTERS",
        target_type="center_holiday_profile",
        target_id="telops-dialplan",
        summary=f"TelOps 선번장 센터 동기화: 신규 추가 {res.get('added', 0)}개 · 기존 유지 {res.get('skipped', 0)}개",
        client_ip=request.client.host if request.client else None,
    )
    return {"ok": True, **res}


# -------------------- 2-Stage Local Staging (Cell & Bulk) --------------------


@router.put("/local/cell")
def upsert_genesys_local_cell(
    payload: GenesysLocalCellRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    prof = db.query(CenterHolidayProfile).filter(CenterHolidayProfile.id == payload.profile_id).first()
    if not prof:
        raise HTTPException(status_code=404, detail="센터 프로필을 찾을 수 없습니다.")
    if not prof.is_active:
        raise HTTPException(
            status_code=400,
            detail=f"'{prof.center_name}' 센터는 비활성화 상태여서 휴일을 등록/편집할 수 없습니다. 센터 관리에서 활성화 후 진행하세요.",
        )
    ymd = _normalize_yyyymmdd(payload.holiday_date)
    desc = payload.holiday_desc.strip()

    row = (
        db.query(LocalGenesysHolidayOverride)
        .filter(
            LocalGenesysHolidayOverride.profile_id == payload.profile_id,
            LocalGenesysHolidayOverride.holiday_date == ymd,
        )
        .first()
    )

    exists_in_cme = True
    if payload.delete and telops_holiday_client.is_configured and prof.genesys_stat_table_name:
        try:
            hol = telops_holiday_client.get_holidays(year=ymd[:4], actor=user.username)
            tbl_low = prof.genesys_stat_table_name.strip().lower()
            exists_in_cme = any(
                (t.get("table_name") or "").strip().lower() == tbl_low
                and any(str(d.get("date") or "").strip() == ymd for d in (t.get("days") or []))
                for t in (hol.get("tables") or [])
            )
        except TelOpsClientError:
            exists_in_cme = True

    if payload.delete and not exists_in_cme:
        if row is not None:
            db.delete(row)
    elif not row:
        db.add(
            LocalGenesysHolidayOverride(
                profile_id=payload.profile_id,
                holiday_date=ymd,
                holiday_desc=desc,
                is_deleted=bool(payload.delete),
                updated_by=user.username,
            )
        )
    else:
        row.holiday_desc = desc
        row.is_deleted = bool(payload.delete)
        row.updated_by = user.username
        row.updated_at = utcnow()
    db.commit()

    action = "GENESYS_HOLIDAY_LOCAL_DELETE" if payload.delete else "GENESYS_HOLIDAY_LOCAL_EDIT"
    summary = (
        f"Genesys 휴일 로컬 삭제: {prof.center_name} · {ymd}"
        if payload.delete
        else f"Genesys 휴일 로컬 수정: {prof.center_name} · {ymd} ({desc or '-'})"
    )
    write_audit_log(
        db,
        user=user,
        action=action,
        target_type="genesys_holiday",
        target_id=f"{prof.id}:{ymd}",
        summary=summary,
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "profile_id": prof.id,
        "holiday_date": ymd,
        "holiday_desc": desc,
        "deleted": bool(payload.delete),
    }


@router.post("/local/bulk")
def bulk_upsert_genesys_local_holidays(
    payload: GenesysLocalBulkRequest,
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

    unique_ids = sorted({int(pid) for pid in payload.profile_ids if int(pid) > 0})
    valid_profiles = (
        db.query(CenterHolidayProfile)
        .filter(
            CenterHolidayProfile.id.in_(unique_ids),
            CenterHolidayProfile.is_active.is_(True),
        )
        .all()
    )
    valid_ids = [p.id for p in valid_profiles]
    if not valid_ids:
        raise HTTPException(status_code=400, detail="적용할 활성 센터를 1개 이상 선택하세요. (비활성화된 센터는 제외됩니다)")

    target_dates = [(start_dt + timedelta(days=i)).strftime("%Y%m%d") for i in range(day_span)]
    desc = payload.holiday_desc.strip()

    existing = {
        (int(r.profile_id), str(r.holiday_date)): r
        for r in db.query(LocalGenesysHolidayOverride)
        .filter(
            LocalGenesysHolidayOverride.holiday_date.in_(target_dates),
            LocalGenesysHolidayOverride.profile_id.in_(valid_ids),
        )
        .all()
    }
    for ymd in target_dates:
        for pid in valid_ids:
            row = existing.get((pid, ymd))
            if not row:
                db.add(
                    LocalGenesysHolidayOverride(
                        profile_id=pid,
                        holiday_date=ymd,
                        holiday_desc=desc,
                        is_deleted=False,
                        updated_by=user.username,
                    )
                )
            else:
                row.holiday_desc = desc
                row.is_deleted = False
                row.updated_by = user.username
                row.updated_at = utcnow()
    db.commit()

    range_label = f"{start_ymd}~{end_ymd} ({day_span}일)" if day_span > 1 else start_ymd
    write_audit_log(
        db,
        user=user,
        action="GENESYS_HOLIDAY_LOCAL_BULK",
        target_type="genesys_holiday",
        target_id=f"{start_ymd}-{end_ymd}" if day_span > 1 else start_ymd,
        summary=f"Genesys 휴일 일괄 등록(스테이징): {range_label} ({desc or '-'}) · {len(valid_ids)}개 센터",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "holiday_date": start_ymd,
        "end_date": end_ymd,
        "date_count": day_span,
        "dates": target_dates,
        "applied_count": len(valid_ids),
        "total_cells": day_span * len(valid_ids),
    }


@router.delete("/local/pending")
def discard_all_genesys_local_holidays(
    request: Request,
    year: Optional[str] = Query(default=None),
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    """Discard staged local Genesys holiday changes before CME sync (zero CME writes)."""
    norm_year = None if (not year or year.strip().lower() == "all") else year.strip()
    q = db.query(LocalGenesysHolidayOverride)
    if norm_year:
        q = q.filter(LocalGenesysHolidayOverride.holiday_date.like(f"{norm_year}%"))
    deleted_count = q.delete(synchronize_session=False)
    db.commit()

    write_audit_log(
        db,
        user=user,
        action="GENESYS_HOLIDAY_LOCAL_DISCARD_ALL",
        target_type="genesys_holiday",
        target_id=f"pending:{norm_year or 'ALL'}",
        summary=f"Genesys 휴일 미반영 로컬 변경점 전체 취소 ({norm_year or '전체'}): {deleted_count}건 삭제",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "ok": True,
        "year": norm_year or "all",
        "deleted_count": int(deleted_count),
    }


# -------------------- 2-Stage Genesys CME Sync (Preflight + Execute / Partial Retry) --------------------


def _build_genesys_preflight(db: Session, year: Optional[str], user: User) -> Dict[str, Any]:
    settings = get_settings()
    norm_year = None if (not year or year.strip().lower() == "all") else year.strip()
    q = db.query(LocalGenesysHolidayOverride)
    if norm_year:
        q = q.filter(LocalGenesysHolidayOverride.holiday_date.like(f"{norm_year}%"))
    rows = q.order_by(LocalGenesysHolidayOverride.holiday_date.asc(), LocalGenesysHolidayOverride.profile_id.asc()).all()

    profiles = {p.id: p for p in db.query(CenterHolidayProfile).all()}

    live_tables: Dict[str, Dict[str, Any]] = {}
    live_days_by_table: Dict[str, Dict[str, Dict[str, Any]]] = {}
    telops_connected = False
    telops_error = ""
    if telops_holiday_client.is_configured:
        try:
            hol = telops_holiday_client.get_holidays(year=norm_year or "all", actor=user.username)
            telops_connected = bool(hol.get("connected"))
            if not telops_connected:
                telops_error = hol.get("message") or "Genesys Config Server 미연결"
            for t in hol.get("tables") or []:
                tlow = (t.get("table_name") or "").strip().lower()
                if not tlow:
                    continue
                live_tables[tlow] = t
                live_days_by_table[tlow] = {
                    str(d.get("date") or "").strip(): d for d in (t.get("days") or []) if d.get("date")
                }
        except TelOpsClientError as exc:
            telops_error = str(exc)

    changes: List[Dict[str, Any]] = []
    counts = {"ADD": 0, "UPDATE": 0, "REMOVE": 0}
    unmapped_profiles: List[str] = []
    has_prod_table = False

    for ov in rows:
        prof = profiles.get(ov.profile_id)
        if not prof or not prof.is_active:
            continue
        tbl_name = (prof.genesys_stat_table_name or "").strip()
        if not tbl_name:
            unmapped_profiles.append(prof.center_name)
            continue
        tlow = tbl_name.lower()
        table_exists = tlow in live_tables
        existing_day = live_days_by_table.get(tlow, {}).get(ov.holiday_date)

        if ov.is_deleted:
            if not existing_day:
                continue
            op = "REMOVE"
        else:
            op = "UPDATE" if existing_day else "ADD"

        if not _is_test_stat_table(tbl_name):
            has_prod_table = True

        counts[op] += 1
        changes.append(
            {
                "change_key": f"{prof.id}:{ov.holiday_date}",
                "op": op,
                "profile_id": prof.id,
                "center_name": prof.center_name,
                "stat_table_name": tbl_name,
                "table_exists_in_cme": table_exists,
                "will_create_table": (not table_exists) and (not ov.is_deleted),
                "is_test_table": _is_test_stat_table(tbl_name),
                "holiday_date": ov.holiday_date,
                "holiday_desc": ov.holiday_desc,
                "is_deleted": bool(ov.is_deleted),
                "before": existing_day,
            }
        )

    eff = effective_deploy_state(settings, db)
    block_reasons: List[str] = []
    if not changes:
        block_reasons.append("Genesys CME에 반영할 로컬 휴일 변경사항이 없습니다.")
    if unmapped_profiles:
        block_reasons.append(f"CfgStatTable 이름이 비어있는 센터가 있습니다: {', '.join(sorted(set(unmapped_profiles))[:5])}")
    if user.role != "ADMIN":
        block_reasons.append("Genesys CME 휴일 반영은 ADMIN 권한만 실행할 수 있습니다.")
    if eff["read_only"]:
        block_reasons.append("WISE_READ_ONLY=true (전역 읽기 전용 잠금)")
    elif eff["test_mode"] and has_prod_table:
        block_reasons.append(
            "테스트 모드가 켜져 있어 HOLIDAY_TEST 외 운영 센터 CfgStatTable 반영이 차단되어 있습니다. (시스템 연동 상태에서 테스트 모드 OFF 시 반영 가능)"
        )
    if not telops_holiday_client.is_configured:
        block_reasons.append("TELOPS_INTERNAL_BASE_URL이 설정되지 않아 NoOp 모드입니다.")
    elif not telops_connected:
        block_reasons.append(telops_error or "TelOps(Genesys Config Server) 연결 상태를 확인할 수 없습니다.")

    required_confirm = "테스트반영" if (eff["test_mode"] and not has_prod_table) else "Genesys반영"
    return {
        "year": norm_year or "ALL",
        "deploy_mode": eff["mode"],
        "test_mode": eff["test_mode"],
        "telops_connected": telops_connected,
        "can_execute": len(block_reasons) == 0,
        "block_reasons": block_reasons,
        "required_confirm_text": required_confirm,
        "counts": counts,
        "total_changes": len(changes),
        "new_table_count": len({c["stat_table_name"].lower() for c in changes if c["will_create_table"]}),
        "changes": changes,
    }


@router.post("/sync/preflight")
def preflight_genesys_holiday_sync(
    payload: GenesysSyncPreflightRequest,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    return _build_genesys_preflight(db, payload.year, user)


@router.post("/sync/execute")
def execute_genesys_holiday_sync(
    payload: GenesysSyncExecuteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    pf = _build_genesys_preflight(db, payload.year, user)
    if not pf["can_execute"]:
        raise HTTPException(status_code=403, detail="; ".join(pf["block_reasons"]))

    expected_confirm = pf["required_confirm_text"]
    if (payload.confirm_text or "").strip() != expected_confirm:
        raise HTTPException(status_code=400, detail=f"확인을 위해 '{expected_confirm}'을 정확히 입력하세요.")

    target_changes = list(pf["changes"])
    if payload.only_change_keys:
        allow_set = {k.strip() for k in payload.only_change_keys if k and k.strip()}
        target_changes = [c for c in target_changes if c["change_key"] in allow_set]
        if not target_changes:
            raise HTTPException(status_code=400, detail="재시도할 변경 항목이 없습니다.")

    # Group by date into TelOps sync items
    grouped: Dict[str, Dict[str, Any]] = {}
    key_by_table_date: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for ch in target_changes:
        ymd = ch["holiday_date"]
        bucket = grouped.setdefault(
            ymd,
            {
                "date": ymd,
                "name": "",
                "enabled_stat_tables": [],
                "disabled_stat_tables": [],
                "auto_create_missing_tables": bool(payload.auto_create_missing_tables),
            },
        )
        tname = ch["stat_table_name"]
        if ch["is_deleted"]:
            bucket["disabled_stat_tables"].append(tname)
        else:
            bucket["enabled_stat_tables"].append(tname)
            if ch["holiday_desc"] and not bucket["name"]:
                bucket["name"] = ch["holiday_desc"]
        key_by_table_date.setdefault((tname.lower(), ymd), []).append(ch)

    sync_items = [grouped[d] for d in sorted(grouped.keys())]

    try:
        telops_res = telops_holiday_client.sync_holidays(
            items=sync_items,
            memo=payload.memo,
            actor=user.username,
        )
    except TelOpsClientError as exc:
        write_audit_log(
            db,
            user=user,
            action="GENESYS_HOLIDAY_SYNC",
            target_type="genesys_holiday",
            target_id=f"genesys:{pf['year']}",
            status="FAILED",
            summary=f"Genesys 휴일 반영 실패: {exc}",
            client_ip=request.client.host if request.client else None,
        )
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    # Clear ONLY succeeded/skipped local overrides; keep FAILED rows staged for partial Retry!
    cleared_keys: List[str] = []
    failed_keys: List[str] = []
    enriched_results: List[Dict[str, Any]] = []

    for r in telops_res.get("results") or []:
        tlow = (r.get("table_name") or "").strip().lower()
        ymd = (r.get("date") or "").strip()
        matched_changes = key_by_table_date.get((tlow, ymd), [])
        center_names = [mc["center_name"] for mc in matched_changes]
        change_keys = [mc["change_key"] for mc in matched_changes]

        enriched = {
            **r,
            "center_name": ", ".join(center_names) if center_names else r.get("table_name", ""),
            "change_keys": change_keys,
        }
        enriched_results.append(enriched)

        if r.get("status") in ("OK", "SKIPPED"):
            for mc in matched_changes:
                ov = (
                    db.query(LocalGenesysHolidayOverride)
                    .filter(
                        LocalGenesysHolidayOverride.profile_id == mc["profile_id"],
                        LocalGenesysHolidayOverride.holiday_date == ymd,
                    )
                    .first()
                )
                if ov:
                    db.delete(ov)
                cleared_keys.append(mc["change_key"])
        else:
            failed_keys.extend(change_keys)

    status = "OK" if telops_res.get("failed", 0) == 0 else ("PARTIAL" if telops_res.get("succeeded", 0) > 0 or telops_res.get("skipped", 0) > 0 else "FAILED")

    hist = DeployHistory(
        actor=user.username,
        role=user.role,
        deploy_type="GENESYS_HOLIDAY",
        target_id=f"genesys:{pf['year']}",
        target_name=f"Genesys 휴일 {len(target_changes)}건 ({pf['year']})",
        server_codes_json="[]",
        oracle_synced=False,
        readback_verified=(status == "OK"),
        status=status,
        memo=(payload.memo or "").strip()[:512],
        detail_json=json.dumps(
            {
                "telops_result": telops_res,
                "cleared_count": len(cleared_keys),
                "failed_keys": failed_keys,
            },
            ensure_ascii=False,
        ),
        client_ip=request.client.host if request.client else None,
    )
    db.add(hist)
    db.commit()
    db.refresh(hist)

    write_audit_log(
        db,
        user=user,
        action="GENESYS_HOLIDAY_SYNC",
        target_type="genesys_holiday",
        target_id=hist.target_id,
        status=status,
        summary=(
            f"Genesys 휴일 반영 ({pf['year']}): "
            f"성공 {telops_res.get('succeeded', 0)} · 스킵 {telops_res.get('skipped', 0)} · 실패 {telops_res.get('failed', 0)}"
        ),
        diff={"memo": payload.memo, "failed_keys": failed_keys},
        client_ip=request.client.host if request.client else None,
    )

    return {
        "deploy_id": hist.id,
        "status": status,
        "ok": bool(telops_res.get("ok")),
        "partial": bool(telops_res.get("partial")),
        "total": telops_res.get("total", 0),
        "succeeded": telops_res.get("succeeded", 0),
        "skipped": telops_res.get("skipped", 0),
        "failed": telops_res.get("failed", 0),
        "cleared_count": len(cleared_keys),
        "failed_change_keys": failed_keys,
        "results": enriched_results,
    }


# -------------------- Past CfgStatDay Cleanup (Manual / Auto / N-days Config) --------------------


@router.get("/cleanup/config")
def get_genesys_cleanup_config(user: User = Depends(get_current_user)):
    try:
        return telops_holiday_client.get_cleanup_config(actor=user.username)
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@router.put("/cleanup/config")
def save_genesys_cleanup_config(
    payload: GenesysCleanupConfigRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    eff = effective_deploy_state(get_settings(), db)
    if eff["read_only"]:
        raise HTTPException(status_code=403, detail="WISE_READ_ONLY=true 상태에서는 자동 정리 설정을 변경할 수 없습니다.")
    try:
        res = telops_holiday_client.save_cleanup_config(
            enabled=payload.enabled,
            retention_days=payload.retention_days,
            actor=user.username,
        )
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    write_audit_log(
        db,
        user=user,
        action="GENESYS_HOLIDAY_CLEANUP_CONFIG",
        target_type="genesys_holiday",
        target_id="cleanup-config",
        summary=f"Genesys 과거 휴일 정리 설정: {'자동 ON' if res['enabled'] else '수동(OFF)'} · {res['retention_days']}일 경과 시 삭제",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.post("/cleanup/execute")
def execute_genesys_cleanup(
    payload: GenesysCleanupExecuteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    if not payload.dry_run:
        eff = effective_deploy_state(get_settings(), db)
        if eff["read_only"]:
            raise HTTPException(status_code=403, detail="WISE_READ_ONLY=true 상태에서는 과거 휴일을 삭제할 수 없습니다.")
        if eff["test_mode"]:
            raise HTTPException(status_code=403, detail="테스트 모드 ON 상태에서는 과거 CfgStatDay 실삭제가 차단되어 있습니다.")
        if (payload.confirm_text or "").strip() != "과거휴일삭제":
            raise HTTPException(status_code=400, detail="확인을 위해 '과거휴일삭제'를 정확히 입력하세요.")

    try:
        res = telops_holiday_client.execute_cleanup(
            older_than_days=payload.older_than_days,
            dry_run=payload.dry_run,
            actor=user.username,
        )
    except TelOpsNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    if not payload.dry_run:
        write_audit_log(
            db,
            user=user,
            action="GENESYS_HOLIDAY_CLEANUP_EXEC",
            target_type="genesys_holiday",
            target_id=f"cutoff:{res.get('cutoff_date')}",
            status="OK" if res.get("failed_count", 0) == 0 else "PARTIAL",
            summary=(
                f"Genesys 과거 StatDay 수동 정리 ({res.get('older_than_days')}일 이전 / {res.get('cutoff_date')}): "
                f"테이블 해제 {res.get('detached_table_count')} · 삭제 {res.get('deleted_day_count')} · 실패 {res.get('failed_count')}"
            ),
            client_ip=request.client.host if request.client else None,
        )
    return res


# -------------------- Raw CfgStatDay Master CRUD (View / Create / Edit / Delete) --------------------


def _assert_stat_day_test_mode_target(dbid: int, actor: str, action_label: str) -> Dict[str, Any]:
    """In deploy_test_mode=True, block edits/deletes on production-linked or non-test CfgStatDays."""
    try:
        listing = telops_holiday_client.list_stat_days(year="all", actor=actor)
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    target = next((it for it in (listing.get("items") or []) if int(it.get("dbid") or 0) == int(dbid)), None)
    if not target:
        raise HTTPException(status_code=404, detail=f"CfgStatDay(DBID={dbid})를 찾을 수 없습니다.")
    if not _is_stat_day_allowed_in_test_mode(target):
        linked = target.get("linked_tables") or []
        linked_str = f" (연결 테이블: {', '.join(linked[:4])})" if linked else ""
        raise HTTPException(
            status_code=403,
            detail=(
                f"테스트 모드가 켜져 있어 운영 Stat Day('{target.get('name')}'{linked_str})의 {action_label}이(가) 차단되어 있습니다. "
                "테스트 테이블(HOLIDAY_TEST) 전용 또는 TEST_/SD_TEST_ 이름만 허용되며, 운영 객체는 테스트 모드 OFF 후 진행하세요."
            ),
        )
    return target


@router.get("/stat-days")
def list_genesys_stat_days(
    year: Optional[str] = Query(default="all"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    eff = effective_deploy_state(get_settings(), db)
    norm_year = (year or "all").strip() or "all"
    try:
        res = telops_holiday_client.list_stat_days(year=norm_year, actor=user.username)
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    return {
        **res,
        "deploy_mode": eff["mode"],
        "test_mode": eff["test_mode"],
        "read_only": eff["read_only"],
    }


@router.post("/stat-days")
def create_genesys_stat_day(
    payload: GenesysStatDayCreateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    eff = effective_deploy_state(get_settings(), db)
    if eff["read_only"]:
        raise HTTPException(status_code=403, detail="WISE_READ_ONLY=true 상태에서는 Stat Day 원본을 생성할 수 없습니다.")
    ymd = _normalize_yyyymmdd(payload.date)
    raw_name = (payload.name or "").strip()
    if eff["test_mode"] and not _is_test_stat_day_name(raw_name):
        raise HTTPException(
            status_code=403,
            detail="테스트 모드 ON 상태에서는 이름이 'TEST_' 또는 'SD_TEST_'로 시작하는 Stat Day만 생성할 수 있습니다.",
        )
    try:
        res = telops_holiday_client.create_stat_day(
            date=ymd,
            desc=(payload.desc or "").strip(),
            name=raw_name,
            enabled=bool(payload.enabled),
            actor=user.username,
        )
    except TelOpsNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    write_audit_log(
        db,
        user=user,
        action="GENESYS_STAT_DAY_CREATE",
        target_type="genesys_stat_day",
        target_id=str(res.get("dbid") or ""),
        summary=f"Genesys StatDay 원본 생성: {res.get('name')} ({res.get('formatted_date') or ymd}, 메모={res.get('desc') or '-'})",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.put("/stat-days/{dbid}")
def update_genesys_stat_day(
    dbid: int,
    payload: GenesysStatDayUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    eff = effective_deploy_state(get_settings(), db)
    if eff["read_only"]:
        raise HTTPException(status_code=403, detail="WISE_READ_ONLY=true 상태에서는 Stat Day 원본을 수정할 수 없습니다.")
    ymd: Optional[str] = _normalize_yyyymmdd(payload.date) if payload.date is not None else None
    if eff["test_mode"]:
        _assert_stat_day_test_mode_target(dbid, user.username, "수정")
    try:
        res = telops_holiday_client.update_stat_day(
            dbid=dbid,
            date=ymd,
            desc=payload.desc.strip() if payload.desc is not None else None,
            name=payload.name.strip() if payload.name is not None else None,
            enabled=payload.enabled,
            actor=user.username,
        )
    except TelOpsNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    write_audit_log(
        db,
        user=user,
        action="GENESYS_STAT_DAY_UPDATE",
        target_type="genesys_stat_day",
        target_id=str(dbid),
        summary=f"Genesys StatDay 원본 수정: {res.get('name')} ({res.get('formatted_date')}, 메모={res.get('desc') or '-'}, 상태={res.get('state')})",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.delete("/stat-days/{dbid}")
def delete_genesys_stat_day(
    dbid: int,
    request: Request,
    confirm_text: str = Query(default=""),
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    eff = effective_deploy_state(get_settings(), db)
    if eff["read_only"]:
        raise HTTPException(status_code=403, detail="WISE_READ_ONLY=true 상태에서는 Stat Day 원본을 삭제할 수 없습니다.")
    if (confirm_text or "").strip() != "원본삭제":
        raise HTTPException(status_code=400, detail="확인을 위해 '원본삭제'를 정확히 입력하세요.")
    if eff["test_mode"]:
        _assert_stat_day_test_mode_target(dbid, user.username, "삭제")
    try:
        res = telops_holiday_client.delete_stat_day(dbid=dbid, actor=user.username)
    except TelOpsNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except TelOpsClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    detached = res.get("detached_tables") or []
    write_audit_log(
        db,
        user=user,
        action="GENESYS_STAT_DAY_DELETE",
        target_type="genesys_stat_day",
        target_id=str(dbid),
        summary=f"Genesys StatDay 원본 삭제: {res.get('name') or dbid} (숏컷 해제 테이블 {len(detached)}개: {', '.join(detached[:5]) or '-'})",
        client_ip=request.client.host if request.client else None,
    )
    return res
