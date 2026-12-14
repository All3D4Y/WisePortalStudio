"""WISEPORTAL Deployment Server (DS TCP 7800) client — Read (GET) & Guarded Stage 3 Deploy (UPLOAD + SYNC).

SAFETY POLICY:
- GET (`0x16 / 0x0C`) is always allowed with local disk caching.
- UPLOAD (`0xA4 / 0x16 / 0x0B`) and SYNC (`0xA1 / 0x17 / 0x0D` -> `0x17 / 0x0E`) are
  STRICTLY GATED by BOTH `WISE_READ_ONLY=false`, `WISE_DEPLOY_ENABLED=true`, AND an explicit
  server whitelist (`WISE_DEPLOY_ALLOWED_SERVERS`, defaulting to `"2"` = IVR#TEST ONLY).
- Packet layouts are forensically verified byte-for-byte against `WISEVoiceScenario4.exe`
  (`clsSendFileUpload`, `clsSendFileSync`, `clsInStructure`, `clsGetPacketFQ`).
"""
from __future__ import annotations

import hashlib
import os
import socket
import struct
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from app.config import Settings, get_settings

# Protocol constants verified against WISEVoiceScenario4.exe / DS 10.62.130.60:7800
FRAME_REQ_MAGIC = 0xA1
FRAME_ACK_MAGIC = 0xA2
FRAME_LONG_MAGIC = 0xA4

SCP_UPDOWN_RESPONSE = 0x15
SCP_UPDOWN_REQUEST = 0x16
SCP_UPDOWN_SYNCEVENT = 0x17
SCP_UPDOWN_DATA = SCP_UPDOWN_SYNCEVENT  # backward-compatible alias

PTRF_UPLOAD_REQUEST = 0x0B
PTRF_UPLOAD_RESPONSE = 0x0B
PTRF_DOWNLOAD_REQUEST = 0x0C
PTSEF_DOWNLOAD_FILE_EVENT = 0x0C
PTSEF_SYNC_REQUEST_RESPONSE = 0x0D
PTSEF_SYNC_RESULT_EVENT = 0x0E

FILE_TYPE_BINARY = 1  # .vce audio files
FILE_TYPE_ASCII = 2   # .xml / .vxml / .xmlback scenario files


class DsProtocolError(RuntimeError):
    """Raised when DS returns an error code or unexpected framing."""


class ReadOnlyViolationError(PermissionError):
    """Raised when any write/upload operation is blocked by safety guards."""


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


@dataclass
class DsUploadItem:
    server_path: str
    file_name: str
    body: bytes
    file_type: int = FILE_TYPE_ASCII
    scenario_code: int = 0
    verify_readback: bool = True


@dataclass
class DsDeviceSyncEvent:
    device_code: int
    result_code: int
    ok: bool
    save_path: str


@dataclass
class DsFileDeployReport:
    server_path: str
    file_name: str
    file_type: int
    size_bytes: int
    sha256: str
    upload_ok: bool
    sync_ack_ok: bool
    device_events: List[DsDeviceSyncEvent] = field(default_factory=list)
    readback_verified: Dict[int, bool] = field(default_factory=dict)
    readback_errors: Dict[int, str] = field(default_factory=dict)

    @property
    def all_devices_ok(self) -> bool:
        return self.upload_ok and self.sync_ack_ok and bool(self.device_events) and all(e.ok for e in self.device_events)


@dataclass
class DsBatchUploadResult:
    server_codes: List[int]
    device_sync_mask: str
    elapsed_ms: float
    files: List[DsFileDeployReport]

    @property
    def all_ok(self) -> bool:
        return bool(self.files) and all(f.all_devices_ok for f in self.files)

    @property
    def all_readback_ok(self) -> bool:
        if not self.all_ok:
            return False
        return all(
            (all(f.readback_verified.values()) if f.readback_verified else True)
            for f in self.files
        )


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


def _recv_frame(sock: socket.socket) -> Tuple[int, int, int, int, bytes]:
    """Read one WISEPORTAL DS frame (`0xA1`/`0xA2` short or `0xA4` long).

    Returns `(magic, service_code, func_code, flag, payload)`.
    """
    magic_b = _recv_exact(sock, 1)
    magic = magic_b[0]
    if magic in (FRAME_REQ_MAGIC, FRAME_ACK_MAGIC):
        (body_len,) = struct.unpack(">H", _recv_exact(sock, 2))
    elif magic == FRAME_LONG_MAGIC:
        (body_len,) = struct.unpack(">I", _recv_exact(sock, 4))
    else:
        raise DsProtocolError(f"Unexpected DS frame magic 0x{magic:02X}")

    if body_len < 3:
        raise DsProtocolError(f"DS frame body too short ({body_len}B, magic=0x{magic:02X})")
    body = _recv_exact(sock, body_len)
    service, func, flag = body[0], body[1], body[2]
    return magic, service, func, flag, body[3:]


