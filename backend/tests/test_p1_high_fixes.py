"""Regression tests covering all backend P1 high-severity fixes from the global audit."""
from __future__ import annotations

import os
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.local_db import (
    AuditLog,
    Base,
    DeployHistory,
    LocalHolidayOverride,
    LocalScenarioGroup,
    LocalScenarioRecord,
    LocalVoiceFolder,
    LocalVoiceOverride,
    User,
    iso_utc,
)
from app.db.oracle_repo import OracleReadOnlyRepository, truncate_cp949
from app.routers import holidays as holidays_router
from app.routers import voices as voices_router
from app.services.analyzer import ScenarioStudioService
from app.services.deploy_service import DeployGuardError, DeployService, DeployValidationError
from app.services.ds_client import (
    FILE_TYPE_ASCII,
    FILE_TYPE_BINARY,
    DsBatchUploadResult,
    DsClient,
    DsDeviceSyncEvent,
    DsFileDeployReport,
    DsProtocolError,
)
from app.services.runtime_mode import reset_runtime_test_mode_cache
from app.services.vxml_compiler import compile_scenario_to_vxml
from app.services.xml_parser import decode_wise_xml, encode_wise_xml, parse_scenario_xml
from app.services.xml_serializer import apply_graph_edits_to_xml, create_blank_scenario_xml
from tests.test_stage3_deploy import _MockDsServer


