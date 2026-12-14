"""Voice catalog, reverse usage lookup, real-time G.711 A-law -> WAV streaming, and local folder/edit/delete overlays."""
from __future__ import annotations

import base64
import hashlib
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, get_current_user_or_query_token, require_roles
from app.config import get_settings
from app.db.local_db import LocalVoiceFolder, LocalVoiceOverride, User, get_db, iso_utc, utcnow
from app.db.oracle_repo import oracle_repo
from app.services.analyzer import studio_service
from app.services.audio_converter import AudioConverter
from app.services.audit_service import write_audit_log
from app.services.ds_client import DsClient, DsProtocolError
from app.services.tts_service import MAX_TTS_CHARS, tts_service

router = APIRouter(prefix="/api/voices", tags=["voices"])

_SAFE_VCE_PATH_RE = re.compile(r"^[a-zA-Z0-9_\-./가-힣 ]+\.vce$", re.IGNORECASE)
_SAFE_DIR_RE = re.compile(r"^[a-zA-Z0-9_\-/가-힣 ]{1,180}$")
_SAFE_FNAME_RE = re.compile(r"^[a-zA-Z0-9_\-.가-힣 ]{1,160}\.vce$", re.IGNORECASE)
_MAX_UPLOAD_BYTES = 8 * 1024 * 1024  # 8 MB cap for WAV/VCE uploads


def _local_voices_dir() -> Path:
    d = get_settings().data_root / "local_voices"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _normalize_dir(raw_dir: str) -> str:
    cleaned = re.sub(r"/+", "/", raw_dir.strip().replace("\\", "/")).strip("/")
    if not cleaned or ".." in cleaned or not _SAFE_DIR_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="유효하지 않은 폴더 경로입니다. (영문·숫자·한글·_·-·/ 만 허용)")
    return cleaned


def _normalize_vce_filename(raw_name: str) -> str:
    cleaned = raw_name.strip().replace("\\", "/").split("/")[-1].strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="파일명을 입력하세요.")
    if not cleaned.lower().endswith(".vce"):
        cleaned = f"{cleaned}.vce"
    if ".." in cleaned or not _SAFE_FNAME_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="유효하지 않은 .vce 파일명입니다.")
    return cleaned


def _validate_vce_path(raw_path: str) -> tuple[str, str]:
    cleaned = raw_path.strip().replace("\\", "/").lstrip("/")
    if not cleaned or ".." in cleaned or not _SAFE_VCE_PATH_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="유효하지 않은 .vce 음성 경로입니다.")
    if "/" in cleaned:
        rdir, fname = cleaned.rsplit("/", 1)
    else:
        rdir, fname = "sound", cleaned
    return rdir, fname


class LocalVoiceFolderCreateRequest(BaseModel):
    record_dir: str = Field(..., min_length=1, max_length=180)
    site_code: Optional[int] = None
    site_name: str = Field(default="", max_length=128)
    class_name: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=512)


class LocalVoiceUpdateRequest(BaseModel):
    original_file_path: str = Field(..., min_length=1, max_length=320)
    site_code: Optional[int] = None
    site_name: str = Field(default="", max_length=128)
    record_file_code: Optional[int] = None
    record_dir: str = Field(..., min_length=1, max_length=180)
    file_name: str = Field(..., min_length=1, max_length=180)
    script_text: str = Field(default="", max_length=4000)
    audio_base64: Optional[str] = None
    audio_filename: Optional[str] = Field(default=None, max_length=180)
    confirm_text: str = Field(..., min_length=1, max_length=32)


class LocalVoiceDeleteRequest(BaseModel):
    original_file_path: str = Field(..., min_length=1, max_length=320)
    site_code: Optional[int] = None
    site_name: str = Field(default="", max_length=128)
    record_file_code: Optional[int] = None
    record_dir: str = Field(default="", max_length=180)
    file_name: str = Field(default="", max_length=180)
    confirm_text: str = Field(..., min_length=1, max_length=32)


class LocalVoiceCreateFromTtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_TTS_CHARS)
    voice_name: str = Field(default="ko-KR-Standard-A", max_length=64)
    speaking_rate: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=0.0, ge=-12.0, le=12.0)
    telephony_opt: bool = True
    cache_key: Optional[str] = Field(default=None, max_length=64)
    record_dir: str = Field(..., min_length=1, max_length=180)
    file_name: Optional[str] = Field(default=None, max_length=160)
    script_desc: Optional[str] = Field(default=None, max_length=4000)
    site_code: Optional[int] = None
    site_name: str = Field(default="", max_length=128)


@router.get("")
def list_voices(
    search: str = Query(default=""),
    refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return studio_service.build_voice_catalog_and_usage(search=search, db=db, refresh=refresh)


@router.get("/usage")
def voice_usage(
    path: str = Query(..., min_length=3),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    norm = path.strip().replace("\\", "/").lstrip("/").lower()
    catalog = studio_service.build_voice_catalog_and_usage(db=db)
    for it in catalog["items"]:
        if (it.get("file_path") or "").replace("\\", "/").lstrip("/").lower() == norm:
            return {
                "file_path": it["file_path"],
                "script_text": it.get("script_text", ""),
                "usage_count": it["usage_count"],
                "usages": it["usages"],
            }
    return {"file_path": path, "script_text": "", "usage_count": 0, "usages": []}


@router.post("/local/folders")
def create_local_voice_folder(
    payload: LocalVoiceFolderCreateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    norm_dir = _normalize_dir(payload.record_dir)

    # Reject duplicates against existing local folders & existing catalog folders
    dup_local = db.query(LocalVoiceFolder).filter(func.lower(LocalVoiceFolder.record_dir) == norm_dir.lower()).first()
    if dup_local:
        raise HTTPException(status_code=400, detail=f"이미 존재하는 폴더입니다: {norm_dir}")

    catalog = studio_service.build_voice_catalog_and_usage(db=db)
    if any((f.get("record_dir") or "").lower() == norm_dir.lower() for f in catalog.get("folders", [])):
        raise HTTPException(status_code=400, detail=f"이미 카탈로그에 존재하는 폴더입니다: {norm_dir}")

    row = LocalVoiceFolder(
        site_code=payload.site_code,
        site_name=payload.site_name.strip(),
        record_dir=norm_dir,
        class_name=payload.class_name.strip() or norm_dir,
        description=payload.description.strip(),
        created_by=user.username,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    write_audit_log(
        db,
        user=user,
        action="VOICE_FOLDER_CREATE",
        target_type="voice_folder",
        target_id=norm_dir,
        summary=f"음성 카탈로그 로컬 폴더 생성: {norm_dir}",
        client_ip=request.client.host if request.client else None,
    )
    return {
        "id": row.id,
        "record_dir": row.record_dir,
        "site_code": row.site_code,
        "site_name": row.site_name,
        "class_name": row.class_name,
        "description": row.description,
        "is_local_folder": True,
        "file_count": 0,
    }


@router.delete("/local/folders/{folder_id}")
def delete_local_voice_folder(
    folder_id: int,
    request: Request,
    confirm_text: str = Query(..., min_length=1),
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if confirm_text.strip() != "삭제한다":
        raise HTTPException(status_code=400, detail="확인을 위해 '삭제한다'를 정확히 입력하세요.")
    row = db.query(LocalVoiceFolder).filter(LocalVoiceFolder.id == folder_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="삭제할 로컬 폴더를 찾을 수 없습니다.")

    catalog = studio_service.build_voice_catalog_and_usage(db=db)
    has_files = any((it.get("record_dir") or "").lower() == row.record_dir.lower() for it in catalog.get("items", []))
    if has_files:
        raise HTTPException(status_code=400, detail="폴더 안에 음성 파일이 남아 있어 삭제할 수 없습니다.")

    dir_name = row.record_dir
    db.delete(row)
    db.commit()

    write_audit_log(
        db,
        user=user,
        action="VOICE_FOLDER_DELETE",
        target_type="voice_folder",
        target_id=dir_name,
        summary=f"음성 카탈로그 로컬 폴더 삭제: {dir_name}",
        client_ip=request.client.host if request.client else None,
    )
    return {"ok": True, "id": folder_id, "record_dir": dir_name}


@router.put("/local/item")
def update_local_voice_item(
    payload: LocalVoiceUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if payload.confirm_text.strip() != "수정한다":
        raise HTTPException(status_code=400, detail="변경 적용을 위해 '수정한다'를 정확히 입력하세요.")

    orig_norm = payload.original_file_path.strip().replace("\\", "/").lstrip("/")
    if not orig_norm or ".." in orig_norm:
        raise HTTPException(status_code=400, detail="원본 음성 파일 경로가 유효하지 않습니다.")
    orig_key = orig_norm.lower()

    new_dir = _normalize_dir(payload.record_dir)
    new_fname = _normalize_vce_filename(payload.file_name)
    new_path = f"{new_dir}/{new_fname}"

    local_vce_fname: Optional[str] = None
    replaced_audio_bytes: Optional[int] = None
    replaced_duration_sec: Optional[float] = None

    if payload.audio_base64:
        try:
            raw_bytes = base64.b64decode(payload.audio_base64, validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="업로드된 음성 파일 Base64 디코딩에 실패했습니다.")
        if not raw_bytes or len(raw_bytes) > _MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=400, detail="음성 파일 크기는 1바이트 ~ 8MB 이내여야 합니다.")

        up_name = (payload.audio_filename or new_fname).strip().lower()
        if up_name.endswith(".wav") or raw_bytes[:4] == b"RIFF":
            try:
                vce_bytes = AudioConverter.wav_to_vce(raw_bytes)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"WAV → 8kHz .vce 변환 실패: {exc}")
        elif up_name.endswith(".vce"):
            vce_bytes = raw_bytes
        else:
            raise HTTPException(status_code=400, detail="지원되는 음성 파일 형식은 .vce 또는 16-bit PCM .wav 입니다.")

        digest = hashlib.sha256(vce_bytes).hexdigest()[:24]
        local_vce_fname = f"{digest}.vce"
        (_local_voices_dir() / local_vce_fname).write_bytes(vce_bytes)
        replaced_audio_bytes = len(vce_bytes)
        replaced_duration_sec = AudioConverter.duration_seconds(vce_bytes)

    row = (
        db.query(LocalVoiceOverride)
        .filter(
            (LocalVoiceOverride.original_file_path == orig_key)
            | (func.lower(LocalVoiceOverride.file_path) == orig_key)
        )
        .first()
    )
    if not row:
        row = LocalVoiceOverride(
            original_file_path=orig_key,
            site_code=payload.site_code,
            site_name=payload.site_name.strip(),
            record_file_code=payload.record_file_code,
            record_dir=new_dir,
            file_name=new_fname,
            file_path=new_path,
            script_text=payload.script_text.strip(),
            local_vce_filename=local_vce_fname,
            is_local_only=False,
            is_deleted=False,
            updated_by=user.username,
        )
        db.add(row)
    else:
        row.record_dir = new_dir
        row.file_name = new_fname
        row.file_path = new_path
        row.script_text = payload.script_text.strip()
        if payload.site_code is not None:
            row.site_code = payload.site_code
        if payload.site_name:
            row.site_name = payload.site_name.strip()
        if local_vce_fname:
            row.local_vce_filename = local_vce_fname
        row.is_deleted = False
        row.updated_by = user.username
        row.updated_at = utcnow()

    db.commit()
    db.refresh(row)

    summary_parts = [f"음성 로컬 수정: {orig_norm} -> {new_path}"]
    if local_vce_fname:
        summary_parts.append(f"오디오 교체({replaced_audio_bytes}B, {replaced_duration_sec}s)")
    write_audit_log(
        db,
        user=user,
        action="VOICE_ITEM_UPDATE",
        target_type="voice",
        target_id=new_path,
        summary=" · ".join(summary_parts),
        client_ip=request.client.host if request.client else None,
    )

    return {
        "ok": True,
        "original_file_path": orig_norm,
        "record_dir": row.record_dir,
        "file_name": row.file_name,
        "file_path": row.file_path,
        "script_text": row.script_text,
        "is_locally_modified": True,
        "has_local_audio": bool(row.local_vce_filename),
        "replaced_audio_bytes": replaced_audio_bytes,
        "replaced_duration_sec": replaced_duration_sec,
        "updated_by": row.updated_by,
        "updated_at": iso_utc(row.updated_at),
    }


@router.post("/local/item/delete")
def delete_local_voice_item(
    payload: LocalVoiceDeleteRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    if payload.confirm_text.strip() != "삭제한다":
        raise HTTPException(status_code=400, detail="삭제 적용을 위해 '삭제한다'를 정확히 입력하세요.")

    orig_norm = payload.original_file_path.strip().replace("\\", "/").lstrip("/")
    if not orig_norm or ".." in orig_norm:
        raise HTTPException(status_code=400, detail="원본 음성 파일 경로가 유효하지 않습니다.")
    orig_key = orig_norm.lower()

    row = (
        db.query(LocalVoiceOverride)
        .filter(
            (LocalVoiceOverride.original_file_path == orig_key)
            | (func.lower(LocalVoiceOverride.file_path) == orig_key)
        )
        .first()
    )
    removed_vce_file: Optional[str] = None
    if not row:
        rdir = payload.record_dir.strip().strip("/\\")
        fname = payload.file_name.strip().lstrip("/\\") or orig_norm.split("/")[-1]
        row = LocalVoiceOverride(
            original_file_path=orig_key,
            site_code=payload.site_code,
            site_name=payload.site_name.strip(),
            record_file_code=payload.record_file_code,
            record_dir=rdir,
            file_name=fname,
            file_path=orig_norm,
            script_text="",
            is_local_only=False,
            is_deleted=True,
            updated_by=user.username,
        )
        db.add(row)
    elif row.is_local_only:
        removed_vce_file = row.local_vce_filename
        db.delete(row)
    else:
        row.is_deleted = True
        row.updated_by = user.username
        row.updated_at = utcnow()

    db.commit()
    if removed_vce_file:
        still_used = (
            db.query(LocalVoiceOverride)
            .filter(LocalVoiceOverride.local_vce_filename == removed_vce_file)
            .first()
        )
        if not still_used:
            try:
                (_local_voices_dir() / removed_vce_file).unlink(missing_ok=True)
            except Exception:
                pass

    write_audit_log(
        db,
        user=user,
        action="VOICE_ITEM_DELETE",
        target_type="voice",
        target_id=orig_norm,
        summary=f"음성 카탈로그 로컬 삭제: {orig_norm}",
        client_ip=request.client.host if request.client else None,
    )
    return {"ok": True, "original_file_path": orig_norm}


@router.post("/local/create-from-tts")
def create_local_voice_from_tts(
    payload: LocalVoiceCreateFromTtsRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    """1-shot TTS synthesize (or reuse cached preview) -> save 8kHz .vce into Voice Catalog."""
    norm_dir = _normalize_dir(payload.record_dir)
    raw_fname = (payload.file_name or "").strip()
    auto_named = not raw_fname
    if auto_named:
        ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        prefix = f"s{payload.site_code}_" if payload.site_code is not None else ""
        raw_fname = f"{prefix}tts_{ts}.vce"
    norm_fname = _normalize_vce_filename(raw_fname)

    # Synthesize or reuse cached 8kHz G.711 A-law .vce bytes
    vce_bytes: Optional[bytes] = None
    from_cache = False
    usage_info = None
    if payload.cache_key and payload.cache_key.strip():
        try:
            vce_bytes, _, _ = tts_service.read_audio_artifact(payload.cache_key.strip(), fmt="vce")
            from_cache = True
            usage_info = tts_service.get_monthly_usage(db)
        except Exception:
            vce_bytes = None

    if vce_bytes is None:
        try:
            synth = tts_service.synthesize(
                db=db,
                text=payload.text,
                voice_name=payload.voice_name,
                speaking_rate=payload.speaking_rate,
                pitch=payload.pitch,
                telephony_opt=payload.telephony_opt,
                actor=user.username,
            )
            vce_bytes, _, _ = tts_service.read_audio_artifact(synth["cache_key"], fmt="vce")
            from_cache = bool(synth.get("from_cache"))
            usage_info = synth.get("usage")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Google TTS 합성 실패: {exc}")

    # Ensure folder exists in local folders if not already known in catalog
    existing_catalog = studio_service.build_voice_catalog_and_usage(db=db)
    known_dirs = {(f.get("record_dir") or "").lower() for f in existing_catalog.get("folders", [])}
    if norm_dir.lower() not in known_dirs:
        dup_lf = db.query(LocalVoiceFolder).filter(func.lower(LocalVoiceFolder.record_dir) == norm_dir.lower()).first()
        if not dup_lf:
            db.add(
                LocalVoiceFolder(
                    site_code=payload.site_code,
                    site_name=payload.site_name.strip(),
                    record_dir=norm_dir,
                    class_name=norm_dir,
                    description="TTS 즉시 생성 폴더",
                    created_by=user.username,
                )
            )

    # Deduplicate filename cleanly if auto-named or check collision if custom-named
    existing_paths = {(it.get("file_path") or "").lower() for it in existing_catalog.get("items", [])}
    candidate_fname = norm_fname
    candidate_path = f"{norm_dir}/{candidate_fname}"
    if candidate_path.lower() in existing_paths:
        if auto_named:
            stem = candidate_fname[:-4]
            idx = 2
            while f"{norm_dir}/{stem}_{idx}.vce".lower() in existing_paths:
                idx += 1
            candidate_fname = f"{stem}_{idx}.vce"
            candidate_path = f"{norm_dir}/{candidate_fname}"
        else:
            raise HTTPException(status_code=400, detail=f"이미 같은 경로의 음성 파일이 존재합니다: {candidate_path}")

    digest = hashlib.sha256(vce_bytes).hexdigest()[:24]
    local_vce_fname = f"{digest}.vce"
    (_local_voices_dir() / local_vce_fname).write_bytes(vce_bytes)

    clean_desc = (payload.script_desc or "").strip()
    if not clean_desc:
        clean_desc = re.sub(r"<[^>]+>", " ", payload.text).strip()
        clean_desc = re.sub(r"\s+", " ", clean_desc)

    orig_key = candidate_path.lower()
    row = db.query(LocalVoiceOverride).filter(LocalVoiceOverride.original_file_path == orig_key).first()
    if not row:
        row = LocalVoiceOverride(
            original_file_path=orig_key,
            site_code=payload.site_code,
            site_name=payload.site_name.strip(),
            record_file_code=None,
            record_dir=norm_dir,
            file_name=candidate_fname,
            file_path=candidate_path,
            script_text=clean_desc,
            local_vce_filename=local_vce_fname,
            is_local_only=True,
            is_deleted=False,
            updated_by=user.username,
        )
        db.add(row)
    else:
        row.record_dir = norm_dir
        row.file_name = candidate_fname
        row.file_path = candidate_path
        row.script_text = clean_desc
        row.local_vce_filename = local_vce_fname
        row.is_local_only = True
        row.is_deleted = False
        row.updated_by = user.username
        row.updated_at = utcnow()

    db.commit()
    db.refresh(row)

    dur = AudioConverter.duration_seconds(vce_bytes)
    write_audit_log(
        db,
        user=user,
        action="VOICE_CREATE_FROM_TTS",
        target_type="voice",
        target_id=candidate_path,
        summary=f"TTS 즉시 음성 생성·저장 ({payload.voice_name}) -> {candidate_path} ({dur}초)",
        client_ip=request.client.host if request.client else None,
    )

    return {
        "ok": True,
        "item": {
            "site_code": row.site_code,
            "site_name": row.site_name or (f"Site {row.site_code}" if row.site_code is not None else "로컬"),
            "record_file_code": row.record_file_code,
            "original_file_path": row.file_path,
            "file_path": row.file_path,
            "record_dir": row.record_dir,
            "file_name": row.file_name,
            "class_name": row.record_dir,
            "script_text": row.script_text,
            "usage_count": 0,
            "usages": [],
            "source": "local",
            "is_locally_modified": True,
            "has_local_audio": True,
            "updated_by": row.updated_by,
            "updated_at": iso_utc(row.updated_at),
        },
        "duration_sec": dur,
        "vce_bytes_len": len(vce_bytes),
        "from_cache": from_cache,
        "usage": usage_info,
    }


@router.get("/stream")
def stream_voice_wav(
    request: Request,
    path: str = Query(..., min_length=3),
    force_refresh: bool = Query(default=False),
    server_code: Optional[int] = Query(default=None, ge=0, le=255),
    _user: User = Depends(get_current_user_or_query_token),
    db: Session = Depends(get_db),
):
    """Download original raw G.711 A-law `.vce` (or local override) and stream 16-bit PCM WAV (<1ms)."""
    rdir, fname = _validate_vce_path(path)
    norm_lookup = f"{rdir}/{fname}".lower()

    # Check local audio override or renamed-path mapping first
    vce_body: Optional[bytes] = None
    from_cache = False
    ov = (
        db.query(LocalVoiceOverride)
        .filter(
            (func.lower(LocalVoiceOverride.file_path) == norm_lookup)
            | (func.lower(LocalVoiceOverride.original_file_path) == norm_lookup)
        )
        .first()
    )
    if ov and not ov.is_deleted and ov.local_vce_filename:
        local_p = _local_voices_dir() / ov.local_vce_filename
        if local_p.is_file():
            vce_body = local_p.read_bytes()
            from_cache = True

    if vce_body is None:
        # If file was renamed/moved locally without audio replacement, fetch original DS path
        if ov and not ov.is_deleted and ov.original_file_path:
            ds_rdir, ds_fname = _validate_vce_path(ov.original_file_path)
        else:
            ds_rdir, ds_fname = rdir, fname
        ds = DsClient()
        srv = ds.settings.ds_default_server_code if server_code is None else server_code
        effective_max_age = 300.0
        if not force_refresh and oracle_repo.is_configured:
            try:
                latest_v_ts = oracle_repo.get_latest_voice_change_timestamp(days=30)
                if latest_v_ts is not None:
                    cpath = ds._cache_file_path(
                        "voices", ds_rdir.strip("/\\"), ds_fname.strip("/\\"), srv
                    )
                    if cpath.is_file() and (latest_v_ts + 2.0) > cpath.stat().st_mtime:
                        effective_max_age = 0.0
            except Exception:
                pass
        try:
            res = ds.download_voice_vce(
                ds_rdir,
                ds_fname,
                server_code=srv,
                force_refresh=force_refresh,
                max_age_seconds=effective_max_age,
            )
            vce_body = res.body
            from_cache = res.from_cache
        except DsProtocolError as exc:
            raise HTTPException(status_code=404, detail=f"DS 음성 파일 조회 실패: {exc}")
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"DS 음성 스트림 오류: {exc}")

    wav_bytes = AudioConverter.vce_to_wav(vce_body)
    total_len = len(wav_bytes)
    etag = f'"{hashlib.md5(vce_body).hexdigest()}"'
    dur = AudioConverter.duration_seconds(vce_body)

    base_headers = {
        "Accept-Ranges": "bytes",
        "ETag": etag,
        "Cache-Control": "private, no-cache",
        "X-Audio-Duration-Sec": str(dur),
        "X-Audio-Source-Bytes": str(len(vce_body)),
        "X-Audio-From-Cache": "true" if from_cache else "false",
    }

    range_hdr = request.headers.get("range")
    if range_hdr and range_hdr.startswith("bytes="):
        try:
            spec = range_hdr.replace("bytes=", "").split(",")[0].strip()
            start_s, end_s = spec.split("-")
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else total_len - 1
            start = max(0, min(start, total_len - 1))
            end = max(start, min(end, total_len - 1))
            chunk = wav_bytes[start : end + 1]
            headers = {
                **base_headers,
                "Content-Range": f"bytes {start}-{end}/{total_len}",
                "Content-Length": str(len(chunk)),
            }
            return Response(content=chunk, status_code=206, media_type="audio/wav", headers=headers)
        except Exception:
            pass

    return Response(
        content=wav_bytes,
        status_code=200,
        media_type="audio/wav",
        headers={**base_headers, "Content-Length": str(total_len)},
    )
