"""Unit & API tests for Google Cloud TTS service, .vce conversion, SHA-256 caching, and guardrails."""
from __future__ import annotations

import base64
from datetime import timedelta
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
from sqlalchemy import func

from app.db.local_db import AuditLog, SessionLocal, TtsClip, TtsUsageLog, utcnow
from app.main import app
from app.services.audio_converter import AudioConverter
from app.services.tts_service import classify_voice_tier, mask_api_key, tts_service


def _auth_headers(client: TestClient) -> dict[str, str]:
    resp = client.post("/api/auth/login", json={"username": "admin", "password": "ucess123!"})
    assert resp.status_code == 200
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_tts_helpers():
    assert classify_voice_tier("ko-KR-Neural2-A") == "neural2"
    assert classify_voice_tier("ko-KR-Wavenet-B") == "wavenet"
    assert classify_voice_tier("ko-KR-Standard-C") == "standard"
    assert classify_voice_tier("ko-KR-Chirp3-HD-Aoede") == "chirp3_hd"
    assert classify_voice_tier("en-US-Studio-O") == "studio"
    assert mask_api_key("AIzaSyABCDEF1234567890") == "AIzaSy...7890"


def test_tts_synthesize_cache_and_vce_roundtrip(tmp_path, monkeypatch):
    # Generate a valid 0.5-second 8kHz PCM WAV fixture via AudioConverter
    sample_vce = bytes([0xD5, 0x55, 0x2A, 0xAA] * 1000)  # 4000 bytes = 0.5s
    sample_wav = AudioConverter.vce_to_wav(sample_vce)
    b64_wav = base64.b64encode(sample_wav).decode("ascii")

    # Isolate cache directory to tmp_path so production cache stays clean
    monkeypatch.setattr(type(tts_service), "cache_dir", property(lambda self: tmp_path))
    # Inject mock API key without touching real studio.db
    monkeypatch.setattr(tts_service, "resolve_api_key", lambda db=None: ("AIzaSyTestMockKey1234567", "env"))

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"audioContent": b64_wav}

    with TestClient(app) as client:
        with SessionLocal() as db:
            max_usage_id = db.query(func.coalesce(func.max(TtsUsageLog.id), 0)).scalar() or 0
            max_clip_id = db.query(func.coalesce(func.max(TtsClip.id), 0)).scalar() or 0
            max_audit_id = db.query(func.coalesce(func.max(AuditLog.id), 0)).scalar() or 0

        try:
            headers = _auth_headers(client)

            # Studio tier must be rejected by cost guardrail
            bad = client.post(
                "/api/tts/synthesize",
                headers=headers,
                json={"text": "테스트", "voice_name": "ko-KR-Studio-A"},
            )
            assert bad.status_code == 400

            # 1st synthesis calls Google API once
            with patch("app.services.tts_service.httpx.Client") as mock_http:
                mock_http.return_value.__enter__.return_value.post.return_value = fake_resp
                r1 = client.post(
                    "/api/tts/synthesize",
                    headers=headers,
                    json={
                        "text": "안녕하세요 고객센터 테스트입니다.",
                        "voice_name": "ko-KR-Neural2-A",
                        "speaking_rate": 1.0,
                        "pitch": 0.0,
                        "telephony_opt": True,
                    },
                )
                assert r1.status_code == 200
                d1 = r1.json()
                assert d1["from_cache"] is False
                assert d1["vce_bytes_len"] == 4000
                assert d1["duration_sec"] == 0.5
                assert mock_http.return_value.__enter__.return_value.post.call_count == 1

                # 2nd identical synthesis MUST hit SHA-256 disk cache (0 Google calls!)
                r2 = client.post(
                    "/api/tts/synthesize",
                    headers=headers,
                    json={
                        "text": "안녕하세요 고객센터 테스트입니다.",
                        "voice_name": "ko-KR-Neural2-A",
                        "speaking_rate": 1.0,
                        "pitch": 0.0,
                        "telephony_opt": True,
                    },
                )
                assert r2.status_code == 200
                d2 = r2.json()
                assert d2["from_cache"] is True
                assert d2["cache_key"] == d1["cache_key"]
                assert mock_http.return_value.__enter__.return_value.post.call_count == 1

            # Audio stream endpoints (.ivr.wav & .vce download) work cleanly
            a_ivr = client.get(f"/api/tts/audio/{d1['cache_key']}?fmt=ivr", headers=headers)
            assert a_ivr.status_code == 200
            assert a_ivr.headers["content-type"].startswith("audio/wav")
            assert a_ivr.content[:4] == b"RIFF"

            a_vce = client.get(f"/api/tts/audio/{d1['cache_key']}?fmt=vce", headers=headers)
            assert a_vce.status_code == 200
            assert len(a_vce.content) == 4000

            # Save -> list -> delete test clip
            c_create = client.post(
                "/api/tts/clips",
                headers=headers,
                json={
                    "title": "pytest-clip",
                    "script_text": "안녕하세요 고객센터 테스트입니다.",
                    "voice_name": "ko-KR-Neural2-A",
                    "speaking_rate": 1.0,
                    "pitch": 0.0,
                    "telephony_opt": True,
                    "cache_key": d1["cache_key"],
                    "duration_sec": d1["duration_sec"],
                    "vce_bytes_len": d1["vce_bytes_len"],
                },
            )
            assert c_create.status_code == 200
            clip_id = c_create.json()["id"]

            c_list = client.get("/api/tts/clips", headers=headers)
            assert c_list.status_code == 200
            matched = [item for item in c_list.json()["items"] if item["id"] == clip_id]
            assert len(matched) == 1
            assert matched[0]["days_remaining"] == 7

            # Verify clips older than 7 days are automatically purged on list
            with SessionLocal() as db:
                stale = TtsClip(
                    title="stale-clip-8d",
                    script_text="오래된 클립",
                    voice_name="ko-KR-Standard-A",
                    model_tier="standard",
                    speaking_rate="1.0",
                    pitch="0.0",
                    telephony_opt=True,
                    cache_key=d1["cache_key"],
                    duration_sec="0.5",
                    vce_bytes_len=4000,
                    created_by="admin",
                    created_at=utcnow() - timedelta(days=8),
                )
                db.add(stale)
                db.commit()
                stale_id = stale.id

            c_list2 = client.get("/api/tts/clips", headers=headers)
            assert c_list2.status_code == 200
            ids_after = {item["id"] for item in c_list2.json()["items"]}
            assert stale_id not in ids_after
            assert clip_id in ids_after

            c_del = client.delete(f"/api/tts/clips/{clip_id}", headers=headers)
            assert c_del.status_code == 200
        finally:
            # Keep production studio.db spotless after test run
            with SessionLocal() as db:
                db.query(TtsUsageLog).filter(TtsUsageLog.id > max_usage_id).delete()
                db.query(TtsClip).filter(TtsClip.id > max_clip_id).delete()
                db.query(AuditLog).filter(AuditLog.id > max_audit_id).delete()
                db.commit()
