"""Read-Only Scenario tree, visual graph, XML/VXML diff, DS GET fetch, and batch scanner router."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.db.local_db import User, get_db
from app.services.analyzer import studio_service
from app.services.audit_service import write_audit_log
from app.services.ds_client import DsProtocolError
from app.services.xml_parser import TABLEKIND_CATALOG
from app.services.xml_serializer import TABLE_ONLY_TABLEKINDS, _DEFAULT_SECTIONS_BY_TK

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


class PreviewCompileRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=0, le=99999)
    server_code: Optional[int] = Field(default=None, ge=0, le=255)
    scenario_flow: Optional[str] = None
    nodes: List[Dict[str, Any]]
    edges: List[Dict[str, Any]]
    start_err_defaults: Optional[Dict[str, str]] = None


@router.get("/node-templates")
def list_node_templates(_user: User = Depends(get_current_user)):
    """Return canonical blueprints for creating new Deotis nodes across all active tablekinds."""
    active_tks = sorted(set(_DEFAULT_SECTIONS_BY_TK.keys()) | TABLE_ONLY_TABLEKINDS)
    items = []
    for tk in active_tks:
        meta = TABLEKIND_CATALOG.get(tk, {"code": f"KIND_{tk}", "label": f"타입({tk})", "category": "other", "tag": ""})
        bp = _DEFAULT_SECTIONS_BY_TK.get(tk)
        default_props = {sec: dict(fields) for sec, fields in bp[1]} if bp else {}
        items.append(
            {
                "tablekind": tk,
                **meta,
                "table_only": tk in TABLE_ONLY_TABLEKINDS,
                "default_properties": default_props,
            }
        )
    return {"items": items}


class LocalCreateScenarioRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    scenario_code: int = Field(..., ge=1, le=99999)
    scenario_name: str = Field(..., min_length=1, max_length=256)
    description: str = Field(default="", max_length=1024)
    group_code: int = Field(default=0, ge=0, le=99999)
    group_name: str = Field(default="신규 초안", max_length=128)
    site_name: str = Field(default="", max_length=128)


class LocalCopyScenarioRequest(BaseModel):
    source_site_code: int = Field(..., ge=0, le=99999)
    source_scenario_code: int = Field(..., ge=0, le=99999)
    target_site_code: int = Field(..., ge=0, le=99999)
    target_scenario_code: int = Field(..., ge=1, le=99999)
    scenario_name: str = Field(..., min_length=1, max_length=256)
    description: str = Field(default="", max_length=1024)
    group_code: int = Field(default=0, ge=0, le=99999)
    group_name: str = Field(default="복사본", max_length=128)
    server_code: int = Field(default=0, ge=0, le=255)


class LocalScenarioPropertiesRequest(BaseModel):
    scenario_name: Optional[str] = Field(default=None, max_length=256)
    description: Optional[str] = Field(default=None, max_length=1024)
    group_code: Optional[int] = Field(default=None, ge=0, le=99999)
    group_name: Optional[str] = Field(default=None, max_length=128)


class LocalSaveDraftRequest(BaseModel):
    server_code: Optional[int] = Field(default=None, ge=0, le=255)
    scenario_flow: Optional[str] = None
    nodes: List[Dict[str, Any]]
    edges: List[Dict[str, Any]]
    start_err_defaults: Optional[Dict[str, str]] = None
    groups: List[Dict[str, Any]] = Field(default_factory=list)
    locked_node_keys: List[str] = Field(default_factory=list)


class LocalGroupCreateRequest(BaseModel):
    site_code: int = Field(..., ge=0, le=99999)
    group_name: str = Field(..., min_length=1, max_length=128)
    group_code: Optional[int] = Field(default=None, ge=1, le=99999)
    site_name: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=512)


class LocalGroupUpdateRequest(BaseModel):
    group_name: str = Field(..., min_length=1, max_length=128)
    description: Optional[str] = Field(default=None, max_length=512)


@router.post("/local/create")
def create_local_scenario(
    payload: LocalCreateScenarioRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        data = studio_service.create_local_scenario(
            db=db,
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            scenario_name=payload.scenario_name,
            description=payload.description,
            group_code=payload.group_code,
            group_name=payload.group_name,
            site_name=payload.site_name,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_CREATE",
        target_type="scenario",
        target_id=f"{payload.site_code}-{payload.scenario_code}",
        summary=f"신규 로컬 시나리오 생성: {payload.scenario_name}",
        client_ip=request.client.host if request.client else None,
    )
    return data


@router.post("/local/copy")
def copy_local_scenario(
    payload: LocalCopyScenarioRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        data = studio_service.copy_local_scenario(
            db=db,
            source_site_code=payload.source_site_code,
            source_scenario_code=payload.source_scenario_code,
            target_site_code=payload.target_site_code,
            target_scenario_code=payload.target_scenario_code,
            scenario_name=payload.scenario_name,
            description=payload.description,
            group_code=payload.group_code,
            group_name=payload.group_name,
            server_code=payload.server_code,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"원본 시나리오 로드 실패: {exc}")
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_COPY",
        target_type="scenario",
        target_id=f"{payload.target_site_code}-{payload.target_scenario_code}",
        summary=f"시나리오 복제: {payload.source_site_code}-{payload.source_scenario_code} → {payload.target_site_code}-{payload.target_scenario_code} ({payload.scenario_name})",
        client_ip=request.client.host if request.client else None,
    )
    return data


@router.patch("/local/{site_code}/{scenario_code}/properties")
def update_local_properties(
    site_code: int,
    scenario_code: int,
    payload: LocalScenarioPropertiesRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    res = studio_service.update_local_properties(
        db=db,
        site_code=site_code,
        scenario_code=scenario_code,
        scenario_name=payload.scenario_name,
        description=payload.description,
        group_code=payload.group_code,
        group_name=payload.group_name,
        actor=user.username,
    )
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_PROPS",
        target_type="scenario",
        target_id=f"{site_code}-{scenario_code}",
        summary=f"시나리오 프로퍼티 수정: {res['scenario_name']}",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.put("/local/{site_code}/{scenario_code}/draft")
def save_local_draft(
    site_code: int,
    scenario_code: int,
    payload: LocalSaveDraftRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        data = studio_service.save_local_draft(
            db=db,
            site_code=site_code,
            scenario_code=scenario_code,
            edited_graph={
                "scenario_flow": payload.scenario_flow,
                "nodes": payload.nodes,
                "edges": payload.edges,
                "start_err_defaults": payload.start_err_defaults,
            },
            groups=payload.groups,
            locked_node_keys=payload.locked_node_keys,
            server_code=payload.server_code,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_DRAFT_SAVE",
        target_type="scenario",
        target_id=f"{site_code}-{scenario_code}",
        summary=f"로컬 임시 저장 (노드 {data['stats']['node_count']}, 그룹 {len(payload.groups)})",
        client_ip=request.client.host if request.client else None,
    )
    return data


@router.post("/local/groups")
def create_local_group(
    payload: LocalGroupCreateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = studio_service.create_local_group(
            db=db,
            site_code=payload.site_code,
            group_name=payload.group_name,
            group_code=payload.group_code,
            site_name=payload.site_name,
            description=payload.description,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_GROUP_CREATE",
        target_type="scenario_group",
        target_id=f"{res['site_code']}:{res['group_code']}",
        summary=f"로컬 시나리오 그룹 생성: {res['group_name']}",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.patch("/local/groups/{site_code}/{group_code}")
def rename_local_group(
    site_code: int,
    group_code: int,
    payload: LocalGroupUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = studio_service.rename_local_group(
            db=db,
            site_code=site_code,
            group_code=group_code,
            group_name=payload.group_name,
            description=payload.description,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_GROUP_UPDATE",
        target_type="scenario_group",
        target_id=f"{site_code}:{group_code}",
        summary=f"로컬 시나리오 그룹 수정: {res['group_name']}",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.delete("/local/groups/{site_code}/{group_code}")
def delete_local_group(
    site_code: int,
    group_code: int,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = studio_service.delete_local_group(db=db, site_code=site_code, group_code=group_code)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_GROUP_DELETE",
        target_type="scenario_group",
        target_id=f"{site_code}:{group_code}",
        summary="로컬 시나리오 그룹 삭제",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.delete("/local/{site_code}/{scenario_code}")
def delete_local_scenario(
    site_code: int,
    scenario_code: int,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = studio_service.delete_local_scenario(db=db, site_code=site_code, scenario_code=scenario_code)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    write_audit_log(
        db,
        user=user,
        action="SCENARIO_LOCAL_DELETE",
        target_type="scenario",
        target_id=f"{site_code}-{scenario_code}",
        summary="로컬 시나리오/임시 저장본 삭제",
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.post("/preview-compile")
def preview_compile_scenario(
    payload: PreviewCompileRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Pure read-only in-memory XML serialization + VXML compilation + diff preview (zero writes)."""
    try:
        return studio_service.preview_edits(
            site_code=payload.site_code,
            scenario_code=payload.scenario_code,
            edited_graph={
                "scenario_flow": payload.scenario_flow,
                "nodes": payload.nodes,
                "edges": payload.edges,
                "start_err_defaults": payload.start_err_defaults,
            },
            server_code=payload.server_code,
            db=db,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"원본 시나리오 로드 실패: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"미리보기 컴파일 오류: {exc}")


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
    refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return studio_service.get_scenario_tree(search=search, db=db, refresh=refresh)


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


@router.get("/{site_code}/{scenario_code}/backups")
def list_scenario_backups(
    site_code: int,
    scenario_code: int,
    limit: int = Query(default=60, ge=1, le=200),
    _user: User = Depends(get_current_user),
):
    return studio_service.list_scenario_backups(site_code=site_code, scenario_code=scenario_code, limit=limit)


@router.get("/{site_code}/{scenario_code}/backups/{backup_name}")
def load_scenario_backup_snapshot(
    site_code: int,
    scenario_code: int,
    backup_name: str,
    server_code: int = Query(default=0, ge=0, le=255),
    _user: User = Depends(get_current_user),
):
    try:
        return studio_service.load_backup_snapshot(
            site_code=site_code,
            scenario_code=scenario_code,
            backup_name=backup_name,
            server_code=server_code,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"백업 스냅샷을 찾을 수 없습니다: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"백업 로드 오류: {exc}")


@router.get("/{site_code}/{scenario_code}/servers-status")
def compare_scenario_servers(
    site_code: int,
    scenario_code: int,
    force_refresh: bool = Query(default=True),
    _user: User = Depends(get_current_user),
):
    return studio_service.compare_scenario_servers(
        site_code=site_code,
        scenario_code=scenario_code,
        force_refresh=force_refresh,
    )


@router.get("/{site_code}/{scenario_code}")
def get_scenario_detail(
    site_code: int,
    scenario_code: int,
    force_refresh: bool = Query(default=False),
    ignore_draft: bool = Query(default=False),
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
            ignore_draft=ignore_draft,
            server_code=server_code,
            db=db,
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
