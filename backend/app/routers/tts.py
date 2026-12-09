"""Google Cloud TTS synthesis, voice discovery, .vce preview streaming, and local clip manager router."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth.deps import get_current_user, get_current_user_or_query_token, require_roles
from app.db.local_db import User, get_db
from app.services.audit_service import write_audit_log
from app.services.tts_service import MAX_TTS_CHARS, tts_service

router = APIRouter(prefix="/api/tts", tags=["tts"])


class TtsConfigUpdateRequest(BaseModel):
    api_key: Optional[str] = Field(default=None, max_length=512)
    clear_key: bool = False
    default_voice: Optional[str] = Field(default=None, max_length=64)
    default_rate: Optional[float] = Field(default=None, ge=0.5, le=2.0)
    default_pitch: Optional[float] = Field(default=None, ge=-12.0, le=12.0)
    default_telephony: Optional[bool] = None


class TtsSynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_TTS_CHARS)
    voice_name: str = Field(default="ko-KR-Standard-A", max_length=64)
    speaking_rate: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=0.0, ge=-12.0, le=12.0)
    telephony_opt: bool = True


class TtsSaveClipRequest(BaseModel):
    title: str = Field(default="", max_length=160)
    script_text: str = Field(..., min_length=1, max_length=MAX_TTS_CHARS)
    voice_name: str = Field(..., max_length=64)
    speaking_rate: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=0.0, ge=-12.0, le=12.0)
    telephony_opt: bool = True
    cache_key: str = Field(..., min_length=16, max_length=64)
    duration_sec: float = Field(default=0.0, ge=0.0)
    vce_bytes_len: int = Field(default=0, ge=0)


@router.get("/status")
def tts_status(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return tts_service.get_status(db)


@router.put("/config")
def update_tts_config(
    payload: TtsConfigUpdateRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN")),
    db: Session = Depends(get_db),
):
    try:
        res = tts_service.save_config(
            db=db,
            api_key=payload.api_key,
            clear_key=payload.clear_key,
            default_voice=payload.default_voice,
            default_rate=payload.default_rate,
            default_pitch=payload.default_pitch,
            default_telephony=payload.default_telephony,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Google TTS 연결 확인 실패: {exc}")

    summary = "Google TTS API 키 삭제" if payload.clear_key else "Google TTS 설정/키 저장"
    write_audit_log(
        db,
        user=user,
        action="TTS_CONFIG_UPDATE",
        target_type="tts",
        target_id="google",
        summary=summary,
        client_ip=request.client.host if request.client else None,
    )
    return res


@router.get("/voices")
def list_tts_voices(
    force_refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    api_key, _ = tts_service.resolve_api_key(db)
    try:
        voices = tts_service.fetch_korean_voices(api_key, force_refresh=force_refresh)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Google TTS 음성 목록 조회 실패: {exc}")
    return {"ready": bool(api_key), "total": len(voices), "items": voices}


@router.post("/synthesize")
def synthesize_tts(
    payload: TtsSynthesizeRequest,
    request: Request,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        res = tts_service.synthesize(
            db=db,
            text=payload.text,
            voice_name=payload.voice_name,
            speaking_rate=payload.speaking_rate,
            pitch=payload.pitch,
            telephony_opt=payload.telephony_opt,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Google TTS 합성 실패: {exc}")

    if not res["from_cache"]:
        write_audit_log(
            db,
            user=user,
            action="TTS_SYNTHESIZE",
            target_type="tts",
            target_id=payload.voice_name,
            summary=f"Google TTS 생성 ({payload.voice_name}, {res['char_count']}자, {res['duration_sec']}초)",
            client_ip=request.client.host if request.client else None,
        )
    return res


@router.get("/audio/{cache_key}")
def stream_tts_audio(
    cache_key: str,
    request: Request,
    fmt: str = Query(default="ivr"),
    download: bool = Query(default=False),
    _user: User = Depends(get_current_user_or_query_token),
):
    try:
        data, media_type, fname = tts_service.read_audio_artifact(cache_key, fmt=fmt)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    total_len = len(data)
    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=86400",
    }
    if download or fmt.lower() == "vce":
        base_headers["Content-Disposition"] = f'attachment; filename="{fname}"'
        base_headers["Content-Length"] = str(total_len)
        return Response(content=data, media_type=media_type, headers=base_headers)

    range_hdr = request.headers.get("range")
    if range_hdr and range_hdr.startswith("bytes="):
        try:
            spec = range_hdr.replace("bytes=", "").split(",")[0].strip()
            start_s, end_s = spec.split("-")
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else total_len - 1
            start = max(0, min(start, total_len - 1))
            end = max(start, min(end, total_len - 1))
            chunk = data[start : end + 1]
            headers = {
                **base_headers,
                "Content-Range": f"bytes {start}-{end}/{total_len}",
                "Content-Length": str(len(chunk)),
            }
            return Response(content=chunk, status_code=206, media_type=media_type, headers=headers)
        except Exception:
            pass

    base_headers["Content-Length"] = str(total_len)
    return Response(content=data, status_code=200, media_type=media_type, headers=base_headers)


@router.get("/clips")
def list_tts_clips(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    items = tts_service.list_clips(db)
    return {"total": len(items), "items": items}


@router.post("/clips")
def save_tts_clip(
    payload: TtsSaveClipRequest,
    user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        return tts_service.save_clip(
            db=db,
            title=payload.title,
            script_text=payload.script_text,
            voice_name=payload.voice_name,
            speaking_rate=payload.speaking_rate,
            pitch=payload.pitch,
            telephony_opt=payload.telephony_opt,
            cache_key=payload.cache_key,
            duration_sec=payload.duration_sec,
            vce_bytes_len=payload.vce_bytes_len,
            actor=user.username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/clips/{clip_id}")
def delete_tts_clip(
    clip_id: int,
    _user: User = Depends(require_roles("ADMIN", "EDITOR")),
    db: Session = Depends(get_db),
):
    try:
        tts_service.delete_clip(db, clip_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"ok": True, "id": clip_id}
