"""Tests for local voice catalog folder creation, item metadata/audio editing, deletion, and typed confirmation gates."""
from __future__ import annotations

import base64
from pathlib import Path

from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from sqlalchemy import func

from app.config import get_settings
from app.db.local_db import AuditLog, LocalVoiceFolder, LocalVoiceOverride, SessionLocal, TtsUsageLog
from app.main import app
from app.services.audio_converter import AudioConverter
from app.services.tts_service import tts_service


def _auth_headers(client: TestClient) -> dict[str, str]:
    resp = client.post("/api/auth/login", json={"username": "admin", "password": "ucess123!"})
    assert resp.status_code == 200
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_local_voice_folder_edit_audio_replace_and_delete():
    sample_vce = bytes([0xD5, 0x55, 0x2A, 0xAA] * 400)  # 1600 bytes = 0.2s
    sample_wav = AudioConverter.vce_to_wav(sample_vce)
    b64_wav = base64.b64encode(sample_wav).decode("ascii")
    created_vce_files: list[Path] = []

    with TestClient(app) as client:
        with SessionLocal() as db:
            max_folder_id = db.query(func.coalesce(func.max(LocalVoiceFolder.id), 0)).scalar() or 0
            max_ov_id = db.query(func.coalesce(func.max(LocalVoiceOverride.id), 0)).scalar() or 0
            max_audit_id = db.query(func.coalesce(func.max(AuditLog.id), 0)).scalar() or 0

        try:
            headers = _auth_headers(client)

            # 1. Create a local voice folder
            f_res = client.post(
                "/api/voices/local/folders",
                headers=headers,
                json={
                    "record_dir": "pytest_tmp_folder/sub",
                    "site_code": 19,
                    "site_name": "카닥",
                    "description": "테스트 폴더",
                },
            )
            assert f_res.status_code == 200
            folder_id = f_res.json()["id"]
            assert f_res.json()["record_dir"] == "pytest_tmp_folder/sub"

            # Folder appears in GET /api/voices -> folders
            cat = client.get("/api/voices", headers=headers)
            assert cat.status_code == 200
            assert any(f["record_dir"] == "pytest_tmp_folder/sub" for f in cat.json().get("folders", []))

            # 2. Edit voice item — MUST reject invalid confirmation phrase
            bad_upd = client.put(
                "/api/voices/local/item",
                headers=headers,
                json={
                    "original_file_path": "pytest_orig/sample_voice.vce",
                    "record_dir": "pytest_tmp_folder/sub",
                    "file_name": "renamed_voice.vce",
                    "script_text": "수정된 안내 멘트입니다.",
                    "confirm_text": "수정",
                },
            )
            assert bad_upd.status_code == 400

            # Valid typed confirmation ("수정한다") with WAV audio replacement -> auto-converted to 8kHz .vce
            ok_upd = client.put(
                "/api/voices/local/item",
                headers=headers,
                json={
                    "original_file_path": "pytest_orig/sample_voice.vce",
                    "record_dir": "pytest_tmp_folder/sub",
                    "file_name": "renamed_voice.vce",
                    "script_text": "수정된 안내 멘트입니다.",
                    "audio_base64": b64_wav,
                    "audio_filename": "new_clip.wav",
                    "confirm_text": "수정한다",
                },
            )
            assert ok_upd.status_code == 200
            upd_data = ok_upd.json()
            assert upd_data["file_path"] == "pytest_tmp_folder/sub/renamed_voice.vce"
            assert upd_data["has_local_audio"] is True
            assert upd_data["replaced_audio_bytes"] == 1600

            # Track created local vce artifact for cleanup
            with SessionLocal() as db:
                ov = db.query(LocalVoiceOverride).filter(LocalVoiceOverride.id > max_ov_id).first()
                if ov and ov.local_vce_filename:
                    created_vce_files.append(get_settings().data_root / "local_voices" / ov.local_vce_filename)

            # Streaming the edited voice serves our replaced audio seamlessly
            stream = client.get(
                "/api/voices/stream?path=pytest_tmp_folder/sub/renamed_voice.vce",
                headers=headers,
            )
            assert stream.status_code == 200
            assert stream.content[:4] == b"RIFF"

            # 3. Soft-delete voice item — MUST reject invalid confirmation phrase
            bad_del = client.post(
                "/api/voices/local/item/delete",
                headers=headers,
                json={
                    "original_file_path": "pytest_orig/sample_voice.vce",
                    "confirm_text": "삭제",
                },
            )
            assert bad_del.status_code == 400

            ok_del = client.post(
                "/api/voices/local/item/delete",
                headers=headers,
                json={
                    "original_file_path": "pytest_orig/sample_voice.vce",
                    "confirm_text": "삭제한다",
                },
            )
            assert ok_del.status_code == 200

            # 4. Delete empty local folder — requires "삭제한다"
            bad_fdel = client.delete(f"/api/voices/local/folders/{folder_id}?confirm_text=no", headers=headers)
            assert bad_fdel.status_code == 400
            ok_fdel = client.delete(f"/api/voices/local/folders/{folder_id}?confirm_text=삭제한다", headers=headers)
            assert ok_fdel.status_code == 200
        finally:
            with SessionLocal() as db:
                db.query(LocalVoiceFolder).filter(LocalVoiceFolder.id > max_folder_id).delete()
                db.query(LocalVoiceOverride).filter(LocalVoiceOverride.id > max_ov_id).delete()
                db.query(AuditLog).filter(AuditLog.id > max_audit_id).delete()
                db.commit()
            for f in created_vce_files:
                try:
                    f.unlink(missing_ok=True)
                except Exception:
                    pass


