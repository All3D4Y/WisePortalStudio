"""Tests for local Holiday Matrix cell edit, delete, and bulk-fill overlay endpoints."""
from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import func

from app.db.local_db import AuditLog, LocalHolidayOverride, SessionLocal
from app.main import app


def _auth_headers(client: TestClient) -> dict[str, str]:
    resp = client.post("/api/auth/login", json={"username": "admin", "password": "ucess123!"})
    assert resp.status_code == 200
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_local_holiday_cell_and_bulk_overlay():
    with TestClient(app) as client:
        with SessionLocal() as db:
            max_hol_id = db.query(func.coalesce(func.max(LocalHolidayOverride.id), 0)).scalar() or 0
            max_audit_id = db.query(func.coalesce(func.max(AuditLog.id), 0)).scalar() or 0

        try:
            headers = _auth_headers(client)

            # Invalid date must return 400
            bad = client.put(
                "/api/holidays/local/cell",
                headers=headers,
                json={"site_code": 1, "holiday_date": "2026-13-45", "holiday_type": "2", "holiday_desc": "오류"},
            )
            assert bad.status_code == 400

            # Invalid date range (end < start) must return 400
            bad_range = client.post(
                "/api/holidays/local/bulk",
                headers=headers,
                json={
                    "holiday_date": "2099-12-31",
                    "end_date": "2099-12-29",
                    "holiday_type": "2",
                    "holiday_desc": "역순 오류",
                    "site_codes": [1],
                },
            )
            assert bad_range.status_code == 400

            # Bulk register a 3-day holiday range across 2 sites
            b_res = client.post(
                "/api/holidays/local/bulk",
                headers=headers,
                json={
                    "holiday_date": "2099-12-29",
                    "end_date": "2099-12-31",
                    "holiday_type": "2",
                    "holiday_desc": "테스트 연말 연휴",
                    "site_codes": [1, 2],
                },
            )
            assert b_res.status_code == 200
            assert b_res.json()["date_count"] == 3
            assert b_res.json()["applied_count"] == 2
            assert b_res.json()["total_cells"] == 6

            # Single cell edit
            e_res = client.put(
                "/api/holidays/local/cell",
                headers=headers,
                json={
                    "site_code": 1,
                    "holiday_date": "2099-12-31",
                    "holiday_type": "1",
                    "holiday_desc": "테스트 공휴일 변경",
                },
            )
            assert e_res.status_code == 200
            assert e_res.json()["holiday_type"] == "1"

            # Verify matrix reflects the local overlay cleanly
            m_res = client.get("/api/holidays/matrix?year=2099", headers=headers)
            assert m_res.status_code == 200
            m_data = m_res.json()
            if m_data.get("oracle_connected"):
                row = next((r for r in m_data["dates"] if r["date"] == "20991231"), None)
                assert row is not None
                assert row["cells"]["1"]["holiday_type"] == "1"
                assert row["cells"]["1"]["is_local"] is True
                assert row["cells"]["2"]["holiday_type"] == "2"

            # Single cell soft delete
            d_res = client.put(
                "/api/holidays/local/cell",
                headers=headers,
                json={
                    "site_code": 2,
                    "holiday_date": "2099-12-31",
                    "delete": True,
                },
            )
            assert d_res.status_code == 200
            assert d_res.json()["deleted"] is True
        finally:
            with SessionLocal() as db:
                db.query(LocalHolidayOverride).filter(LocalHolidayOverride.id > max_hol_id).delete()
                db.query(AuditLog).filter(AuditLog.id > max_audit_id).delete()
                db.commit()
