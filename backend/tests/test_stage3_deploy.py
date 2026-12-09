"""Stage 3 comprehensive tests: DS binary upload/sync wire protocol, mock TCP 7800 round-trip,
safety guardrails (Read-Only, server whitelist, RBAC, typed confirmation), backup & rollback.
"""
from __future__ import annotations

import hashlib
import socket
import struct
import threading
from pathlib import Path
from typing import Dict, Tuple

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.local_db import (
    Base,
    DeployHistory,
    LocalHolidayOverride,
    LocalScenarioRecord,
    LocalVoiceFolder,
    LocalVoiceOverride,
    User,
)
from app.db.oracle_repo import OracleReadOnlyRepository
from app.services.deploy_service import DeployGuardError, DeployService
from app.services.ds_client import (
    FILE_TYPE_ASCII,
    FILE_TYPE_BINARY,
    FRAME_ACK_MAGIC,
    FRAME_LONG_MAGIC,
    FRAME_REQ_MAGIC,
    PTSEF_DOWNLOAD_FILE_EVENT,
    PTSEF_SYNC_REQUEST_RESPONSE,
    PTSEF_SYNC_RESULT_EVENT,
    PTRF_DOWNLOAD_REQUEST,
    PTRF_UPLOAD_REQUEST,
    PTRF_UPLOAD_RESPONSE,
    SCP_UPDOWN_REQUEST,
    SCP_UPDOWN_RESPONSE,
    SCP_UPDOWN_SYNCEVENT,
    DsClient,
    DsUploadItem,
    ReadOnlyViolationError,
    build_device_sync_mask,
    build_sync_packet,
    build_upload_packet,
)
from app.services.xml_serializer import create_blank_scenario_xml


