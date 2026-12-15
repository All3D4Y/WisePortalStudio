"""Stage 3 Safe Deployment, Automatic `.xmlback` Snapshot Backup, Multi-Server Sync & Rollback Service.

Production Safety Invariants:
1. Never bypasses `WISE_READ_ONLY`, `WISE_DEPLOY_ENABLED`, `WISE_DEPLOY_ALLOWED_SERVERS`,
   or `WISE_ORACLE_WRITE_ENABLED`.
2. Role separation: `EDITOR` may deploy/rollback ONLY to `IVR#TEST (2)`; `ADMIN` is strictly
   required for production `IVR#1 (0)` / `IVR#2 (1)` and Oracle `MASTER_HOLIDAY` writes.
3. Explicit typed confirmation is validated server-side on every mutating deploy/rollback/sync.
4. Every scenario overwrite creates a `.xmlback` snapshot (both on DS `backupvxml/` and in
   local `DeployHistory.backup_xml`) BEFORE pushing the new `.xml` and `.vxml`.
5. Every uploaded `.xml`, `.vxml`, and `.vce` is SHA-256 read-back verified from target IVR server(s).
"""
from __future__ import annotations

import hashlib
import json
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.local_db import (
    DeployHistory,
    IvrSiteHolidayConfig,
    LocalHolidayOverride,
    LocalScenarioGroup,
    LocalScenarioRecord,
    LocalVoiceFolder,
    LocalVoiceOverride,
    User,
    iso_utc,
    utcnow,
)
from app.db.oracle_repo import KNOWN_DEVICES_FALLBACK, OracleReadOnlyRepository, oracle_repo
from app.services.analyzer import ScenarioStudioService, studio_service
from app.services.audit_service import write_audit_log
from app.services.ds_client import (
    FILE_TYPE_ASCII,
    FILE_TYPE_BINARY,
    DsBatchUploadResult,
    DsClient,
    DsProtocolError,
    DsUploadItem,
    ReadOnlyViolationError,
)
from app.services.runtime_mode import effective_deploy_state
from app.services.vxml_compiler import compile_scenario_to_vxml, find_unresolved_vxml_references
from app.services.xml_parser import decode_wise_xml, encode_wise_xml, parse_scenario_xml

PROD_SERVER_CODES = {0, 1}
TEST_SERVER_CODE = 2


class DeployGuardError(PermissionError):
    """Raised on RBAC or confirmation guardrail failure."""


class DeployValidationError(ValueError):
    """Raised on invalid scenario/VXML compilation or missing target data."""


def _now_backup_stamp() -> str:
    return datetime.now().strftime("%Y%m%d%H%M%S")


def _local_voices_dir(settings: Settings) -> Path:
    d = settings.data_root / "local_voices"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _cleanup_unreferenced_local_vce_files(db: Session, settings: Settings) -> None:
    """Remove orphaned `.vce` files in `data/local_voices/` no longer referenced by any LocalVoiceOverride."""
    try:
        vdir = _local_voices_dir(settings)
        referenced = {
            row[0]
            for row in db.query(LocalVoiceOverride.local_vce_filename)
            .filter(LocalVoiceOverride.local_vce_filename.isnot(None))
            .all()
            if row[0]
        }
        for fp in vdir.glob("*.vce"):
            if fp.name not in referenced:
                try:
                    fp.unlink(missing_ok=True)
                except OSError:
                    pass
    except Exception:
        pass


def _serialize_batch_result(res: DsBatchUploadResult) -> Dict[str, Any]:
    return {
        "server_codes": res.server_codes,
        "device_sync_mask": res.device_sync_mask,
        "elapsed_ms": res.elapsed_ms,
        "all_ok": res.all_ok,
        "all_readback_ok": res.all_readback_ok,
        "files": [
            {
                "server_path": f.server_path,
                "file_name": f.file_name,
                "file_type": f.file_type,
                "size_bytes": f.size_bytes,
                "sha256": f.sha256,
                "upload_ok": f.upload_ok,
                "sync_ack_ok": f.sync_ack_ok,
                "all_devices_ok": f.all_devices_ok,
                "device_events": [
                    {
                        "device_code": ev.device_code,
                        "result_code": ev.result_code,
                        "ok": ev.ok,
                        "save_path": ev.save_path,
                    }
                    for ev in f.device_events
                ],
                "readback_verified": {str(k): v for k, v in f.readback_verified.items()},
                "readback_errors": {str(k): v for k, v in f.readback_errors.items()},
            }
            for f in res.files
        ],
    }


