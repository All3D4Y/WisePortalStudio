"""Modular TTS Provider Interface (Milestone 3 pluggable architecture).

M1/M2 keep TTS decoupled behind `TtsProvider` + `AudioConverter` so OSS engines
(MeloTTS, Supertonic) or commercial IVR-licensed engines (Azure AI Speech S0,
Google Cloud TTS) can be swapped in without touching scenario/voice pipelines.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import List


@dataclass(frozen=True)
class TtsVoiceInfo:
    voice_id: str
    name: str
    language: str
    gender: str
    provider: str


class TtsProvider(ABC):
    provider_name: str = "abstract"

    @abstractmethod
    def synthesize(self, text: str, voice: str, speed: float = 1.0) -> bytes:
        """Synthesize text into 8000 Hz 16-bit mono PCM bytes (or WAV bytes)."""

    @abstractmethod
    def list_voices(self) -> List[TtsVoiceInfo]:
        """List available voice profiles for this provider."""


class DisabledTtsProvider(TtsProvider):
    provider_name = "disabled"

    def synthesize(self, text: str, voice: str, speed: float = 1.0) -> bytes:
        raise NotImplementedError(
            "TTS provider is disabled in Milestone 1 (configure TTS_PROVIDER in Milestone 3)."
        )

    def list_voices(self) -> List[TtsVoiceInfo]:
        return []


def get_tts_provider(provider_name: str = "disabled") -> TtsProvider:
    if provider_name in ("", "disabled", "none"):
        return DisabledTtsProvider()
    raise ValueError(f"Unsupported TTS provider: {provider_name}")
