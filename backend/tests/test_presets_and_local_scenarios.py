"""Tests for local Presets CRUD, Local Scenario Create/Copy/Properties/Draft+Groups, and Read-Only Hard Lock."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.auth.deps import get_current_user
from app.db.local_db import AuditLog, SessionLocal, User, init_local_db
from app.main import app


@pytest.fixture()
def admin_client():
    init_local_db()
    stub = User(id=1, username="pytest_admin", display_name="PyTest", role="ADMIN", is_active=True)
    app.dependency_overrides[get_current_user] = lambda: stub
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        # Keep studio.db audit log clean of pytest rows
        with SessionLocal() as db:
            db.query(AuditLog).filter(AuditLog.username == "pytest_admin").delete()
            db.commit()


def test_presets_builtin_seed_and_crud(admin_client: TestClient):
    res = admin_client.get("/api/presets")
    assert res.status_code == 200
    items = res.json()["items"]
    assert any("센터 운영시간" in p["name"] for p in items), "Built-in operating-hours preset must be seeded"

    created_id = None
    try:
        create_res = admin_client.post(
            "/api/presets",
            json={
                "name": "pytest 테스트 프리셋",
                "description": "테스트용 흐름",
                "category": "사용자 정의",
                "nodes": [
                    {"key": "10", "tablekind": 1, "kind_label": "음성재생", "memo": "안내", "x": 100, "y": 50},
                    {"key": "11", "tablekind": 6, "kind_label": "콜전환", "memo": "상담", "x": 320, "y": 50},
                ],
                "edges": [
                    {
                        "id": "e-10-11",
                        "source": "10",
                        "target": "11",
                        "tag_type": "N",
                        "tag_index": "1",
                        "tag_value": "",
                        "text": "다음",
                        "label": "다음",
                        "enabled": True,
                    }
                ],
            },
        )
        assert create_res.status_code == 200
        created = create_res.json()
        created_id = created["id"]
        assert created["node_count"] == 2
        assert created["edge_count"] == 1
        # Coordinates normalized from (0, 0)
        assert created["nodes"][0]["x"] == 0 and created["nodes"][0]["y"] == 0

        upd_res = admin_client.put(
            f"/api/presets/{created_id}",
            json={"name": "pytest 수정 프리셋", "description": "업데이트 완료"},
        )
        assert upd_res.status_code == 200
        assert upd_res.json()["name"] == "pytest 수정 프리셋"
    finally:
        if created_id is not None:
            del_res = admin_client.delete(f"/api/presets/{created_id}")
            assert del_res.status_code == 200


def test_local_scenario_create_copy_properties_draft_groups_and_delete(admin_client: TestClient):
    s_site = 999
    s_code_1 = 901
    s_code_2 = 902
    try:
        # 1. Create new blank local scenario
        r_create = admin_client.post(
            "/api/scenarios/local/create",
            json={
                "site_code": s_site,
                "scenario_code": s_code_1,
                "scenario_name": "pytest 신규 시나리오",
                "description": "초기 설명",
                "group_code": 1,
                "group_name": "테스트그룹",
                "site_name": "테스트사이트",
            },
        )
        assert r_create.status_code == 200
        d1 = r_create.json()
        assert d1["is_local_draft"] is True
        assert d1["scenario_name"] == "pytest 신규 시나리오"
        assert len(d1["nodes"]) == 1 and d1["nodes"][0]["tablekind"] == 0

        # 2. Save draft with 2 additional nodes + 1 visual Group!
        nodes = list(d1["nodes"]) + [
            {"key": "2", "tablekind": 1, "tabletext": "[2]음성재생", "memo": "인사말", "x": 240, "y": 100},
            {"key": "3", "tablekind": 6, "tabletext": "[3]콜전환", "memo": "상담원", "x": 460, "y": 100, "transfer_info": {"dn": "61551"}},
        ]
        edges = [
            {"id": "e-1-2", "source": "1", "target": "2", "tag_type": "N", "tag_index": "1", "tag_value": "", "text": "다음", "enabled": True},
            {"id": "e-2-3", "source": "2", "target": "3", "tag_type": "N", "tag_index": "2", "tag_value": "", "text": "다음", "enabled": True},
        ]
        groups = [{"id": "grp-test-1", "name": "인사+전환 묶음", "nodeKeys": ["2", "3"]}]

        r_draft = admin_client.put(
            f"/api/scenarios/local/{s_site}/{s_code_1}/draft",
            json={"nodes": nodes, "edges": edges, "groups": groups},
        )
        assert r_draft.status_code == 200
        d1_saved = r_draft.json()
        assert len(d1_saved["nodes"]) == 3
        assert len(d1_saved["groups"]) == 1
        assert d1_saved["groups"][0]["name"] == "인사+전환 묶음"

        # 3. Update Properties (name + description)
        r_prop = admin_client.patch(
            f"/api/scenarios/local/{s_site}/{s_code_1}/properties",
            json={"scenario_name": "pytest 이름 변경됨", "description": "상세 설명 수정"},
        )
        assert r_prop.status_code == 200
        assert r_prop.json()["scenario_name"] == "pytest 이름 변경됨"
        assert r_prop.json()["description"] == "상세 설명 수정"

        # 4. Copy local scenario into 999-902 (copies XML + Groups too!)
        r_copy = admin_client.post(
            "/api/scenarios/local/copy",
            json={
                "source_site_code": s_site,
                "source_scenario_code": s_code_1,
                "target_site_code": s_site,
                "target_scenario_code": s_code_2,
                "scenario_name": "pytest 복사본",
                "description": "복제 검증",
                "group_code": 1,
                "group_name": "테스트그룹",
            },
        )
        assert r_copy.status_code == 200
        d2 = r_copy.json()
        assert d2["file_name"] == f"{s_site}-{s_code_2}.xml"
        assert len(d2["nodes"]) == 3
        assert len(d2["groups"]) == 1
        assert d2["groups"][0]["name"] == "인사+전환 묶음"

        # 5. Verify both appear in /api/scenarios/tree
        r_tree = admin_client.get("/api/scenarios/tree?search=pytest")
        assert r_tree.status_code == 200
        flat_files = [
            sc["file_name"]
            for site in r_tree.json()["sites"]
            for g in site["groups"]
            for sc in g["scenarios"]
        ]
        assert f"{s_site}-{s_code_1}.xml" in flat_files
        assert f"{s_site}-{s_code_2}.xml" in flat_files
    finally:
        admin_client.delete(f"/api/scenarios/local/{s_site}/{s_code_1}")
        admin_client.delete(f"/api/scenarios/local/{s_site}/{s_code_2}")


def test_local_scenario_group_crud_and_tree(admin_client: TestClient):
    s_site = 999
    created_code = None
    try:
        r_new = admin_client.post(
            "/api/scenarios/local/groups",
            json={
                "site_code": s_site,
                "group_name": "pytest 신규 그룹",
                "site_name": "테스트사이트",
                "description": "빈 그룹 표시 테스트",
            },
        )
        assert r_new.status_code == 200
        g = r_new.json()
        created_code = g["group_code"]
        assert g["is_local_group"] is True

        # Empty local group appears immediately in scenario tree!
        r_tree = admin_client.get("/api/scenarios/tree")
        assert r_tree.status_code == 200
        site_999 = next((s for s in r_tree.json()["sites"] if s["site_code"] == s_site), None)
        assert site_999 is not None
        assert any(gr["group_code"] == created_code and gr["group_name"] == "pytest 신규 그룹" for gr in site_999["groups"])

        # Rename local group
        r_upd = admin_client.patch(
            f"/api/scenarios/local/groups/{s_site}/{created_code}",
            json={"group_name": "pytest 변경된 그룹"},
        )
        assert r_upd.status_code == 200
        assert r_upd.json()["group_name"] == "pytest 변경된 그룹"
    finally:
        if created_code is not None:
            r_del = admin_client.delete(f"/api/scenarios/local/groups/{s_site}/{created_code}")
            assert r_del.status_code == 200


def test_read_only_hard_lock_still_blocks_prod_writes(admin_client: TestClient, monkeypatch):
    from app.config import Settings

    ro_settings = Settings(wise_read_only=True)
    monkeypatch.setattr("app.main.get_settings", lambda: ro_settings)
    res = admin_client.post("/api/holidays/sync", json={})
    assert res.status_code == 403
    assert res.json().get("code") == "READ_ONLY_HARD_LOCK"

    res2 = admin_client.post("/api/voices/upload", json={})
    assert res2.status_code == 403
    assert res2.json().get("code") == "READ_ONLY_HARD_LOCK"
