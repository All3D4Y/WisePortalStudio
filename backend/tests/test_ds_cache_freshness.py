"""Tests for live-first DS scenario loading, TTL cache expiry, and Oracle-driven stale cache sync."""
from __future__ import annotations

import os
import time
from pathlib import Path
from unittest.mock import MagicMock

from app.config import Settings
from app.db.oracle_repo import OracleReadOnlyRepository
from app.services.analyzer import ScenarioStudioService
from app.services.ds_client import FILE_TYPE_BINARY, DsClient
from app.services.xml_serializer import create_blank_scenario_xml
from tests.test_stage3_deploy import _MockDsServer


def _build_service(tmp_path: Path, mock_ds: _MockDsServer | None):
    settings = Settings(
        wise_read_only=True,
        ds_host="127.0.0.1",
        ds_port=mock_ds.port if mock_ds else 1,
        ds_timeout_seconds=1,
        oracle_password="",
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
    )
    ds = DsClient(settings)
    oracle = OracleReadOnlyRepository(settings)
    svc = ScenarioStudioService(settings=settings, ds=ds, oracle=oracle)
    return settings, ds, oracle, svc


def test_load_scenario_fetches_live_xml_over_stale_disk_cache(tmp_path: Path):
    old_xml = create_blank_scenario_xml("구버전_캐시")
    new_xml = create_blank_scenario_xml("신규버전_음성제거됨")
    old_vxml = b'<?xml version="1.0" encoding="euc-kr"?><vxml version="2.0"><form id="1"><block/></form></vxml>'
    new_vxml = b'<?xml version="1.0" encoding="euc-kr"?><vxml version="2.0"><form id="1"><block><log>updated</log></block></form></vxml>'

    mock_ds = _MockDsServer(
        initial_files={
            (0, "vxml", "12-2.xml"): new_xml,
            (0, "vxml", "12-2.vxml"): new_vxml,
        }
    )
    try:
        _settings, ds, _oracle, svc = _build_service(tmp_path, mock_ds)

        # Pre-populate stale disk cache (simulating Dec 8 cache before legacy editor edit)
        xml_cache = ds._cache_file_path("scenarios", "vxml", "12-2.xml", 0)
        vxml_cache = ds._cache_file_path("scenarios", "vxml", "12-2.vxml", 0)
        xml_cache.write_bytes(old_xml)
        vxml_cache.write_bytes(old_vxml)

        # Default normal open (force_refresh=False) MUST fetch live DS XML + updated VXML!
        detail = svc.load_scenario(12, 2, force_refresh=False, server_code=0)
        assert detail["from_cache"] is False
        assert "신규버전_음성제거됨" in detail["raw_xml"]
        assert "구버전_캐시" not in detail["raw_xml"]
        assert "updated" in (detail["reference_vxml"] or "")
        assert xml_cache.read_bytes() == new_xml
        assert vxml_cache.read_bytes() == new_vxml
    finally:
        mock_ds.close()


def test_load_scenario_falls_back_to_cache_when_ds_unreachable(tmp_path: Path):
    cached_xml = create_blank_scenario_xml("오프라인_캐시")
    _settings, ds, _oracle, svc = _build_service(tmp_path, None)

    xml_cache = ds._cache_file_path("scenarios", "vxml", "12-2.xml", 0)
    xml_cache.write_bytes(cached_xml)

    detail = svc.load_scenario(12, 2, force_refresh=False, server_code=0)
    assert detail["from_cache"] is True
    assert "오프라인_캐시" in detail["raw_xml"]


def test_ds_client_max_age_seconds_expires_stale_vce_cache(tmp_path: Path):
    old_vce = b"\x55" * 160
    new_vce = b"\xAA" * 160
    mock_ds = _MockDsServer(initial_files={(0, "sound/Sejong", "test.vce"): new_vce})
    try:
        _settings, ds, _oracle, _svc = _build_service(tmp_path, mock_ds)
        vce_cache = ds._cache_file_path("voices", "sound/Sejong", "test.vce", 0)
        vce_cache.write_bytes(old_vce)

        # Fresh within 300s TTL -> serves cached bytes
        r_hit = ds.download_voice_vce("sound/Sejong", "test.vce", server_code=0, max_age_seconds=300.0)
        assert r_hit.from_cache is True
        assert r_hit.body == old_vce

        # Backdate mtime beyond TTL -> automatically fetches fresh bytes from DS
        old_ts = time.time() - 600.0
        os.utime(vce_cache, (old_ts, old_ts))
        r_fresh = ds.download_voice_vce("sound/Sejong", "test.vce", server_code=0, max_age_seconds=300.0)
        assert r_fresh.from_cache is False
        assert r_fresh.body == new_vce
        assert vce_cache.read_bytes() == new_vce
    finally:
        mock_ds.close()


def test_sync_stale_cached_scenarios_refreshes_only_externally_modified(tmp_path: Path):
    old_xml = create_blank_scenario_xml("이전캐시")
    new_xml = create_blank_scenario_xml("레거시수정본")
    unchanged_xml = create_blank_scenario_xml("미변경시나리오")

    mock_ds = _MockDsServer(
        initial_files={
            (0, "vxml", "12-2.xml"): new_xml,
            (0, "vxml", "12-1.xml"): unchanged_xml,
        }
    )
    try:
        _settings, ds, _oracle, svc = _build_service(tmp_path, mock_ds)
        c1 = ds._cache_file_path("scenarios", "vxml", "12-1.xml", 0)
        c2 = ds._cache_file_path("scenarios", "vxml", "12-2.xml", 0)
        c1.write_bytes(unchanged_xml)
        c2.write_bytes(old_xml)

        # Backdate both cached files by 2 hours
        t_old = time.time() - 7200.0
        os.utime(c1, (t_old, t_old))
        os.utime(c2, (t_old, t_old))

        # Mock Oracle saying ONLY (12, 2) changed 10 minutes ago
        mock_oracle = MagicMock()
        mock_oracle.is_configured = True
        mock_oracle.get_recent_scenario_change_timestamps.return_value = {
            (12, 2): time.time() - 600.0,
        }
        svc.oracle = mock_oracle

        report = svc.sync_stale_cached_scenarios(force=True)
        assert report["stale"] == 1
        assert report["refreshed"] == 1
        assert report["changed"] == 1
        assert c2.read_bytes() == new_xml
        assert c1.read_bytes() == unchanged_xml

        # Running again immediately sees 0 stale files because mtime is now fresh
        report2 = svc.sync_stale_cached_scenarios(force=True)
        assert report2["stale"] == 0
        assert report2["refreshed"] == 0
    finally:
        mock_ds.close()
