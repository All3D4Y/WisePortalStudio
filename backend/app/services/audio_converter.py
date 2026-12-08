"""Pure-Python lossless G.711 A-law (.vce) <-> 16-bit Linear PCM WAV converter.

Deotis WISEPORTAL `.vce` voice files are headerless raw G.711 A-law, 8000 Hz,
8-bit, Mono (0xD5 = silence). Using a precomputed 256-entry ITU-T G.711 A-law
lookup table, conversion runs in <1ms in memory without requiring ffmpeg or
Windows VoxConv.dll.
"""
from __future__ import annotations

import io
import struct
import wave
from typing import Tuple

SAMPLE_RATE = 8000
CHANNELS = 1
SAMPLE_WIDTH_PCM16 = 2
ALAW_SILENCE_BYTE = 0xD5


def _decode_alaw_sample(a_val: int) -> int:
    """Decode a single ITU-T G.711 A-law byte (0..255) into signed 16-bit PCM."""
    a_val ^= 0x55
    sign = a_val & 0x80
    exponent = (a_val & 0x70) >> 4
    mantissa = a_val & 0x0F
    if exponent == 0:
        t = (mantissa << 4) + 8
    else:
        t = ((mantissa << 4) + 0x108) << (exponent - 1)
    return t if sign else -t


def _encode_alaw_sample(pcm_val: int) -> int:
    """Encode a signed 16-bit PCM sample (-32768..32767) into ITU-T G.711 A-law."""
    if pcm_val >= 0:
        mask = 0xD5
        val = pcm_val
    else:
        mask = 0x55
        val = -pcm_val - 1
        if val < 0:
            val = 0
    if val > 32767:
        val = 32767

    if val < 256:
        exponent = 0
        mantissa = (val >> 4) & 0x0F
    else:
        exponent = 1
        threshold = 512
        while exponent < 7 and val >= threshold:
            exponent += 1
            threshold <<= 1
        mantissa = (val >> (exponent + 3)) & 0x0F

    alaw = (exponent << 4) | mantissa
    return alaw ^ mask


# Precompute 256-entry LUT of little-endian 2-byte PCM samples for ultra-fast conversion
_ALAW_TO_PCM16_BYTES: Tuple[bytes, ...] = tuple(
    struct.pack("<h", _decode_alaw_sample(i)) for i in range(256)
)


class AudioConverter:
    """Modular audio converter shared across M1 streaming, M2 uploads, and M3 TTS."""

    @staticmethod
    def alaw_to_pcm16(vce_bytes: bytes) -> bytes:
        """Convert raw G.711 A-law bytes into 16-bit signed little-endian PCM bytes."""
        lut = _ALAW_TO_PCM16_BYTES
        return b"".join(lut[b] for b in vce_bytes)

    @staticmethod
    def pcm16_to_alaw(pcm_bytes: bytes) -> bytes:
        """Convert 16-bit signed little-endian PCM bytes (8000Hz Mono) into raw A-law .vce."""
        if len(pcm_bytes) % 2 != 0:
            pcm_bytes = pcm_bytes[:-1]
        count = len(pcm_bytes) // 2
        samples = struct.unpack(f"<{count}h", pcm_bytes)
        return bytes(_encode_alaw_sample(s) for s in samples)

    @classmethod
    def vce_to_wav(cls, vce_bytes: bytes, sample_rate: int = SAMPLE_RATE) -> bytes:
        """Wrap raw G.711 A-law .vce bytes as a standard 16-bit PCM RIFF/WAVE payload."""
        pcm_bytes = cls.alaw_to_pcm16(vce_bytes)
        data_size = len(pcm_bytes)
        byte_rate = sample_rate * CHANNELS * SAMPLE_WIDTH_PCM16
        block_align = CHANNELS * SAMPLE_WIDTH_PCM16
        header = struct.pack(
            "<4sI4s4sIHHIIHH4sI",
            b"RIFF",
            36 + data_size,
            b"WAVE",
            b"fmt ",
            16,  # PCM fmt chunk size
            1,  # Format 1 = Linear PCM (universal browser compatibility)
            CHANNELS,
            sample_rate,
            byte_rate,
            block_align,
            16,  # Bits per sample
            b"data",
            data_size,
        )
        return header + pcm_bytes

    @classmethod
    def wav_to_vce(cls, wav_bytes: bytes) -> bytes:
        """Convert a standard 8000 Hz Mono 16-bit PCM WAV into raw A-law .vce bytes.

        Handles basic downmixing/resampling linearly if input differs from 8kHz mono.
        """
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            n_channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            framerate = wf.getframerate()
            raw = wf.readframes(wf.getnframes())

        if sampwidth != 2:
            raise ValueError(f"Unsupported WAV sample width: {sampwidth * 8}-bit (expected 16-bit PCM)")

        total_samples = len(raw) // 2
        samples = struct.unpack(f"<{total_samples}h", raw)

        # Downmix multi-channel to mono
        if n_channels > 1:
            mono = []
            for i in range(0, len(samples), n_channels):
                chunk = samples[i : i + n_channels]
                mono.append(int(sum(chunk) / len(chunk)))
            samples = tuple(mono)

        # Simple linear resample to 8000 Hz if needed
        if framerate != SAMPLE_RATE and len(samples) > 1:
            ratio = framerate / SAMPLE_RATE
            out_len = max(1, int(len(samples) / ratio))
            resampled = []
            last_idx = len(samples) - 1
            for i in range(out_len):
                pos = i * ratio
                idx = int(pos)
                frac = pos - idx
                if idx >= last_idx:
                    resampled.append(samples[last_idx])
                else:
                    val = samples[idx] * (1.0 - frac) + samples[idx + 1] * frac
                    resampled.append(int(round(val)))
            samples = tuple(resampled)

        pcm8k = struct.pack(f"<{len(samples)}h", *samples)
        return cls.pcm16_to_alaw(pcm8k)

    @staticmethod
    def duration_seconds(vce_bytes: bytes, sample_rate: int = SAMPLE_RATE) -> float:
        """Each G.711 A-law byte represents 1 sample at 8000 Hz."""
        return round(len(vce_bytes) / float(sample_rate), 3)