def build_device_sync_mask(server_codes: Sequence[int], min_max_device_code: int = 2) -> str:
    """Build WISEPORTAL `strDeviceSync` bitmask string indexed by `DEVICE_CODE`.

    Verified from `frmScenarioUploadNew.m_formFooter_BtnSetClick` and
    `frmRecordFileUploadNew.m_formFooter_BtnSetClick`:
      - `[2]` (IVR#TEST only)  -> `"001"`
      - `[0]` (IVR#1 only)     -> `"100"`
      - `[0, 1]` (IVR#1 & #2)  -> `"110"`
      - `[0, 1, 2]` (All 3)    -> `"111"`
    """
    codes = sorted({int(c) for c in server_codes})
    if not codes:
        raise ValueError("At least one target server_code is required.")
    if any(c < 0 or c > 250 for c in codes):
        raise ValueError(f"Invalid server_code in {codes}")
    max_code = max(min_max_device_code, max(codes))
    bits = ["0"] * (max_code + 1)
    for c in codes:
        bits[c] = "1"
    return "".join(bits)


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


def build_upload_packet(
    user_id: str,
    scenario_code: int,
    file_type: int,
    file_name: str,
    file_body: bytes,
) -> bytes:
    """Build Big-Endian `clsSendFileUpload` Long Frame (`0xA4`) packet.

    Exact wire layout verified against `clsSendFileUpload.SetBinaryPacket()` + `clsInStructure.InStructure()`:
      [1B 0xA4] [4B >I body_len] [1B 0x16] [1B 0x0B] [1B 0x01]
      [10B user_id space-padded ASCII]
      [4B >I scenario_code]
      [1B file_type]
      [2B >H name_len] [name_bytes EUC-KR]
      [4B >I file_body_len] [file_body]
    """
    uid_clean = (user_id or "admin").strip()[:10].ljust(10, " ")
    uid_bytes = uid_clean.encode("ascii", errors="replace")[:10].ljust(10, b" ")
    name_bytes = file_name.encode("euc-kr", errors="replace")

    body = bytearray()
    body += struct.pack(">BBB", SCP_UPDOWN_REQUEST, PTRF_UPLOAD_REQUEST, 0x01)
    body += uid_bytes
    body += struct.pack(">IBH", int(scenario_code), int(file_type), len(name_bytes))
    body += name_bytes
    body += struct.pack(">I", len(file_body))
    body += file_body

    header = struct.pack(">BI", FRAME_LONG_MAGIC, len(body))
    return header + bytes(body)


def build_sync_packet(
    scenario_code: int,
    file_type: int,
    server_path: str,
    file_name: str,
    device_sync_mask: str,
) -> bytes:
    """Build Big-Endian `clsSendFileSync` Short Frame (`0xA1`) packet.

    Exact wire layout verified against `clsSendFileSync.SetBinaryPacket()` + `clsInStructure.InStructure()`:
      [1B 0xA1] [2B >H body_len] [1B 0x17] [1B 0x0D] [1B 0x01]
      [4B >I scenario_code]
      [1B file_type]
      [2B >H path_len] [path_bytes EUC-KR]
      [2B >H name_len] [name_bytes EUC-KR]
      [1B >B mask_len] [mask_bytes ASCII]
    """
    path_bytes = server_path.encode("euc-kr", errors="replace")
    name_bytes = file_name.encode("euc-kr", errors="replace")
    mask_bytes = device_sync_mask.encode("ascii")
    if not mask_bytes or len(mask_bytes) > 255:
        raise ValueError("Invalid device_sync_mask length")

    body = bytearray()
    body += struct.pack(
        ">BBBIBH",
        SCP_UPDOWN_SYNCEVENT,
        PTSEF_SYNC_REQUEST_RESPONSE,
        0x01,
        int(scenario_code),
        int(file_type),
        len(path_bytes),
    )
    body += path_bytes
    body += struct.pack(">H", len(name_bytes))
    body += name_bytes
    body += struct.pack(">B", len(mask_bytes))
    body += mask_bytes

    header = struct.pack(">BH", FRAME_REQ_MAGIC, len(body))
    return header + bytes(body)


