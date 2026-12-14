"""Regression tests covering all backend P0 critical fixes from the global audit."""
from __future__ import annotations

import copy
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.local_db import (
    AuditLog,
    Base,
    DeployHistory,
    LocalScenarioRecord,
    LocalVoiceOverride,
    User,
)
from app.db.oracle_repo import OracleReadOnlyRepository
from app.routers.audit import _filtered_query
from app.services.analyzer import ScenarioStudioService
from app.services.deploy_service import DeployGuardError, DeployService, DeployValidationError
from app.services.ds_client import FILE_TYPE_BINARY, DsClient, DsUploadItem
from app.services.runtime_mode import reset_runtime_test_mode_cache
from app.services.xml_parser import decode_wise_xml, parse_scenario_xml
from app.services.xml_serializer import apply_graph_edits_to_xml, create_blank_scenario_xml
from tests.test_stage3_deploy import _MockDsServer
from tests.test_xml_serializer import SAMPLE_XML


def _make_db(tmp_path: Path):
    eng = create_engine(f"sqlite:///{tmp_path / 'test_p0.db'}", future=True)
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


def test_p0_1_and_p0_2_group_code_preserved_and_test_deploy_never_writes_oracle(tmp_path: Path):
    xml_bytes = create_blank_scenario_xml("운영테스트")
    xml_text, _ = decode_wise_xml(xml_bytes)
    mock_ds = _MockDsServer(
        initial_files={
            (0, "vxml", "19-4.xml"): xml_bytes,
            (2, "vxml", "19-4.xml"): xml_bytes,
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
            {"device_code": 1, "device_desc": "IVR#2", "device_ip": "10.0.0.2", "role": "운영"},
            {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.0.0.3", "role": "테스트 전용"},
        ]
        mock_oracle.get_scenarios.return_value = [
            {
                "site_code": 19,
                "scenario_code": 4,
                "scenario_group_code": 7,
                "scenario_group_name": "실운영그룹",
                "scenario_name": "카닥 메인",
                "site_name": "카닥",
            }
        ]
        mock_oracle.get_record_files.return_value = []
        mock_oracle.get_uui_lookup.return_value = {}
        mock_oracle.get_packet_lookup.return_value = {}
        mock_oracle.get_variable_names_by_site.return_value = {}
        mock_oracle.record_scenario_deployment.return_value = {"scenario_op": "UPDATE", "device_code": "L|0"}

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            # Simulate an older LocalScenarioRecord created with default group_code=0!
            db.add(
                LocalScenarioRecord(
                    site_code=19,
                    scenario_code=4,
                    group_code=0,
                    group_name="",
                    scenario_name="",
                    is_local_draft=False,
                    xml_content=xml_text,
                    created_by="admin",
                    updated_by="admin",
                )
            )
            db.commit()

            # P0-2: TEST-only deploy ([2]) MUST NOT touch production Oracle even when PROD_ENABLED!
            res_test = svc.execute_scenario_deploy(db, 19, 4, [2], "테스트배포", "배포한다", False, admin)
            assert res_test["status"] == "OK"
            assert res_test["oracle_synced"] is False
            mock_oracle.record_scenario_deployment.assert_not_called()

            # P0-1: Prod deploy ([0]) MUST preserve Oracle group_code=7 (NOT overwrite with 0)!
            res_prod = svc.execute_scenario_deploy(db, 19, 4, [0], "운영배포", "운영배포 19-4", False, admin)
            assert res_prod["status"] == "OK"
            assert res_prod["oracle_synced"] is True
            mock_oracle.record_scenario_deployment.assert_called_once()
            call_kwargs = mock_oracle.record_scenario_deployment.call_args.kwargs
            assert call_kwargs["group_code"] == 7
    finally:
        mock_ds.close()


def test_p0_2_editor_blocked_from_metadata_only_voice_oracle_sync(tmp_path: Path):
    mock_ds = _MockDsServer()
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

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
        editor = User(id=2, username="ed1", display_name="편집자", password_hash="x", role="EDITOR", is_active=True)

        with Session() as db:
            # Soft-deleted voice (metadata-only Oracle delete — 0 .vce binary uploads)
            db.add(
                LocalVoiceOverride(
                    original_file_path="sound/test/old.vce",
                    site_code=19,
                    record_file_code=5,
                    record_dir="sound/test",
                    file_name="old.vce",
                    file_path="sound/test/old.vce",
                    script_text="",
                    is_local_only=False,
                    is_deleted=True,
                )
            )
            db.commit()

            pf = svc.preflight_voices(db, [2], editor)
            assert pf["can_execute"] is False
            assert pf["has_prod_target"] is True
            assert pf["required_confirm_text"] == "운영음성반영"

            with pytest.raises(DeployGuardError):
                svc.execute_voice_sync(db, [2], "반영한다", "우회시도", editor)
            with pytest.raises(DeployGuardError):
                svc.execute_voice_sync(db, [2], "운영음성반영", "우회시도2", editor)
            mock_oracle.sync_voice_metadata.assert_not_called()
    finally:
        mock_ds.close()


def test_p0_3_ds_upload_same_filename_across_different_folders_does_not_collide(tmp_path: Path):
    mock_ds = _MockDsServer()
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        ds = DsClient(settings)

        bytes_a = b"\x11\x22\x33\x44" * 40
        bytes_b = b"\xAA\xBB\xCC\xDD" * 40
        res = ds.upload_and_sync_files(
            files=[
                DsUploadItem(server_path="sound/siteA", file_name="0001.vce", body=bytes_a, file_type=FILE_TYPE_BINARY),
                DsUploadItem(server_path="sound/siteB", file_name="0001.vce", body=bytes_b, file_type=FILE_TYPE_BINARY),
            ],
            server_codes=[2],
            user_id="admin",
            verify_readback=True,
        )
        assert res.all_ok is True
        assert res.all_readback_ok is True
        assert mock_ds.files[(2, "sound/siteA", "0001.vce")] == bytes_a
        assert mock_ds.files[(2, "sound/siteB", "0001.vce")] == bytes_b
    finally:
        mock_ds.close()


def test_p0_4_rollback_rejects_mismatched_history_or_backup_name(tmp_path: Path):
    xml_10_1 = create_blank_scenario_xml("다른시나리오10-1")
    xml_text_10_1, _ = decode_wise_xml(xml_10_1)
    mock_ds = _MockDsServer(initial_files={(2, "backupvxml", "10-1_20261209120000.xmlback"): xml_10_1})
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)
        oracle = OracleReadOnlyRepository(settings)
        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            h = DeployHistory(
                actor="admin",
                role="ADMIN",
                deploy_type="SCENARIO",
                target_id="10-1",
                target_name="다른시나리오",
                backup_name="10-1_20261209120000.xmlback",
                backup_xml=xml_text_10_1,
            )
            db.add(h)
            db.commit()
            db.refresh(h)

            with pytest.raises(DeployValidationError, match="일치하지 않습니다"):
                svc.rollback_scenario(db, 19, 4, [2], "복원한다", "오복원", admin, deploy_history_id=h.id)

            with pytest.raises(DeployValidationError, match="일치하지 않습니다"):
                svc.rollback_scenario(
                    db, 19, 4, [2], "복원한다", "오복원", admin, backup_name="10-1_20261209120000.xmlback"
                )
    finally:
        mock_ds.close()


def test_p0_5_unresolved_uui_blocks_preflight_and_deploy(tmp_path: Path):
    # Modify SAMPLE_XML so CALLTRANS4 (#4) references unregistered PopData="9999"
    bad_xml_bytes = SAMPLE_XML.replace(b'<PopData value="" />', b'<PopData value="9999" />')
    bad_xml_text, _ = decode_wise_xml(bad_xml_bytes)
    mock_ds = _MockDsServer(initial_files={(2, "vxml", "1-99.xml"): bad_xml_bytes})
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_prod_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)
        oracle = OracleReadOnlyRepository(settings)
        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=oracle)
        svc = DeployService(settings=settings, ds=ds, oracle=oracle, studio=studio)
        admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)

        with Session() as db:
            db.add(
                LocalScenarioRecord(
                    site_code=1,
                    scenario_code=99,
                    is_local_draft=True,
                    xml_content=bad_xml_text,
                    created_by="admin",
                    updated_by="admin",
                )
            )
            db.commit()

            pf = svc.preflight_scenario(db, 1, 99, [2], admin)
            assert pf["can_execute"] is False
            assert any("9999" in msg for msg in pf["compile_warnings"])
            assert any("9999" in msg for msg in pf["block_reasons"])

            with pytest.raises(DeployValidationError, match="미등록 UUI/전문"):
                svc.execute_scenario_deploy(db, 1, 99, [2], "배포시도", "배포한다", False, admin)
    finally:
        mock_ds.close()