class DeployService:
    def __init__(
        self,
        settings: Optional[Settings] = None,
        ds: Optional[DsClient] = None,
        oracle: Optional[OracleReadOnlyRepository] = None,
        studio: Optional[ScenarioStudioService] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.ds = ds or DsClient(self.settings)
        self.oracle = oracle or oracle_repo
        self.studio = studio or studio_service

    # ------------------------------------------------------------------
    # Capabilities & Server Registry
    # ------------------------------------------------------------------

    def list_ivr_servers(self) -> List[Dict[str, Any]]:
        try:
            devices = self.oracle.get_devices()
        except Exception:
            devices = KNOWN_DEVICES_FALLBACK
        ivr = [d for d in devices if int(d.get("device_code", -1)) in (0, 1, 2)]
        if not ivr:
            ivr = [d for d in KNOWN_DEVICES_FALLBACK if int(d["device_code"]) in (0, 1, 2)]
        # Present IVR#TEST (2) first as safe default, then IVR#1 (0), IVR#2 (1)
        order = {2: 0, 0: 1, 1: 2}
        ivr.sort(key=lambda d: order.get(int(d["device_code"]), 99))
        return ivr

    def get_deploy_config(self, user: User, db: Optional[Session] = None) -> Dict[str, Any]:
        st = effective_deploy_state(self.settings, db)
        allowed_eff = st["allowed_servers"]
        servers = []
        for d in self.list_ivr_servers():
            dc = int(d["device_code"])
            is_prod = dc in PROD_SERVER_CODES
            env_ok = dc in allowed_eff
            user_ok = (user.role == "ADMIN") if is_prod else (user.role in ("ADMIN", "EDITOR"))
            servers.append(
                {
                    "device_code": dc,
                    "device_desc": d.get("device_desc") or f"IVR#{dc}",
                    "device_ip": d.get("device_ip") or "",
                    "role": d.get("role") or ("테스트 전용" if dc == TEST_SERVER_CODE else "운영"),
                    "is_test": dc == TEST_SERVER_CODE,
                    "is_prod": is_prod,
                    "env_allowed": env_ok,
                    "user_allowed": user_ok,
                    "can_deploy": env_ok and user_ok,
                }
            )
        return {
            "deploy_mode": st["mode"],
            "test_mode": st["test_mode"],
            "can_toggle_test_mode": st["can_toggle_test_mode"],
            "wise_read_only": st["read_only"],
            "ds_deploy_active": st["ds_deploy_active"],
            "oracle_writes_active": st["oracle_writes_active"],
            "allowed_server_codes": sorted(allowed_eff),
            "user_role": user.role,
            "servers": servers,
        }

    # ------------------------------------------------------------------
    # Scenario Compilation & Validation Helpers
    # ------------------------------------------------------------------

    def _resolve_candidate_scenario(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        source_server_code: int = 0,
    ) -> Tuple[str, bytes, bytes, Dict[str, Any], Optional[LocalScenarioRecord]]:
        local_rec = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if local_rec and local_rec.xml_content:
            xml_text = local_rec.xml_content
            xml_bytes = encode_wise_xml(xml_text, "euc-kr")
            source_kind = "local_draft"
        else:
            xml_bytes = self.studio._download_scenario_xml_live_first(
                site_code, scenario_code, server_code=source_server_code
            )
            xml_text, _ = decode_wise_xml(xml_bytes)
            source_kind = f"server_{source_server_code}"

        # Validate XML syntax & compile to Deotis VXML 2.0
        try:
            ET.fromstring(xml_text)
        except ET.ParseError as exc:
            raise DeployValidationError(f"시나리오 XML 구문 오류로 배포할 수 없습니다: {exc}") from exc

        voice_by_code, voice_by_path = self.studio._build_voice_maps(site_code)
        parsed = parse_scenario_xml(
            xml_bytes,
            site_code=site_code,
            scenario_code=scenario_code,
            voice_script_map=voice_by_code,
            voice_path_map=voice_by_path,
        )
        uui_res, pkt_res, known_vars = self.studio._make_resolvers(site_code)
        vxml_text, _forms_map = compile_scenario_to_vxml(
            parsed,
            uui_resolver=uui_res,
            packet_resolver=pkt_res,
            known_vars=known_vars,
        )
        compile_warnings: List[str] = find_unresolved_vxml_references(
            parsed,
            vxml_text,
            uui_resolver=uui_res,
            packet_resolver=pkt_res,
        )
        try:
            ET.fromstring(vxml_text.strip())
        except ET.ParseError as exc:
            raise DeployValidationError(f"컴파일된 VXML 구문 오류로 배포할 수 없습니다: {exc}") from exc

        vxml_bytes = encode_wise_xml(vxml_text, "euc-kr")

        # Identify referenced local voice files (.vce) staged in studio.db
        referenced_paths: set[str] = set()
        for n in parsed.nodes:
            for v in n.voices:
                fp = (v.file_path or "").strip().replace("\\", "/").lstrip("/").lower()
                if fp.endswith(".vce"):
                    referenced_paths.add(fp)

        linked_local_voices: List[Dict[str, Any]] = []
        if referenced_paths:
            local_ovs = (
                db.query(LocalVoiceOverride)
                .filter(LocalVoiceOverride.is_deleted.is_(False))
                .all()
            )
            vdir = _local_voices_dir(self.settings)
            for ov in local_ovs:
                norm_fp = (ov.file_path or "").strip().replace("\\", "/").lstrip("/").lower()
                if norm_fp in referenced_paths and ov.local_vce_filename:
                    vpath = vdir / ov.local_vce_filename
                    if vpath.is_file():
                        linked_local_voices.append(
                            {
                                "id": ov.id,
                                "site_code": ov.site_code or site_code,
                                "record_file_code": ov.record_file_code,
                                "record_dir": ov.record_dir,
                                "file_name": ov.file_name,
                                "file_path": ov.file_path,
                                "script_text": ov.script_text or "",
                                "local_vce_filename": ov.local_vce_filename,
                                "size_bytes": vpath.stat().st_size,
                            }
                        )

        local_gc = int(local_rec.group_code or 0) if local_rec else 0
        resolved_group_code = local_gc if local_gc > 0 else self._lookup_oracle_group_code(site_code, scenario_code)
        meta = {
            "source_kind": source_kind,
            "scenario_name": (local_rec.scenario_name if local_rec and local_rec.scenario_name else "")
            or self._lookup_oracle_scenario_name(site_code, scenario_code)
            or f"{site_code}-{scenario_code}",
            "group_code": resolved_group_code,
            "group_name": (local_rec.group_name if local_rec and local_rec.group_name else ""),
            "node_count": len(parsed.nodes),
            "edge_count": len(parsed.edges),
            "warnings": [w.to_dict() if hasattr(w, "to_dict") else (w.__dict__ if hasattr(w, "__dict__") else w) for w in parsed.warnings],
            "compile_warnings": list(compile_warnings or []),
            "linked_local_voices": linked_local_voices,
        }
        return xml_text, xml_bytes, vxml_bytes, meta, local_rec

    def _lookup_oracle_scenario_name(self, site_code: int, scenario_code: int) -> str:
        try:
            for r in self.oracle.get_scenarios():
                if int(r.get("site_code", -1)) == site_code and int(r.get("scenario_code", -1)) == scenario_code:
                    return str(r.get("scenario_name") or "").strip()
        except Exception:
            pass
        return ""

    def _lookup_oracle_group_code(self, site_code: int, scenario_code: int) -> int:
        try:
            for r in self.oracle.get_scenarios():
                if int(r.get("site_code", -1)) == site_code and int(r.get("scenario_code", -1)) == scenario_code:
                    return int(r.get("scenario_group_code") or 0)
        except Exception:
            pass
        return 0

    @staticmethod
    def required_scenario_confirm_text(site_code: int, scenario_code: int, server_codes: Sequence[int], is_rollback: bool = False) -> str:
        has_prod = any(int(c) in PROD_SERVER_CODES for c in server_codes)
        if is_rollback:
            return f"운영복원 {site_code}-{scenario_code}" if has_prod else "복원한다"
        return f"운영배포 {site_code}-{scenario_code}" if has_prod else "배포한다"

    def _check_rbac_and_confirm(
        self,
        user: User,
        server_codes: Sequence[int],
        confirm_text: str,
        required_confirm: str,
    ) -> None:
        has_prod = any(int(c) in PROD_SERVER_CODES for c in server_codes)
        if has_prod and user.role != "ADMIN":
            raise DeployGuardError(
                "운영 IVR 서버(IVR#1, IVR#2) 배포·복원은 ADMIN 권한만 실행할 수 있습니다."
            )
        if user.role not in ("ADMIN", "EDITOR"):
            raise DeployGuardError("배포 권한이 없습니다 (EDITOR 이상 필요).")
        if (confirm_text or "").strip() != required_confirm:
            raise DeployGuardError(
                f"안전 확인 문구가 일치하지 않습니다. '{required_confirm}' 을(를) 정확히 입력하세요."
            )

    def _fetch_live_xml_for_backup(
        self,
        site_code: int,
        scenario_code: int,
        server_codes: Sequence[int],
    ) -> Tuple[Optional[bytes], Optional[int]]:
        """Download current server XML before overwrite (checking target servers, then IVR#1 fallback)."""
        probe_order = list(server_codes)
        if 0 not in probe_order:
            probe_order.append(0)
        for sc in probe_order:
            try:
                dl = self.ds.download_scenario_xml(
                    site_code, scenario_code, server_code=sc, force_refresh=True
                )
                if dl.body:
                    return dl.body, sc
            except Exception:
                continue
        return None, None

    # ------------------------------------------------------------------
    # 1. Scenario Pre-Flight, Deploy & Rollback
    # ------------------------------------------------------------------

    def preflight_scenario(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        server_codes: Sequence[int],
        user: User,
    ) -> Dict[str, Any]:
        codes = sorted({int(c) for c in server_codes}) or [TEST_SERVER_CODE]
        cfg = self.get_deploy_config(user, db=db)
        _xml_text, xml_bytes, vxml_bytes, meta, _local_rec = self._resolve_candidate_scenario(
            db, site_code, scenario_code
        )
        xml_sha = hashlib.sha256(xml_bytes).hexdigest()
        vxml_sha = hashlib.sha256(vxml_bytes).hexdigest()

        dev_map = {int(s["device_code"]): s for s in cfg["servers"]}
        server_checks = []
        block_reasons: List[str] = []

        if self.settings.wise_read_only:
            block_reasons.append("WISE_READ_ONLY=true (전역 읽기 전용 안전 잠금 상태)")
        elif not self.settings.wise_deploy_enabled:
            block_reasons.append("WISE_DEPLOY_ENABLED=false (DS 배포 스위치 비활성)")
        for cw in meta["compile_warnings"]:
            block_reasons.append(cw)

        for sc in codes:
            sinfo = dev_map.get(sc, {"device_code": sc, "device_desc": f"IVR#{sc}", "device_ip": "", "is_prod": sc in PROD_SERVER_CODES, "env_allowed": False, "user_allowed": False, "can_deploy": False})
            if not sinfo["env_allowed"]:
                block_reasons.append(
                    f"{sinfo['device_desc']} (코드 {sc}): 테스트 모드 ON 상태 (시스템 연동 상태에서 테스트 모드 OFF 시 배포 가능)"
                    if cfg.get("test_mode")
                    else f"{sinfo['device_desc']} (코드 {sc}): 서버 환경변수 허용 목록 외"
                )
            if not sinfo["user_allowed"]:
                block_reasons.append(f"{sinfo['device_desc']} (코드 {sc}): ADMIN 권한 필요")

            live_exists = False
            live_sha = ""
            live_size = 0
            differs = True
            probe_error = None
            try:
                dl = self.ds.download_scenario_xml(site_code, scenario_code, server_code=sc, force_refresh=True)
                live_exists = True
                live_sha = dl.sha256
                live_size = len(dl.body)
                differs = live_sha != xml_sha
            except Exception as exc:
                probe_error = str(exc)

            server_checks.append(
                {
                    **sinfo,
                    "live_exists": live_exists,
                    "live_xml_sha256": live_sha,
                    "live_xml_bytes": live_size,
                    "differs_from_live": differs,
                    "probe_error": probe_error,
                }
            )

        required_confirm = self.required_scenario_confirm_text(site_code, scenario_code, codes, is_rollback=False)
        backup_preview = f"{site_code}-{scenario_code}_{_now_backup_stamp()}.xmlback"

        return {
            "site_code": site_code,
            "scenario_code": scenario_code,
            "target_id": f"{site_code}-{scenario_code}",
            "scenario_name": meta["scenario_name"],
            "source_kind": meta["source_kind"],
            "deploy_mode": cfg["deploy_mode"],
            "oracle_writes_active": cfg["oracle_writes_active"],
            "can_execute": len(block_reasons) == 0,
            "block_reasons": block_reasons,
            "required_confirm_text": required_confirm,
            "has_prod_target": any(c in PROD_SERVER_CODES for c in codes),
            "xml_bytes_len": len(xml_bytes),
            "vxml_bytes_len": len(vxml_bytes),
            "xml_sha256": xml_sha,
            "vxml_sha256": vxml_sha,
            "node_count": meta["node_count"],
            "edge_count": meta["edge_count"],
            "warnings": meta["warnings"],
            "compile_warnings": meta["compile_warnings"],
            "linked_local_voices": meta["linked_local_voices"],
            "backup_name_preview": backup_preview,
            "servers": server_checks,
        }

    def execute_scenario_deploy(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        server_codes: Sequence[int],
        memo: str,
        confirm_text: str,
        include_linked_voices: bool,
        user: User,
        client_ip: Optional[str] = None,
    ) -> Dict[str, Any]:
        codes = sorted({int(c) for c in server_codes})
        required_confirm = self.required_scenario_confirm_text(site_code, scenario_code, codes, is_rollback=False)
        self._check_rbac_and_confirm(user, codes, confirm_text, required_confirm)
        self.ds._assert_deploy_allowed(codes)

        xml_text, xml_bytes, vxml_bytes, meta, local_rec = self._resolve_candidate_scenario(
            db, site_code, scenario_code
        )
        if meta["compile_warnings"]:
            raise DeployValidationError(
                "미등록 UUI/전문 코드가 포함되어 배포할 수 없습니다: " + "; ".join(meta["compile_warnings"][:3])
            )
        xml_sha = hashlib.sha256(xml_bytes).hexdigest()
        vxml_sha = hashlib.sha256(vxml_bytes).hexdigest()

        # Step 1: Mandatory automatic snapshot backup of live server XML
        live_backup_bytes, backup_src_srv = self._fetch_live_xml_for_backup(site_code, scenario_code, codes)
        backup_name = ""
        backup_xml_text: Optional[str] = None
        upload_items: List[DsUploadItem] = []

        if live_backup_bytes:
            backup_name = f"{site_code}-{scenario_code}_{_now_backup_stamp()}.xmlback"
            backup_xml_text, _ = decode_wise_xml(live_backup_bytes)
            upload_items.append(
                DsUploadItem(
                    server_path=self.settings.ds_backup_path,
                    file_name=backup_name,
                    body=live_backup_bytes,
                    file_type=FILE_TYPE_ASCII,
                    scenario_code=scenario_code,
                    verify_readback=False,  # backup folder may only exist on DS/primary
                )
            )

        # Step 2: Optionally upload referenced local TTS .vce files FIRST
        voice_batch_report: Optional[Dict[str, Any]] = None
        uploaded_voice_items: List[Dict[str, Any]] = []
        def _record_failed_scenario_deploy(stage_err: Exception) -> None:
            fail_detail = {
                "ds_result": None,
                "voice_result": voice_batch_report,
                "backup_source_server": backup_src_srv,
                "error": str(stage_err),
            }
            fail_hist = DeployHistory(
                actor=user.username,
                role=user.role,
                deploy_type="SCENARIO",
                target_id=f"{site_code}-{scenario_code}",
                target_name=meta["scenario_name"],
                server_codes_json=json.dumps(codes),
                backup_name=backup_name,
                backup_xml=backup_xml_text,
                deployed_xml_sha256=xml_sha,
                deployed_vxml_sha256=vxml_sha,
                oracle_synced=False,
                readback_verified=False,
                status="FAILED",
                memo=(memo or "").strip()[:512],
                detail_json=json.dumps(fail_detail, ensure_ascii=False),
                client_ip=client_ip,
            )
            db.add(fail_hist)
            db.commit()
            write_audit_log(
                db,
                user=user,
                action="SCENARIO_DEPLOY",
                target_type="scenario",
                target_id=f"{site_code}-{scenario_code}",
                status="FAIL",
                summary=f"시나리오 배포 실패 (서버 {codes}): {str(stage_err)[:220]}",
                diff={"server_codes": codes, "backup_name": backup_name, "error": str(stage_err)},
                client_ip=client_ip,
            )

        if include_linked_voices and meta["linked_local_voices"]:
            vdir = _local_voices_dir(self.settings)
            v_items: List[DsUploadItem] = []
            for lv in meta["linked_local_voices"]:
                vpath = vdir / lv["local_vce_filename"]
                if vpath.is_file():
                    v_items.append(
                        DsUploadItem(
                            server_path=lv["record_dir"],
                            file_name=lv["file_name"],
                            body=vpath.read_bytes(),
                            file_type=FILE_TYPE_BINARY,
                            scenario_code=0,
                            verify_readback=True,
                        )
                    )
                    uploaded_voice_items.append(lv)
            if v_items:
                try:
                    v_res = self.ds.upload_and_sync_files(
                        files=v_items,
                        server_codes=codes,
                        user_id=user.username,
                        verify_readback=True,
                    )
                    voice_batch_report = _serialize_batch_result(v_res)
                    if not v_res.all_ok:
                        raise DsProtocolError("연결된 로컬 음성(.vce) 동기화에 실패하여 시나리오 배포를 중단했습니다.")
                except Exception as exc:
                    _record_failed_scenario_deploy(exc)
                    raise

        # Step 3: Upload & Sync (.xmlback + .xml + .vxml) with SHA-256 read-back verification
        upload_items.append(
            DsUploadItem(
                server_path=self.settings.ds_upload_path,
                file_name=f"{site_code}-{scenario_code}.xml",
                body=xml_bytes,
                file_type=FILE_TYPE_ASCII,
                scenario_code=scenario_code,
                verify_readback=True,
            )
        )
        upload_items.append(
            DsUploadItem(
                server_path=self.settings.ds_upload_path,
                file_name=f"{site_code}-{scenario_code}.vxml",
                body=vxml_bytes,
                file_type=FILE_TYPE_ASCII,
                scenario_code=scenario_code,
                verify_readback=True,
            )
        )

        try:
            batch_res = self.ds.upload_and_sync_files(
                files=upload_items,
                server_codes=codes,
                user_id=user.username,
                verify_readback=True,
            )
        except Exception as exc:
            _record_failed_scenario_deploy(exc)
            raise
        batch_dict = _serialize_batch_result(batch_res)

        # Step 4: Production Oracle DB metadata sync (STRICTLY requires prod server target + ADMIN + oracle_writes_active)
        eff = effective_deploy_state(self.settings, db)
        has_prod = any(c in PROD_SERVER_CODES for c in codes)
        oracle_result: Optional[Dict[str, Any]] = None
        oracle_synced = False
        oracle_error: Optional[str] = None
        matched_voice_folders: List[LocalVoiceFolder] = []
        synced_local_group: Optional[LocalScenarioGroup] = None
        if batch_res.all_ok and has_prod and user.role == "ADMIN" and eff["oracle_writes_active"] and self.oracle.is_configured:
            try:
                group_name = meta["group_name"]
                if meta["group_code"] > 0:
                    synced_local_group = (
                        db.query(LocalScenarioGroup)
                        .filter(
                            LocalScenarioGroup.site_code == site_code,
                            LocalScenarioGroup.group_code == meta["group_code"],
                        )
                        .first()
                    )
                    if not group_name and synced_local_group:
                        group_name = synced_local_group.group_name
                oracle_result = self.oracle.record_scenario_deployment(
                    site_code=site_code,
                    scenario_code=scenario_code,
                    group_code=meta["group_code"],
                    group_name=group_name,
                    scenario_name=meta["scenario_name"],
                    deployed_device_codes=codes,
                    actor=user.username,
                    backup_name=backup_name or None,
                    backup_desc=memo or "WISE IVR Studio 자동 백업",
                    client_ip=client_ip or "",
                )
                if uploaded_voice_items:
                    used_dirs = {(lv.get("record_dir") or "").strip().strip("/").lower() for lv in uploaded_voice_items}
                    matched_voice_folders = [
                        lf
                        for lf in db.query(LocalVoiceFolder).all()
                        if (lf.record_dir or "").strip().strip("/").lower() in used_dirs
                    ]
                    oracle_result["voices"] = self.oracle.sync_voice_metadata(
                        folders=[
                            {
                                "site_code": lf.site_code or site_code,
                                "record_dir": lf.record_dir,
                                "class_name": lf.class_name,
                            }
                            for lf in matched_voice_folders
                        ],
                        items=uploaded_voice_items,
                        actor=user.username,
                    )
                oracle_synced = True
            except Exception as exc:
                oracle_error = str(exc)

        # If production server(s) succeeded, clear synced local overlays so live server is source of truth
        cleaned_vce_needed = False
        if batch_res.all_ok and oracle_synced and has_prod:
            if local_rec:
                local_rec.is_local_draft = False
                local_rec.xml_content = None
                local_rec.scenario_name = ""
                local_rec.group_name = ""
                local_rec.updated_by = user.username
                local_rec.updated_at = utcnow()
            if uploaded_voice_items:
                ov_ids = [int(lv["id"]) for lv in uploaded_voice_items if lv.get("id") is not None]
                if ov_ids:
                    for ov in db.query(LocalVoiceOverride).filter(LocalVoiceOverride.id.in_(ov_ids)).all():
                        db.delete(ov)
                    cleaned_vce_needed = True
            for lf in matched_voice_folders:
                db.delete(lf)
            if synced_local_group is not None:
                db.delete(synced_local_group)

        status = "OK" if (batch_res.all_ok and batch_res.all_readback_ok and not oracle_error) else "PARTIAL"
        detail = {
            "ds_result": batch_dict,
            "voice_result": voice_batch_report,
            "backup_source_server": backup_src_srv,
            "oracle_result": oracle_result,
            "oracle_error": oracle_error,
        }
        hist = DeployHistory(
            actor=user.username,
            role=user.role,
            deploy_type="SCENARIO",
            target_id=f"{site_code}-{scenario_code}",
            target_name=meta["scenario_name"],
            server_codes_json=json.dumps(codes),
            backup_name=backup_name,
            backup_xml=backup_xml_text,
            deployed_xml_sha256=xml_sha,
            deployed_vxml_sha256=vxml_sha,
            oracle_synced=oracle_synced,
            readback_verified=batch_res.all_readback_ok,
            status=status,
            memo=(memo or "").strip()[:512],
            detail_json=json.dumps(detail, ensure_ascii=False),
            client_ip=client_ip,
        )
        db.add(hist)
        db.commit()
        db.refresh(hist)
        if cleaned_vce_needed:
            _cleanup_unreferenced_local_vce_files(db, self.settings)

        srv_labels = ", ".join(f"IVR#{'TEST' if c == 2 else c + 1}" for c in codes)
        write_audit_log(
            db,
            user=user,
            action="SCENARIO_DEPLOY",
            target_type="scenario",
            target_id=f"{site_code}-{scenario_code}",
            status=status,
            summary=(
                f"시나리오 배포 [{srv_labels}] · 백업 {backup_name or '없음(신규)'} · "
                f"SHA검증 {'통과' if batch_res.all_readback_ok else '확인필요'} · Oracle {'반영' if oracle_synced else '미반영'}"
            ),
            diff={"server_codes": codes, "backup_name": backup_name, "memo": memo, "oracle_synced": oracle_synced},
            client_ip=client_ip,
        )

        return {
            "deploy_id": hist.id,
            "status": status,
            "target_id": hist.target_id,
            "scenario_name": hist.target_name,
            "server_codes": codes,
            "backup_name": backup_name,
            "readback_verified": batch_res.all_readback_ok,
            "oracle_synced": oracle_synced,
            "oracle_error": oracle_error,
            "detail": detail,
        }

    def rollback_scenario(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        server_codes: Sequence[int],
        confirm_text: str,
        memo: str,
        user: User,
        deploy_history_id: Optional[int] = None,
        backup_name: Optional[str] = None,
        client_ip: Optional[str] = None,
    ) -> Dict[str, Any]:
        codes = sorted({int(c) for c in server_codes})
        required_confirm = self.required_scenario_confirm_text(site_code, scenario_code, codes, is_rollback=True)
        self._check_rbac_and_confirm(user, codes, confirm_text, required_confirm)
        self.ds._assert_deploy_allowed(codes)

        # Resolve backup XML bytes from local DeployHistory or DS backupvxml/
        # STRICTLY validate that requested history/backup belongs to target (site_code, scenario_code)!
        expected_target_id = f"{site_code}-{scenario_code}"
        expected_backup_prefix = f"{site_code}-{scenario_code}_"
        restored_xml_text: Optional[str] = None
        source_label = ""
        if deploy_history_id is not None:
            src_hist = db.query(DeployHistory).filter(DeployHistory.id == deploy_history_id).first()
            if not src_hist or not src_hist.backup_xml:
                raise DeployValidationError("선택한 배포 이력에 복원 가능한 백업 XML 스냅샷이 없습니다.")
            if src_hist.target_id != expected_target_id or src_hist.deploy_type not in ("SCENARIO", "ROLLBACK"):
                raise DeployValidationError(
                    f"선택한 배포 이력(#{deploy_history_id}, 대상={src_hist.target_id})이 "
                    f"요청 시나리오({expected_target_id})와 일치하지 않습니다."
                )
            restored_xml_text = src_hist.backup_xml
            source_label = src_hist.backup_name or f"history#{src_hist.id}"
        elif backup_name:
            clean_bname = backup_name.strip()
            if (
                not clean_bname
                or "/" in clean_bname
                or "\\" in clean_bname
                or ".." in clean_bname
                or not clean_bname.lower().startswith(expected_backup_prefix.lower())
            ):
                raise DeployValidationError(
                    f"백업 파일({backup_name})이 대상 시나리오({expected_target_id})와 일치하지 않습니다."
                )
            # First check local DeployHistory matching backup_name AND target_id
            src_hist = (
                db.query(DeployHistory)
                .filter(
                    DeployHistory.target_id == expected_target_id,
                    DeployHistory.backup_name == clean_bname,
                    DeployHistory.backup_xml.isnot(None),
                )
                .order_by(DeployHistory.id.desc())
                .first()
            )
            if src_hist and src_hist.backup_xml:
                restored_xml_text = src_hist.backup_xml
                source_label = clean_bname
            else:
                # Download from DS backupvxml/ (try selected server, then IVR#1)
                dl_body = None
                for sc in list(codes) + ([0] if 0 not in codes else []):
                    try:
                        dl = self.ds.download_backup_xml(clean_bname, scenario_code=scenario_code, server_code=sc)
                        dl_body = dl.body
                        break
                    except Exception:
                        continue
                if not dl_body:
                    raise DeployValidationError(f"DS 서버에서 백업 파일({clean_bname})을 찾을 수 없습니다.")
                restored_xml_text, _ = decode_wise_xml(dl_body)
                source_label = clean_bname
        else:
            raise DeployValidationError("복원할 백업 이력 ID 또는 백업 파일명(.xmlback)을 지정하세요.")

        # Validate & compile restored XML -> VXML
        try:
            ET.fromstring(restored_xml_text)
        except ET.ParseError as exc:
            raise DeployValidationError(f"백업 XML 구문 오류로 복원할 수 없습니다: {exc}") from exc

        xml_bytes = encode_wise_xml(restored_xml_text, "euc-kr")
        voice_by_code, voice_by_path = self.studio._build_voice_maps(site_code)
        parsed = parse_scenario_xml(
            xml_bytes,
            site_code=site_code,
            scenario_code=scenario_code,
            voice_script_map=voice_by_code,
            voice_path_map=voice_by_path,
        )
        uui_res, pkt_res, known_vars = self.studio._make_resolvers(site_code)
        vxml_text, _ = compile_scenario_to_vxml(parsed, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=known_vars)
        rb_unresolved = find_unresolved_vxml_references(parsed, vxml_text, uui_resolver=uui_res, packet_resolver=pkt_res)
        if rb_unresolved:
            raise DeployValidationError(
                "백업 시나리오에 미등록 UUI/전문 코드가 포함되어 복원할 수 없습니다: " + "; ".join(rb_unresolved[:3])
            )
        vxml_bytes = encode_wise_xml(vxml_text, "euc-kr")

        # Create pre-rollback safety snapshot before overwriting!
        pre_rb_bytes, _ = self._fetch_live_xml_for_backup(site_code, scenario_code, codes)
        pre_rb_name = ""
        pre_rb_xml_text: Optional[str] = None
        items: List[DsUploadItem] = []
        if pre_rb_bytes:
            pre_rb_name = f"{site_code}-{scenario_code}_{_now_backup_stamp()}.xmlback"
            pre_rb_xml_text, _ = decode_wise_xml(pre_rb_bytes)
            items.append(
                DsUploadItem(
                    server_path=self.settings.ds_backup_path,
                    file_name=pre_rb_name,
                    body=pre_rb_bytes,
                    file_type=FILE_TYPE_ASCII,
                    scenario_code=scenario_code,
                    verify_readback=False,
                )
            )
        items.extend(
            [
                DsUploadItem(
                    server_path=self.settings.ds_upload_path,
                    file_name=f"{site_code}-{scenario_code}.xml",
                    body=xml_bytes,
                    file_type=FILE_TYPE_ASCII,
                    scenario_code=scenario_code,
                    verify_readback=True,
                ),
                DsUploadItem(
                    server_path=self.settings.ds_upload_path,
                    file_name=f"{site_code}-{scenario_code}.vxml",
                    body=vxml_bytes,
                    file_type=FILE_TYPE_ASCII,
                    scenario_code=scenario_code,
                    verify_readback=True,
                ),
            ]
        )

        try:
            batch_res = self.ds.upload_and_sync_files(
                files=items,
                server_codes=codes,
                user_id=user.username,
                verify_readback=True,
            )
        except Exception as exc:
            fail_hist = DeployHistory(
                actor=user.username,
                role=user.role,
                deploy_type="ROLLBACK",
                target_id=f"{site_code}-{scenario_code}",
                target_name=self._lookup_oracle_scenario_name(site_code, scenario_code) or f"{site_code}-{scenario_code}",
                server_codes_json=json.dumps(codes),
                backup_name=pre_rb_name,
                backup_xml=pre_rb_xml_text,
                deployed_xml_sha256=hashlib.sha256(xml_bytes).hexdigest(),
                deployed_vxml_sha256=hashlib.sha256(vxml_bytes).hexdigest(),
                oracle_synced=False,
                readback_verified=False,
                status="FAILED",
                memo=f"복원 원본: {source_label}" + (f" · {memo}" if memo else ""),
                detail_json=json.dumps({"restored_from": source_label, "error": str(exc)}, ensure_ascii=False),
                client_ip=client_ip,
            )
            db.add(fail_hist)
            db.commit()
            write_audit_log(
                db,
                user=user,
                action="SCENARIO_ROLLBACK",
                target_type="scenario",
                target_id=f"{site_code}-{scenario_code}",
                status="FAIL",
                summary=f"시나리오 백업 복원 실패 ({source_label}) -> 서버 {codes}: {str(exc)[:200]}",
                client_ip=client_ip,
            )
            raise
        batch_dict = _serialize_batch_result(batch_res)

        # Clear local draft on prod rollback; never inject a local draft on TEST-only rollback of existing prod scenarios
        local_rec = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if local_rec:
            if batch_res.all_ok and any(c in PROD_SERVER_CODES for c in codes):
                local_rec.is_local_draft = False
                local_rec.xml_content = None
                local_rec.updated_by = user.username
                local_rec.updated_at = utcnow()
            elif local_rec.is_local_draft:
                local_rec.xml_content = restored_xml_text
                local_rec.updated_by = user.username
                local_rec.updated_at = utcnow()

        eff = effective_deploy_state(self.settings, db)
        has_prod = any(c in PROD_SERVER_CODES for c in codes)
        oracle_synced = False
        oracle_error: Optional[str] = None
        if batch_res.all_ok and has_prod and user.role == "ADMIN" and eff["oracle_writes_active"] and self.oracle.is_configured:
            try:
                self.oracle.record_scenario_deployment(
                    site_code=site_code,
                    scenario_code=scenario_code,
                    group_code=self._lookup_oracle_group_code(site_code, scenario_code),
                    group_name="",
                    scenario_name=self._lookup_oracle_scenario_name(site_code, scenario_code) or f"{site_code}-{scenario_code}",
                    deployed_device_codes=codes,
                    actor=user.username,
                    backup_name=pre_rb_name or None,
                    backup_desc=f"[롤백 전 자동백업] 복원원본: {source_label} · {memo}".strip()[:280],
                    client_ip=client_ip or "",
                )
                oracle_synced = True
            except Exception as exc:
                oracle_error = str(exc)

        status = "OK" if (batch_res.all_ok and batch_res.all_readback_ok and not oracle_error) else "PARTIAL"
        hist = DeployHistory(
            actor=user.username,
            role=user.role,
            deploy_type="ROLLBACK",
            target_id=f"{site_code}-{scenario_code}",
            target_name=self._lookup_oracle_scenario_name(site_code, scenario_code) or f"{site_code}-{scenario_code}",
            server_codes_json=json.dumps(codes),
            backup_name=pre_rb_name,
            backup_xml=pre_rb_xml_text,
            deployed_xml_sha256=hashlib.sha256(xml_bytes).hexdigest(),
            deployed_vxml_sha256=hashlib.sha256(vxml_bytes).hexdigest(),
            oracle_synced=oracle_synced,
            readback_verified=batch_res.all_readback_ok,
            status=status,
            memo=f"복원 원본: {source_label}" + (f" · {memo}" if memo else ""),
            detail_json=json.dumps({"restored_from": source_label, "ds_result": batch_dict, "oracle_error": oracle_error}, ensure_ascii=False),
            client_ip=client_ip,
        )
        db.add(hist)
        db.commit()
        db.refresh(hist)

        write_audit_log(
            db,
            user=user,
            action="SCENARIO_ROLLBACK",
            target_type="scenario",
            target_id=f"{site_code}-{scenario_code}",
            status=status,
            summary=f"시나리오 백업 복원 ({source_label}) -> 서버 {codes}",
            client_ip=client_ip,
        )

        return {
            "deploy_id": hist.id,
            "status": status,
            "restored_from": source_label,
            "pre_rollback_backup_name": pre_rb_name,
            "server_codes": codes,
            "readback_verified": batch_res.all_readback_ok,
            "oracle_synced": oracle_synced,
            "oracle_error": oracle_error,
            "ds_result": batch_dict,
        }

    # ------------------------------------------------------------------
    # 2. Voice Catalog Server Sync (.vce DS Upload + Oracle Metadata)
    # ------------------------------------------------------------------

    def preflight_voices(self, db: Session, server_codes: Sequence[int], user: User) -> Dict[str, Any]:
        codes = sorted({int(c) for c in server_codes}) or [TEST_SERVER_CODE]
        cfg = self.get_deploy_config(user, db=db)
        folders = db.query(LocalVoiceFolder).order_by(LocalVoiceFolder.id.asc()).all()
        overrides = db.query(LocalVoiceOverride).order_by(LocalVoiceOverride.id.asc()).all()
        vdir = _local_voices_dir(self.settings)

        folder_site_by_dir = {
            (f.record_dir or "").strip().strip("/").lower(): int(f.site_code)
            for f in folders
            if f.site_code is not None and int(f.site_code) > 0
        }
        pending_folders = [
            {
                "id": f.id,
                "site_code": f.site_code,
                "site_name": f.site_name,
                "record_dir": f.record_dir,
                "class_name": f.class_name,
            }
            for f in folders
        ]
        pending_items = []
        binary_count = 0
        missing_site_targets: List[str] = []
        for f in folders:
            if not f.site_code or int(f.site_code) <= 0:
                missing_site_targets.append(f"폴더 '{f.record_dir}'")
        for ov in overrides:
            has_bin = bool(ov.local_vce_filename and (vdir / ov.local_vce_filename).is_file())
            orig_norm = (ov.original_file_path or "").strip().replace("\\", "/").lstrip("/").lower()
            cur_norm = (ov.file_path or "").strip().replace("\\", "/").lstrip("/").lower()
            is_renamed_or_moved = bool(orig_norm and cur_norm and orig_norm != cur_norm)
            needs_ds_upload = (not ov.is_deleted) and (has_bin or is_renamed_or_moved)
            if needs_ds_upload:
                binary_count += 1
            eff_sc = ov.site_code or folder_site_by_dir.get((ov.record_dir or "").strip().strip("/").lower())
            if not eff_sc or int(eff_sc) <= 0:
                missing_site_targets.append(f"음성 '{ov.file_path}'")
            pending_items.append(
                {
                    "id": ov.id,
                    "original_file_path": ov.original_file_path,
                    "site_code": eff_sc,
                    "site_name": ov.site_name,
                    "record_file_code": ov.record_file_code,
                    "record_dir": ov.record_dir,
                    "file_name": ov.file_name,
                    "file_path": ov.file_path,
                    "script_text": ov.script_text,
                    "has_audio_binary": has_bin,
                    "needs_ds_copy": (not ov.is_deleted) and (not has_bin) and is_renamed_or_moved,
                    "audio_bytes": (vdir / ov.local_vce_filename).stat().st_size if has_bin and ov.local_vce_filename else 0,
                    "is_local_only": ov.is_local_only,
                    "is_deleted": ov.is_deleted,
                }
            )

        has_prod = any(c in PROD_SERVER_CODES for c in codes)
        metadata_only = (binary_count == 0)
        needs_prod_oracle = has_prod or metadata_only
        required_confirm = "운영음성반영" if needs_prod_oracle else "반영한다"
        eff = effective_deploy_state(self.settings, db)
        block_reasons: List[str] = []
        if not pending_folders and not pending_items:
            block_reasons.append("서버에 반영할 로컬 음성 변경사항이 없습니다.")
        if eff["read_only"]:
            block_reasons.append("WISE_READ_ONLY=true (읽기 전용 잠금)")
        elif binary_count > 0 and not eff["ds_deploy_active"]:
            block_reasons.append("WISE_DEPLOY_ENABLED=false (DS .vce 업로드 비활성)")
        elif metadata_only and not eff["oracle_writes_active"]:
            block_reasons.append(
                "테스트 모드가 켜져 있어 Oracle 음성 메타데이터 쓰기가 차단되어 있습니다."
                if eff["test_mode"]
                else "WISE_ORACLE_WRITE_ENABLED=false (Oracle 음성 메타데이터 쓰기 비활성)"
            )
        if metadata_only and not self.oracle.is_configured:
            block_reasons.append("Oracle DB 연결 정보가 설정되지 않았습니다.")
        if needs_prod_oracle and user.role != "ADMIN":
            block_reasons.append("운영 서버 및 Oracle 음성 메타데이터 반영은 ADMIN 권한만 실행할 수 있습니다.")
        if needs_prod_oracle and missing_site_targets:
            block_reasons.append(
                f"사이트(site_code)가 지정되지 않아 Oracle에 반영할 수 없습니다: {', '.join(missing_site_targets[:3])}"
            )

        dev_map = {int(s["device_code"]): s for s in cfg["servers"]}
        for sc in codes:
            sinfo = dev_map.get(sc)
            if binary_count > 0 and (not sinfo or not sinfo["env_allowed"]):
                block_reasons.append(
                    f"서버 코드 {sc}: 테스트 모드 ON 상태"
                    if eff["test_mode"]
                    else f"서버 코드 {sc}: 환경변수 허용 목록 외"
                )
            if binary_count > 0 and sinfo and not sinfo["user_allowed"]:
                reason = f"{sinfo['device_desc']}: ADMIN 권한 필요"
                if reason not in block_reasons:
                    block_reasons.append(reason)

        return {
            "deploy_mode": cfg["deploy_mode"],
            "oracle_writes_active": cfg["oracle_writes_active"],
            "can_execute": len(block_reasons) == 0,
            "block_reasons": block_reasons,
            "required_confirm_text": required_confirm,
            "has_prod_target": needs_prod_oracle,
            "folder_count": len(pending_folders),
            "item_count": len(pending_items),
            "binary_upload_count": binary_count,
            "folders": pending_folders,
            "items": pending_items,
            "servers": [dev_map[c] for c in codes if c in dev_map],
        }

    def execute_voice_sync(
        self,
        db: Session,
        server_codes: Sequence[int],
        confirm_text: str,
        memo: str,
        user: User,
        client_ip: Optional[str] = None,
    ) -> Dict[str, Any]:
        codes = sorted({int(c) for c in server_codes})
        folders = db.query(LocalVoiceFolder).order_by(LocalVoiceFolder.id.asc()).all()
        overrides = db.query(LocalVoiceOverride).order_by(LocalVoiceOverride.id.asc()).all()
        if not folders and not overrides:
            raise DeployValidationError("반영할 로컬 음성 변경사항이 없습니다.")

        folder_site_by_dir = {
            (f.record_dir or "").strip().strip("/").lower(): int(f.site_code)
            for f in folders
            if f.site_code is not None and int(f.site_code) > 0
        }
        vdir = _local_voices_dir(self.settings)
        ds_items: List[DsUploadItem] = []
        for ov in overrides:
            if ov.is_deleted:
                continue
            vpath = (vdir / ov.local_vce_filename) if ov.local_vce_filename else None
            if vpath is not None and vpath.is_file():
                ds_items.append(
                    DsUploadItem(
                        server_path=ov.record_dir,
                        file_name=ov.file_name,
                        body=vpath.read_bytes(),
                        file_type=FILE_TYPE_BINARY,
                        scenario_code=0,
                        verify_readback=True,
                    )
                )
            else:
                # Rename/move without re-uploading audio: copy existing .vce bytes from DS original path
                orig_norm = (ov.original_file_path or "").strip().replace("\\", "/").lstrip("/")
                cur_norm = (ov.file_path or "").strip().replace("\\", "/").lstrip("/")
                if orig_norm and cur_norm and orig_norm.lower() != cur_norm.lower():
                    orig_dir, orig_fn = orig_norm.rsplit("/", 1) if "/" in orig_norm else ("sound", orig_norm)
                    try:
                        orig_dl = self.ds.download_voice_vce(orig_dir, orig_fn, force_refresh=True)
                    except Exception as exc:
                        raise DeployValidationError(
                            f"이름/폴더가 변경된 음성({orig_norm} → {cur_norm})의 원본 .vce를 DS에서 가져오지 못했습니다: {exc}"
                        ) from exc
                    ds_items.append(
                        DsUploadItem(
                            server_path=ov.record_dir,
                            file_name=ov.file_name,
                            body=orig_dl.body,
                            file_type=FILE_TYPE_BINARY,
                            scenario_code=0,
                            verify_readback=True,
                        )
                    )

        has_prod = any(c in PROD_SERVER_CODES for c in codes)
        metadata_only = (len(ds_items) == 0)
        needs_prod_oracle = has_prod or metadata_only
        required_confirm = "운영음성반영" if needs_prod_oracle else "반영한다"

        if needs_prod_oracle and user.role != "ADMIN":
            raise DeployGuardError(
                "운영 서버 및 Oracle 음성 메타데이터 반영은 ADMIN 권한만 실행할 수 있습니다."
            )
        self._check_rbac_and_confirm(user, codes, confirm_text, required_confirm)

        eff = effective_deploy_state(self.settings, db)
        if metadata_only and not eff["oracle_writes_active"]:
            raise ReadOnlyViolationError(
                "테스트 모드가 켜져 있거나 Oracle 쓰기가 비활성화되어 있어 음성 메타데이터를 반영할 수 없습니다."
            )
        if metadata_only and not self.oracle.is_configured:
            raise DeployValidationError("Oracle DB 연결 정보가 설정되지 않아 메타데이터를 반영할 수 없습니다.")

        # Validate site_code before mutating DS/Oracle so metadata is never silently dropped
        if needs_prod_oracle:
            missing_sites: List[str] = []
            for f in folders:
                if not f.site_code or int(f.site_code) <= 0:
                    missing_sites.append(f"폴더 '{f.record_dir}'")
            for ov in overrides:
                eff_sc = ov.site_code or folder_site_by_dir.get((ov.record_dir or "").strip().strip("/").lower())
                if not eff_sc or int(eff_sc) <= 0:
                    missing_sites.append(f"음성 '{ov.file_path}'")
            if missing_sites:
                raise DeployValidationError(
                    f"사이트(site_code)가 지정되지 않아 Oracle 반영을 중단했습니다: {', '.join(missing_sites[:3])}"
                )

        ds_report: Optional[Dict[str, Any]] = None
        readback_ok = True
        if ds_items:
            self.ds._assert_deploy_allowed(codes)
            try:
                res = self.ds.upload_and_sync_files(
                    files=ds_items, server_codes=codes, user_id=user.username, verify_readback=True
                )
                ds_report = _serialize_batch_result(res)
                readback_ok = res.all_readback_ok
                if not res.all_ok:
                    raise DsProtocolError("일부 .vce 음성 파일의 DS 동기화에 실패했습니다.")
            except Exception as exc:
                fail_hist = DeployHistory(
                    actor=user.username,
                    role=user.role,
                    deploy_type="VOICE",
                    target_id="voices",
                    target_name=f"음성 {len(overrides)}건 · 폴더 {len(folders)}건",
                    server_codes_json=json.dumps(codes),
                    oracle_synced=False,
                    readback_verified=False,
                    status="FAILED",
                    memo=(memo or "").strip()[:512],
                    detail_json=json.dumps({"ds_result": ds_report, "error": str(exc)}, ensure_ascii=False),
                    client_ip=client_ip,
                )
                db.add(fail_hist)
                db.commit()
                write_audit_log(
                    db,
                    user=user,
                    action="VOICE_SERVER_SYNC",
                    target_type="voice",
                    target_id="voices",
                    status="FAIL",
                    summary=f"음성 서버 반영 실패 (서버 {codes}): {str(exc)[:200]}",
                    client_ip=client_ip,
                )
                raise

        oracle_res: Optional[Dict[str, Any]] = None
        oracle_synced = False
        oracle_error: Optional[str] = None
        if needs_prod_oracle and user.role == "ADMIN" and eff["oracle_writes_active"] and self.oracle.is_configured:
            try:
                oracle_res = self.oracle.sync_voice_metadata(
                    folders=[
                        {"site_code": f.site_code, "record_dir": f.record_dir, "class_name": f.class_name}
                        for f in folders
                    ],
                    items=[
                        {
                            "site_code": ov.site_code
                            or folder_site_by_dir.get((ov.record_dir or "").strip().strip("/").lower()),
                            "record_file_code": ov.record_file_code,
                            "record_dir": ov.record_dir,
                            "file_name": ov.file_name,
                            "script_text": ov.script_text,
                            "is_deleted": ov.is_deleted,
                        }
                        for ov in overrides
                    ],
                    actor=user.username,
                )
                oracle_synced = True
            except Exception as exc:
                oracle_error = str(exc)

        # Clear local overlay ONLY when production/metadata Oracle sync succeeded cleanly (keep staged on TEST-only runs!)
        cleared_local = False
        if oracle_synced and needs_prod_oracle and readback_ok:
            for ov in overrides:
                db.delete(ov)
            for f in folders:
                db.delete(f)
            cleared_local = True

        status = "OK" if (readback_ok and not oracle_error) else "PARTIAL"
        hist = DeployHistory(
            actor=user.username,
            role=user.role,
            deploy_type="VOICE",
            target_id="voices",
            target_name=f"음성 {len(overrides)}건 · 폴더 {len(folders)}건",
            server_codes_json=json.dumps(codes),
            oracle_synced=oracle_synced,
            readback_verified=readback_ok,
            status=status,
            memo=(memo or "").strip()[:512],
            detail_json=json.dumps(
                {"ds_result": ds_report, "oracle_result": oracle_res, "oracle_error": oracle_error, "cleared_local": cleared_local},
                ensure_ascii=False,
            ),
            client_ip=client_ip,
        )
        db.add(hist)
        db.commit()
        db.refresh(hist)
        if cleared_local:
            _cleanup_unreferenced_local_vce_files(db, self.settings)

        write_audit_log(
            db,
            user=user,
            action="VOICE_SERVER_SYNC",
            target_type="voice",
            target_id="voices",
            status=status,
            summary=f"음성 서버 반영 (.vce {len(ds_items)}건, 메타 {len(overrides)}건, 서버 {codes}, Oracle {'반영' if oracle_synced else '미반영'})",
            client_ip=client_ip,
        )
        return {
            "deploy_id": hist.id,
            "status": status,
            "uploaded_vce_count": len(ds_items),
            "oracle_synced": oracle_synced,
            "oracle_result": oracle_res,
            "oracle_error": oracle_error,
            "cleared_local": cleared_local,
            "ds_result": ds_report,
        }

    # ------------------------------------------------------------------
    # 3. Holiday Matrix Server Sync (Oracle MASTER_HOLIDAY)
    # ------------------------------------------------------------------

    def preflight_holidays(self, db: Session, year: Optional[str], user: User) -> Dict[str, Any]:
        norm_year = None if (not year or year.strip().lower() == "all") else year.strip()
        q = db.query(LocalHolidayOverride)
        if norm_year:
            q = q.filter(LocalHolidayOverride.holiday_date.like(f"{norm_year}%"))
        rows = q.order_by(LocalHolidayOverride.holiday_date.asc(), LocalHolidayOverride.site_code.asc()).all()

        # Compare against live Oracle MASTER_HOLIDAY to classify INSERT / UPDATE / DELETE
        live_map: Dict[Tuple[int, str], Dict[str, Any]] = {}
        site_names: Dict[int, str] = {}
        if self.oracle.is_configured:
            sites_raw, live_rows = self.oracle.get_holidays(year=norm_year)
            for s in sites_raw:
                site_names[int(s["site_code"])] = str(s.get("site_name") or f"Site {s['site_code']}")
            for r in live_rows:
                live_map[(int(r["site_code"]), str(r["holiday_date"]).strip())] = {
                    "holiday_type": str(r.get("holiday_type") or ""),
                    "holiday_desc": (r.get("holiday_desc") or "").strip(),
                }

        disabled_sites = {
            int(r.site_code)
            for r in db.query(IvrSiteHolidayConfig)
            .filter(IvrSiteHolidayConfig.is_active.is_(False))
            .all()
        }
        changes = []
        counts = {"INSERT": 0, "UPDATE": 0, "DELETE": 0}
        for ov in rows:
            if int(ov.site_code) in disabled_sites:
                continue
            key = (int(ov.site_code), str(ov.holiday_date).strip())
            existing = live_map.get(key)
            if ov.is_deleted:
                if not existing:
                    continue
                op = "DELETE"
            else:
                op = "UPDATE" if existing else "INSERT"
            counts[op] += 1
            changes.append(
                {
                    "op": op,
                    "site_code": ov.site_code,
                    "site_name": site_names.get(int(ov.site_code), f"Site {ov.site_code}"),
                    "holiday_date": ov.holiday_date,
                    "holiday_type": ov.holiday_type,
                    "holiday_desc": ov.holiday_desc,
                    "is_deleted": ov.is_deleted,
                    "before": existing,
                }
            )

        eff = effective_deploy_state(self.settings, db)
        block_reasons: List[str] = []
        if not changes:
            block_reasons.append("Oracle DB에 반영할 로컬 휴일 변경사항이 없습니다.")
        if user.role != "ADMIN":
            block_reasons.append("Oracle MASTER_HOLIDAY 반영은 ADMIN 권한만 실행할 수 있습니다.")
        if eff["read_only"]:
            block_reasons.append("WISE_READ_ONLY=true (전역 읽기 전용 잠금)")
        elif eff["test_mode"]:
            block_reasons.append("테스트 모드가 켜져 있어 Oracle DB 쓰기가 차단되어 있습니다. (시스템 연동 상태에서 테스트 모드 OFF 시 반영 가능)")
        elif not eff["oracle_writes_active"]:
            block_reasons.append("WISE_ORACLE_WRITE_ENABLED=false (Oracle DB 쓰기 스위치 비활성)")
        if not self.oracle.is_configured:
            block_reasons.append("Oracle DB 연결 정보가 설정되지 않았습니다.")

        return {
            "year": norm_year or "ALL",
            "deploy_mode": eff["mode"],
            "oracle_writes_active": eff["oracle_writes_active"],
            "can_execute": len(block_reasons) == 0,
            "block_reasons": block_reasons,
            "required_confirm_text": "휴일반영",
            "counts": counts,
            "total_changes": len(changes),
            "changes": changes,
        }

    def execute_holiday_sync(
        self,
        db: Session,
        year: Optional[str],
        confirm_text: str,
        memo: str,
        user: User,
        client_ip: Optional[str] = None,
    ) -> Dict[str, Any]:
        if user.role != "ADMIN":
            raise DeployGuardError("Oracle MASTER_HOLIDAY 반영은 ADMIN 권한만 실행할 수 있습니다.")
        if (confirm_text or "").strip() != "휴일반영":
            raise DeployGuardError("확인을 위해 '휴일반영'을 정확히 입력하세요.")

        norm_year = None if (not year or year.strip().lower() == "all") else year.strip()
        pf = self.preflight_holidays(db, norm_year, user)
        if not pf["changes"]:
            raise DeployValidationError("Oracle DB에 반영할 로컬 휴일 변경사항이 없습니다.")

        oracle_res = self.oracle.apply_holiday_changes(pf["changes"], actor=user.username)

        # Clear applied local overrides
        q = db.query(LocalHolidayOverride)
        if norm_year:
            q = q.filter(LocalHolidayOverride.holiday_date.like(f"{norm_year}%"))
        for ov in q.all():
            db.delete(ov)

        hist = DeployHistory(
            actor=user.username,
            role=user.role,
            deploy_type="HOLIDAY",
            target_id=f"holidays:{norm_year or 'ALL'}",
            target_name=f"휴일 {pf['total_changes']}건 ({norm_year or '전체'})",
            server_codes_json="[]",
            oracle_synced=True,
            readback_verified=True,
            status="OK",
            memo=(memo or "").strip()[:512],
            detail_json=json.dumps({"oracle_result": oracle_res, "counts": pf["counts"]}, ensure_ascii=False),
            client_ip=client_ip,
        )
        db.add(hist)
        db.commit()
        db.refresh(hist)

        write_audit_log(
            db,
            user=user,
            action="HOLIDAY_SERVER_SYNC",
            target_type="holiday",
            target_id=hist.target_id,
            status="OK",
            summary=(
                f"Oracle MASTER_HOLIDAY 반영 ({year or '전체'}): "
                f"추가 {oracle_res['inserted']}, 수정 {oracle_res['updated']}, 삭제 {oracle_res['deleted']}"
            ),
            client_ip=client_ip,
        )
        return {
            "deploy_id": hist.id,
            "status": "OK",
            "oracle_result": oracle_res,
        }

    # ------------------------------------------------------------------
    # 4. Deployment & Snapshot History
    # ------------------------------------------------------------------

    def list_deploy_history(
        self,
        db: Session,
        target_id: Optional[str] = None,
        deploy_type: Optional[str] = None,
        limit: int = 100,
    ) -> List[Dict[str, Any]]:
        q = db.query(DeployHistory)
        if target_id:
            q = q.filter(DeployHistory.target_id == target_id)
        if deploy_type:
            q = q.filter(DeployHistory.deploy_type == deploy_type)
        rows = q.order_by(DeployHistory.created_at.desc(), DeployHistory.id.desc()).limit(limit).all()
        out = []
        for r in rows:
            try:
                scodes = json.loads(r.server_codes_json or "[]")
            except Exception:
                scodes = []
            try:
                detail = json.loads(r.detail_json or "{}")
            except Exception:
                detail = {}
            out.append(
                {
                    "id": r.id,
                    "created_at": iso_utc(r.created_at),
                    "actor": r.actor,
                    "role": r.role,
                    "deploy_type": r.deploy_type,
                    "target_id": r.target_id,
                    "target_name": r.target_name,
                    "server_codes": scodes,
                    "backup_name": r.backup_name,
                    "has_backup_snapshot": bool(r.backup_xml),
                    "deployed_xml_sha256": r.deployed_xml_sha256,
                    "deployed_vxml_sha256": r.deployed_vxml_sha256,
                    "oracle_synced": r.oracle_synced,
                    "readback_verified": r.readback_verified,
                    "status": r.status,
                    "memo": r.memo,
                    "detail": detail,
                    "client_ip": r.client_ip,
                }
            )
        return out


deploy_service = DeployService()
