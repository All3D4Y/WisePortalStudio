"""Regression tests covering backend P2 medium-severity fixes from the global audit."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import MagicMock

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.local_db import Base, LocalScenarioRecord, SystemSetting, User
from app.db.oracle_repo import OracleReadOnlyRepository
from app.services.analyzer import ScenarioStudioService
from app.services.deploy_service import DeployService
from app.services.ds_client import DsClient
from app.services.runtime_mode import (
    SETTING_KEY_TEST_MODE,
    get_deploy_test_mode,
    reset_runtime_test_mode_cache,
)
from app.services.vxml_compiler import compile_scenario_to_vxml
from app.services.xml_parser import decode_wise_xml, parse_scenario_xml
from app.services.xml_serializer import (
    apply_graph_edits_to_xml,
    build_condition_raw,
    create_blank_scenario_xml,
)
from tests.test_stage3_deploy import _MockDsServer


def _make_db(tmp_path: Path):
    eng = create_engine(f"sqlite:///{tmp_path / 'test_p2.db'}", future=True)
    Base.metadata.create_all(bind=eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def _make_settings(tmp_path: Path, ds_port: int) -> Settings:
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


# =====================================================================
# P2-13: runtime_mode fails closed on transient SQLite error without caching
# =====================================================================

def test_p2_13_runtime_mode_fails_closed_without_poisoning_cache(tmp_path: Path):
    Session = _make_db(tmp_path)
    with Session() as db:
        db.add(SystemSetting(key=SETTING_KEY_TEST_MODE, value="false", updated_by="admin"))
        db.commit()

    reset_runtime_test_mode_cache(None)
    broken_db = MagicMock()
    broken_db.query.side_effect = RuntimeError("sqlite3.OperationalError: database is locked")

    # Transient DB failure MUST fail-closed (True = TEST_ONLY) and NOT poison cache
    assert get_deploy_test_mode(broken_db) is True

    # Once DB recovers, the next call reads the real persisted flag ("false")
    with Session() as db:
        assert get_deploy_test_mode(db) is False


# =====================================================================
# P2-14: Atomic disk cache write leaves no stray temp files
# =====================================================================

def test_p2_14_ds_client_atomic_cache_write_leaves_no_tmp_files(tmp_path: Path):
    xml_bytes = create_blank_scenario_xml("원자적캐시")
    mock_ds = _MockDsServer(initial_files={(0, "vxml", "19-4.xml"): xml_bytes})
    try:
        settings = _make_settings(tmp_path, mock_ds.port)
        ds = DsClient(settings)
        dl = ds.download_scenario_xml(19, 4, server_code=0, force_refresh=True)
        assert dl.body == xml_bytes

        cache_path = ds._cache_file_path("scenarios", "vxml", "19-4.xml", 0)
        assert cache_path.read_bytes() == xml_bytes
        leftover_tmps = list(cache_path.parent.glob("*.tmp"))
        assert leftover_tmps == []
    finally:
        mock_ds.close()


# =====================================================================
# P2-5: VXML compiler FLOWDTMF->LINKCOMPONENT + SERVERTCPIP/INPUTVARIABLE cond <value>
# =====================================================================

def test_p2_5_vxml_compiler_dtmf_linkcomponent_and_cond_var_declarations():
    base_bytes = create_blank_scenario_xml("컴파일엣지")
    parsed_blank = parse_scenario_xml(base_bytes, site_code=19, scenario_code=4)
    graph = parsed_blank.to_dict(include_raw=False)
    start_key = parsed_blank.start_key or "1"

    graph["nodes"].extend(
        [
            {
                "key": "2",
                "tablekind": 2,  # FLOWDTMF4
                "tabletext": "[2]DTMF분기",
                "x": 200,
                "y": 100,
                "common": {"itemkey": "2", "itemkind": "2", "itemname": "[2]DTMF분기"},
                "voices": [],
                "properties": {"FLOWDTMF": {"VarName": "dtmf_sel"}},
            },
            {
                "key": "3",
                "tablekind": 14,  # LINKCOMPONENT4
                "tabletext": "[3]컴포넌트분기",
                "x": 380,
                "y": 100,
                "common": {"itemkey": "3", "itemkind": "14", "itemname": "[3]컴포넌트분기"},
                "link_component": {"scenario_file": "2-8.vxml", "component_index": "12"},
                "voices": [],
                "properties": {},
            },
            {
                "key": "4",
                "tablekind": 15,  # INPUTVARIABLE4
                "tabletext": "[4]값입력",
                "x": 380,
                "y": 240,
                "common": {"itemkey": "4", "itemkind": "15", "itemname": "[4]값입력"},
                "variables": [{"seq": "1", "name": "v_dst", "expr": "'Y'", "flag1": "0", "flag2": "1", "desc": ""}],
                "voices": [],
                "properties": {},
            },
            {
                "key": "5",
                "tablekind": 13,  # SERVERTCPIP4
                "tabletext": "[5]서버통신",
                "x": 560,
                "y": 240,
                "common": {"itemkey": "5", "itemkind": "13", "itemname": "[5]서버통신"},
                "server_comm": {"connect": "0", "close": "0"},
                "voices": [],
                "properties": {},
            },
            {
                "key": "6",
                "tablekind": 5,  # CALLEND4
                "tabletext": "[6]콜종료",
                "x": 740,
                "y": 240,
                "common": {"itemkey": "6", "itemkind": "5", "itemname": "[6]콜종료"},
                "voices": [],
                "properties": {},
            },
        ]
    )
    graph["edges"].extend(
        [
            {"source": start_key, "target": "2", "tag_type": "N", "tag_index": "1", "tag_value": "", "enabled": True},
            {"source": "2", "target": "3", "tag_type": "D", "tag_index": "2", "tag_value": "1", "enabled": True},
            {"source": "2", "target": "4", "tag_type": "D", "tag_index": "3", "tag_value": "2", "enabled": True},
            {
                "source": "4",
                "target": "5",
                "tag_type": "C",
                "tag_index": "4",
                "tag_value": "1",
                "condition_expr": "cond_var_iv == '00'",
                "enabled": True,
            },
            {
                "source": "5",
                "target": "6",
                "tag_type": "C",
                "tag_index": "5",
                "tag_value": "1",
                "condition_expr": "cond_var_tcp == 'OK'",
                "enabled": True,
            },
        ]
    )

    xml_out, _ = apply_graph_edits_to_xml(base_bytes, graph)
    reparsed = parse_scenario_xml(xml_out, site_code=19, scenario_code=4)
    vxml, forms = compile_scenario_to_vxml(
        reparsed,
        known_vars={"v_dst", "cond_var_iv", "cond_var_tcp"},
    )
    ET.fromstring(vxml.strip())

    # FLOWDTMF4 choice targeting LINKCOMPONENT4 emits link="@2-8.vxml#12", NOT dangling next="#3"
    assert 'dtmf="1" link="@2-8.vxml#12"' in forms["2"]
    assert 'next="#3"' not in forms["2"]

    # Real Deotis 5.0 PC compiler only declares <value> from InputVar/Packet (never from C-edge conds on tk=13/15)
    assert '<value name="v_dst" />' in forms["4"]
    assert '<value name="cond_var_iv" />' not in forms["4"]
    assert '<value name="cond_var_tcp" />' not in forms["5"]


# =====================================================================
# P2-4 & P2-5: XML serializer link index collisions, Condition preservation, same-key tablekind swap
# =====================================================================

def test_p2_4_and_p2_5_xml_serializer_edges_and_same_key_tablekind():
    # 1) build_condition_raw preserves structured slots when editing condition expression
    orig_raw = "기존라벨|rt_code|COLX|1|2|==|00|rt_code == '00'|"
    updated_raw = build_condition_raw(
        {
            "condition": orig_raw,
            "condition_expr": "rt_code != '99'",
            "text": "오류분기",
        }
    )
    parts = updated_raw.split("|")
    assert parts[0] == "오류분기"
    assert parts[1] == "rt_code"
    assert parts[2] == "COLX"
    assert parts[5] == "!="
    assert parts[6] == "99"
    assert parts[7] == "rt_code != '99'"

    # 2) Link Tag collision avoidance + same-key tablekind replacement
    base_bytes = create_blank_scenario_xml("직렬화엣지")
    parsed0 = parse_scenario_xml(base_bytes, site_code=19, scenario_code=4)
    g1 = parsed0.to_dict(include_raw=False)
    sk = parsed0.start_key or "1"
    g1["nodes"].append(
        {
            "key": "2",
            "tablekind": 1,  # PLAYVOICE4
            "tabletext": "[2]음성재생",
            "x": 200,
            "y": 100,
            "common": {"itemkey": "2", "itemkind": "1", "itemname": "[2]음성재생"},
            "voices": [],
            "properties": {},
        }
    )
    g1["edges"].append(
        {"source": sk, "target": "2", "tag_type": "N", "tag_index": "1", "tag": "N|1|", "tag_value": "", "enabled": True}
    )
    xml1, _ = apply_graph_edits_to_xml(base_bytes, g1)

    # Now add a 3rd node with a colliding Tag="N|1|" AND swap node "2" tablekind 1 -> 5 (CALLEND4)
    parsed1 = parse_scenario_xml(xml1, site_code=19, scenario_code=4)
    g2 = parsed1.to_dict(include_raw=False)
    for n in g2["nodes"]:
        if n["key"] == "2":
            n["tablekind"] = 5
            n["tabletext"] = "[2]콜종료"
    g2["nodes"].append(
        {
            "key": "3",
            "tablekind": 5,
            "tabletext": "[3]콜종료",
            "x": 360,
            "y": 100,
            "common": {"itemkey": "3", "itemkind": "5", "itemname": "[3]콜종료"},
            "voices": [],
            "properties": {},
        }
    )
    g2["edges"].append(
        {"source": "2", "target": "3", "tag_type": "N", "tag_index": "1", "tag": "N|1|", "tag_value": "", "enabled": True}
    )
    xml2, xml2_text = apply_graph_edits_to_xml(xml1, g2)
    root2 = ET.fromstring(xml2_text.split("?>", 1)[-1].strip())

    # Distinct <Link Tag> indices (no duplicate "1"!)
    link_indices = [lk.attrib["Tag"].split("|")[1] for lk in root2.findall("Link")]
    assert len(link_indices) == 2
    assert len(set(link_indices)) == 2

    # Node "2" replaced <PLAYVOICE4> with <CALLEND4> cleanly
    comps = root2.find("Components")
    assert comps is not None
    assert comps.find("PLAYVOICE4[@id='2']") is None
    assert comps.find("CALLEND4[@id='2']") is not None


# =====================================================================
# P2-6: Cache sync (new/deleted PC scenarios), voice map site isolation, empty Oracle folders, post-deploy name clear
# =====================================================================

def test_p2_6_cache_sync_voice_isolation_empty_folders_and_post_deploy_name_clear(tmp_path: Path):
    xml_live = create_blank_scenario_xml("신규PC시나리오")
    xml_old = create_blank_scenario_xml("삭제된시나리오")
    mock_ds = _MockDsServer(
        initial_files={
            (0, "vxml", "19-99.xml"): xml_live,
            (0, "vxml", "19-4.xml"): xml_live,
        }
    )
    try:
        reset_runtime_test_mode_cache(False)
        settings = _make_settings(tmp_path, mock_ds.port)
        Session = _make_db(tmp_path)
        ds = DsClient(settings)

        # Seed a stale deleted scenario 19-88 on disk cache
        deleted_cache = ds._cache_file_path("scenarios", "vxml", "19-88.xml", 0)
        deleted_cache.parent.mkdir(parents=True, exist_ok=True)
        deleted_cache.write_bytes(xml_old)

        mock_oracle = MagicMock(spec=OracleReadOnlyRepository)
        mock_oracle.is_configured = True
        mock_oracle.get_recent_scenario_change_timestamps.return_value = {}
        mock_oracle.get_scenarios.return_value = [
            {
                "site_code": 19,
                "scenario_code": 99,
                "scenario_group_code": 1,
                "scenario_group_name": "운영그룹",
                "scenario_name": "PC신규",
                "site_name": "카닥",
            },
            {
                "site_code": 19,
                "scenario_code": 4,
                "scenario_group_code": 1,
                "scenario_group_name": "운영그룹",
                "scenario_name": "운영시나리오",
                "site_name": "카닥",
            },
        ]
        mock_oracle.get_devices.return_value = [
            {"device_code": 0, "device_desc": "IVR#1", "device_ip": "10.0.0.1", "role": "운영"},
        ]
        # Cross-site code 5 exists ONLY in site 1 (must NOT pollute site 12!)
        mock_oracle.get_record_files.return_value = [
            {
                "site_code": 1,
                "site_name": "GS",
                "record_file_code": 5,
                "record_class_dir": "sound/gs",
                "record_file_name": "gs_only.vce",
                "record_class_name": "GS폴더",
                "record_file_desc": "GS 전용 멘트",
            }
        ]
        mock_oracle.get_record_classes.return_value = [
            {
                "site_code": 19,
                "site_name": "카닥",
                "record_class_code": 10,
                "record_class_name": "빈 오라클 폴더",
                "record_class_dir": "sound/cardoc_empty",
            }
        ]
        mock_oracle.get_uui_lookup.return_value = {}
        mock_oracle.get_packet_lookup.return_value = {}
        mock_oracle.get_variable_names_by_site.return_value = {}
        mock_oracle.record_scenario_deployment.return_value = {"scenario_op": "UPDATE", "device_code": "L|0"}

        studio = ScenarioStudioService(settings=settings, ds=ds, oracle=mock_oracle)

        # 1) sync_stale_cached_scenarios prunes deleted 19-88 and downloads newly created 19-99
        sync_res = studio.sync_stale_cached_scenarios(force=True)
        assert sync_res["removed"] == 1
        assert not deleted_cache.exists()
        new_cache = ds._cache_file_path("scenarios", "vxml", "19-99.xml", 0)
        assert new_cache.is_file()

        # 2) _build_voice_maps(site_code=12) MUST NOT inherit code 5 from site 1
        by_code_12, _ = studio._build_voice_maps(site_code=12)
        assert 5 not in by_code_12
        by_code_1, _ = studio._build_voice_maps(site_code=1)
        assert by_code_1[5] == "GS 전용 멘트"

        # 3) build_voice_catalog_and_usage includes empty Oracle folder (file_count=0)
        with Session() as db:
            catalog = studio.build_voice_catalog_and_usage(db=db)
            folder_dirs = {f["record_dir"]: f for f in catalog["folders"]}
            assert "sound/cardoc_empty" in folder_dirs
            assert folder_dirs["sound/cardoc_empty"]["file_count"] == 0
            assert folder_dirs["sound/cardoc_empty"]["class_name"] == "빈 오라클 폴더"

            # 4) Prod deploy clears local_rec.scenario_name/group_name so Oracle owns them post-deploy
            xml_text, _ = decode_wise_xml(xml_live)
            db.add(
                LocalScenarioRecord(
                    site_code=19,
                    scenario_code=4,
                    group_code=1,
                    group_name="로컬임시그룹명",
                    scenario_name="로컬임시시나리오명",
                    is_local_draft=False,
                    xml_content=xml_text,
                    created_by="admin",
                    updated_by="admin",
                )
            )
            db.commit()

            svc = DeployService(settings=settings, ds=ds, oracle=mock_oracle, studio=studio)
            admin = User(id=1, username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)
            res = svc.execute_scenario_deploy(db, 19, 4, [0], "운영배포", "운영배포 19-4", False, admin)
            assert res["status"] == "OK"
            rec = db.query(LocalScenarioRecord).filter_by(site_code=19, scenario_code=4).first()
            assert rec is not None
            assert rec.scenario_name == ""
            assert rec.group_name == ""
    finally:
        mock_ds.close()
