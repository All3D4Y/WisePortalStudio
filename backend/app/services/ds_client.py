"""WISEPORTAL Deployment Server (DS TCP 7800) READ-ONLY GET client.

CRITICAL SAFETY POLICY (Milestone 1):
- Implements DOWNLOAD (GET) ONLY (`SCP_UPDOWN_REQUEST = 0x16`, `PTRF_DOWNLOAD_REQUEST = 0x0C`).
- NO upload, delete, backup-write, or sync packets are implemented or allowed.
- Supports local disk caching so repeated reads do not load the production DS server.
"""
from __future__ import annotations

import hashlib
import socket
import struct
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.config import Settings, get_settings

# Protocol constants verified against WISEVoiceScenario4 / DS 10.62.130.60:7800
FRAME_REQ_MAGIC = 0xA1
FRAME_ACK_MAGIC = 0xA2
FRAME_LONG_MAGIC = 0xA4

SCP_UPDOWN_REQUEST = 0x16
SCP_UPDOWN_RESPONSE = 0x15
SCP_UPDOWN_DATA = 0x17
PTRF_DOWNLOAD_REQUEST = 0x0C

FILE_TYPE_BINARY = 1  # .vce audio files
FILE_TYPE_ASCII = 2   # .xml / .vxml scenario files


class DsProtocolError(RuntimeError):
    """Raised when DS returns an error code or unexpected framing."""


class ReadOnlyViolationError(PermissionError):
    """Raised when any write/upload operation is attempted while WISE_READ_ONLY=true."""


@dataclass
class DsDownloadResult:
    file_name: str
    server_path: str
    file_type: int
    scenario_code: int
    server_code: int
    body: bytes
    from_cache: bool = False
    elapsed_ms: float = 0.0
    sha256: str = ""


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise DsProtocolError(
                f"Unexpected EOF from DS socket (expected {n} bytes, got {len(buf)})"
            )
        buf.extend(chunk)
    return bytes(buf)


def build_download_packet(
    server_path: str,
    file_name: str,
    file_type: int = FILE_TYPE_ASCII,
    scenario_code: int = 0,
    server_code: int = 0,
) -> bytes:
    """Build Big-Endian clsSendFileDownload request packet."""
    path_bytes = server_path.encode("euc-kr", errors="replace")
    name_bytes = file_name.encode("euc-kr", errors="replace")

    body = struct.pack(
        ">BBBIBBH",
        SCP_UPDOWN_REQUEST,
        PTRF_DOWNLOAD_REQUEST,
        0x01,
        scenario_code,
        file_type,
        server_code,
        len(path_bytes),
    )
    body += path_bytes
    body += struct.pack(">H", len(name_bytes))
    body += name_bytes

    header = struct.pack(">BH", FRAME_REQ_MAGIC, len(body))
    return header + body


