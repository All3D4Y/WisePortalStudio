import pytest
from fastapi.testclient import TestClient

from app.db.oracle_repo import assert_select_only
from app.main import app
from app.services.ds_client import ReadOnlyViolationError


def test_oracle_select_only_guard():
    # Valid read-only queries pass
    assert_select_only("SELECT * FROM MASTER_SCENARIO")
    assert_select_only("  with t as (select 1 from dual) select * from t")

    # Every mutation keyword must raise ReadOnlyViolationError
    for bad in (
        "INSERT INTO MASTER_HOLIDAY VALUES ('20260101', 1, 'x', '2')",
        "UPDATE MASTER_SCENARIO SET SCENARIO_NAME='x'",
        "DELETE FROM MASTER_HOLIDAY WHERE 1=1",
        "DROP TABLE MASTER_SCENARIO",
        "BEGIN NULL; END;",
        "MERGE INTO MASTER_HOLIDAY USING DUAL ON (1=1)",
    ):
        with pytest.raises(ReadOnlyViolationError):
            assert_select_only(bad)


def test_http_read_only_hard_lock_middleware(monkeypatch):
    from app.config import Settings

    ro_settings = Settings(wise_read_only=True)
    monkeypatch.setattr("app.main.get_settings", lambda: ro_settings)
    monkeypatch.setattr("app.routers.system.get_settings", lambda: ro_settings)
    with TestClient(app) as client:
        # Health is always accessible
        r = client.get("/api/system/health")
        assert r.status_code == 200
        assert r.json()["read_only"] is True

        # Any hypothetical Oracle/DS write endpoint must be hard-blocked with 403
        for path in ("/api/deploy/upload", "/api/holidays/batch", "/api/scenarios/1/1/save"):
            resp = client.post(path, json={})
            assert resp.status_code == 403
            assert resp.json()["code"] == "READ_ONLY_HARD_LOCK"

        # Pure in-memory read-only preview-compile must NOT be blocked by READ_ONLY_HARD_LOCK (requires auth -> 401)
        prev_resp = client.post("/api/scenarios/preview-compile", json={})
        assert prev_resp.status_code == 401
