"""Read-Only MASTER_HOLIDAY 22-site comparison matrix router."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Query

from app.auth.deps import get_current_user
from app.db.local_db import User
from app.db.oracle_repo import oracle_repo

router = APIRouter(prefix="/api/holidays", tags=["holidays"])


@router.get("/matrix")
def holiday_matrix(
    year: Optional[str] = Query(default=None),
    _user: User = Depends(get_current_user),
):
    target_year = year or str(datetime.now().year)
    if not oracle_repo.is_configured:
        return {
            "oracle_connected": False,
            "year": target_year,
            "sites": [],
            "dates": [],
            "message": "ORACLE_PASSWORD 설정 시 22개 사이트 MASTER_HOLIDAY 비교 매트릭스가 실시간 표시됩니다.",
        }

    sites_raw, rows = oracle_repo.get_holidays(year=target_year)
    available_years = oracle_repo.get_holiday_years()
    sites = [
        {
            "site_code": int(s.get("site_code", 0)),
            "site_name": s.get("site_name") or f"Site {s.get('site_code')}",
        }
        for s in sites_raw
    ]
    site_codes = [s["site_code"] for s in sites]

    by_date: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        d = str(r.get("holiday_date") or "").strip()
        if not d:
            continue
        sc = int(r.get("site_code") or 0)
        htype = str(r.get("holiday_type") or "")
        desc = (r.get("holiday_desc") or "").strip()
        entry = by_date.setdefault(
            d,
            {
                "date": d,
                "formatted_date": f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else d,
                "descriptions": set(),
                "cells": {},
            },
        )
        if desc:
            entry["descriptions"].add(desc)
        entry["cells"][str(sc)] = {
            "holiday_type": htype,  # 1=공휴일, 2=지정휴일
            "type_label": "공휴일" if htype == "1" else ("지정휴일" if htype == "2" else htype),
            "desc": desc,
        }

    dates_list: List[Dict[str, Any]] = []
    for d in sorted(by_date.keys()):
        item = by_date[d]
        present = len(item["cells"])
        missing_sites = [sc for sc in site_codes if str(sc) not in item["cells"]]
        dates_list.append(
            {
                "date": item["date"],
                "formatted_date": item["formatted_date"],
                "summary_desc": " / ".join(sorted(item["descriptions"]))[:120],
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
        "site_count": len(sites),
        "date_count": len(dates_list),
        "sites": sites,
        "dates": dates_list,
    }
