"""Voice catalog, reverse usage lookup, and real-time in-memory G.711 A-law -> WAV streaming."""
from __future__ import annotations

import hashlib
import re

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from app.auth.deps import get_current_user, get_current_user_or_query_token
from app.db.local_db import User
from app.services.analyzer import studio_service
from app.services.audio_converter import AudioConverter
from app.services.ds_client import DsClient, DsProtocolError

router = APIRouter(prefix="/api/voices", tags=["voices"])

_SAFE_VCE_PATH_RE = re.compile(r"^[a-zA-Z0-9_\-./가-힣 ]+\.vce$", re.IGNORECASE)


def _validate_vce_path(raw_path: str) -> tuple[str, str]:
    cleaned = raw_path.strip().replace("\\", "/").lstrip("/")
    if not cleaned or ".." in cleaned or not _SAFE_VCE_PATH_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="유효하지 않은 .vce 음성 경로입니다.")
    if "/" in cleaned:
        rdir, fname = cleaned.rsplit("/", 1)
    else:
        rdir, fname = "sound", cleaned
    return rdir, fname


@router.get("")
def list_voices(
    search: str = Query(default=""),
    _user: User = Depends(get_current_user),
):
    return studio_service.build_voice_catalog_and_usage(search=search)


@router.get("/usage")
def voice_usage(
    path: str = Query(..., min_length=3),
    _user: User = Depends(get_current_user),
):
    norm = path.strip().replace("\\", "/").lstrip("/").lower()
    catalog = studio_service.build_voice_catalog_and_usage()
    for it in catalog["items"]:
        if (it.get("file_path") or "").replace("\\", "/").lstrip("/").lower() == norm:
            return {
                "file_path": it["file_path"],
                "script_text": it.get("script_text", ""),
                "usage_count": it["usage_count"],
                "usages": it["usages"],
            }
    return {"file_path": path, "script_text": "", "usage_count": 0, "usages": []}


@router.get("/stream")
def stream_voice_wav(
    request: Request,
    path: str = Query(..., min_length=3),
    force_refresh: bool = Query(default=False),
    _user: User = Depends(get_current_user_or_query_token),
):
    """Download original raw G.711 A-law `.vce` (disk-cached) and stream 16-bit PCM WAV in memory (<1ms)."""
    rdir, fname = _validate_vce_path(path)
    ds = DsClient()
    try:
        res = ds.download_voice_vce(rdir, fname, force_refresh=force_refresh)
    except DsProtocolError as exc:
        raise HTTPException(status_code=404, detail=f"DS 음성 파일 조회 실패: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"DS 음성 스트림 오류: {exc}")

    wav_bytes = AudioConverter.vce_to_wav(res.body)
    total_len = len(wav_bytes)
    etag = f'"{hashlib.md5(res.body).hexdigest()}"'
    dur = AudioConverter.duration_seconds(res.body)

    base_headers = {
        "Accept-Ranges": "bytes",
        "ETag": etag,
        "Cache-Control": "private, max-age=3600",
        "X-Audio-Duration-Sec": str(dur),
        "X-Audio-Source-Bytes": str(len(res.body)),
        "X-Audio-From-Cache": "true" if res.from_cache else "false",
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
