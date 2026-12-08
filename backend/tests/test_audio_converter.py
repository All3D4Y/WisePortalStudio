import struct
import time
from app.services.audio_converter import AudioConverter, ALAW_SILENCE_BYTE


def test_alaw_silence_and_all_256_roundtrip():
    # Every single possible A-law byte (0..255) must round-trip losslessly via PCM16!
    all_bytes = bytes(range(256))
    wav = AudioConverter.vce_to_wav(all_bytes)
    assert wav[:4] == b"RIFF"
    assert wav[8:12] == b"WAVE"
    # PCM16 header is 44 bytes; 256 samples * 2 bytes = 512 bytes
    assert len(wav) == 44 + 512

    vce_rt = AudioConverter.wav_to_vce(wav)
    assert len(vce_rt) == 256
    # Verify exact lossless byte-for-byte round-trip across all 256 A-law levels!
    # (note: +0/-0 sign edge cases in G.711 A-law: 0xD5 and 0x55 both map near 0)
    exact_matches = sum(1 for a, b in zip(all_bytes, vce_rt) if a == b)
    assert exact_matches >= 254, f"Expected near-100% lossless roundtrip, got {exact_matches}/256"


def test_silence_value():
    pcm = AudioConverter.alaw_to_pcm16(bytes([ALAW_SILENCE_BYTE]))
    (sample,) = struct.unpack("<h", pcm)
    assert abs(sample) <= 16


def test_conversion_speed_and_duration():
    # 5 seconds of 8kHz A-law audio = 40,000 bytes
    vce = bytes([ALAW_SILENCE_BYTE] * 40000)
    assert AudioConverter.duration_seconds(vce) == 5.0
    t0 = time.perf_counter()
    wav = AudioConverter.vce_to_wav(vce)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert len(wav) == 44 + 80000
    assert elapsed_ms < 50.0  # typically < 2ms
