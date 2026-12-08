"""Read-Only Scenario tree, visual graph, XML/VXML diff, DS GET fetch, and batch scanner router."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.db.local_db import User, get_db
from app.services.analyzer import studio_service
from app.services.audit_service import write_audit_log
from app.services.ds_client import DsProtocolError
from app.services.xml_parser import TABLEKIND_CATALOG

router = APIRouter(prefix="/api/scenarios", tags=["scenarios"])


class DsFetchRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=0, le=99999)
    server_code: int = Field(default=0, ge=0, le=255)
    force_refresh: bool = False


class BatchScanRequest(BaseModel):
    force_refresh: bool = False
    crawl_links: bool = True
    max_crawl: int = Field(default=250, ge=1, le=500)
    background: bool = False


@router.get("/tablekinds")
def list_tablekinds(_user: User = Depends(get_current_user)):
    return {
        "items": [
            {"tablekind": tk, **meta}
            for tk, meta in sorted(TABLEKIND_CATALOG.items())
        ]
    }


@router.get("/tree")
def scenario_tree(
    search: str = Query(default=""),
    _user: User = Depends(get_current_user),
):
    return studio_service.get_scenario_tree(search=search)


@router.post("/fetch-ds")
def fetch_scenario_from_ds(
    payload: DsFetchRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Strictly READ-ONLY DS GET of `<site>-<scenario>.xml` and `.vxml`."""
    try:
        data = studio_service.load_scenario(
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            force_refresh=payload.force_refresh,
            server_code=payload.server_code,
        )
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"DS 다운로드 실패: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"DS 통신 오류: {exc}")

    write_audit_log(
        db,
        user=user,
        action="SCENARIO_DS_GET",
        target_type="scenario",
        target_id=f"{payload.site_code}-{payload.scenario_code}",
        summary=f"DS 읽기 조회 (server={payload.server_code}, refresh={payload.force_refresh}, nodes={data['stats']['node_count']})",
        client_ip=request.client.host if request.client else None,
    )
    return data


@router.get("/scan/progress")
def get_scan_progress(_user: User = Depends(get_current_user)):
    return studio_service.get_scan_progress()


@router.get("/scan/latest")
def get_latest_scan(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    report = studio_service.get_latest_scan_report(db)
    return {"has_report": report is not None, "report": report, "progress": studio_service.get_scan_progress()}


@router.post("/scan")
def run_batch_scan(
    payload: BatchScanRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if payload.background:
        progress = studio_service.start_background_scan(
            actor=user.username,
            force_refresh=payload.force_refresh,
            crawl_links=payload.crawl_links,
            max_crawl=payload.max_crawl,
        )
        return {"started": True, "progress": progress}

    report = studio_service.run_batch_scan(
        db=db,
        actor=user.username,
        force_refresh=payload.force_refresh,
        crawl_links=payload.crawl_links,
        max_crawl=payload.max_crawl,
    )
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_BATCH_SCAN",
        target_type="scan_report",
        target_id=str(report.get("report_id", "")),
        summary=(
            f"시나리오 전수 스캔 완료 ({report['scanned_ok']}/{report['total_scenarios']}건, "
            f"골든 일치율 {report['golden_summary']['overall_match_rate']}%)"
        ),
        client_ip=request.client.host if request.client else None,
    )
    return report


@router.get("/{site_code}/{scenario_code}")
def get_scenario_detail(
    site_code: int,
    scenario_code: int,
    force_refresh: bool = Query(default=False),
    server_code: Optional[int] = Query(default=None),
    request: Request = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        data = studio_service.load_scenario(
            site_code=site_code,
            scenario_code=scenario_code,
            force_refresh=force_refresh,
            server_code=server_code,
        )
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"시나리오를 찾을 수 없습니다: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"시나리오 로드 오류: {exc}")

    write_audit_log(
        db,
        user=user,
        action="SCENARIO_VIEW",
        target_type="scenario",
        target_id=f"{site_code}-{scenario_code}",
        summary=f"시나리오 열람 (nodes={data['stats']['node_count']}, cache={data['from_cache']})",
        client_ip=request.client.host if request and request.client else None,
    )
    return data