def _recv_exact(conn: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            raise EOFError("closed")
        buf.extend(chunk)
    return bytes(buf)


class _MockDsServer:
    """In-process loopback TCP server implementing exact WISEPORTAL DS 7800 framing."""

    def __init__(self, initial_files: Dict[Tuple[int, str, str], bytes] | None = None) -> None:
        self.staged: Dict[str, bytes] = {}
        self.files: Dict[Tuple[int, str, str], bytes] = dict(initial_files or {})
        self.sync_masks_seen: list[str] = []
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(("127.0.0.1", 0))
        self.port = self._sock.getsockname()[1]
        self._sock.listen(16)
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        try:
            self._sock.close()
        except OSError:
            pass

    def _serve(self) -> None:
        self._sock.settimeout(0.2)
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            threading.Thread(target=self._handle, args=(conn,), daemon=True).start()

    def _handle(self, conn: socket.socket) -> None:
        conn.settimeout(5.0)
        try:
            while True:
                magic_b = conn.recv(1)
                if not magic_b:
                    break
                magic = magic_b[0]
                if magic in (FRAME_REQ_MAGIC, FRAME_ACK_MAGIC):
                    (blen,) = struct.unpack(">H", _recv_exact(conn, 2))
                elif magic == FRAME_LONG_MAGIC:
                    (blen,) = struct.unpack(">I", _recv_exact(conn, 4))
                else:
                    break
                body = _recv_exact(conn, blen)
                svc, func, _flag = body[0], body[1], body[2]
                payload = body[3:]

                # 1. DOWNLOAD (0x16 / 0x0C)
                if svc == SCP_UPDOWN_REQUEST and func == PTRF_DOWNLOAD_REQUEST:
                    sce_code, ftype, srv_code, path_len = struct.unpack(">IBBH", payload[:8])
                    pos = 8
                    srv_path = payload[pos : pos + path_len].decode("euc-kr")
                    pos += path_len
                    (name_len,) = struct.unpack(">H", payload[pos : pos + 2])
                    pos += 2
                    fname = payload[pos : pos + name_len].decode("euc-kr")
                    data = self.files.get((srv_code, srv_path, fname))
                    if data is None:
                        f1_body = struct.pack(">BBH", SCP_UPDOWN_RESPONSE, PTRF_DOWNLOAD_REQUEST, 1)
                        conn.sendall(struct.pack(">BH", FRAME_ACK_MAGIC, len(f1_body)) + f1_body)
                    else:
                        f1_body = struct.pack(">BBH", SCP_UPDOWN_RESPONSE, PTRF_DOWNLOAD_REQUEST, 0)
                        conn.sendall(struct.pack(">BH", FRAME_ACK_MAGIC, len(f1_body)) + f1_body)
                        nb = fname.encode("euc-kr")
                        f2_body = (
                            struct.pack(">BBHBIBH", SCP_UPDOWN_SYNCEVENT, PTSEF_DOWNLOAD_FILE_EVENT, 0, 1, sce_code, ftype, len(nb))
                            + nb
                            + struct.pack(">I", len(data))
                            + data
                        )
                        conn.sendall(struct.pack(">BI", FRAME_LONG_MAGIC, len(f2_body)) + f2_body)

                # 2. UPLOAD (0x16 / 0x0B)
                elif svc == SCP_UPDOWN_REQUEST and func == PTRF_UPLOAD_REQUEST:
                    _uid = payload[:10]
                    sce_code, _ftype, name_len = struct.unpack(">IBH", payload[10:17])
                    pos = 17
                    fname = payload[pos : pos + name_len].decode("euc-kr")
                    pos += name_len
                    (data_len,) = struct.unpack(">I", payload[pos : pos + 4])
                    pos += 4
                    self.staged[fname] = payload[pos : pos + data_len]
                    ack_body = struct.pack(">BBBIB", SCP_UPDOWN_RESPONSE, PTRF_UPLOAD_RESPONSE, 1, sce_code, 0)
                    conn.sendall(struct.pack(">BH", FRAME_ACK_MAGIC, len(ack_body)) + ack_body)

                # 3. SYNC (0x17 / 0x0D) -> ACK (0x17/0x0D) + per-device events (0x17/0x0E)
                elif svc == SCP_UPDOWN_SYNCEVENT and func == PTSEF_SYNC_REQUEST_RESPONSE:
                    sce_code, _ftype, path_len = struct.unpack(">IBH", payload[:7])
                    pos = 7
                    srv_path = payload[pos : pos + path_len].decode("euc-kr")
                    pos += path_len
                    (name_len,) = struct.unpack(">H", payload[pos : pos + 2])
                    pos += 2
                    fname = payload[pos : pos + name_len].decode("euc-kr")
                    pos += name_len
                    mask_len = payload[pos]
                    pos += 1
                    mask = payload[pos : pos + mask_len].decode("ascii")
                    self.sync_masks_seen.append(mask)

                    ack_body = struct.pack(">BBBIB", SCP_UPDOWN_SYNCEVENT, PTSEF_SYNC_REQUEST_RESPONSE, 1, sce_code, 0)
                    conn.sendall(struct.pack(">BH", FRAME_ACK_MAGIC, len(ack_body)) + ack_body)

                    file_bytes = self.staged.get(fname, b"")
                    for dev_code, bit in enumerate(mask):
                        if bit == "1":
                            self.files[(dev_code, srv_path, fname)] = file_bytes
                            sp = f"/{srv_path}/{fname}".encode("euc-kr")
                            ev_body = struct.pack(">BBBBBH", SCP_UPDOWN_SYNCEVENT, PTSEF_SYNC_RESULT_EVENT, 1, dev_code, 0, len(sp)) + sp
                            conn.sendall(struct.pack(">BH", FRAME_REQ_MAGIC, len(ev_body)) + ev_body)
        except Exception:
            pass
        finally:
            conn.close()


# ------------------------------------------------------------------
# 1. Byte-Exact Wire Protocol Tests (verified against WISEVoiceScenario4.exe)
# ------------------------------------------------------------------


def test_build_device_sync_mask():
    assert build_device_sync_mask([2]) == "001"
    assert build_device_sync_mask([0]) == "100"
    assert build_device_sync_mask([1]) == "010"
    assert build_device_sync_mask([0, 1]) == "110"
    assert build_device_sync_mask([0, 1, 2]) == "111"
    with pytest.raises(ValueError):
        build_device_sync_mask([])


def test_build_upload_packet_exact_layout():
    body = b"<TEST/>"
    pkt = build_upload_packet("admin", scenario_code=4, file_type=FILE_TYPE_ASCII, file_name="19-4.xml", file_body=body)
    # Header: 0xA4 + 4B >I len(body)
    assert pkt[0] == 0xA4
    (frame_len,) = struct.unpack(">I", pkt[1:5])
    assert frame_len == len(pkt) - 5
    # Subheader: 0x16 0x0B 0x01
    assert pkt[5:8] == bytes([0x16, 0x0B, 0x01])
    # Fixed 10B space-padded ASCII user_id
    assert pkt[8:18] == b"admin     "
    # ScenarioCode (4B) + FileType (1B) + NameLen (2B) + Name
    sce, ftype, nlen = struct.unpack(">IBH", pkt[18:25])
    assert sce == 4
    assert ftype == FILE_TYPE_ASCII
    assert nlen == 8
    assert pkt[25:33] == b"19-4.xml"
    # FileBodyLen (4B) + FileBody
    (blen,) = struct.unpack(">I", pkt[33:37])
    assert blen == len(body)
    assert pkt[37:] == body


def test_build_sync_packet_exact_layout():
    pkt = build_sync_packet(
        scenario_code=4,
        file_type=FILE_TYPE_ASCII,
        server_path="vxml",
        file_name="19-4.xml",
        device_sync_mask="001",
    )
    assert pkt[0] == 0xA1
    (frame_len,) = struct.unpack(">H", pkt[1:3])
    assert frame_len == len(pkt) - 3
    assert pkt[3:6] == bytes([0x17, 0x0D, 0x01])
    sce, ftype, plen = struct.unpack(">IBH", pkt[6:13])
    assert sce == 4
    assert ftype == FILE_TYPE_ASCII
    assert plen == 4
    assert pkt[13:17] == b"vxml"
    (nlen,) = struct.unpack(">H", pkt[17:19])
    assert nlen == 8
    assert pkt[19:27] == b"19-4.xml"
    # CRITICAL: strDeviceSync uses 1-byte length prefix!
    assert pkt[27] == 3
    assert pkt[28:31] == b"001"
    assert len(pkt) == 31


def test_oracle_merge_device_code_string():
    assert OracleReadOnlyRepository.merge_device_code_string(None, [2]) == "L|2"
    assert OracleReadOnlyRepository.merge_device_code_string("L|0|1", [2]) == "L|0|1|2"
    assert OracleReadOnlyRepository.merge_device_code_string("0|1", [0]) == "L|0|1"


# ------------------------------------------------------------------
# 2. Defense-in-Depth Safety Guards
# ------------------------------------------------------------------


def test_ds_server_whitelist_blocks_prod_when_test_only(tmp_path: Path):
    settings = Settings(
        wise_read_only=False,
        wise_deploy_enabled=True,
        wise_deploy_allowed_servers="2",  # IVR#TEST ONLY!
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
    )
    client = DsClient(settings)
    assert settings.deploy_mode == "TEST_ONLY"
    with pytest.raises(ReadOnlyViolationError):
        client.upload_file("vxml", "19-4.xml", b"<x/>", server_codes=[0])
    with pytest.raises(ReadOnlyViolationError):
        client.upload_file("vxml", "19-4.xml", b"<x/>", server_codes=[2, 1])


def test_runtime_test_mode_switch_restricts_prod_and_oracle(tmp_path: Path):
    from app.services.runtime_mode import (
        effective_deploy_state,
        reset_runtime_test_mode_cache,
        set_deploy_test_mode,
    )

    Session = _make_test_db(tmp_path)
    prod_settings = Settings(
        wise_read_only=False,
        wise_deploy_enabled=True,
        wise_deploy_allowed_servers="2,0,1",
        wise_oracle_write_enabled=True,
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
    )
    try:
        with Session() as db:
            # Default OFF -> full prod open
            set_deploy_test_mode(db, False, "admin")
            st_off = effective_deploy_state(prod_settings, db)
            assert st_off["mode"] == "PROD_ENABLED"
            assert st_off["test_mode"] is False
            assert st_off["can_toggle_test_mode"] is True
            assert st_off["allowed_servers"] == {0, 1, 2}
            assert st_off["oracle_writes_active"] is True

            # Flip ON -> strictly IVR#TEST only & Oracle blocked
            set_deploy_test_mode(db, True, "admin")
            st_on = effective_deploy_state(prod_settings, db)
            assert st_on["mode"] == "TEST_ONLY"
            assert st_on["test_mode"] is True
            assert st_on["allowed_servers"] == {2}
            assert st_on["oracle_writes_active"] is False

            # DsClient & OracleRepo must hard-block prod/Oracle while test_mode=True
            ds = DsClient(prod_settings)
            with pytest.raises(ReadOnlyViolationError):
                ds.upload_file("vxml", "19-4.xml", b"<x/>", server_codes=[0])
            oracle = OracleReadOnlyRepository(prod_settings)
            with pytest.raises(ReadOnlyViolationError):
                oracle._connect_rw()
    finally:
        reset_runtime_test_mode_cache(False)


# ------------------------------------------------------------------
# 3. Full Loopback TCP 7800 Deploy + Snapshot Backup + Rollback Test
# ------------------------------------------------------------------


def _make_test_db(tmp_path: Path):
    eng = create_engine(f"sqlite:///{tmp_path / 'test_stage3.db'}", future=True)
    Base.metadata.create_all(bind=eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def test_scenario_deploy_backup_and_rollback_e2e(tmp_path: Path):
    from app.services.xml_parser import decode_wise_xml

    old_xml_bytes = create_blank_scenario_xml("이전버전")
    new_xml_bytes = create_blank_scenario_xml("신규버전")
    new_xml_text, _ = decode_wise_xml(new_xml_bytes)
    mock_ds = _MockDsServer(
        initial_files={(2, "vxml", "19-4.xml"): old_xml_bytes}
    )
    try:
        settings = Settings(
            wise_read_only=False,
            wise_deploy_enabled=True,
            wise_deploy_allowed_servers="2",
            wise_oracle_write_enabled=False,
            ds_host="127.0.0.1",
            ds_port=mock_ds.port,
            oracle_password="",
            studio_data_dir=str(tmp_path / "data"),
            studio_cache_dir=str(tmp_path / "cache"),
        )
        Session = _make_test_db(tmp_path)
        ds = DsClient(settings)
        oracle = OracleReadOnlyRepository(settings)
        from app.services.analyzer import ScenarioStudioService

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=oracle, studio=studio)

        editor = User(id=2, username="op1", display_name="운영자", password_hash="x", role="EDITOR", is_active=True)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            # Stage local draft + linked local TTS .vce
            db.add(
                LocalScenarioRecord(
                    site_code=19,
                    scenario_code=4,
                    group_code=1,
                    group_name="테스트그룹",
                    scenario_name="신규버전",
                    is_local_draft=True,
                    xml_content=new_xml_text,
                    created_by="op1",
                    updated_by="op1",
                )
            )
            db.commit()

            # Preflight on IVR#TEST (2)
            pf = svc.preflight_scenario(db, 19, 4, [2], editor)
            assert pf["can_execute"] is True
            assert pf["required_confirm_text"] == "배포한다"
            assert pf["servers"][0]["live_exists"] is True
            assert pf["servers"][0]["differs_from_live"] is True

            # Wrong confirmation phrase must be rejected
            with pytest.raises(DeployGuardError):
                svc.execute_scenario_deploy(db, 19, 4, [2], "테스트", "틀린문구", True, editor)

            # EDITOR attempting prod server must be rejected
            with pytest.raises(DeployGuardError):
                svc.execute_scenario_deploy(db, 19, 4, [0], "운영시도", "운영배포 19-4", True, editor)

            # Valid deploy to IVR#TEST (2)
            res = svc.execute_scenario_deploy(db, 19, 4, [2], "IVR#TEST 검증 배포", "배포한다", True, editor, "127.0.0.1")
            assert res["status"] == "OK"
            assert res["readback_verified"] is True
            assert res["backup_name"].startswith("19-4_")
            assert res["backup_name"].endswith(".xmlback")
            assert mock_ds.sync_masks_seen[-1] == "001"
            # Verify server received exact new XML + compiled VXML + backup XML!
            assert (2, "vxml", "19-4.xml") in mock_ds.files
            assert (2, "vxml", "19-4.vxml") in mock_ds.files
            assert (2, "backupvxml", res["backup_name"]) in mock_ds.files
            assert mock_ds.files[(2, "vxml", "19-4.xml")] == new_xml_bytes
            assert mock_ds.files[(2, "backupvxml", res["backup_name"])] == old_xml_bytes

            # Rollback from saved DeployHistory snapshot!
            rb = svc.rollback_scenario(
                db=db,
                site_code=19,
                scenario_code=4,
                server_codes=[2],
                confirm_text="복원한다",
                memo="롤백 테스트",
                user=admin,
                deploy_history_id=res["deploy_id"],
                client_ip="127.0.0.1",
            )
            assert rb["status"] == "OK"
            assert rb["readback_verified"] is True
            assert mock_ds.files[(2, "vxml", "19-4.xml")] == old_xml_bytes

            # Deploy history recorded both SCENARIO and ROLLBACK
            hist = svc.list_deploy_history(db, target_id="19-4")
            assert len(hist) == 2
            assert hist[0]["deploy_type"] == "ROLLBACK"
            assert hist[1]["deploy_type"] == "SCENARIO"
    finally:
        mock_ds.close()


def test_voice_and_holiday_preflight_and_voice_sync_e2e(tmp_path: Path):
    mock_ds = _MockDsServer()
    try:
        settings = Settings(
            wise_read_only=False,
            wise_deploy_enabled=True,
            wise_deploy_allowed_servers="2",
            wise_oracle_write_enabled=False,
            ds_host="127.0.0.1",
            ds_port=mock_ds.port,
            oracle_password="",
            studio_data_dir=str(tmp_path / "data"),
            studio_cache_dir=str(tmp_path / "cache"),
        )
        Session = _make_test_db(tmp_path)
        ds = DsClient(settings)
        oracle = OracleReadOnlyRepository(settings)
        from app.services.analyzer import ScenarioStudioService

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        vce_bytes = b"\x55\xD5" * 400  # 0.1s 8kHz G.711 A-law sample
        vdir = tmp_path / "data" / "local_voices"
        vdir.mkdir(parents=True, exist_ok=True)
        (vdir / "sample123.vce").write_bytes(vce_bytes)

        with Session() as db:
            db.add(LocalVoiceFolder(site_code=19, site_name="카닥", record_dir="sound/19_test", class_name="테스트"))
            db.add(
                LocalVoiceOverride(
                    original_file_path="sound/19_test/hello.vce",
                    site_code=19,
                    site_name="카닥",
                    record_dir="sound/19_test",
                    file_name="hello.vce",
                    file_path="sound/19_test/hello.vce",
                    script_text="안녕하세요 테스트 멘트입니다",
                    local_vce_filename="sample123.vce",
                    is_local_only=True,
                )
            )
            db.add(
                LocalHolidayOverride(
                    site_code=19,
                    holiday_date="20261225",
                    holiday_type="1",
                    holiday_desc="성탄절",
                )
            )
            db.commit()

            vpf = svc.preflight_voices(db, [2], admin)
            assert vpf["can_execute"] is True
            assert vpf["binary_upload_count"] == 1

            vres = svc.execute_voice_sync(db, [2], "반영한다", "음성 TEST 배포", admin)
            assert vres["status"] == "OK"
            assert vres["uploaded_vce_count"] == 1
            assert mock_ds.files[(2, "sound/19_test", "hello.vce")] == vce_bytes
            # TEST-only sync keeps local staging intact for subsequent production sync
            assert vres["cleared_local"] is False

            # Holiday sync must be blocked while WISE_ORACLE_WRITE_ENABLED=false
            hpf = svc.preflight_holidays(db, "2026", admin)
            assert hpf["can_execute"] is False
            assert hpf["total_changes"] == 1
            with pytest.raises(ReadOnlyViolationError):
                svc.execute_holiday_sync(db, "2026", "휴일반영", "테스트", admin)
    finally:
        mock_ds.close()
