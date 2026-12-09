"""Google Cloud Text-to-Speech integration with native 8kHz IVR .vce conversion,
SHA-256 disk caching, and transparent monthly free-tier tracking.

Zero Oracle/DS writes — strictly local synthesis, preview, caching, and download.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.local_db import TtsClip, TtsSetting, TtsUsageLog, utcnow
from app.services.audio_converter import AudioConverter

GOOGLE_TTS_BASE = "https://texttospeech.googleapis.com/v1"
MAX_TTS_CHARS = 2000
CLIP_RETENTION_DAYS = 7

# Monthly free allowances & per-1M pay-as-you-go rates (USD) by Google Cloud TTS model tier
TIER_QUOTAS: Dict[str, Dict[str, Any]] = {
    "standard": {"label": "Standard", "free_chars": 4_000_000, "price_per_1m_usd": 4.0},
    "wavenet": {"label": "WaveNet", "free_chars": 1_000_000, "price_per_1m_usd": 4.0},
    "neural2": {"label": "Neural2", "free_chars": 1_000_000, "price_per_1m_usd": 16.0},
    "chirp3_hd": {"label": "Chirp 3: HD", "free_chars": 1_000_000, "price_per_1m_usd": 30.0},
}

RECOMMENDED_IVR_VOICES = {
    "ko-KR-Standard-A": "기본 여성 · 기본값 (무료 4M)",
    "ko-KR-Standard-B": "기본 여성 · 무료 4M",
    "ko-KR-Standard-C": "기본 남성 · 무료 4M",
    "ko-KR-Standard-D": "기본 남성 · 무료 4M",
    "ko-KR-Neural2-A": "차분한 여성 · IVR 추천",
    "ko-KR-Neural2-B": "명료한 여성 · IVR 추천",
    "ko-KR-Neural2-C": "안정적 남성 · IVR 추천",
    "ko-KR-Wavenet-A": "부드러운 여성 · 가성비",
    "ko-KR-Wavenet-B": "또렷한 여성 · 가성비",
    "ko-KR-Wavenet-C": "중저음 남성",
    "ko-KR-Wavenet-D": "밝은 남성",
}

CURATED_FALLBACK_VOICES: List[Dict[str, Any]] = [
    {"name": "ko-KR-Standard-A", "gender": "FEMALE", "tier": "standard", "supports_pitch": True, "supports_telephony": True, "recommended": True, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Standard-A"]},
    {"name": "ko-KR-Standard-B", "gender": "FEMALE", "tier": "standard", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Standard-B"]},
    {"name": "ko-KR-Standard-C", "gender": "MALE", "tier": "standard", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Standard-C"]},
    {"name": "ko-KR-Standard-D", "gender": "MALE", "tier": "standard", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Standard-D"]},
    {"name": "ko-KR-Neural2-A", "gender": "FEMALE", "tier": "neural2", "supports_pitch": True, "supports_telephony": True, "recommended": True, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Neural2-A"]},
    {"name": "ko-KR-Neural2-B", "gender": "FEMALE", "tier": "neural2", "supports_pitch": True, "supports_telephony": True, "recommended": True, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Neural2-B"]},
    {"name": "ko-KR-Neural2-C", "gender": "MALE", "tier": "neural2", "supports_pitch": True, "supports_telephony": True, "recommended": True, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Neural2-C"]},
    {"name": "ko-KR-Wavenet-A", "gender": "FEMALE", "tier": "wavenet", "supports_pitch": True, "supports_telephony": True, "recommended": True, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Wavenet-A"]},
    {"name": "ko-KR-Wavenet-B", "gender": "FEMALE", "tier": "wavenet", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Wavenet-B"]},
    {"name": "ko-KR-Wavenet-C", "gender": "MALE", "tier": "wavenet", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Wavenet-C"]},
    {"name": "ko-KR-Wavenet-D", "gender": "MALE", "tier": "wavenet", "supports_pitch": True, "supports_telephony": True, "recommended": False, "hint": RECOMMENDED_IVR_VOICES["ko-KR-Wavenet-D"]},
]

_SAFE_CACHE_KEY_RE = re.compile(r"^[a-f0-9]{16,64}$")


def classify_voice_tier(voice_name: str) -> str:
    low = (voice_name or "").lower()
    if "chirp3-hd" in low or "chirp-hd" in low or "chirp" in low:
        return "chirp3_hd"
    if "neural2" in low:
        return "neural2"
    if "wavenet" in low:
        return "wavenet"
    if "standard" in low:
        return "standard"
    if "studio" in low:
        return "studio"
    return "neural2"


def mask_api_key(key: str) -> str:
    k = (key or "").strip()
    if not k:
        return ""
    if len(k) <= 10:
        return "*" * len(k)
    return f"{k[:6]}...{k[-4:]}"


def current_month_key() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


class GoogleTtsService:
    def __init__(self) -> None:
        self._voices_cache: Optional[Tuple[float, List[Dict[str, Any]]]] = None

    @property
    def cache_dir(self) -> Path:
        p = get_settings().cache_root / "tts"
        p.mkdir(parents=True, exist_ok=True)
        return p

    def resolve_api_key(self, db: Optional[Session] = None) -> Tuple[str, str]:
        """Return (api_key, source) where source is 'db' | 'env' | 'none'."""
        if db is not None:
            row = db.query(TtsSetting).order_by(TtsSetting.id.asc()).first()
            if row and (row.api_key or "").strip():
                return row.api_key.strip(), "db"
        env_key = (get_settings().google_tts_api_key or "").strip()
        if env_key:
            return env_key, "env"
        return "", "none"

    def get_defaults(self, db: Session) -> Dict[str, Any]:
        row = db.query(TtsSetting).order_by(TtsSetting.id.asc()).first()
        if not row:
            return {
                "default_voice": "ko-KR-Standard-A",
                "default_rate": 1.0,
                "default_pitch": 0.0,
                "default_telephony": True,
            }
        return {
            "default_voice": row.default_voice or "ko-KR-Standard-A",
            "default_rate": float(row.default_rate or 1.0),
            "default_pitch": float(row.default_pitch or 0.0),
            "default_telephony": bool(row.default_telephony),
        }

    def get_monthly_usage(self, db: Session, month_key: Optional[str] = None) -> Dict[str, Any]:
        mkey = month_key or current_month_key()
        rows = (
            db.query(
                TtsUsageLog.model_tier,
                func.sum(TtsUsageLog.char_count),
                func.count(TtsUsageLog.id),
            )
            .filter(TtsUsageLog.month_key == mkey, TtsUsageLog.from_cache.is_(False))
            .group_by(TtsUsageLog.model_tier)
            .all()
        )
        cached_hits = (
            db.query(func.count(TtsUsageLog.id))
            .filter(TtsUsageLog.month_key == mkey, TtsUsageLog.from_cache.is_(True))
            .scalar()
            or 0
        )

        used_by_tier = {tier: (int(chars or 0), int(cnt or 0)) for tier, chars, cnt in rows}
        tiers_summary: List[Dict[str, Any]] = []
        total_billed_chars = 0
        total_estimated_usd = 0.0

        for tier_code, meta in TIER_QUOTAS.items():
            used_chars, req_count = used_by_tier.get(tier_code, (0, 0))
            total_billed_chars += used_chars
            free_limit = int(meta["free_chars"])
            overage = max(0, used_chars - free_limit)
            est_usd = round((overage / 1_000_000.0) * float(meta["price_per_1m_usd"]), 4)
            total_estimated_usd += est_usd
            tiers_summary.append(
                {
                    "tier": tier_code,
                    "label": meta["label"],
                    "used_chars": used_chars,
                    "free_chars": free_limit,
                    "usage_pct": round((used_chars / float(free_limit)) * 100.0, 2) if free_limit else 0.0,
                    "requests": req_count,
                    "estimated_usd": est_usd,
                    "price_per_1m_usd": meta["price_per_1m_usd"],
                }
            )

        return {
            "month": mkey,
            "total_billed_chars": total_billed_chars,
            "cached_hits": int(cached_hits),
            "estimated_usd": round(total_estimated_usd, 4),
            "tiers": tiers_summary,
        }

    def get_status(self, db: Session) -> Dict[str, Any]:
        self.purge_expired_clips(db)
        api_key, source = self.resolve_api_key(db)
        clip_count = db.query(func.count(TtsClip.id)).scalar() or 0
        return {
            "provider": "google",
            "ready": bool(api_key),
            "key_source": source,
            "masked_key": mask_api_key(api_key),
            "max_chars": MAX_TTS_CHARS,
            "clip_retention_days": CLIP_RETENTION_DAYS,
            "defaults": self.get_defaults(db),
            "usage": self.get_monthly_usage(db),
            "clip_count": int(clip_count),
        }

    def _parse_google_error(self, resp: httpx.Response) -> str:
        try:
            body = resp.json()
            err = body.get("error") or {}
            msg = str(err.get("message") or resp.text[:220]).strip()
            status = str(err.get("status") or f"HTTP {resp.status_code}")
            reasons: List[str] = []
            meta_hints: List[str] = []
            for d in err.get("details") or []:
                if not isinstance(d, dict):
                    continue
                if d.get("reason"):
                    reasons.append(str(d["reason"]))
                meta = d.get("metadata")
                if isinstance(meta, dict):
                    for k in ("service", "consumer", "ip", "referer"):
                        if meta.get(k):
                            meta_hints.append(f"{k}={meta[k]}")

            reason_str = "/".join(dict.fromkeys(reasons))
            guide = ""
            if "BILLING_DISABLED" in reasons:
                guide = " → GCP 콘솔 [결제]에서 프로젝트에 결제 계정을 연결해 주세요(무료 한도 내 $0)."
            elif "SERVICE_DISABLED" in reasons:
                guide = " → GCP 콘솔 [API 및 서비스 > 라이브러리]에서 'Cloud Text-to-Speech API'를 [사용]으로 켜주세요."
            elif "API_KEY_IP_ADDRESS_BLOCKED" in reasons:
                guide = " → API 키 [애플리케이션 제한사항]에 서버 외부 IP를 허용하거나 '없음'으로 변경해 주세요."
            elif "API_KEY_HTTP_REFERRER_BLOCKED" in reasons:
                guide = " → 서버 호출은 HTTP 리퍼러가 없으므로 API 키 [애플리케이션 제한사항]을 '없음' 또는 IP 제한으로 변경해 주세요."
            elif "API_KEY_SERVICE_BLOCKED" in reasons:
                guide = " → API 키 [API 제한사항]에 'Cloud Text-to-Speech API'를 추가해 주세요."

            code_part = f"{status}/{reason_str}" if reason_str else status
            extra = f" [{', '.join(meta_hints)}]" if meta_hints else ""
            return f"Google TTS 오류 ({code_part}): {msg}{extra}{guide}"
        except Exception:
            return f"Google TTS HTTP {resp.status_code}: {resp.text[:220]}"

    def fetch_korean_voices(self, api_key: str, force_refresh: bool = False) -> List[Dict[str, Any]]:
        """Query Google Cloud TTS /v1/voices?languageCode=ko-KR (FREE API call, 0 chars billed)."""
        if not api_key:
            return list(CURATED_FALLBACK_VOICES)

        now = time.time()
        if not force_refresh and self._voices_cache and (now - self._voices_cache[0]) < 21600:
            return self._voices_cache[1]

        with httpx.Client(timeout=12.0) as client:
            resp = client.get(
                f"{GOOGLE_TTS_BASE}/voices",
                params={"languageCode": "ko-KR"},
                headers={"X-Goog-Api-Key": api_key},
            )
        if resp.status_code != 200:
            raise ValueError(self._parse_google_error(resp))

        raw_voices = resp.json().get("voices") or []
        tier_rank = {"standard": 0, "neural2": 1, "wavenet": 2, "chirp3_hd": 3}
        out: List[Dict[str, Any]] = []
        for v in raw_voices:
            name = str(v.get("name") or "").strip()
            if not name or not name.lower().startswith("ko-kr"):
                continue
            tier = classify_voice_tier(name)
            # Guardrail: exclude high-cost Studio voices ($160/1M) from default picker
            if tier == "studio" or tier not in TIER_QUOTAS:
                continue
            is_chirp = tier == "chirp3_hd"
            gender = str(v.get("ssmlGender") or "NEUTRAL").upper()
            hint = RECOMMENDED_IVR_VOICES.get(name)
            if not hint:
                g_kor = "여성" if gender == "FEMALE" else ("남성" if gender == "MALE" else "중성")
                hint = f"{TIER_QUOTAS[tier]['label']} {g_kor}"
            out.append(
                {
                    "name": name,
                    "gender": gender,
                    "tier": tier,
                    "tier_label": TIER_QUOTAS[tier]["label"],
                    "free_chars": TIER_QUOTAS[tier]["free_chars"],
                    "supports_pitch": not is_chirp,
                    "supports_telephony": not is_chirp,
                    "recommended": name in ("ko-KR-Standard-A", "ko-KR-Neural2-A", "ko-KR-Neural2-B", "ko-KR-Neural2-C", "ko-KR-Wavenet-A"),
                    "hint": hint,
                }
            )

        out.sort(key=lambda x: (tier_rank.get(x["tier"], 9), 0 if x["recommended"] else 1, x["name"]))
        if not out:
            out = list(CURATED_FALLBACK_VOICES)
        self._voices_cache = (now, out)
        return out

    def save_config(
        self,
        db: Session,
        api_key: Optional[str],
        clear_key: bool = False,
        default_voice: Optional[str] = None,
        default_rate: Optional[float] = None,
        default_pitch: Optional[float] = None,
        default_telephony: Optional[bool] = None,
        actor: str = "admin",
    ) -> Dict[str, Any]:
        verified_voice_count: Optional[int] = None
        if api_key is not None and api_key.strip() and not clear_key:
            # Verify key against FREE /v1/voices endpoint before storing
            voices = self.fetch_korean_voices(api_key.strip(), force_refresh=True)
            verified_voice_count = len(voices)

        row = db.query(TtsSetting).order_by(TtsSetting.id.asc()).first()
        if not row:
            row = TtsSetting(
                provider="google",
                api_key="" if clear_key else (api_key or "").strip(),
                default_voice=default_voice or "ko-KR-Standard-A",
                default_rate=str(default_rate if default_rate is not None else 1.0),
                default_pitch=str(default_pitch if default_pitch is not None else 0.0),
                default_telephony=True if default_telephony is None else bool(default_telephony),
                updated_by=actor,
            )
            db.add(row)
        else:
            if clear_key:
                row.api_key = ""
                self._voices_cache = None
            elif api_key is not None and api_key.strip():
                row.api_key = api_key.strip()
            if default_voice is not None:
                row.default_voice = default_voice.strip() or row.default_voice
            if default_rate is not None:
                row.default_rate = str(default_rate)
            if default_pitch is not None:
                row.default_pitch = str(default_pitch)
            if default_telephony is not None:
                row.default_telephony = bool(default_telephony)
            row.updated_by = actor
            row.updated_at = utcnow()

        db.commit()
        status = self.get_status(db)
        if verified_voice_count is not None:
            status["verified_voice_count"] = verified_voice_count
        return status

    def _build_cache_key(
        self,
        text: str,
        voice_name: str,
        speaking_rate: float,
        pitch: float,
        telephony_opt: bool,
    ) -> str:
        payload = json.dumps(
            {
                "v": 1,
                "provider": "google",
                "text": text,
                "voice": voice_name,
                "rate": round(speaking_rate, 3),
                "pitch": round(pitch, 2),
                "tel": bool(telephony_opt),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]

    def _artifact_paths(self, cache_key: str) -> Tuple[Path, Path, Path]:
        if not _SAFE_CACHE_KEY_RE.match(cache_key):
            raise ValueError("유효하지 않은 캐시 키입니다.")
        base = self.cache_dir
        return (
            base / f"{cache_key}.orig.wav",
            base / f"{cache_key}.vce",
            base / f"{cache_key}.ivr.wav",
        )

    def synthesize(
        self,
        db: Session,
        text: str,
        voice_name: str = "ko-KR-Neural2-A",
        speaking_rate: float = 1.0,
        pitch: float = 0.0,
        telephony_opt: bool = True,
        actor: str = "system",
    ) -> Dict[str, Any]:
        clean_text = (text or "").strip()
        if not clean_text:
            raise ValueError("합성할 멘트 내용을 입력하세요.")
        if len(clean_text) > MAX_TTS_CHARS:
            raise ValueError(f"단일 요청은 최대 {MAX_TTS_CHARS:,}자까지 지원합니다.")

        api_key, _ = self.resolve_api_key(db)
        if not api_key:
            raise ValueError("Google Cloud TTS API 키가 설정되지 않았습니다. 상단 설정에서 API 키를 먼저 등록하세요.")

        tier = classify_voice_tier(voice_name)
        if tier == "studio":
            raise ValueError("과금 보호 정책상 고가 Studio 음성은 비활성화되어 있습니다. Neural2/WaveNet/Chirp3-HD/Standard를 선택하세요.")

        is_chirp = tier == "chirp3_hd"
        eff_rate = max(0.5, min(2.0, float(speaking_rate)))
        eff_pitch = 0.0 if is_chirp else max(-12.0, min(12.0, float(pitch)))
        eff_tel = False if is_chirp else bool(telephony_opt)

        cache_key = self._build_cache_key(clean_text, voice_name, eff_rate, eff_pitch, eff_tel)
        orig_wav_path, vce_path, ivr_wav_path = self._artifact_paths(cache_key)
        char_count = len(clean_text)

        from_cache = orig_wav_path.is_file() and vce_path.is_file() and ivr_wav_path.is_file()
        if from_cache:
            vce_bytes = vce_path.read_bytes()
        else:
            is_ssml = clean_text.lower().startswith("<speak")
            input_obj = {"ssml": clean_text} if is_ssml else {"text": clean_text}
            audio_cfg: Dict[str, Any] = {
                "audioEncoding": "LINEAR16",
                "sampleRateHertz": 8000,
                "speakingRate": eff_rate,
            }
            if not is_chirp:
                audio_cfg["pitch"] = eff_pitch
            if eff_tel:
                audio_cfg["effectsProfileId"] = ["telephony-class-application"]

            body = {
                "input": input_obj,
                "voice": {
                    "languageCode": "ko-KR",
                    "name": voice_name,
                },
                "audioConfig": audio_cfg,
            }
            with httpx.Client(timeout=20.0) as client:
                resp = client.post(
                    f"{GOOGLE_TTS_BASE}/text:synthesize",
                    headers={"X-Goog-Api-Key": api_key},
                    json=body,
                )
            if resp.status_code != 200:
                raise ValueError(self._parse_google_error(resp))

            audio_b64 = resp.json().get("audioContent")
            if not audio_b64:
                raise ValueError("Google TTS 응답에 오디오 데이터가 없습니다.")

            orig_wav_bytes = base64.b64decode(audio_b64)
            # Lossless pure-Python conversion to WISEPORTAL 8kHz G.711 A-law .vce + browser preview WAV
            vce_bytes = AudioConverter.wav_to_vce(orig_wav_bytes)
            ivr_wav_bytes = AudioConverter.vce_to_wav(vce_bytes)

            orig_wav_path.write_bytes(orig_wav_bytes)
            vce_path.write_bytes(vce_bytes)
            ivr_wav_path.write_bytes(ivr_wav_bytes)

        # Record transparent usage log (cached hits log from_cache=True so billed count stays exact!)
        db.add(
            TtsUsageLog(
                month_key=current_month_key(),
                provider="google",
                model_tier=tier if tier in TIER_QUOTAS else "neural2",
                voice_name=voice_name,
                char_count=char_count,
                from_cache=from_cache,
                actor=actor,
            )
        )
        db.commit()

        dur = AudioConverter.duration_seconds(vce_bytes)
        return {
            "cache_key": cache_key,
            "voice_name": voice_name,
            "model_tier": tier,
            "speaking_rate": eff_rate,
            "pitch": eff_pitch,
            "telephony_opt": eff_tel,
            "char_count": char_count,
            "from_cache": from_cache,
            "duration_sec": dur,
            "vce_bytes_len": len(vce_bytes),
            "usage": self.get_monthly_usage(db),
        }

    def read_audio_artifact(self, cache_key: str, fmt: str = "ivr") -> Tuple[bytes, str, str]:
        orig_wav_path, vce_path, ivr_wav_path = self._artifact_paths(cache_key)
        f = (fmt or "ivr").lower()
        if f == "vce":
            if not vce_path.is_file():
                raise FileNotFoundError("캐시된 .vce 오디오를 찾을 수 없습니다.")
            return vce_path.read_bytes(), "application/octet-stream", f"tts_{cache_key[:10]}.vce"
        if f == "orig":
            if not orig_wav_path.is_file():
                raise FileNotFoundError("캐시된 원본 WAV 오디오를 찾을 수 없습니다.")
            return orig_wav_path.read_bytes(), "audio/wav", f"tts_{cache_key[:10]}_pcm.wav"
        if not ivr_wav_path.is_file():
            raise FileNotFoundError("캐시된 IVR 미리듣기 오디오를 찾을 수 없습니다.")
        return ivr_wav_path.read_bytes(), "audio/wav", f"tts_{cache_key[:10]}_ivr8k.wav"

    @staticmethod
    def _as_utc(dt: Optional[datetime]) -> datetime:
        if dt is None:
            return utcnow()
        return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)

    def purge_expired_clips(self, db: Session) -> int:
        """Delete saved TTS comparison clips older than CLIP_RETENTION_DAYS (7 days)."""
        cutoff = utcnow() - timedelta(days=CLIP_RETENTION_DAYS)
        rows = db.query(TtsClip).all()
        expired_ids = [r.id for r in rows if self._as_utc(r.created_at) < cutoff]
        if not expired_ids:
            return 0
        db.query(TtsClip).filter(TtsClip.id.in_(expired_ids)).delete(synchronize_session=False)
        db.commit()
        return len(expired_ids)

    def _serialize_clip(self, r: TtsClip) -> Dict[str, Any]:
        created_utc = self._as_utc(r.created_at)
        expires_utc = created_utc + timedelta(days=CLIP_RETENTION_DAYS)
        rem_sec = (expires_utc - utcnow()).total_seconds()
        days_remaining = max(0, int((rem_sec + 86399) // 86400))
        return {
            "id": r.id,
            "title": r.title,
            "script_text": r.script_text,
            "voice_name": r.voice_name,
            "model_tier": r.model_tier,
            "speaking_rate": float(r.speaking_rate or 1.0),
            "pitch": float(r.pitch or 0.0),
            "telephony_opt": bool(r.telephony_opt),
            "cache_key": r.cache_key,
            "duration_sec": float(r.duration_sec or 0.0),
            "vce_bytes_len": int(r.vce_bytes_len or 0),
            "created_by": r.created_by,
            "created_at": created_utc.isoformat(),
            "expires_at": expires_utc.isoformat(),
            "days_remaining": days_remaining,
        }

    def list_clips(self, db: Session) -> List[Dict[str, Any]]:
        self.purge_expired_clips(db)
        rows = db.query(TtsClip).order_by(TtsClip.id.desc()).limit(60).all()
        return [self._serialize_clip(r) for r in rows]

    def save_clip(
        self,
        db: Session,
        title: str,
        script_text: str,
        voice_name: str,
        speaking_rate: float,
        pitch: float,
        telephony_opt: bool,
        cache_key: str,
        duration_sec: float,
        vce_bytes_len: int,
        actor: str = "system",
    ) -> Dict[str, Any]:
        self.purge_expired_clips(db)
        # Ensure artifact exists
        _, vce_path, _ = self._artifact_paths(cache_key)
        if not vce_path.is_file():
            raise ValueError("먼저 음성을 생성한 뒤 클립을 저장하세요.")
        rec = TtsClip(
            title=(title or "").strip() or script_text.strip()[:28],
            script_text=script_text.strip(),
            voice_name=voice_name,
            model_tier=classify_voice_tier(voice_name),
            speaking_rate=str(speaking_rate),
            pitch=str(pitch),
            telephony_opt=bool(telephony_opt),
            cache_key=cache_key,
            duration_sec=str(duration_sec),
            vce_bytes_len=int(vce_bytes_len),
            created_by=actor,
        )
        db.add(rec)
        db.commit()
        db.refresh(rec)
        return self._serialize_clip(rec)

    def delete_clip(self, db: Session, clip_id: int) -> None:
        rec = db.query(TtsClip).filter(TtsClip.id == clip_id).first()
        if not rec:
            raise ValueError("삭제할 클립을 찾을 수 없습니다.")
        db.delete(rec)
        db.commit()


tts_service = GoogleTtsService()