def _make_db(tmp_path: Path):
    eng = create_engine(f"sqlite:///{tmp_path / 'test_p1.db'}", future=True)
    Base.metadata.create_all(bind=eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def _make_prod_settings(tmp_path: Path, ds_port: int) -> Settings:
    return Settings(
        wise_read_only=False,
        wise_deploy_enabled=True,
        wise_deploy_allowed_servers="0,1,2",
        wise_oracle_write_enabled=True,
        ds_host="127.0.0.1",
        ds_port=ds_port,
        oracle_password="",
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
    )


def _dummy_request():
    return SimpleNamespace(client=SimpleNamespace(host="10.0.0.99"))


# =====================================================================
# P1-8: Oracle KO16MSWIN949 byte truncation
# =====================================================================

def test_p1_8_truncate_cp949_respects_korean_byte_limits():
    # 30 Korean chars = 60 bytes in CP949 -> must truncate cleanly to <= 50 bytes (25 chars)
    korean_30 = "가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허기니"
    assert len(korean_30.encode("cp949")) == 60

    out50 = truncate_cp949(korean_30, 50)
    assert len(out50.encode("cp949")) == 50
    assert len(out50) == 25
    assert out50 == korean_30[:25]

    # Odd byte limit (51 bytes) with 2-byte chars -> must stop at 50 bytes, never split a char
    out51 = truncate_cp949(korean_30, 51)
    assert len(out51.encode("cp949")) == 50

    # Mixed ASCII + Korean boundary
    mixed = "A" + "한글" * 30  # 1 + 120 bytes
    out10 = truncate_cp949(mixed, 10)
    assert len(out10.encode("cp949")) <= 10
    assert out10 == "A한글한글"  # 1 + 8 = 9 bytes (adding next char would be 11)

    # Edge cases
    assert truncate_cp949("", 50) == ""
    assert truncate_cp949("abc", 0) == ""


# =====================================================================
# P1-17: SQLite naive UTC -> explicit +00:00 ISO serialization
# =====================================================================

def test_p1_17_iso_utc_emits_explicit_utc_offset():
    assert iso_utc(None) is None
    naive = datetime(2026, 12, 14, 1, 30, 0)
    out = iso_utc(naive)
    assert out == "2026-12-14T01:30:00+00:00"

    aware = datetime(2026, 12, 14, 10, 30, 0, tzinfo=timezone.utc)
    assert iso_utc(aware) == "2026-12-14T10:30:00+00:00"


# =====================================================================
# P1-11: XML declaration encoding aligns with actual encoded bytes
# =====================================================================

def test_p1_11_encode_wise_xml_aligns_declaration_with_actual_bytes():
    src_utf8_decl = '<?xml version="1.0" encoding="utf-8"?>\n<flow><note>한글테스트</note></flow>\n'
    cp949_bytes = encode_wise_xml(src_utf8_decl, "euc-kr")
    assert b'encoding="euc-kr"' in cp949_bytes[:80]
    assert b'encoding="utf-8"' not in cp949_bytes[:80]

    decoded_text, detected_enc = decode_wise_xml(cp949_bytes)
    assert detected_enc == "euc-kr"
    assert "한글테스트" in decoded_text

    # And reverse direction: euc-kr header -> utf-8 output
    utf8_bytes = encode_wise_xml(decoded_text, "utf-8")
    assert b'encoding="utf-8"' in utf8_bytes[:80]
    decoded_utf8, detected_utf8 = decode_wise_xml(utf8_bytes)
    assert detected_utf8 == "utf-8"
    assert "한글테스트" in decoded_utf8


# =====================================================================
# P1-10: VXML compiler comment sanitization for `---` and trailing `-`
# =====================================================================

def test_p1_10_vxml_compiler_sanitizes_double_hyphens_and_trailing_hyphen_in_memo():
    xml_bytes = create_blank_scenario_xml("하이픈---테스트----끝-")
    parsed = parse_scenario_xml(xml_bytes, site_code=19, scenario_code=4)
    # Inject a tricky memo directly onto START node
    parsed.nodes[0].memo = "경고---구간----끝-"
    vxml, _ = compile_scenario_to_vxml(parsed)
    # Must be strictly well-formed XML 1.0 (no `--` inside comments, no `--->` closing!)
    ET.fromstring(vxml.strip())


# =====================================================================
# P1-5 + P1-12: DsClient no stale cache fallback on DsProtocolError + all_readback_ok
# =====================================================================

def test_p1_5_and_p1_12_ds_client_protocol_error_and_readback_flag(tmp_path: Path):
    # P1-12: all_readback_ok must be False when any file/device sync failed (even if readback_verified is empty!)
    batch_fail = DsBatchUploadResult(
        server_codes=[0],
        device_sync_mask="100",
        elapsed_ms=12.0,
        files=[
            DsFileDeployReport(
                server_path="vxml",
                file_name="19-4.xml",
                file_type=FILE_TYPE_ASCII,
                size_bytes=10,
                sha256="abc",
                upload_ok=True,
                sync_ack_ok=False,
                device_events=[],
                readback_verified={},
            )
        ],
    )
    assert batch_fail.all_ok is False
    assert batch_fail.all_readback_ok is False

    batch_ok = DsBatchUploadResult(
        server_codes=[0],
        device_sync_mask="100",
        elapsed_ms=15.0,
        files=[
            DsFileDeployReport(
                server_path="vxml",
                file_name="19-4.xml",
                file_type=FILE_TYPE_ASCII,
                size_bytes=10,
                sha256="abc",
                upload_ok=True,
                sync_ack_ok=True,
                device_events=[DsDeviceSyncEvent(device_code=0, result_code=0, ok=True, save_path="vxml/19-4.xml")],
                readback_verified={0: True},
            )
        ],
    )
    assert batch_ok.all_ok is True
    assert batch_ok.all_readback_ok is True

    # P1-5: Deleted .vce on DS (DsProtocolError) must NOT fall back to expired disk cache!
    mock_ds = _MockDsServer(initial_files={})
    try:
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        ds = DsClient(settings)
        cache_path = ds._cache_file_path("voices", "sound/gs", "deleted.vce", 0)
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_bytes(b"\xd5" * 160)
        # Age the cached file past the 300s TTL
        old_ts = time.time() - 600
        os.utime(cache_path, (old_ts, old_ts))

        with pytest.raises(DsProtocolError):
            ds.download_file(
                server_path="sound/gs",
                file_name="deleted.vce",
                file_type=FILE_TYPE_BINARY,
                server_code=0,
                max_age_seconds=300,
            )
    finally:
        mock_ds.close()

    # Network failure (OSError) SHOULD still fall back gracefully to cached bytes
    offline_settings = _make_prod_settings(tmp_path, 1)  # closed port -> ConnectionRefusedError (OSError)
    ds_offline = DsClient(offline_settings)
    res = ds_offline.download_file(
        server_path="sound/gs",
        file_name="deleted.vce",
        file_type=FILE_TYPE_BINARY,
        server_code=0,
        max_age_seconds=300,
    )
    assert res.from_cache is True
    assert len(res.body) == 160


# =====================================================================
# P1-4: Renamed local voice can be edited again & hard-deleted cleanly
# =====================================================================

def test_p1_4_renamed_local_voice_update_and_hard_delete_no_zombie(tmp_path: Path, monkeypatch):
    Session = _make_db(tmp_path)
    voices_dir = tmp_path / "data" / "local_voices"
    voices_dir.mkdir(parents=True, exist_ok=True)
    vce_path = voices_dir / "abc123.vce"
    vce_path.write_bytes(b"\xd5" * 80)

    monkeypatch.setattr(voices_router, "_local_voices_dir", lambda: voices_dir)
    admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)
    req = _dummy_request()

    with Session() as db:
        db.add(
            LocalVoiceOverride(
                original_file_path="sound/test/v1.vce",
                site_code=19,
                site_name="카닥",
                record_dir="sound/test",
                file_name="v1.vce",
                file_path="sound/test/v1.vce",
                script_text="초기 멘트",
                local_vce_filename="abc123.vce",
                is_local_only=True,
                is_deleted=False,
                updated_by="admin",
            )
        )
        db.commit()

        # First rename: v1.vce -> v2.vce
        r1 = voices_router.update_local_voice_item(
            voices_router.LocalVoiceUpdateRequest(
                original_file_path="sound/test/v1.vce",
                record_dir="sound/test",
                file_name="v2.vce",
                script_text="이름변경 1회",
                confirm_text="수정한다",
            ),
            request=req,
            user=admin,
            db=db,
        )
        assert r1["file_path"] == "sound/test/v2.vce"
        assert db.query(LocalVoiceOverride).count() == 1

        # Second edit using the NEW file_path (as previously broken by catalog lookup!)
        r2 = voices_router.update_local_voice_item(
            voices_router.LocalVoiceUpdateRequest(
                original_file_path="sound/test/v2.vce",
                record_dir="sound/test",
                file_name="v3.vce",
                script_text="이름변경 2회",
                confirm_text="수정한다",
            ),
            request=req,
            user=admin,
            db=db,
        )
        assert r2["file_path"] == "sound/test/v3.vce"
        assert db.query(LocalVoiceOverride).count() == 1

        # Hard-delete local-only voice -> row removed AND .vce binary unlinked!
        d_res = voices_router.delete_local_voice_item(
            voices_router.LocalVoiceDeleteRequest(
                original_file_path="sound/test/v3.vce",
                confirm_text="삭제한다",
            ),
            request=req,
            user=admin,
            db=db,
        )
        assert d_res["ok"] is True
        assert db.query(LocalVoiceOverride).count() == 0
        assert not vce_path.exists()