def parse_upload_response(payload: bytes) -> Tuple[int, int]:
    """Parse `clsReceiveFileUpload` payload (`>IB`: scenario_code, result; 0=OK)."""
    if len(payload) < 5:
        raise DsProtocolError(f"clsReceiveFileUpload payload too short ({len(payload)}B)")
    sce_code, result_code = struct.unpack(">IB", payload[:5])
    return sce_code, result_code


def parse_sync_ack_response(payload: bytes) -> Tuple[int, int]:
    """Parse `clsReceiveFileSync` payload (`>IB`: scenario_code, result; 0=OK)."""
    if len(payload) < 5:
        raise DsProtocolError(f"clsReceiveFileSync payload too short ({len(payload)}B)")
    sce_code, result_code = struct.unpack(">IB", payload[:5])
    return sce_code, result_code


def parse_sync_event(payload: bytes) -> DsDeviceSyncEvent:
    """Parse `clsEventFileSync` payload (`>BBH` + save_path EUC-KR; 0=OK)."""
    if len(payload) < 4:
        raise DsProtocolError(f"clsEventFileSync payload too short ({len(payload)}B)")
    dev_code, res_code, path_len = struct.unpack(">BBH", payload[:4])
    raw_path = payload[4 : 4 + path_len]
    save_path = raw_path.decode("euc-kr", errors="replace")
    return DsDeviceSyncEvent(
        device_code=dev_code,
        result_code=res_code,
        ok=(res_code == 0),
        save_path=save_path,
    )