class DsClient:
    """Strict Read-Only DS client with local filesystem caching."""

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()

    def _cache_file_path(self, kind: str, server_path: str, file_name: str, server_code: int) -> Path:
        safe_path = server_path.strip("/\\").replace("\\", "/").replace("..", "_")
        safe_name = file_name.strip("/\\").replace("\\", "/").replace("..", "_")
        target = self.settings.cache_root / kind / f"srv_{server_code}" / safe_path / safe_name
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    def ping(self) -> tuple[bool, float, str]:
        t0 = time.perf_counter()
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(min(3.0, float(self.settings.ds_timeout_seconds)))
        try:
            sock.connect((self.settings.ds_host, self.settings.ds_port))
            ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return True, ms, "OK"
        except Exception as exc:
            ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return False, ms, str(exc)
        finally:
            sock.close()

    def download_file(
        self,
        server_path: str,
        file_name: str,
        file_type: int = FILE_TYPE_ASCII,
        scenario_code: int = 0,
        server_code: Optional[int] = None,
        use_cache: bool = True,
        force_refresh: bool = False,
    ) -> DsDownloadResult:
        """Download a single file from DS via GET-only TCP 7800 protocol."""
        srv = self.settings.ds_default_server_code if server_code is None else server_code
        cache_kind = "voices" if file_type == FILE_TYPE_BINARY else "scenarios"
        cache_path = self._cache_file_path(cache_kind, server_path, file_name, srv)

        t0 = time.perf_counter()
        if use_cache and not force_refresh and cache_path.is_file():
            data = cache_path.read_bytes()
            return DsDownloadResult(
                file_name=file_name,
                server_path=server_path,
                file_type=file_type,
                scenario_code=scenario_code,
                server_code=srv,
                body=data,
                from_cache=True,
                elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                sha256=hashlib.sha256(data).hexdigest(),
            )

        packet = build_download_packet(
            server_path=server_path,
            file_name=file_name,
            file_type=file_type,
            scenario_code=scenario_code,
            server_code=srv,
        )

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(float(self.settings.ds_timeout_seconds))
        try:
            sock.connect((self.settings.ds_host, self.settings.ds_port))
            sock.sendall(packet)

            # Frame 1: ACK (7 bytes: 0xA2 + 2B len + 0x15 + 0x0C + 2B result)
            f1_hdr = _recv_exact(sock, 3)
            magic1, len1 = struct.unpack(">BH", f1_hdr)
            if magic1 != FRAME_ACK_MAGIC:
                raise DsProtocolError(f"Expected Frame 1 magic 0xA2, got 0x{magic1:02X}")
            f1_body = _recv_exact(sock, len1)
            if len(f1_body) < 4:
                raise DsProtocolError(f"Frame 1 body too short ({len(f1_body)}B)")
            cmd1, sub1, result_code = struct.unpack(">BBH", f1_body[:4])
            if result_code != 0:
                raise DsProtocolError(
                    f"DS download failed for {server_path}/{file_name}: result_code={result_code} (cmd=0x{cmd1:02X}, sub=0x{sub1:02X})"
                )

            # Frame 2: Long data frame (0xA4 + 4B len + body)
            f2_hdr = _recv_exact(sock, 5)
            magic2, len2 = struct.unpack(">BI", f2_hdr)
            if magic2 != FRAME_LONG_MAGIC:
                raise DsProtocolError(f"Expected Frame 2 magic 0xA4, got 0x{magic2:02X}")
            f2_body = _recv_exact(sock, len2)

            # Parse Frame 2 body (verified byte-exact against DS 10.62.130.60:7800):
            # [1B 0x17] [1B 0x0C] [2B rtn_sock_id] [1B flag/seq] [4B scenario_code]
            # [1B file_type] [2B name_len] [name_bytes] [4B file_body_len] [file_body]
            if len(f2_body) < 12:
                raise DsProtocolError(f"Frame 2 body too short ({len(f2_body)}B)")
            cmd2, sub2, _rtn_sock, _flag, _resp_sce, _resp_type, name_len = struct.unpack(
                ">BBHBIBH", f2_body[:12]
            )
            pos = 12 + name_len
            if len(f2_body) < pos + 4:
                raise DsProtocolError(f"Frame 2 truncated before file_body_len (len={len(f2_body)}, pos={pos})")
            (file_body_len,) = struct.unpack(">I", f2_body[pos : pos + 4])
            pos += 4
            file_body = f2_body[pos : pos + file_body_len]
            if len(file_body) != file_body_len:
                raise DsProtocolError(
                    f"Frame 2 file_body length mismatch: header={file_body_len}, actual={len(file_body)}"
                )
        finally:
            sock.close()

        if use_cache:
            cache_path.write_bytes(file_body)

        return DsDownloadResult(
            file_name=file_name,
            server_path=server_path,
            file_type=file_type,
            scenario_code=scenario_code,
            server_code=srv,
            body=file_body,
            from_cache=False,
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            sha256=hashlib.sha256(file_body).hexdigest(),
        )

    def download_scenario_xml(
        self,
        site_code: int,
        scenario_code: int,
        server_code: Optional[int] = None,
        force_refresh: bool = False,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=self.settings.ds_download_path,
            file_name=f"{site_code}-{scenario_code}.xml",
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            force_refresh=force_refresh,
        )

    def download_scenario_vxml(
        self,
        site_code: int,
        scenario_code: int,
        server_code: Optional[int] = None,
        force_refresh: bool = False,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=self.settings.ds_download_path,
            file_name=f"{site_code}-{scenario_code}.vxml",
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            force_refresh=force_refresh,
        )

    def download_voice_vce(
        self,
        record_dir: str,
        file_name: str,
        server_code: Optional[int] = None,
        force_refresh: bool = False,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=record_dir.strip("/\\"),
            file_name=file_name.strip("/\\"),
            file_type=FILE_TYPE_BINARY,
            scenario_code=0,
            server_code=server_code,
            force_refresh=force_refresh,
        )

    def upload_file(self, *args, **kwargs):
        raise ReadOnlyViolationError(
            "DS UPLOAD/SYNC is permanently blocked in Milestone 1 (WISE_READ_ONLY=true)."
        )