# =====================================================================
# P1-7: Local-only holiday add -> delete leaves 0 phantom local changes
# =====================================================================

def test_p1_7_local_only_holiday_delete_leaves_zero_phantom_changes(tmp_path: Path, monkeypatch):
    Session = _make_db(tmp_path)
    mock_oracle = MagicMock(spec=OracleReadOnlyRepository)
    mock_oracle.get_holidays.return_value = (
        [{"site_code": 19, "site_name": "카닥"}],
        [],  # Not in live Oracle!
    )
    mock_oracle.get_holiday_years.return_value = ["2026"]
    monkeypatch.setattr(holidays_router, "oracle_repo", mock_oracle)

    admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)
    req = _dummy_request()

    with Session() as db:
        holidays_router.upsert_local_holiday_cell(
            holidays_router.LocalHolidayCellRequest(
                site_code=19,
                holiday_date="2026-12-25",
                holiday_type="2",
                holiday_desc="임시 테스트 휴일",
                delete=False,
            ),
            request=req,
            user=admin,
            db=db,
        )
        mat1 = holidays_router.holiday_matrix(year="2026", refresh=False, _user=admin, db=db)
        assert mat1["local_change_count"] == 1

        # Now delete the local-only holiday -> must hard-delete SQLite row, NOT leave is_deleted=True phantom!
        holidays_router.upsert_local_holiday_cell(
            holidays_router.LocalHolidayCellRequest(
                site_code=19,
                holiday_date="2026-12-25",
                holiday_type="2",
                holiday_desc="",
                delete=True,
            ),
            request=req,
            user=admin,
            db=db,
        )
        assert db.query(LocalHolidayOverride).count() == 0
        mat2 = holidays_router.holiday_matrix(year="2026", refresh=False, _user=admin, db=db)
        assert mat2["local_change_count"] == 0