class DsClient:
    """WISEPORTAL DS TCP 7800 client with local caching and defense-in-depth deploy guardrails."""

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()

    def _cache_file_path(self, kind: str, server_path: str, file_name: str, server_code: int) -> Path:
        safe_path = server_path.strip("/\\").replace("\\", "/").replace("..", "_")
        safe_name = file_name.strip("/\\").replace("\\", "/").replace("..", "_")
        target = self.settings.cache_root / kind / f"srv_{server_code}" / safe_path / safe_name
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    def _assert_deploy_allowed(self, server_codes: Sequence[int]) -> List[int]:
        from app.services.runtime_mode import effective_deploy_state

        st = effective_deploy_state(self.settings)
        if self.settings.wise_read_only:
            raise ReadOnlyViolationError(
                "WISE_READ_ONLY=true: 읽기 전용 안전 잠금 상태에서는 DS 업로드·배포가 차단됩니다."
            )
        if not self.settings.wise_deploy_enabled:
            raise ReadOnlyViolationError(
                "WISE_DEPLOY_ENABLED=false: DS 파일 업로드·동기화 스위치가 비활성화되어 있습니다."
            )
        codes = sorted({int(c) for c in server_codes})
        if not codes:
            raise ValueError("배포 대상 IVR 서버를 1대 이상 선택하세요.")
        allowed = st["allowed_servers"]
        disallowed = [c for c in codes if c not in allowed]
        if disallowed:
            if st["test_mode"]:
                raise ReadOnlyViolationError(
                    f"테스트 모드가 켜져 있어 IVR#TEST(2) 외 서버({disallowed}) 배포가 차단되었습니다. "
                    "시스템 연동 상태에서 테스트 모드를 끄고 다시 시도하세요."
                )
            raise ReadOnlyViolationError(
                f"허용되지 않은 대상 서버 코드가 포함되어 있습니다: {disallowed} (허용 목록: {sorted(allowed)})"
            )
        return codes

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
        max_age_seconds: Optional[float] = None,
    ) -> DsDownloadResult:
        """Download a single file from DS via GET-only TCP 7800 protocol."""
        srv = self.settings.ds_default_server_code if server_code is None else server_code
        cache_kind = "voices" if file_type == FILE_TYPE_BINARY else "scenarios"
        cache_path = self._cache_file_path(cache_kind, server_path, file_name, srv)

        t0 = time.perf_counter()
        cache_exists = cache_path.is_file()
        cache_fresh = cache_exists
        if cache_exists and max_age_seconds is not None:
            age_sec = time.time() - cache_path.stat().st_mtime
            cache_fresh = age_sec <= max_age_seconds

        if use_cache and not force_refresh and cache_fresh:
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

            if len(f2_body) < 12:
                raise DsProtocolError(f"Frame 2 body too short ({len(f2_body)}B)")
            _cmd2, _sub2, _rtn_sock, _flag, _resp_sce, _resp_type, name_len = struct.unpack(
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
        except (OSError, TimeoutError):
            # Graceful fallback to expired cache ONLY on transient network/socket errors (NOT DsProtocolError!)
            if use_cache and not force_refresh and cache_exists:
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
            raise
        finally:
            sock.close()

        if use_cache:
            # Atomic write (temp file in same directory + os.replace) so concurrent readers
            # never observe 0-byte or partially written cache files.
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = cache_path.parent / f".{cache_path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                tmp_path.write_bytes(file_body)
                os.replace(tmp_path, cache_path)
            except Exception:
                try:
                    if tmp_path.exists():
                        tmp_path.unlink()
                except OSError:
                    pass
                raise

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
        max_age_seconds: Optional[float] = None,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=self.settings.ds_download_path,
            file_name=f"{site_code}-{scenario_code}.xml",
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            force_refresh=force_refresh,
            max_age_seconds=max_age_seconds,
        )

    def download_scenario_vxml(
        self,
        site_code: int,
        scenario_code: int,
        server_code: Optional[int] = None,
        force_refresh: bool = False,
        max_age_seconds: Optional[float] = None,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=self.settings.ds_download_path,
            file_name=f"{site_code}-{scenario_code}.vxml",
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            force_refresh=force_refresh,
            max_age_seconds=max_age_seconds,
        )

    def download_backup_xml(
        self,
        backup_name: str,
        scenario_code: int = 0,
        server_code: Optional[int] = None,
        force_refresh: bool = True,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=self.settings.ds_backup_path,
            file_name=backup_name,
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            use_cache=False,
            force_refresh=force_refresh,
        )

    def download_voice_vce(
        self,
        record_dir: str,
        file_name: str,
        server_code: Optional[int] = None,
        force_refresh: bool = False,
        max_age_seconds: Optional[float] = None,
    ) -> DsDownloadResult:
        return self.download_file(
            server_path=record_dir.strip("/\\"),
            file_name=file_name.strip("/\\"),
            file_type=FILE_TYPE_BINARY,
            scenario_code=0,
            server_code=server_code,
            force_refresh=force_refresh,
            max_age_seconds=max_age_seconds,
        )

    def upload_and_sync_files(
        self,
        files: Sequence[DsUploadItem],
        server_codes: Sequence[int],
        user_id: str = "admin",
        verify_readback: bool = True,
    ) -> DsBatchUploadResult:
        """Execute canonical 2-phase WISEPORTAL Upload + Sync session on ONE DS TCP 7800 socket.

        Phase 1: Upload every file to DS staging (`0xA4 / 0x16 / 0x0B` -> wait `0x15 / 0x0B`).
        Phase 2: Sync every file from DS to target IVR server(s) (`0xA1 / 0x17 / 0x0D` -> wait
                 `0x17 / 0x0D` ACK + `len(server_codes)` `0x17 / 0x0E` per-device sync events).
        Phase 3 (optional): Re-download each file from target IVR server(s) and assert SHA-256 match.
        """
        codes = self._assert_deploy_allowed(server_codes)
        if not files:
            raise ValueError("업로드할 파일 목록이 비어 있습니다.")

        mask = build_device_sync_mask(codes)
        t0 = time.perf_counter()
        reports: List[DsFileDeployReport] = [
            DsFileDeployReport(
                server_path=item.server_path,
                file_name=item.file_name,
                file_type=item.file_type,
                size_bytes=len(item.body),
                sha256=hashlib.sha256(item.body).hexdigest(),
                upload_ok=False,
                sync_ack_ok=False,
            )
            for item in files
        ]

        # Partition files into collision-free batches because DS staging (0x16/0x0B)
        # is keyed solely by file_name without server_path. Distinct filenames stay in
        # a single batch; duplicate filenames across folders upload+sync sequentially.
        batches: List[List[Tuple[DsUploadItem, DsFileDeployReport]]] = []
        current_batch: List[Tuple[DsUploadItem, DsFileDeployReport]] = []
        seen_names: set[str] = set()
        for item, rep in zip(files, reports):
            fname_key = item.file_name.strip().lower()
            if fname_key in seen_names:
                batches.append(current_batch)
                current_batch = []
                seen_names = set()
            seen_names.add(fname_key)
            current_batch.append((item, rep))
        if current_batch:
            batches.append(current_batch)

        timeout = max(15.0, float(self.settings.ds_timeout_seconds) * 2.0)
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        try:
            sock.connect((self.settings.ds_host, self.settings.ds_port))

            for batch in batches:
                # Phase 1: Sequential Upload of collision-free batch onto DS staging
                for item, rep in batch:
                    pkt = build_upload_packet(
                        user_id=user_id,
                        scenario_code=item.scenario_code,
                        file_type=item.file_type,
                        file_name=item.file_name,
                        file_body=item.body,
                    )
                    sock.sendall(pkt)

                    _magic, svc, func, _flag, payload = _recv_frame(sock)
                    if svc != SCP_UPDOWN_RESPONSE or func != PTRF_UPLOAD_RESPONSE:
                        raise DsProtocolError(
                            f"Unexpected upload response for {item.file_name}: svc=0x{svc:02X}, func=0x{func:02X}"
                        )
                    _resp_sce, res_code = parse_upload_response(payload)
                    if res_code != 0:
                        raise DsProtocolError(
                            f"DS upload rejected for {item.file_name}: result_code={res_code}"
                        )
                    rep.upload_ok = True

                # Phase 2: Sync each uploaded file in batch to target IVR server(s) & collect per-device events
                # Note: DS responds to each Sync request with 1 ACK (0x17/0x0D) + N per-device events (0x17/0x0E)
                for item, rep in batch:
                    pkt = build_sync_packet(
                        scenario_code=item.scenario_code,
                        file_type=item.file_type,
                        server_path=item.server_path,
                        file_name=item.file_name,
                        device_sync_mask=mask,
                    )
                    sock.sendall(pkt)

                    expected_devices = set(codes)
                    received_devices: set[int] = set()

                    while not rep.sync_ack_ok or not expected_devices.issubset(received_devices):
                        _magic, svc, func, _flag, payload = _recv_frame(sock)
                        if svc == SCP_UPDOWN_SYNCEVENT and func == PTSEF_SYNC_REQUEST_RESPONSE:
                            _resp_sce, res_code = parse_sync_ack_response(payload)
                            if res_code != 0:
                                raise DsProtocolError(
                                    f"DS sync request failed for {item.server_path}/{item.file_name}: result_code={res_code}"
                                )
                            rep.sync_ack_ok = True
                        elif svc == SCP_UPDOWN_SYNCEVENT and func == PTSEF_SYNC_RESULT_EVENT:
                            ev = parse_sync_event(payload)
                            rep.device_events.append(ev)
                            received_devices.add(ev.device_code)
                        else:
                            raise DsProtocolError(
                                f"Unexpected DS frame during sync of {item.file_name}: svc=0x{svc:02X}, func=0x{func:02X}"
                            )
        finally:
            sock.close()

        # Refresh local cache + optional SHA-256 read-back verification from target IVR server(s)
        for item, rep in zip(files, reports):
            cache_kind = "voices" if item.file_type == FILE_TYPE_BINARY else "scenarios"
            ok_devices = [ev.device_code for ev in rep.device_events if ev.ok]
            for sc in ok_devices:
                if item.server_path != self.settings.ds_backup_path:
                    cpath = self._cache_file_path(cache_kind, item.server_path, item.file_name, sc)
                    cpath.write_bytes(item.body)

            if verify_readback and item.verify_readback:
                for sc in ok_devices:
                    try:
                        dl = self.download_file(
                            server_path=item.server_path,
                            file_name=item.file_name,
                            file_type=item.file_type,
                            scenario_code=item.scenario_code,
                            server_code=sc,
                            use_cache=(item.server_path != self.settings.ds_backup_path),
                            force_refresh=True,
                        )
                        matched = dl.sha256 == rep.sha256
                        rep.readback_verified[sc] = matched
                        if not matched:
                            rep.readback_errors[sc] = (
                                f"SHA-256 mismatch (uploaded={rep.sha256[:12]}, readback={dl.sha256[:12]})"
                            )
                    except Exception as exc:
                        rep.readback_verified[sc] = False
                        rep.readback_errors[sc] = str(exc)

        return DsBatchUploadResult(
            server_codes=codes,
            device_sync_mask=mask,
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 2),
            files=reports,
        )

    def upload_file(
        self,
        server_path: str,
        file_name: str,
        body: bytes,
        file_type: int = FILE_TYPE_ASCII,
        scenario_code: int = 0,
        server_codes: Optional[Sequence[int]] = None,
        user_id: str = "admin",
        verify_readback: bool = True,
    ) -> DsBatchUploadResult:
        """Convenience single-file upload + sync wrapper (subject to all Stage 3 safety guards)."""
        targets = list(server_codes) if server_codes is not None else [2]
        return self.upload_and_sync_files(
            files=[
                DsUploadItem(
                    server_path=server_path,
                    file_name=file_name,
                    body=body,
                    file_type=file_type,
                    scenario_code=scenario_code,
                    verify_readback=verify_readback,
                )
            ],
            server_codes=targets,
            user_id=user_id,
            verify_readback=verify_readback,
        )
