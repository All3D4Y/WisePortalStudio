"""Regression tests for Genesys Holiday integration, CenterHolidayProfile, TelOps client, and WISE internal API."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.local_db import (
    Base,
    CenterHolidayProfile,
    LocalGenesysHolidayOverride,
    User,
    get_db,
)
from app.main import app
from app.services.runtime_mode import reset_runtime_test_mode_cache, set_deploy_test_mode
from app.services.telops_holiday_client import TelOpsHolidayClient, TelOpsNotConfiguredError


def _make_db(tmp_path: Path):
    db_file = tmp_path / "test_genesys.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=eng)
    Sess = sessionmaker(bind=eng, autoflush=False, autocommit=False)
    return eng, Sess


def _make_admin(db) -> User:
    u = User(username="admin", display_name="관리자", password_hash="x", role="ADMIN", is_active=True)
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


def _make_settings(tmp_path: Path, **overrides) -> Settings:
    defaults = dict(
        wise_read_only=False,
        wise_deploy_enabled=True,
        wise_deploy_allowed_servers="2,0,1",
        wise_oracle_write_enabled=True,
        studio_data_dir=str(tmp_path / "data"),
        studio_cache_dir=str(tmp_path / "cache"),
        local_db_url=f"sqlite:///{tmp_path / 'test.db'}",
        telops_internal_base_url="http://127.0.0.1:18090",
        telops_internal_api_key="test-shared-key",
        wise_internal_api_key="test-shared-key",
    )
    defaults.update(overrides)
    return Settings(**defaults)


def test_telops_client_noop_mode(tmp_path: Path):
    settings = _make_settings(tmp_path, telops_internal_base_url="")
    cli = TelOpsHolidayClient(settings=settings)
    assert not cli.is_configured
    assert cli.ping()["noop"] is True
    assert cli.list_centers(ap_only=True)["noop"] is True
    hol = cli.get_holidays("2026")
    assert hol["noop"] is True and hol["connected"] is False
    with pytest.raises(TelOpsNotConfiguredError):
        cli.sync_holidays([{"date": "20261225", "name": "성탄절", "enabled_stat_tables": ["HOLIDAY_TEST"]}])


def test_auto_seed_ap_profiles_and_partial_retry(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    admin = _make_admin(db)
    settings = _make_settings(tmp_path)
    reset_runtime_test_mode_cache(False)

    fake_centers = {
        "noop": False,
        "total_count": 2,
        "ap_count": 2,
        "centers": [
            {"center_code": "더본코리아", "center_name": "더본코리아", "location": "23층", "has_ap": True, "ap_url": "https://theborn-ap.lbucess.com/login", "ap_enabled": True, "use_ivr": False, "in_dial_plan": True, "note": ""},
            {"center_code": "서브웨이", "center_name": "서브웨이", "location": "25층", "has_ap": True, "ap_url": "http://10.62.130.220:12101/login", "ap_enabled": True, "use_ivr": False, "in_dial_plan": True, "note": ""},
        ],
    }
    fake_holidays = {
        "connected": True,
        "noop": False,
        "year": "all",
        "available_years": ["2026"],
        "tables": [
            {
                "table_name": "HOLIDAY_TEST",
                "table_dbid": 101,
                "table_type": "CFGSpecialDayTable",
                "table_state": "CFGEnabled",
                "days": [{"dbid": 102, "name": "TEST_20261225", "date": "20261225", "formatted_date": "2026-12-25", "desc": "테스트", "state": "CFGEnabled", "start_time": 480, "end_time": 1020, "is_day_of_week": False}],
            }
        ],
        "all_stat_days": [],
        "stat_table_names": ["HOLIDAY_TEST"],
        "message": "",
    }

    from app.auth.deps import get_current_user

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin

    try:
        with (
            patch("app.routers.genesys_holidays.get_settings", return_value=settings),
            patch("app.main.get_settings", return_value=settings),
            patch.object(TelOpsHolidayClient, "is_configured", True),
            patch("app.routers.genesys_holidays.telops_holiday_client.list_centers", return_value=fake_centers),
            patch("app.routers.genesys_holidays.telops_holiday_client.get_holidays", return_value=fake_holidays),
        ):
            client = TestClient(app)

            # 1) First matrix call auto-seeds AP centers + HOLIDAY_TEST
            r = client.get("/api/holidays/genesys/matrix?year=all")
            assert r.status_code == 200
            body = r.json()
            assert body["telops_connected"] is True
            assert body["profile_count"] == 3  # 2 AP centers + HOLIDAY_TEST
            by_tbl = {p["genesys_stat_table_name"]: p for p in body["profiles"]}
            assert by_tbl["ST_더본코리아"]["default_holiday_policy"] == "HOLIDAY_OFF"
            assert by_tbl["HOLIDAY_TEST"]["default_holiday_policy"] == "ALWAYS_OPEN"
            assert by_tbl["HOLIDAY_TEST"]["table_exists_in_cme"] is True
            assert len(body["dates"]) == 1 and body["dates"][0]["date"] == "20261225"

            # 2) Duplicate CfgStatTable returns 409
            r_dup = client.post(
                "/api/holidays/genesys/profiles",
                json={"center_name": "중복테스트", "genesys_stat_table_name": "ST_더본코리아"},
            )
            assert r_dup.status_code == 409

            # 3) Bulk stage holiday for both AP centers
            p1 = by_tbl["ST_더본코리아"]["id"]
            p2 = by_tbl["ST_서브웨이"]["id"]
            r_bulk = client.post(
                "/api/holidays/genesys/local/bulk",
                json={"holiday_date": "2026-09-24", "end_date": "2026-09-24", "holiday_desc": "추석연휴", "profile_ids": [p1, p2]},
            )
            assert r_bulk.status_code == 200
            assert r_bulk.json()["applied_count"] == 2

            # 4) In test_mode=True, prod tables are BLOCKED
            set_deploy_test_mode(db, True, "admin")
            r_pf_blocked = client.post("/api/holidays/genesys/sync/preflight", json={"year": "2026"})
            assert r_pf_blocked.status_code == 200
            assert r_pf_blocked.json()["can_execute"] is False

            # 5) Turn test_mode=False -> Preflight allowed -> Simulate PARTIAL failure (1 OK, 1 FAILED)
            set_deploy_test_mode(db, False, "admin")
            r_pf_ok = client.post("/api/holidays/genesys/sync/preflight", json={"year": "2026"})
            assert r_pf_ok.status_code == 200
            assert r_pf_ok.json()["can_execute"] is True
            assert r_pf_ok.json()["required_confirm_text"] == "Genesys반영"

            partial_res = {
                "ok": False,
                "partial": True,
                "total": 2,
                "succeeded": 1,
                "skipped": 0,
                "failed": 1,
                "results": [
                    {"date": "20260924", "table_name": "ST_더본코리아", "action": "ADD", "status": "OK", "created_table": True, "stat_day_dbid": 201, "stat_day_name": "20260924_추석연휴", "message": "ok"},
                    {"date": "20260924", "table_name": "ST_서브웨이", "action": "ADD", "status": "FAILED", "created_table": False, "stat_day_dbid": None, "stat_day_name": "", "message": "Config Server timeout"},
                ],
            }
            with patch("app.routers.genesys_holidays.telops_holiday_client.sync_holidays", return_value=partial_res):
                r_exec = client.post(
                    "/api/holidays/genesys/sync/execute",
                    json={"year": "2026", "memo": "추석 반영", "confirm_text": "Genesys반영"},
                )
            assert r_exec.status_code == 200
            exec_body = r_exec.json()
            assert exec_body["status"] == "PARTIAL"
            assert exec_body["cleared_count"] == 1
            assert exec_body["failed_change_keys"] == [f"{p2}:20260924"]

            # Verify ONLY failed row remains in SQLite
            rem = db.query(LocalGenesysHolidayOverride).all()
            assert len(rem) == 1
            assert rem[0].profile_id == p2

            # 6) Retry ONLY failed key -> clears remaining row
            retry_res = {
                "ok": True,
                "partial": False,
                "total": 1,
                "succeeded": 1,
                "skipped": 0,
                "failed": 0,
                "results": [
                    {"date": "20260924", "table_name": "ST_서브웨이", "action": "ADD", "status": "OK", "created_table": True, "stat_day_dbid": 201, "stat_day_name": "20260924_추석연휴", "message": "ok"},
                ],
            }
            with patch("app.routers.genesys_holidays.telops_holiday_client.sync_holidays", return_value=retry_res):
                r_retry = client.post(
                    "/api/holidays/genesys/sync/execute",
                    json={"year": "2026", "memo": "재시도", "confirm_text": "Genesys반영", "only_change_keys": [f"{p2}:20260924"]},
                )
            assert r_retry.status_code == 200
            assert r_retry.json()["status"] == "OK"
            assert db.query(LocalGenesysHolidayOverride).count() == 0

            # 7) Local-only cell delete removes row cleanly (no phantom badge)
            client.put("/api/holidays/genesys/local/cell", json={"profile_id": p1, "holiday_date": "2026-10-03", "holiday_desc": "개천절", "delete": False})
            assert db.query(LocalGenesysHolidayOverride).count() == 1
            client.put("/api/holidays/genesys/local/cell", json={"profile_id": p1, "holiday_date": "2026-10-03", "holiday_desc": "", "delete": True})
            assert db.query(LocalGenesysHolidayOverride).count() == 0
    finally:
        app.dependency_overrides.clear()
        reset_runtime_test_mode_cache(None)
        db.close()


def test_internal_wise_holiday_api_guards(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    settings_rw = _make_settings(tmp_path, wise_read_only=False)
    settings_ro = _make_settings(tmp_path, wise_read_only=True)
    reset_runtime_test_mode_cache(False)

    app.dependency_overrides[get_db] = lambda: db
    try:
        client = TestClient(app)

        # Missing key -> 401
        with patch("app.routers.internal_wise.get_settings", return_value=settings_rw), patch("app.main.get_settings", return_value=settings_rw):
            assert client.get("/api/internal/wise/holidays").status_code == 401
            # Wrong key -> 403
            assert client.get("/api/internal/wise/holidays", headers={"X-Internal-Api-Key": "wrong"}).status_code == 403
            # Spoofed X-Forwarded-For -> 403
            assert (
                client.get(
                    "/api/internal/wise/holidays",
                    headers={"X-Internal-Api-Key": "test-shared-key", "X-Forwarded-For": "10.0.0.5"},
                ).status_code
                == 403
            )

        # Read-only mode blocks POST /api/internal/wise/holidays/sync with 403
        with patch("app.routers.internal_wise.get_settings", return_value=settings_ro), patch("app.main.get_settings", return_value=settings_ro):
            r_ro = client.post(
                "/api/internal/wise/holidays/sync",
                headers={"X-Internal-Api-Key": "test-shared-key"},
                json={"date": "20261225", "name": "성탄절", "enabled_site_codes": [1]},
            )
            assert r_ro.status_code == 403

        # test_mode=True also blocks POST /api/internal/wise/holidays/sync with 403
        set_deploy_test_mode(db, True, "admin")
        with patch("app.routers.internal_wise.get_settings", return_value=settings_rw), patch("app.main.get_settings", return_value=settings_rw):
            r_tm = client.post(
                "/api/internal/wise/holidays/sync",
                headers={"X-Internal-Api-Key": "test-shared-key"},
                json={"date": "20261225", "name": "성탄절", "enabled_site_codes": [1]},
            )
            assert r_tm.status_code == 403

        # Allowed mode executes oracle_repo.apply_holiday_changes
        set_deploy_test_mode(db, False, "admin")
        fake_oracle = SimpleNamespace(
            is_configured=True,
            clear_cache=lambda: None,
            get_holidays=lambda year=None: ([{"site_code": 1, "site_name": "1.GS리테일"}], []),
            apply_holiday_changes=lambda changes, actor="": {"inserted": len(changes), "updated": 0, "deleted": 0},
        )
        with (
            patch("app.routers.internal_wise.get_settings", return_value=settings_rw),
            patch("app.main.get_settings", return_value=settings_rw),
            patch("app.routers.internal_wise.oracle_repo", fake_oracle),
        ):
            r_ok = client.post(
                "/api/internal/wise/holidays/sync",
                headers={"X-Internal-Api-Key": "test-shared-key", "X-Actor": "telops_user"},
                json={"date": "20261225", "name": "성탄절", "enabled_site_codes": [1]},
            )
            assert r_ok.status_code == 200
            assert r_ok.json()["inserted"] == 1
    finally:
        app.dependency_overrides.clear()
        reset_runtime_test_mode_cache(None)
        db.close()


def test_disabled_center_blocks_all_operations_and_ivr_overlap_bulk_disable(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    admin = _make_admin(db)
    settings = _make_settings(tmp_path)
    reset_runtime_test_mode_cache(False)

    p_ivr = CenterHolidayProfile(
        center_name="GS네트웍스",
        genesys_stat_table_name="HOLIDAY_GS네트웍스",
        default_holiday_policy="HOLIDAY_OFF",
        has_ap=True,
        is_active=True,
    )
    p_non_ivr = CenterHolidayProfile(
        center_name="LX하우시스_영업지점견적센터",
        genesys_stat_table_name="HOLIDAY_LX하우시스_영업지점견적센터",
        default_holiday_policy="HOLIDAY_OFF",
        has_ap=True,
        is_active=True,
    )
    db.add_all([p_ivr, p_non_ivr])
    db.commit()
    db.refresh(p_ivr)
    db.refresh(p_non_ivr)

    fake_oracle = SimpleNamespace(
        is_configured=True,
        get_holidays=lambda year=None: (
            [
                {"site_code": 4, "site_name": "4.GS네트웍스"},
                {"site_code": 8, "site_name": "8.LX하우시스SCM_AJ오토파킹"},
            ],
            [],
        ),
    )
    fake_holidays = {
        "connected": True,
        "noop": False,
        "year": "all",
        "available_years": ["2026"],
        "tables": [],
        "all_stat_days": [],
        "stat_table_names": [],
        "message": "",
    }

    from app.auth.deps import get_current_user

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin
    try:
        with (
            patch("app.routers.genesys_holidays.get_settings", return_value=settings),
            patch("app.main.get_settings", return_value=settings),
            patch("app.routers.genesys_holidays.oracle_repo", fake_oracle),
            patch.object(TelOpsHolidayClient, "is_configured", True),
            patch("app.routers.genesys_holidays.telops_holiday_client.get_holidays", return_value=fake_holidays),
        ):
            client = TestClient(app)

            # Stage holiday on both before disabling
            r_stage = client.post(
                "/api/holidays/genesys/local/bulk",
                json={"holiday_date": "2026-12-25", "holiday_desc": "성탄절", "profile_ids": [p_ivr.id, p_non_ivr.id]},
            )
            assert r_stage.status_code == 200
            assert r_stage.json()["applied_count"] == 2

            # Bulk-disable IVR overlapping centers -> disables GS네트웍스 and clears its pending staged row!
            r_bulk_off = client.post(
                "/api/holidays/genesys/profiles/bulk-active",
                json={"target": "ivr_overlap", "is_active": False},
            )
            assert r_bulk_off.status_code == 200
            assert r_bulk_off.json()["matched_count"] == 1
            assert r_bulk_off.json()["updated_count"] == 1
            assert r_bulk_off.json()["cleared_pending_count"] == 1

            # Matrix still keeps GS네트웍스 visible (not removed), with is_active=False and ivr_overlap=True
            r_mat = client.get("/api/holidays/genesys/matrix?year=all")
            assert r_mat.status_code == 200
            mat = r_mat.json()
            assert mat["all_profile_count"] == 2
            assert mat["profile_count"] == 1
            assert mat["disabled_profile_count"] == 1
            by_name = {p["center_name"]: p for p in mat["profiles"]}
            assert by_name["GS네트웍스"]["is_active"] is False
            assert by_name["GS네트웍스"]["ivr_overlap"] is True
            assert by_name["GS네트웍스"]["ivr_site_code"] == 4
            assert by_name["LX하우시스_영업지점견적센터"]["is_active"] is True
            assert by_name["LX하우시스_영업지점견적센터"]["ivr_overlap"] is False

            # Disabled center rejects individual cell edit (400)
            r_cell = client.put(
                "/api/holidays/genesys/local/cell",
                json={"profile_id": p_ivr.id, "holiday_date": "2026-10-03", "holiday_desc": "개천절"},
            )
            assert r_cell.status_code == 400

            # Disabled center alone rejects bulk register (400)
            r_bulk_disabled = client.post(
                "/api/holidays/genesys/local/bulk",
                json={"holiday_date": "2026-10-03", "holiday_desc": "개천절", "profile_ids": [p_ivr.id]},
            )
            assert r_bulk_disabled.status_code == 400

            # Preflight ONLY includes active center (LX하우시스_영업지점견적센터), never GS네트웍스
            r_pf = client.post("/api/holidays/genesys/sync/preflight", json={"year": "2026"})
            assert r_pf.status_code == 200
            pf_changes = r_pf.json()["changes"]
            assert len(pf_changes) == 1
            assert pf_changes[0]["center_name"] == "LX하우시스_영업지점견적센터"
    finally:
        app.dependency_overrides.clear()
        reset_runtime_test_mode_cache(None)
        db.close()


def test_ivr_site_disable_lock_and_oracle_preflight_exclusion(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    admin = _make_admin(db)
    settings = _make_settings(tmp_path)
    reset_runtime_test_mode_cache(False)

    fake_oracle = SimpleNamespace(
        is_configured=True,
        clear_cache=lambda: None,
        get_holiday_years=lambda: ["2026"],
        get_holidays=lambda year=None: (
            [{"site_code": 1, "site_name": "1.GS리테일"}, {"site_code": 7, "site_name": "7.GS리테일 고객동의 IVR"}],
            [],
        ),
    )

    from app.auth.deps import get_current_user
    from app.services.deploy_service import DeployService

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin
    try:
        with (
            patch("app.routers.holidays.oracle_repo", fake_oracle),
            patch("app.main.get_settings", return_value=settings),
        ):
            client = TestClient(app)

            # Stage holiday on both sites
            r_bulk = client.post(
                "/api/holidays/local/bulk",
                json={"holiday_date": "2026-12-25", "holiday_type": "2", "holiday_desc": "성탄절", "site_codes": [1, 7]},
            )
            assert r_bulk.status_code == 200
            assert r_bulk.json()["applied_count"] == 2

            # Disable site #7 -> clears staged override for #7 and blocks future edits
            r_cfg = client.put("/api/holidays/sites/7/config", json={"is_active": False})
            assert r_cfg.status_code == 200
            assert r_cfg.json()["is_active"] is False
            assert r_cfg.json()["cleared_pending_count"] == 1

            # Matrix reports active=1, disabled=1
            r_mat = client.get("/api/holidays/matrix?year=2026")
            assert r_mat.status_code == 200
            mat = r_mat.json()
            assert mat["site_count"] == 1
            assert mat["disabled_site_count"] == 1

            # Disabled site #7 rejects cell edit & bulk
            assert client.put("/api/holidays/local/cell", json={"site_code": 7, "holiday_date": "2026-10-03", "holiday_desc": "개천절"}).status_code == 400
            assert client.post("/api/holidays/local/bulk", json={"holiday_date": "2026-10-03", "site_codes": [7]}).status_code == 400

            # Oracle preflight excludes disabled site #7
            ds_svc = DeployService(settings=settings, oracle=fake_oracle)
            pf = ds_svc.preflight_holidays(db, "2026", admin)
            assert [c["site_code"] for c in pf["changes"]] == [1]

            # Discard all pending IVR local changes
            r_disc = client.delete("/api/holidays/local/pending?year=2026")
            assert r_disc.status_code == 200
            assert r_disc.json()["deleted_count"] == 1
            assert ds_svc.preflight_holidays(db, "2026", admin)["changes"] == []
    finally:
        app.dependency_overrides.clear()
        reset_runtime_test_mode_cache(None)
        db.close()


def test_discard_all_genesys_local_holidays(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    admin = _make_admin(db)
    settings = _make_settings(tmp_path)
    p = CenterHolidayProfile(
        center_name="더본코리아",
        genesys_stat_table_name="ST_더본코리아",
        default_holiday_policy="HOLIDAY_OFF",
        is_active=True,
    )
    db.add(p)
    db.commit()
    db.refresh(p)

    from app.auth.deps import get_current_user

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin
    try:
        with patch("app.main.get_settings", return_value=settings):
            client = TestClient(app)
            client.post(
                "/api/holidays/genesys/local/bulk",
                json={"holiday_date": "2026-09-24", "end_date": "2026-09-26", "holiday_desc": "추석", "profile_ids": [p.id]},
            )
            client.put(
                "/api/holidays/genesys/local/cell",
                json={"profile_id": p.id, "holiday_date": "2027-01-01", "holiday_desc": "신정"},
            )
            assert db.query(LocalGenesysHolidayOverride).count() == 4

            # Year-scoped discard (2026 only -> deletes 3, keeps 2027)
            r1 = client.delete("/api/holidays/genesys/local/pending?year=2026")
            assert r1.status_code == 200
            assert r1.json()["deleted_count"] == 3
            assert db.query(LocalGenesysHolidayOverride).count() == 1

            # All-years discard -> deletes remaining 1
            r2 = client.delete("/api/holidays/genesys/local/pending")
            assert r2.status_code == 200
            assert r2.json()["deleted_count"] == 1
            assert db.query(LocalGenesysHolidayOverride).count() == 0
    finally:
        app.dependency_overrides.clear()
        db.close()


def test_raw_stat_day_crud_and_test_mode_guards(tmp_path: Path):
    _, Sess = _make_db(tmp_path)
    db = Sess()
    admin = _make_admin(db)
    settings_rw = _make_settings(tmp_path, wise_read_only=False)
    settings_ro = _make_settings(tmp_path, wise_read_only=True)
    reset_runtime_test_mode_cache(False)

    fake_list = {
        "connected": True,
        "noop": False,
        "year": "all",
        "total_count": 2,
        "available_years": ["2027", "2026"],
        "items": [
            {
                "dbid": 104,
                "name": "SD_20270101_신정",
                "date": "20270101",
                "formatted_date": "2027-01-01",
                "desc": "신정",
                "state": "CFGEnabled",
                "enabled": True,
                "start_time": 0,
                "end_time": 1439,
                "is_day_of_week": False,
                "studio_managed": True,
                "linked_table_count": 1,
                "linked_tables": ["HOLIDAY_TEST"],
            },
            {
                "dbid": 205,
                "name": "SD_20261225_성탄절",
                "date": "20261225",
                "formatted_date": "2026-12-25",
                "desc": "성탄절",
                "state": "CFGEnabled",
                "enabled": True,
                "start_time": 0,
                "end_time": 1439,
                "is_day_of_week": False,
                "studio_managed": True,
                "linked_table_count": 1,
                "linked_tables": ["ST_더본코리아"],
            },
        ],
        "message": "",
    }
    fake_created = {
        "dbid": 301,
        "name": "SD_20261003_개천절",
        "date": "20261003",
        "formatted_date": "2026-10-03",
        "desc": "개천절",
        "state": "CFGEnabled",
        "enabled": True,
        "start_time": 0,
        "end_time": 1439,
        "is_day_of_week": False,
        "studio_managed": True,
        "linked_table_count": 0,
        "linked_tables": [],
    }
    fake_deleted = {
        "ok": True,
        "dbid": 104,
        "name": "SD_20270101_신정",
        "detached_tables": ["HOLIDAY_TEST"],
        "message": "삭제 완료",
    }

    from app.auth.deps import get_current_user

    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: admin
    try:
        client = TestClient(app)

        # 1) Read-only blocks POST/PUT/DELETE via middleware (403)
        with (
            patch("app.routers.genesys_holidays.get_settings", return_value=settings_ro),
            patch("app.main.get_settings", return_value=settings_ro),
        ):
            assert client.post("/api/holidays/genesys/stat-days", json={"date": "2026-10-03", "desc": "개천절"}).status_code == 403
            assert client.delete("/api/holidays/genesys/stat-days/104?confirm_text=원본삭제").status_code == 403

        with (
            patch("app.routers.genesys_holidays.get_settings", return_value=settings_rw),
            patch("app.main.get_settings", return_value=settings_rw),
            patch("app.routers.genesys_holidays.telops_holiday_client.list_stat_days", return_value=fake_list),
            patch("app.routers.genesys_holidays.telops_holiday_client.create_stat_day", return_value=fake_created),
            patch("app.routers.genesys_holidays.telops_holiday_client.update_stat_day", return_value=fake_list["items"][0]),
            patch("app.routers.genesys_holidays.telops_holiday_client.delete_stat_day", return_value=fake_deleted),
        ):
            # 2) List returns connected items + deploy mode metadata
            r_list = client.get("/api/holidays/genesys/stat-days?year=all")
            assert r_list.status_code == 200
            assert r_list.json()["total_count"] == 2

            # 3) Delete without confirm_text='원본삭제' -> 400
            assert client.delete("/api/holidays/genesys/stat-days/104").status_code == 400
            assert client.delete("/api/holidays/genesys/stat-days/104?confirm_text=삭제").status_code == 400

            # 4) In test_mode=True: prod-linked DBID 205 is BLOCKED, HOLIDAY_TEST-linked DBID 104 is ALLOWED
            set_deploy_test_mode(db, True, "admin")
            assert client.post("/api/holidays/genesys/stat-days", json={"date": "2026-10-03", "desc": "개천절", "name": "SD_20261003_개천절"}).status_code == 403
            assert client.put("/api/holidays/genesys/stat-days/205", json={"desc": "변경"}).status_code == 403
            assert client.delete("/api/holidays/genesys/stat-days/205?confirm_text=원본삭제").status_code == 403
            assert client.put("/api/holidays/genesys/stat-days/104", json={"desc": "신정테스트"}).status_code == 200
            assert client.delete("/api/holidays/genesys/stat-days/104?confirm_text=원본삭제").status_code == 200

            # 5) In test_mode=False: normal create & delete succeed
            set_deploy_test_mode(db, False, "admin")
            r_cr = client.post("/api/holidays/genesys/stat-days", json={"date": "2026-10-03", "desc": "개천절"})
            assert r_cr.status_code == 200
            assert r_cr.json()["name"] == "SD_20261003_개천절"
    finally:
        app.dependency_overrides.clear()
        reset_runtime_test_mode_cache(None)
        db.close()