# =====================================================================
# P1-2 + P1-12: Scenario prod deploy cleans local tables + records FAILED history on DS error
# =====================================================================

def test_p1_2_and_p1_12_scenario_prod_deploy_cleans_local_tables_and_records_failed_history(tmp_path: Path):
    # Create an authentic Deotis scenario XML referencing a local TTS voice inside a local folder
    xml_bytes = create_blank_scenario_xml("음성연동배포")
    parsed_blank = parse_scenario_xml(xml_bytes, site_code=19, scenario_code=4)
    graph = parsed_blank.to_dict(include_raw=False)
    graph["nodes"].append(
        {
            "key": "2",
            "tablekind": 1,
            "tabletext": "[2]음성재생",
            "x": 200,
            "y": 100,
            "memo": "환영멘트",
            "common": {"itemkey": "2", "itemkind": "1", "itemname": "[2]음성재생"},
            "voices": [
                {
                    "record_file_code": None,
                    "seq": 1,
                    "kind": "File",
                    "subkind": "VOICE_FILE",
                    "file_path": "sound/custom_evt/welcome.vce",
                    "source_field": "SelectVoice",
                }
            ],
            "properties": {},
        }
    )
    graph["edges"].append(
        {
            "source": parsed_blank.start_key or "1",
            "target": "2",
            "tag_type": "S",
            "tag_index": "1",
            "tag_value": "",
            "text": "",
            "enabled": True,
        }
    )
    _, xml_with_voice = apply_graph_edits_to_xml(xml_bytes, graph)
    xml_text, _ = decode_wise_xml(xml_bytes)

    mock_ds = _MockDsServer(initial_files={(0, "vxml", "19-4.xml"): xml_bytes})
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)

        vdir = Path(settings.studio_data_dir) / "local_voices"
        vdir.mkdir(parents=True, exist_ok=True)
        vce_file = vdir / "tts_welcome.vce"
        vce_file.write_bytes(b"\xd5" * 160)

        mock_oracle = MagicMock(spec=OracleReadOnlyRepository)
        mock_oracle.is_configured = True
        mock_oracle.get_devices.return_value = [
            {"device_code": 0, "device_desc": "IVR#1", "device_ip": "10.0.0.1", "role": "운영"},
            {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.0.0.3", "role": "테스트 전용"},
        ]
        mock_oracle.get_scenarios.return_value = []
        mock_oracle.get_scenario_groups.return_value = []
        mock_oracle.get_record_files.return_value = []
        mock_oracle.get_uui_lookup.return_value = {}
        mock_oracle.get_packet_lookup.return_value = {}
        mock_oracle.get_variable_names_by_site.return_value = {}
        mock_oracle.record_scenario_deployment.return_value = {"scenario_op": "INSERT", "device_code": "L|0"}
        mock_oracle.sync_voice_metadata.return_value = {"folders_created": 1, "inserted": 1}

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            db.add(
                LocalScenarioGroup(
                    site_code=19,
                    group_code=88,
                    group_name="신규이벤트그룹",
                    site_name="카닥",
                    created_by="admin",
                )
            )
            db.add(
                LocalScenarioRecord(
                    site_code=19,
                    scenario_code=4,
                    group_code=88,
                    group_name="신규이벤트그룹",
                    scenario_name="신규시나리오",
                    is_local_draft=True,
                    xml_content=xml_with_voice,
                    created_by="admin",
                    updated_by="admin",
                )
            )
            db.add(
                LocalVoiceFolder(
                    site_code=19,
                    site_name="카닥",
                    record_dir="sound/custom_evt",
                    class_name="이벤트 안내 폴더",
                    created_by="admin",
                )
            )
            db.add(
                LocalVoiceOverride(
                    original_file_path="sound/custom_evt/welcome.vce",
                    site_code=19,
                    site_name="카닥",
                    record_dir="sound/custom_evt",
                    file_name="welcome.vce",
                    file_path="sound/custom_evt/welcome.vce",
                    script_text="환영합니다",
                    local_vce_filename="tts_welcome.vce",
                    is_local_only=True,
                    is_deleted=False,
                    updated_by="admin",
                )
            )
            db.commit()

            res = svc.execute_scenario_deploy(db, 19, 4, [0], "운영배포", "운영배포 19-4", True, admin)
            assert res["status"] == "OK"
            assert res["oracle_synced"] is True

            # Verify sync_voice_metadata received matched LocalVoiceFolder metadata!
            mock_oracle.sync_voice_metadata.assert_called_once()
            passed_folders = mock_oracle.sync_voice_metadata.call_args.kwargs["folders"]
            assert any(f["class_name"] == "이벤트 안내 폴더" for f in passed_folders)

            # P1-2: Local synced tables + unreferenced .vce file MUST be cleaned up!
            assert db.query(LocalVoiceOverride).count() == 0
            assert db.query(LocalVoiceFolder).count() == 0
            assert db.query(LocalScenarioGroup).count() == 0
            assert not vce_file.exists()
    finally:
        mock_ds.close()

    # P1-12: DS connection failure during deploy must persist FAILED DeployHistory + AuditLog!
    offline_settings = _make_prod_settings(tmp_path, 1)
    (tmp_path / "fail_case").mkdir(parents=True, exist_ok=True)
    Session2 = _make_db(tmp_path / "fail_case")
    ds_offline = DsClient(offline_settings)
    mock_oracle2 = MagicMock(spec=OracleReadOnlyRepository)
    mock_oracle2.is_configured = True
    mock_oracle2.get_devices.return_value = [
        {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.0.0.3", "role": "테스트 전용"},
    ]
    mock_oracle2.get_scenarios.return_value = []
    mock_oracle2.get_record_files.return_value = []
    mock_oracle2.get_uui_lookup.return_value = {}
    mock_oracle2.get_packet_lookup.return_value = {}
    mock_oracle2.get_variable_names_by_site.return_value = {}

    studio2 = ScenarioStudioService(settings=offline_settings, ds=ds_offline, oracle=mock_oracle2)
    svc2 = DeployService(settings=offline_settings, ds=ds_offline, oracle=mock_oracle2, studio=studio2)
    admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

    with Session2() as db:
        db.add(
            LocalScenarioRecord(
                site_code=19,
                scenario_code=4,
                group_code=1,
                group_name="테스트",
                scenario_name="실패케이스",
                is_local_draft=True,
                xml_content=xml_text,
                created_by="admin",
                updated_by="admin",
            )
        )
        db.commit()

        with pytest.raises(Exception):
            svc2.execute_scenario_deploy(db, 19, 4, [2], "실패테스트", "배포한다", False, admin)

        hist = db.query(DeployHistory).filter(DeployHistory.status == "FAILED").first()
        assert hist is not None
        assert "error" in (hist.detail_json or "")
        audit_fail = db.query(AuditLog).filter(AuditLog.status == "FAIL").first()
        assert audit_fail is not None


# =====================================================================
# P1-3: Voice sync copies original DS .vce on rename & blocks site_code=None
# =====================================================================

def test_p1_3_voice_sync_copies_original_vce_on_rename_and_blocks_missing_site_code(tmp_path: Path):
    orig_vce = b"\xaa\xbb" * 100
    mock_ds = _MockDsServer(initial_files={(0, "sound/old_dir", "old.vce"): orig_vce})
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)

        mock_oracle = MagicMock(spec=OracleReadOnlyRepository)
        mock_oracle.is_configured = True
        mock_oracle.get_devices.return_value = [
            {"device_code": 0, "device_desc": "IVR#1", "device_ip": "10.0.0.1", "role": "운영"},
            {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.0.0.3", "role": "테스트 전용"},
        ]
        mock_oracle.sync_voice_metadata.return_value = {"updated": 1}

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            # 1) Rename without re-uploading audio -> must copy original DS .vce to new path!
            db.add(
                LocalVoiceOverride(
                    original_file_path="sound/old_dir/old.vce",
                    site_code=19,
                    site_name="카닥",
                    record_file_code=55,
                    record_dir="sound/new_dir",
                    file_name="renamed.vce",
                    file_path="sound/new_dir/renamed.vce",
                    script_text="이동된 멘트",
                    local_vce_filename=None,
                    is_local_only=False,
                    is_deleted=False,
                    updated_by="admin",
                )
            )
            db.commit()

            pf = svc.preflight_voices(db, [0], admin)
            assert pf["can_execute"] is True
            assert pf["binary_upload_count"] == 1

            res = svc.execute_voice_sync(db, [0], "운영음성반영", "이름변경 반영", admin)
            assert res["status"] == "OK"
            assert res["uploaded_vce_count"] == 1
            assert mock_ds.files.get((0, "sound/new_dir", "renamed.vce")) == orig_vce

            # 2) Missing site_code on prod Oracle sync -> must block!
            db.add(
                LocalVoiceOverride(
                    original_file_path="sound/orphan/no_site.vce",
                    site_code=None,
                    site_name="",
                    record_dir="sound/orphan",
                    file_name="no_site.vce",
                    file_path="sound/orphan/no_site.vce",
                    script_text="사이트 미지정",
                    local_vce_filename=None,
                    is_local_only=True,
                    is_deleted=False,
                    updated_by="admin",
                )
            )
            db.commit()

            pf2 = svc.preflight_voices(db, [0], admin)
            assert pf2["can_execute"] is False
            assert any("사이트" in r for r in pf2["block_reasons"])
            with pytest.raises(DeployValidationError):
                svc.execute_voice_sync(db, [0], "운영음성반영", "차단검증", admin)
    finally:
        mock_ds.close()


# =====================================================================
# P1-5: ignore_draft fetches live DS XML & TEST rollback doesn't inject draft
# =====================================================================

def test_p1_5_ignore_draft_and_test_rollback_does_not_inject_local_draft(tmp_path: Path):
    prod_xml = create_blank_scenario_xml("운영원본")
    test_xml = create_blank_scenario_xml("테스트원본")
    draft_xml, _ = decode_wise_xml(create_blank_scenario_xml("로컬초안"))
    backup_xml, _ = decode_wise_xml(create_blank_scenario_xml("과거백업"))

    mock_ds = _MockDsServer(
        initial_files={
            (0, "vxml", "19-4.xml"): prod_xml,
            (2, "vxml", "19-4.xml"): test_xml,
        }
    )
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)

        mock_oracle = MagicMock(spec=OracleReadOnlyRepository)
        mock_oracle.is_configured = True
        mock_oracle.get_devices.return_value = [
            {"device_code": 0, "device_desc": "IVR#1", "device_ip": "10.0.0.1", "role": "운영"},
            {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.0.0.3", "role": "테스트 전용"},
        ]
        mock_oracle.get_scenarios.return_value = [
            {
                "site_code": 19,
                "scenario_code": 4,
                "scenario_group_code": 1,
                "scenario_group_name": "기본",
                "scenario_name": "테스트",
                "site_name": "카닥",
            }
        ]
        mock_oracle.get_record_files.return_value = []
        mock_oracle.get_uui_lookup.return_value = {}
        mock_oracle.get_packet_lookup.return_value = {}
        mock_oracle.get_variable_names_by_site.return_value = {}

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            # With local draft present, ignore_draft=True on server_code=2 MUST return IVR#TEST XML!
            db.add(
                LocalScenarioRecord(
                    site_code=19,
                    scenario_code=4,
                    group_code=1,
                    group_name="기본",
                    scenario_name="로컬초안",
                    is_local_draft=True,
                    xml_content=draft_xml,
                    created_by="admin",
                    updated_by="admin",
                )
            )
            db.commit()

            detail_draft = studio.load_scenario(19, 4, server_code=0, ignore_draft=False, db=db)
            assert "로컬초안" in detail_draft["raw_xml"]

            detail_test = studio.load_scenario(19, 4, server_code=2, ignore_draft=True, db=db)
            assert "테스트원본" in detail_test["raw_xml"]
            assert "로컬초안" not in detail_test["raw_xml"]

            # Remove local draft and create a deploy history snapshot for rollback test
            db.query(LocalScenarioRecord).delete()
            hist = DeployHistory(
                actor="admin",
                role="ADMIN",
                deploy_type="SCENARIO",
                target_id="19-4",
                target_name="테스트",
                server_codes_json="[2]",
                status="OK",
                backup_xml=backup_xml,
            )
            db.add(hist)
            db.commit()
            db.refresh(hist)

            # TEST-only rollback MUST NOT inject a LocalScenarioRecord that masks prod view!
            rb = svc.rollback_scenario(
                db=db,
                site_code=19,
                scenario_code=4,
                server_codes=[2],
                confirm_text="복원한다",
                memo="테스트 롤백",
                user=admin,
                deploy_history_id=hist.id,
            )
            assert rb["status"] == "OK"
            assert db.query(LocalScenarioRecord).count() == 0
    finally:
        mock_ds.close()