def test_create_local_voice_from_tts(tmp_path, monkeypatch):
    sample_vce = bytes([0xD5, 0x55, 0x2A, 0xAA] * 500)  # 2000 bytes = 0.25s
    sample_wav = AudioConverter.vce_to_wav(sample_vce)
    b64_wav = base64.b64encode(sample_wav).decode("ascii")
    created_vce_files: list[Path] = []

    monkeypatch.setattr(type(tts_service), "cache_dir", property(lambda self: tmp_path))
    monkeypatch.setattr(tts_service, "resolve_api_key", lambda db=None: ("AIzaSyTestMockKey1234567", "env"))

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"audioContent": b64_wav}

    with TestClient(app) as client:
        with SessionLocal() as db:
            max_folder_id = db.query(func.coalesce(func.max(LocalVoiceFolder.id), 0)).scalar() or 0
            max_ov_id = db.query(func.coalesce(func.max(LocalVoiceOverride.id), 0)).scalar() or 0
            max_usage_id = db.query(func.coalesce(func.max(TtsUsageLog.id), 0)).scalar() or 0
            max_audit_id = db.query(func.coalesce(func.max(AuditLog.id), 0)).scalar() or 0

        try:
            headers = _auth_headers(client)
            with patch("app.services.tts_service.httpx.Client") as mock_http:
                mock_http.return_value.__enter__.return_value.post.return_value = fake_resp
                res = client.post(
                    "/api/voices/local/create-from-tts",
                    headers=headers,
                    json={
                        "text": "안녕하세요 원샷 TTS 테스트 멘트입니다.",
                        "voice_name": "ko-KR-Standard-A",
                        "speaking_rate": 1.0,
                        "pitch": 0.0,
                        "telephony_opt": True,
                        "record_dir": "pytest_tts_folder",
                        "file_name": "oneshot_greeting.vce",
                        "site_code": 19,
                        "site_name": "카닥",
                    },
                )
            assert res.status_code == 200
            data = res.json()
            assert data["ok"] is True
            assert data["item"]["file_path"] == "pytest_tts_folder/oneshot_greeting.vce"
            assert data["item"]["script_text"] == "안녕하세요 원샷 TTS 테스트 멘트입니다."
            assert data["vce_bytes_len"] == 2000
            assert data["duration_sec"] == 0.25

            with SessionLocal() as db:
                for ov in db.query(LocalVoiceOverride).filter(LocalVoiceOverride.id > max_ov_id).all():
                    if ov.local_vce_filename:
                        created_vce_files.append(get_settings().data_root / "local_voices" / ov.local_vce_filename)

            # Verify it immediately appears in voice catalog & streams cleanly
            cat = client.get("/api/voices?search=oneshot_greeting", headers=headers)
            assert cat.status_code == 200
            assert any(it["file_path"] == "pytest_tts_folder/oneshot_greeting.vce" for it in cat.json()["items"])

            stream = client.get("/api/voices/stream?path=pytest_tts_folder/oneshot_greeting.vce", headers=headers)
            assert stream.status_code == 200
            assert stream.content[:4] == b"RIFF"
        finally:
            with SessionLocal() as db:
                db.query(LocalVoiceFolder).filter(LocalVoiceFolder.id > max_folder_id).delete()
                db.query(LocalVoiceOverride).filter(LocalVoiceOverride.id > max_ov_id).delete()
                db.query(TtsUsageLog).filter(TtsUsageLog.id > max_usage_id).delete()
                db.query(AuditLog).filter(AuditLog.id > max_audit_id).delete()
                db.commit()
            for f in created_vce_files:
                try:
                    f.unlink(missing_ok=True)
                except Exception:
                    pass