def test_p0_6_start4_err_edits_not_reverted_by_stale_start_err_defaults():
    parsed = parse_scenario_xml(SAMPLE_XML, site_code=1, scenario_code=99)
    edited = copy.deepcopy(parsed.to_dict(include_raw=False))
    # Edit START4's ERR properties directly while leaving stale top-level start_err_defaults!
    for n in edited["nodes"]:
        if n["tablekind"] == 0:
            n.setdefault("properties", {}).setdefault("ERR", {})["ErrMaxTime"] = "9"
            n["properties"]["ERR"]["ErrMaxCount"] = "5"
    assert edited["start_err_defaults"]["ErrMaxTime"] == "5"  # stale original value

    out_bytes, _ = apply_graph_edits_to_xml(SAMPLE_XML, edited)
    reparsed = parse_scenario_xml(out_bytes, site_code=1, scenario_code=99)
    start_node = next(n for n in reparsed.nodes if n.tablekind == 0)
    assert start_node.properties["ERR"]["ErrMaxTime"] == "9"
    assert start_node.properties["ERR"]["ErrMaxCount"] == "5"


def test_p0_10_voice_catalog_pending_count_includes_soft_deletes_and_ignores_search(tmp_path: Path):
    Session = _make_db(tmp_path)
    settings = Settings(
        wise_read_only=True,
        oracle_password="",
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
    )
    svc = ScenarioStudioService(settings=settings, ds=DsClient(settings), oracle=OracleReadOnlyRepository(settings))
    with Session() as db:
        db.add(
            LocalVoiceOverride(
                original_file_path="sound/test/deleted_one.vce",
                site_code=19,
                record_dir="sound/test",
                file_name="deleted_one.vce",
                file_path="sound/test/deleted_one.vce",
                script_text="",
                is_local_only=False,
                is_deleted=True,
            )
        )
        db.commit()

        cat = svc.build_voice_catalog_and_usage(search="nonmatching_xyz", db=db)
        assert cat["total"] == 0
        assert cat["pending_change_count"] == 1
        assert cat["pending_deleted_count"] == 1


def test_p0_12_audit_error_filter_returns_fail_and_partial(tmp_path: Path):
    Session = _make_db(tmp_path)
    with Session() as db:
        db.add_all(
            [
                AuditLog(username="a", action="LOGIN", status="OK", summary="ok"),
                AuditLog(username="a", action="AUTH_LOGIN_FAIL", status="FAIL", summary="bad pw"),
                AuditLog(username="a", action="SCENARIO_DEPLOY", status="PARTIAL", summary="ora err"),
            ]
        )
        db.commit()

        err_rows = _filtered_query(db, None, None, "ERROR", None).all()
        assert {r.status for r in err_rows} == {"FAIL", "PARTIAL"}
        ok_rows = _filtered_query(db, None, None, "OK", None).all()
        assert [r.status for r in ok_rows] == ["OK"]
