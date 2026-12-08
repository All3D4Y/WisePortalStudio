"""Local Studio Preset CRUD router (SQLite-backed, zero Oracle/DS writes)."""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, require_roles
from app.db.local_db import ScenarioPreset, User, get_db, utcnow
from app.services.audit_service import write_audit_log

router = APIRouter(prefix="/api/presets", tags=["presets"])


class PresetCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    description: str = Field(default="", max_length=512)
    category: str = Field(default="사용자", max_length=64)
    nodes: List[Dict[str, Any]] = Field(..., min_length=1)
    edges: List[Dict[str, Any]] = Field(default_factory=list)


class PresetUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=128)
    description: Optional[str] = Field(default=None, max_length=512)
    category: Optional[str] = Field(default=None, max_length=64)
    nodes: Optional[List[Dict[str, Any]]] = None
    edges: Optional[List[Dict[str, Any]]] = None


def _serialize_preset(p: ScenarioPreset) -> Dict[str, Any]:
    nodes = json.loads(p.nodes_json or "[]")
    edges = json.loads(p.edges_json or "[]")
    return {
        "id": p.id,
        "name": p.name,
        "description": p.description,
        "category": p.category,
        "node_count": len(nodes),
        "edge_count": len(edges),
        "nodes": nodes,
        "edges": edges,
        "is_builtin": bool(p.is_builtin),
        "created_by": p.created_by,
        "updated_by": p.updated_by,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }


@router.get("")
def list_presets(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = db.query(ScenarioPreset).order_by(ScenarioPreset.is_builtin.desc(), ScenarioPreset.id.asc()).all()
    return {"items": [_serialize_preset(r) for r in rows]}


@router.post("")
def create_preset(
    payload: PresetCreateRequest,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    # Normalize relative coordinates from top-left (0, 0)
    min_x = min((float(n.get("x", 0)) for n in payload.nodes), default=0.0)
    min_y = min((float(n.get("y", 0)) for n in payload.nodes), default=0.0)
    norm_nodes = []
    for n in payload.nodes:
        cp = dict(n)
        cp["x"] = round(float(cp.get("x", 0)) - min_x)
        cp["y"] = round(float(cp.get("y", 0)) - min_y)
        cp["raw_xml"] = ""
        norm_nodes.append(cp)

    row = ScenarioPreset(
        name=payload.name.strip(),
        description=payload.description.strip(),
        category=payload.category.strip() or "사용자",
        nodes_json=json.dumps(norm_nodes, ensure_ascii=False),
        edges_json=json.dumps(payload.edges, ensure_ascii=False),
        is_builtin=False,
        created_by=user.username,
        updated_by=user.username,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    write_audit_log(
        db,
        user=user,
        action="PRESET_CREATE",
        target_type="preset",
        target_id=str(row.id),
        summary=f"프리셋 생성: {row.name} ({len(norm_nodes)}노드)",
    )
    return _serialize_preset(row)


@router.put("/{preset_id}")
def update_preset(
    preset_id: int,
    payload: PresetUpdateRequest,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    row = db.query(ScenarioPreset).filter(ScenarioPreset.id == preset_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="프리셋을 찾을 수 없습니다.")
    if payload.name is not None:
        row.name = payload.name.strip()
    if payload.description is not None:
        row.description = payload.description.strip()
    if payload.category is not None:
        row.category = payload.category.strip() or "사용자"
    if payload.nodes is not None:
        min_x = min((float(n.get("x", 0)) for n in payload.nodes), default=0.0)
        min_y = min((float(n.get("y", 0)) for n in payload.nodes), default=0.0)
        norm_nodes = []
        for n in payload.nodes:
            cp = dict(n)
            cp["x"] = round(float(cp.get("x", 0)) - min_x)
            cp["y"] = round(float(cp.get("y", 0)) - min_y)
            cp["raw_xml"] = ""
            norm_nodes.append(cp)
        row.nodes_json = json.dumps(norm_nodes, ensure_ascii=False)
    if payload.edges is not None:
        row.edges_json = json.dumps(payload.edges, ensure_ascii=False)
    row.updated_by = user.username
    row.updated_at = utcnow()
    db.commit()
    db.refresh(row)

    write_audit_log(
        db,
        user=user,
        action="PRESET_UPDATE",
        target_type="preset",
        target_id=str(row.id),
        summary=f"프리셋 수정: {row.name}",
    )
    return _serialize_preset(row)


@router.delete("/{preset_id}")
def delete_preset(
    preset_id: int,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    row = db.query(ScenarioPreset).filter(ScenarioPreset.id == preset_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="프리셋을 찾을 수 없습니다.")
    name = row.name
    db.delete(row)
    db.commit()
    write_audit_log(
        db,
        user=user,
        action="PRESET_DELETE",
        target_type="preset",
        target_id=str(preset_id),
        summary=f"프리셋 삭제: {name}",
    )
    return {"ok": True, "id": preset_id}
