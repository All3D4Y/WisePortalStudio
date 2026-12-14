"""Scenario catalog, voice reverse-lookup index, and batch scanner/golden-test analyzer.

Operates seamlessly in two modes:
1. `oracle+ds`: Full 22 sites / 204 scenarios / 1,493 voices enriched with Oracle metadata.
2. `ds-cache`: Operates immediately on cached/on-demand DS `.xml`/`.vxml` files while
   Oracle password is not yet configured, extracting voices, links, warnings, and golden diffs.
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.local_db import (
    LocalScenarioGroup,
    LocalScenarioRecord,
    LocalVoiceFolder,
    LocalVoiceOverride,
    ScanReport,
    SessionLocal,
    iso_utc,
    utcnow,
)
from app.db.oracle_repo import OracleReadOnlyRepository, oracle_repo
from app.services.ds_client import DsClient
from app.services.vxml_compiler import compare_vxml_golden, compile_scenario_to_vxml
from app.services.xml_parser import TABLEKIND_CATALOG, ParsedScenario, decode_wise_xml, encode_wise_xml, parse_scenario_xml
from app.services.xml_serializer import apply_graph_edits_to_xml, create_blank_scenario_xml, preview_scenario_edits

_SCENARIO_FNAME_RE = re.compile(r"^(\d+)-(\d+)\.xml$", re.IGNORECASE)


class ScenarioStudioService:
    def __init__(
        self,
        settings: Optional[Settings] = None,
        ds: Optional[DsClient] = None,
        oracle: Optional[OracleReadOnlyRepository] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.ds = ds or DsClient(self.settings)
        self.oracle = oracle or oracle_repo
        self._scan_lock = threading.Lock()
        self._stale_sync_lock = threading.Lock()
        self._last_stale_sync_mono: float = 0.0
        self._scan_state: Dict[str, Any] = {
            "running": False,
            "done": 0,
            "total": 0,
            "current_file": "",
            "started_at": None,
            "finished_at": None,
            "last_error": None,
            "last_report_id": None,
        }

    def get_scan_progress(self) -> Dict[str, Any]:
        with self._scan_lock:
            return dict(self._scan_state)

    def start_background_scan(
        self,
        actor: str = "system",
        force_refresh: bool = False,
        crawl_links: bool = True,
        max_crawl: int = 250,
    ) -> Dict[str, Any]:
        from app.db.local_db import SessionLocal
        from app.services.audit_service import write_audit_log

        with self._scan_lock:
            if self._scan_state["running"]:
                return dict(self._scan_state)
            self._scan_state.update(
                {
                    "running": True,
                    "done": 0,
                    "total": 0,
                    "current_file": "준비 중...",
                    "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "finished_at": None,
                    "last_error": None,
                }
            )

        def _worker():
            with SessionLocal() as bg_db:
                try:
                    rep = self.run_batch_scan(
                        db=bg_db,
                        actor=actor,
                        force_refresh=force_refresh,
                        crawl_links=crawl_links,
                        max_crawl=max_crawl,
                    )
                    write_audit_log(
                        bg_db,
                        username=actor,
                        action="SCENARIO_BATCH_SCAN",
                        target_type="scan_report",
                        target_id=str(rep.get("report_id", "")),
                        summary=(
                            f"전수 스캔 완료 ({rep['scanned_ok']}/{rep['total_scenarios']}건, "
                            f"골든 일치율 {rep['golden_summary']['overall_match_rate']}%)"
                        ),
                    )
                    with self._scan_lock:
                        self._scan_state["last_report_id"] = rep.get("report_id")
                except Exception as exc:
                    with self._scan_lock:
                        self._scan_state["last_error"] = str(exc)
                finally:
                    with self._scan_lock:
                        self._scan_state["running"] = False
                        self._scan_state["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        t = threading.Thread(target=_worker, daemon=True, name="wise-batch-scan")
        t.start()
        return self.get_scan_progress()

    @property
    def scenario_cache_dir(self) -> Path:
        p = (
            self.settings.cache_root
            / "scenarios"
            / f"srv_{self.settings.ds_default_server_code}"
            / self.settings.ds_download_path.strip("/\\")
        )
        p.mkdir(parents=True, exist_ok=True)
        return p

    def _list_cached_scenario_pairs(self) -> List[Tuple[int, int, Path]]:
        pairs: List[Tuple[int, int, Path]] = []
        for f in sorted(self.scenario_cache_dir.glob("*.xml")):
            m = _SCENARIO_FNAME_RE.match(f.name)
            if m:
                pairs.append((int(m.group(1)), int(m.group(2)), f))
        pairs.sort(key=lambda x: (x[0], x[1]))
        return pairs

    def sync_stale_cached_scenarios(
        self,
        force: bool = False,
        max_refresh: int = 25,
        cooldown_sec: float = 30.0,
    ) -> Dict[str, Any]:
        """Refresh disk-cached scenarios that were modified externally (e.g. legacy desktop editor).

        Uses Oracle DATA_DB_HISTORY & MASTER_SCENARIO_BACKUP timestamps so ONLY recently changed
        scenarios are re-fetched from DS, keeping reverse voice usage (`역추적`) and tree search fresh.
        """
        if not self.oracle.is_configured:
            return {"checked": 0, "stale": 0, "refreshed": 0, "changed": 0}

        now_mono = time.monotonic()
        if not force and (now_mono - self._last_stale_sync_mono) < cooldown_sec:
            return {"checked": 0, "stale": 0, "refreshed": 0, "changed": 0, "skipped_cooldown": True}

        if not self._stale_sync_lock.acquire(blocking=force):
            return {"checked": 0, "stale": 0, "refreshed": 0, "changed": 0, "skipped_busy": True}

        try:
            now_mono = time.monotonic()
            if not force and (now_mono - self._last_stale_sync_mono) < cooldown_sec:
                return {"checked": 0, "stale": 0, "refreshed": 0, "changed": 0, "skipped_cooldown": True}

            recent_map = self.oracle.get_recent_scenario_change_timestamps(days=30)
            oracle_active_pairs: Set[Tuple[int, int]] = set()
            try:
                for row in self.oracle.get_scenarios() or []:
                    s_c = int(row.get("site_code") or 0)
                    sc_c = int(row.get("scenario_code") or 0)
                    if s_c > 0 and sc_c > 0:
                        oracle_active_pairs.add((s_c, sc_c))
            except Exception:
                oracle_active_pairs = set()

            cached_pairs = self._list_cached_scenario_pairs()
            cached_pair_set: Set[Tuple[int, int]] = {(s, sc) for s, sc, _ in cached_pairs}
            srv = self.settings.ds_default_server_code
            stale_targets: List[Tuple[int, int, Path, float]] = []
            removed = 0

            # 1) Prune cached scenarios that were soft-deleted in Oracle by legacy PC editor
            if oracle_active_pairs:
                for sc_site, sc_code, fpath in cached_pairs:
                    if (sc_site, sc_code) not in oracle_active_pairs:
                        try:
                            fpath.unlink(missing_ok=True)
                            vxml_p = self.ds._cache_file_path(
                                "scenarios", self.settings.ds_download_path, f"{sc_site}-{sc_code}.vxml", srv
                            )
                            vxml_p.unlink(missing_ok=True)
                            removed += 1
                        except OSError:
                            pass

            # 2) Queue existing cached scenarios whose Oracle modification timestamp is newer
            for sc_site, sc_code, fpath in cached_pairs:
                if oracle_active_pairs and (sc_site, sc_code) not in oracle_active_pairs:
                    continue
                oracle_ts = recent_map.get((sc_site, sc_code))
                if oracle_ts is None:
                    continue
                try:
                    mtime = fpath.stat().st_mtime
                except OSError:
                    continue
                # 2s clock-skew buffer between Oracle SYSDATE and local disk mtime
                if (oracle_ts + 2.0) > mtime:
                    stale_targets.append((sc_site, sc_code, fpath, oracle_ts))

            # 3) Queue newly created Oracle scenarios not yet present in disk cache
            if oracle_active_pairs:
                for sc_site, sc_code in sorted(oracle_active_pairs - cached_pair_set):
                    target_path = self.ds._cache_file_path(
                        "scenarios", self.settings.ds_download_path, f"{sc_site}-{sc_code}.xml", srv
                    )
                    ts = recent_map.get((sc_site, sc_code), time.time())
                    stale_targets.append((sc_site, sc_code, target_path, ts))

            if not stale_targets and removed == 0:
                self._last_stale_sync_mono = time.monotonic()
                return {"checked": len(cached_pairs), "stale": 0, "refreshed": 0, "changed": 0, "removed": 0}

            stale_targets.sort(key=lambda x: x[3], reverse=True)
            refreshed = 0
            changed = 0
            for sc_site, sc_code, fpath, _oracle_ts in stale_targets[:max_refresh]:
                try:
                    old_bytes = fpath.read_bytes() if fpath.is_file() else None
                    dl = self.ds.download_scenario_xml(
                        sc_site, sc_code, server_code=srv, force_refresh=True
                    )
                    refreshed += 1
                    vxml_path = self.ds._cache_file_path(
                        "scenarios", self.settings.ds_download_path, f"{sc_site}-{sc_code}.vxml", srv
                    )
                    if old_bytes != dl.body or not vxml_path.is_file():
                        if old_bytes != dl.body:
                            changed += 1
                        try:
                            self.ds.download_scenario_vxml(
                                sc_site, sc_code, server_code=srv, force_refresh=True
                            )
                        except Exception:
                            pass
                except Exception:
                    continue

            self._last_stale_sync_mono = time.monotonic()
            return {
                "checked": len(cached_pairs),
                "stale": len(stale_targets),
                "refreshed": refreshed,
                "changed": changed,
                "removed": removed,
            }
        finally:
            self._stale_sync_lock.release()

    def _build_voice_maps(
        self, site_code: Optional[int] = None
    ) -> Tuple[Dict[int, str], Optional[Dict[str, Dict[str, Any]]]]:
        if not self.oracle.is_configured:
            return {}, None
        try:
            rows = self.oracle.get_record_files()
        except Exception:
            return {}, None
        by_code: Dict[int, str] = {}
        by_path: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            r_site = r.get("site_code")
            code = r.get("record_file_code")
            desc = (r.get("record_file_desc") or "").strip()
            rdir = (r.get("record_class_dir") or "").strip().strip("/\\")
            fname = (r.get("record_file_name") or "").strip().lstrip("/\\")
            full_path = f"{rdir}/{fname}" if rdir and fname else fname
            if code is not None:
                try:
                    c_int = int(code)
                    if site_code is None:
                        if c_int not in by_code:
                            by_code[c_int] = desc
                    elif r_site is not None and int(r_site) == int(site_code):
                        by_code[c_int] = desc
                except (ValueError, TypeError):
                    pass
            if full_path:
                by_path[full_path.replace("\\", "/").lower()] = {
                    "site_code": r_site,
                    "record_file_code": code,
                    "file_path": full_path,
                    "file_name": fname,
                    "record_dir": rdir,
                    "class_name": r.get("record_class_name") or "",
                    "script_text": desc,
                }
        # Overlay locally created / edited voice catalog items so scenario parsing & preview
        # hydrate newly generated TTS scripts and never report false MISSING_VOICE_REF warnings.
        try:
            with SessionLocal() as sess:
                local_ovs = sess.query(LocalVoiceOverride).filter(LocalVoiceOverride.is_deleted.is_(False)).all()
            for ov in local_ovs:
                fpath = (ov.file_path or "").strip().replace("\\", "/").lstrip("/")
                if not fpath:
                    continue
                if ov.record_file_code is not None:
                    if site_code is None or ov.site_code is None or int(ov.site_code) == int(site_code):
                        by_code[int(ov.record_file_code)] = ov.script_text or ""
                by_path[fpath.lower()] = {
                    "site_code": ov.site_code,
                    "record_file_code": ov.record_file_code,
                    "file_path": fpath,
                    "file_name": ov.file_name,
                    "record_dir": ov.record_dir,
                    "class_name": ov.record_dir,
                    "script_text": ov.script_text or "",
                }
        except Exception:
            pass
        return by_code, by_path

    def _make_resolvers(self, site_code: int):
        uui_lookup = self.oracle.get_uui_lookup() if self.oracle.is_configured else {}
        pkt_lookup = self.oracle.get_packet_lookup() if self.oracle.is_configured else {}
        vars_by_site = self.oracle.get_variable_names_by_site() if self.oracle.is_configured else {}

        def uui_resolver(pop_data: str) -> Optional[Dict[str, Any]]:
            return uui_lookup.get((site_code, str(pop_data).strip()))

        def packet_resolver(pkt_code: str) -> Optional[Dict[str, Any]]:
            return pkt_lookup.get((site_code, str(pkt_code).strip()))

        known_vars = vars_by_site.get(site_code) if vars_by_site else None
        return (uui_resolver if uui_lookup else None), (packet_resolver if pkt_lookup else None), known_vars

    def _download_scenario_xml_live_first(
        self,
        site_code: int,
        scenario_code: int,
        server_code: Optional[int] = None,
    ) -> bytes:
        """Fetch live scenario XML from DS, falling back to disk cache only on transient network errors."""
        srv = self.settings.ds_default_server_code if server_code is None else server_code
        xml_cache_path = self.ds._cache_file_path(
            "scenarios", self.settings.ds_download_path, f"{site_code}-{scenario_code}.xml", srv
        )
        prev_bytes = xml_cache_path.read_bytes() if xml_cache_path.is_file() else None
        try:
            return self.ds.download_scenario_xml(
                site_code, scenario_code, server_code=srv, force_refresh=True
            ).body
        except (OSError, TimeoutError):
            if prev_bytes is not None:
                return prev_bytes
            raise

    def load_scenario(
        self,
        site_code: int,
        scenario_code: int,
        force_refresh: bool = False,
        ignore_draft: bool = False,
        server_code: Optional[int] = None,
        db: Optional[Session] = None,
    ) -> Dict[str, Any]:
        local_rec: Optional[LocalScenarioRecord] = None
        if db is not None:
            local_rec = (
                db.query(LocalScenarioRecord)
                .filter(
                    LocalScenarioRecord.site_code == site_code,
                    LocalScenarioRecord.scenario_code == scenario_code,
                )
                .first()
            )

        if force_refresh:
            self.oracle.clear_cache()

        from_local_draft = bool(
            local_rec
            and local_rec.xml_content
            and not ignore_draft
            and (local_rec.is_local_draft or not force_refresh)
        )
        xml_body: bytes
        from_cache = True
        vxml_res = None
        vxml_err = None
        srv = self.settings.ds_default_server_code if server_code is None else server_code

        if from_local_draft and local_rec and local_rec.xml_content:
            xml_body = encode_wise_xml(local_rec.xml_content, "euc-kr")
            if not local_rec.is_local_draft:
                try:
                    vxml_res = self.ds.download_scenario_vxml(
                        site_code, scenario_code, server_code=srv, force_refresh=False
                    )
                except Exception as exc:
                    vxml_err = str(exc)
        else:
            # Always fetch live XML from DS so changes made in the legacy desktop editor appear immediately.
            # If live DS is temporarily unreachable on a normal open, gracefully fall back to disk cache.
            xml_cache_path = self.ds._cache_file_path(
                "scenarios", self.settings.ds_download_path, f"{site_code}-{scenario_code}.xml", srv
            )
            vxml_cache_path = self.ds._cache_file_path(
                "scenarios", self.settings.ds_download_path, f"{site_code}-{scenario_code}.vxml", srv
            )
            prev_xml_bytes = xml_cache_path.read_bytes() if xml_cache_path.is_file() else None
            xml_changed = False

            try:
                xml_res = self.ds.download_scenario_xml(
                    site_code, scenario_code, server_code=srv, force_refresh=True
                )
                xml_body = xml_res.body
                from_cache = xml_res.from_cache
                xml_changed = (prev_xml_bytes is None) or (xml_body != prev_xml_bytes)
            except Exception:
                if not force_refresh and prev_xml_bytes is not None:
                    xml_body = prev_xml_bytes
                    from_cache = True
                else:
                    raise

            # Reuse cached .vxml when live .xml is byte-identical (saves ~1.5s), otherwise refresh .vxml too.
            need_live_vxml = force_refresh or xml_changed or (not vxml_cache_path.is_file())
            try:
                vxml_res = self.ds.download_scenario_vxml(
                    site_code, scenario_code, server_code=srv, force_refresh=need_live_vxml
                )
            except Exception as exc:
                if need_live_vxml and not force_refresh and vxml_cache_path.is_file():
                    try:
                        vxml_res = self.ds.download_scenario_vxml(
                            site_code, scenario_code, server_code=srv, force_refresh=False
                        )
                    except Exception as exc2:
                        vxml_err = str(exc2)
                else:
                    vxml_err = str(exc)

        by_code, by_path = self._build_voice_maps(site_code=site_code)
        parsed = parse_scenario_xml(
            xml_body,
            site_code=site_code,
            scenario_code=scenario_code,
            voice_script_map=by_code,
            voice_path_map=by_path,
        )
        uui_res, pkt_res, known_vars = self._make_resolvers(site_code)
        compiled_vxml, forms_map = compile_scenario_to_vxml(
            parsed, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=known_vars
        )

        golden = None
        ref_vxml_text = None
        if vxml_res is not None:
            ref_vxml_text, _ = decode_wise_xml(vxml_res.body)
            golden = compare_vxml_golden(
                site_code=site_code,
                scenario_code=scenario_code,
                reference_vxml_bytes=vxml_res.body,
                compiled_vxml_text=compiled_vxml,
                oracle_connected=self.oracle.is_configured,
            ).to_dict()

        # Resolve display name from local metadata or Oracle
        scenario_name = local_rec.scenario_name if (local_rec and local_rec.scenario_name) else ""
        description = local_rec.description if local_rec else ""
        group_name = local_rec.group_name if (local_rec and local_rec.group_name) else ""
        site_name = local_rec.site_name if (local_rec and local_rec.site_name) else ""
        if not scenario_name and self.oracle.is_configured:
            try:
                for row in self.oracle.get_scenarios():
                    if int(row.get("site_code") or 0) == site_code and int(row.get("scenario_code") or 0) == scenario_code:
                        scenario_name = row.get("scenario_name") or ""
                        group_name = group_name or row.get("scenario_group_name") or ""
                        site_name = site_name or row.get("site_name") or ""
                        break
            except Exception:
                pass

        groups_list: List[Dict[str, Any]] = []
        if local_rec and local_rec.groups_json:
            try:
                groups_list = json.loads(local_rec.groups_json)
            except Exception:
                groups_list = []

        locked_list: List[str] = []
        if local_rec and getattr(local_rec, "locked_nodes_json", None):
            try:
                raw_locked = json.loads(local_rec.locked_nodes_json)
                if isinstance(raw_locked, list):
                    locked_list = [str(k) for k in raw_locked]
            except Exception:
                locked_list = []

        data = parsed.to_dict(include_raw=False)
        data["from_cache"] = from_cache
        data["xml_size"] = len(xml_body)
        data["vxml_size"] = len(vxml_res.body) if vxml_res else 0
        data["vxml_error"] = vxml_err
        data["compiled_forms"] = forms_map
        data["golden"] = golden
        data["raw_xml"] = parsed.raw_xml
        data["compiled_vxml"] = compiled_vxml
        data["reference_vxml"] = ref_vxml_text
        data["server_code"] = self.settings.ds_default_server_code if server_code is None else server_code
        data["scenario_name"] = scenario_name or f"{site_code}-{scenario_code}"
        data["description"] = description
        data["group_name"] = group_name
        data["site_name"] = site_name
        data["is_local_draft"] = bool(local_rec and local_rec.is_local_draft)
        data["has_local_draft"] = bool(local_rec and local_rec.xml_content)
        data["groups"] = groups_list
        data["locked_node_keys"] = locked_list
        return data

    def list_scenario_backups(self, site_code: int, scenario_code: int, limit: int = 80) -> Dict[str, Any]:
        """Return deduplicated backup snapshots from Oracle MASTER_SCENARIO_BACKUP."""
        if not self.oracle.is_configured:
            return {"oracle_connected": False, "items": []}
        rows = self.oracle.get_scenario_backups(site_code=site_code, scenario_code=scenario_code, limit=limit * 3)
        grouped: Dict[str, Dict[str, Any]] = {}
        order: List[str] = []
        for r in rows:
            bname = str(r.get("backup_name") or "").strip()
            if not bname:
                continue
            dt = r.get("backup_datetime")
            dt_str = dt.isoformat(sep=" ", timespec="seconds") if hasattr(dt, "isoformat") else str(dt or "")
            if bname not in grouped:
                order.append(bname)
                grouped[bname] = {
                    "backup_code": r.get("backup_code"),
                    "backup_name": bname,
                    "backup_datetime": dt_str,
                    "update_user": str(r.get("update_user") or ""),
                    "backup_desc": str(r.get("backup_desc") or ""),
                    "client_ip": str(r.get("client_ip") or ""),
                    "copy_count": 1,
                }
            else:
                grouped[bname]["copy_count"] += 1
        return {
            "oracle_connected": True,
            "items": [grouped[k] for k in order[:limit]],
        }

    def load_backup_snapshot(
        self,
        site_code: int,
        scenario_code: int,
        backup_name: str,
        server_code: int = 0,
    ) -> Dict[str, Any]:
        """Download a `.xmlback` snapshot from DS `backupvxml` (read-only) and parse it."""
        safe_name = Path(backup_name).name
        if not safe_name or ".." in safe_name or "/" in backup_name or "\\" in backup_name:
            raise ValueError("잘못된 백업 파일명입니다.")
        from app.services.ds_client import FILE_TYPE_ASCII

        res = self.ds.download_file(
            server_path=self.settings.ds_backup_path,
            file_name=safe_name,
            file_type=FILE_TYPE_ASCII,
            scenario_code=scenario_code,
            server_code=server_code,
            use_cache=True,
            force_refresh=False,
        )
        by_code, by_path = self._build_voice_maps(site_code=site_code)
        parsed = parse_scenario_xml(
            res.body,
            site_code=site_code,
            scenario_code=scenario_code,
            voice_script_map=by_code,
            voice_path_map=by_path,
        )
        uui_res, pkt_res, known_vars = self._make_resolvers(site_code)
        compiled_vxml, forms_map = compile_scenario_to_vxml(
            parsed, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=known_vars
        )
        data = parsed.to_dict(include_raw=False)
        data["backup_name"] = safe_name
        data["server_code"] = server_code
        data["xml_size"] = len(res.body)
        data["raw_xml"] = parsed.raw_xml
        data["compiled_vxml"] = compiled_vxml
        data["compiled_forms"] = forms_map
        return data

    def compare_scenario_servers(
        self,
        site_code: int,
        scenario_code: int,
        force_refresh: bool = True,
    ) -> Dict[str, Any]:
        """Compare `.xml` SHA-256 across IVR#1 (0), IVR#2 (1), IVR#TEST (2) read-only."""
        targets = [
            {"server_code": 0, "name": "IVR#1", "ip": "10.62.130.61", "role": "메인"},
            {"server_code": 1, "name": "IVR#2", "ip": "10.62.130.62", "role": "백업"},
            {"server_code": 2, "name": "IVR#TEST", "ip": "10.62.130.63", "role": "테스트"},
        ]
        results = []
        primary_sha: Optional[str] = None
        for t in targets:
            try:
                res = self.ds.download_scenario_xml(
                    site_code,
                    scenario_code,
                    server_code=t["server_code"],
                    force_refresh=force_refresh,
                )
                if t["server_code"] == 0:
                    primary_sha = res.sha256
                results.append(
                    {
                        **t,
                        "exists": True,
                        "size": len(res.body),
                        "sha256": res.sha256,
                        "elapsed_ms": res.elapsed_ms,
                        "error": None,
                    }
                )
            except Exception as exc:
                results.append(
                    {
                        **t,
                        "exists": False,
                        "size": 0,
                        "sha256": None,
                        "elapsed_ms": 0.0,
                        "error": str(exc),
                    }
                )
        for item in results:
            item["matches_primary"] = bool(primary_sha and item["sha256"] == primary_sha)
        all_synced = bool(primary_sha) and all(r["exists"] and r["matches_primary"] for r in results)
        return {
            "site_code": site_code,
            "scenario_code": scenario_code,
            "all_synced": all_synced,
            "servers": results,
        }

    def preview_edits(
        self,
        site_code: int,
        scenario_code: int,
        edited_graph: Dict[str, Any],
        server_code: Optional[int] = None,
        db: Optional[Session] = None,
    ) -> Dict[str, Any]:
        """Pure in-memory lossless XML serialization + VXML compilation + diff preview (ZERO writes)."""
        local_rec: Optional[LocalScenarioRecord] = None
        if db is not None:
            local_rec = (
                db.query(LocalScenarioRecord)
                .filter(
                    LocalScenarioRecord.site_code == site_code,
                    LocalScenarioRecord.scenario_code == scenario_code,
                )
                .first()
            )

        vxml_bytes: Optional[bytes] = None
        if local_rec and local_rec.xml_content:
            orig_xml_bytes = encode_wise_xml(local_rec.xml_content, "euc-kr")
            if not local_rec.is_local_draft:
                try:
                    vxml_res = self.ds.download_scenario_vxml(
                        site_code, scenario_code, server_code=server_code, force_refresh=False
                    )
                    vxml_bytes = vxml_res.body
                except Exception:
                    vxml_bytes = None
        else:
            orig_xml_bytes = self._download_scenario_xml_live_first(
                site_code, scenario_code, server_code=server_code
            )
            try:
                vxml_res = self.ds.download_scenario_vxml(
                    site_code, scenario_code, server_code=server_code, force_refresh=False
                )
                vxml_bytes = vxml_res.body
            except Exception:
                vxml_bytes = None

        by_code, by_path = self._build_voice_maps(site_code=site_code)
        uui_res, pkt_res, known_vars = self._make_resolvers(site_code)
        return preview_scenario_edits(
            site_code=site_code,
            scenario_code=scenario_code,
            original_xml_bytes=orig_xml_bytes,
            edited_graph=edited_graph,
            original_vxml_bytes=vxml_bytes,
            uui_resolver=uui_res,
            packet_resolver=pkt_res,
            known_vars=known_vars,
            voice_script_map=by_code,
            voice_path_map=by_path,
            oracle_connected=self.oracle.is_configured,
        )

    def create_local_scenario(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        scenario_name: str,
        description: str = "",
        group_code: int = 0,
        group_name: str = "신규 초안",
        site_name: str = "",
        actor: str = "system",
        initial_xml_bytes: Optional[bytes] = None,
        initial_groups_json: str = "[]",
        initial_locked_json: str = "[]",
    ) -> Dict[str, Any]:
        existing = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if existing:
            raise ValueError(f"{site_code}-{scenario_code} 시나리오가 이미 로컬에 존재합니다.")
        if self.oracle.is_configured:
            for row in self.oracle.get_scenarios():
                if int(row.get("site_code") or 0) == site_code and int(row.get("scenario_code") or 0) == scenario_code:
                    raise ValueError(f"{site_code}-{scenario_code} 번호는 운영 Oracle에 이미 등록되어 있습니다.")
                if not site_name and int(row.get("site_code") or 0) == site_code and row.get("site_name"):
                    site_name = str(row["site_name"])

        raw_bytes = initial_xml_bytes if initial_xml_bytes is not None else create_blank_scenario_xml()
        xml_text, _ = decode_wise_xml(raw_bytes)
        rec = LocalScenarioRecord(
            site_code=site_code,
            scenario_code=scenario_code,
            group_code=group_code,
            group_name=group_name or "신규 초안",
            site_name=site_name or f"Site #{site_code}",
            scenario_name=scenario_name.strip() or f"{site_code}-{scenario_code}",
            description=description.strip(),
            is_local_draft=True,
            xml_content=xml_text.lstrip("\ufeff"),
            groups_json=initial_groups_json or "[]",
            locked_nodes_json=initial_locked_json or "[]",
            created_by=actor,
            updated_by=actor,
        )
        db.add(rec)
        db.commit()
        return self.load_scenario(site_code, scenario_code, db=db)

    def copy_local_scenario(
        self,
        db: Session,
        source_site_code: int,
        source_scenario_code: int,
        target_site_code: int,
        target_scenario_code: int,
        scenario_name: str,
        description: str = "",
        group_code: int = 0,
        group_name: str = "복사본",
        server_code: int = 0,
        actor: str = "system",
    ) -> Dict[str, Any]:
        src_local = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == source_site_code,
                LocalScenarioRecord.scenario_code == source_scenario_code,
            )
            .first()
        )
        if src_local and src_local.xml_content:
            src_bytes = encode_wise_xml(src_local.xml_content, "euc-kr")
        else:
            src_bytes = self._download_scenario_xml_live_first(
                source_site_code, source_scenario_code, server_code=server_code
            )
        return self.create_local_scenario(
            db=db,
            site_code=target_site_code,
            scenario_code=target_scenario_code,
            scenario_name=scenario_name,
            description=description,
            group_code=group_code,
            group_name=group_name,
            actor=actor,
            initial_xml_bytes=src_bytes,
            initial_groups_json=(src_local.groups_json if (src_local and src_local.groups_json) else "[]"),
            initial_locked_json=(
                src_local.locked_nodes_json if (src_local and getattr(src_local, "locked_nodes_json", None)) else "[]"
            ),
        )

    def _lookup_oracle_scenario_meta(self, site_code: int, scenario_code: int) -> Dict[str, Any]:
        if not self.oracle.is_configured:
            return {}
        try:
            for row in self.oracle.get_scenarios():
                if int(row.get("site_code") or -1) == site_code and int(row.get("scenario_code") or -1) == scenario_code:
                    return {
                        "group_code": int(row.get("scenario_group_code") or 0),
                        "group_name": str(row.get("scenario_group_name") or ""),
                        "site_name": str(row.get("site_name") or ""),
                        "scenario_name": str(row.get("scenario_name") or ""),
                    }
        except Exception:
            pass
        return {}

    def update_local_properties(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        scenario_name: Optional[str] = None,
        description: Optional[str] = None,
        group_code: Optional[int] = None,
        group_name: Optional[str] = None,
        actor: str = "system",
    ) -> Dict[str, Any]:
        rec = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if not rec:
            ora_meta = self._lookup_oracle_scenario_meta(site_code, scenario_code)
            rec = LocalScenarioRecord(
                site_code=site_code,
                scenario_code=scenario_code,
                group_code=group_code if group_code is not None else ora_meta.get("group_code", 0),
                group_name=group_name if group_name is not None else ora_meta.get("group_name", ""),
                site_name=ora_meta.get("site_name", ""),
                scenario_name=(scenario_name or "").strip(),
                description=(description or "").strip(),
                is_local_draft=False,
                xml_content=None,
                groups_json="[]",
                created_by=actor,
                updated_by=actor,
            )
            db.add(rec)
        else:
            if scenario_name is not None:
                rec.scenario_name = scenario_name.strip()
            if description is not None:
                rec.description = description.strip()
            if group_code is not None:
                rec.group_code = group_code
            if group_name is not None:
                rec.group_name = group_name.strip()
            rec.updated_by = actor
            rec.updated_at = utcnow()
        db.commit()
        return {
            "site_code": rec.site_code,
            "scenario_code": rec.scenario_code,
            "scenario_name": rec.scenario_name,
            "description": rec.description,
            "group_code": rec.group_code,
            "group_name": rec.group_name,
            "is_local_draft": bool(rec.is_local_draft),
        }

    def save_local_draft(
        self,
        db: Session,
        site_code: int,
        scenario_code: int,
        edited_graph: Dict[str, Any],
        groups: List[Dict[str, Any]],
        locked_node_keys: Optional[List[str]] = None,
        server_code: Optional[int] = None,
        actor: str = "system",
    ) -> Dict[str, Any]:
        """Serialize edited graph losslessly into local SQLite draft + persist visual groups & locks (ZERO Oracle/DS writes)."""
        rec = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if rec and rec.xml_content:
            base_bytes = encode_wise_xml(rec.xml_content, "euc-kr")
        else:
            base_bytes = self._download_scenario_xml_live_first(
                site_code, scenario_code, server_code=server_code
            )

        _, new_xml_text = apply_graph_edits_to_xml(base_bytes, edited_graph)
        locked_json = json.dumps([str(k) for k in (locked_node_keys or [])], ensure_ascii=False)
        if not rec:
            ora_meta = self._lookup_oracle_scenario_meta(site_code, scenario_code)
            rec = LocalScenarioRecord(
                site_code=site_code,
                scenario_code=scenario_code,
                group_code=ora_meta.get("group_code", 0),
                group_name=ora_meta.get("group_name", ""),
                site_name=ora_meta.get("site_name", ""),
                is_local_draft=False,
                xml_content=new_xml_text,
                groups_json=json.dumps(groups, ensure_ascii=False),
                locked_nodes_json=locked_json,
                created_by=actor,
                updated_by=actor,
            )
            db.add(rec)
        else:
            rec.xml_content = new_xml_text
            rec.groups_json = json.dumps(groups, ensure_ascii=False)
            rec.locked_nodes_json = locked_json
            rec.updated_by = actor
            rec.updated_at = utcnow()
        db.commit()
        return self.load_scenario(site_code, scenario_code, server_code=server_code, db=db)

    def delete_local_scenario(self, db: Session, site_code: int, scenario_code: int) -> Dict[str, Any]:
        rec = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.scenario_code == scenario_code,
            )
            .first()
        )
        if not rec:
            raise ValueError("삭제할 로컬 시나리오/초안이 없습니다.")
        was_local = bool(rec.is_local_draft)
        db.delete(rec)
        db.commit()
        return {"ok": True, "was_local_draft": was_local}

    def create_local_group(
        self,
        db: Session,
        site_code: int,
        group_name: str,
        group_code: Optional[int] = None,
        site_name: str = "",
        description: str = "",
        actor: str = "system",
    ) -> Dict[str, Any]:
        clean_name = group_name.strip()
        if not clean_name:
            raise ValueError("그룹 이름을 입력하세요.")

        existing_codes: Set[int] = set()
        if self.oracle.is_configured:
            for grp_row in self.oracle.get_scenario_groups():
                if int(grp_row.get("site_code") or 0) == site_code:
                    existing_codes.add(int(grp_row.get("scenario_group_code") or 0))
            for row in self.oracle.get_scenarios():
                if int(row.get("site_code") or 0) == site_code:
                    existing_codes.add(int(row.get("scenario_group_code") or 0))
                    if not site_name and row.get("site_name"):
                        site_name = str(row["site_name"])
        for g in db.query(LocalScenarioGroup).filter(LocalScenarioGroup.site_code == site_code).all():
            existing_codes.add(int(g.group_code))
            if g.group_name.strip().lower() == clean_name.lower():
                raise ValueError(f"사이트 #{site_code}에 동일한 이름의 그룹('{clean_name}')이 이미 있습니다.")
        for lr in db.query(LocalScenarioRecord).filter(LocalScenarioRecord.site_code == site_code).all():
            existing_codes.add(int(lr.group_code or 0))

        chosen_code = group_code if (group_code is not None and group_code > 0) else (max(existing_codes, default=0) + 1)
        if chosen_code in existing_codes:
            raise ValueError(f"그룹 코드 {chosen_code}는 이미 사용 중입니다.")

        row = LocalScenarioGroup(
            site_code=site_code,
            group_code=chosen_code,
            group_name=clean_name,
            site_name=site_name or f"Site #{site_code}",
            description=description.strip(),
            created_by=actor,
        )
        db.add(row)
        db.commit()
        return {
            "site_code": row.site_code,
            "group_code": row.group_code,
            "group_name": row.group_name,
            "site_name": row.site_name,
            "description": row.description,
            "is_local_group": True,
        }

    def rename_local_group(
        self,
        db: Session,
        site_code: int,
        group_code: int,
        group_name: str,
        description: Optional[str] = None,
    ) -> Dict[str, Any]:
        row = (
            db.query(LocalScenarioGroup)
            .filter(LocalScenarioGroup.site_code == site_code, LocalScenarioGroup.group_code == group_code)
            .first()
        )
        if not row:
            raise ValueError("수정할 로컬 그룹을 찾을 수 없습니다.")
        clean_name = group_name.strip()
        if not clean_name:
            raise ValueError("그룹 이름을 입력하세요.")
        row.group_name = clean_name
        if description is not None:
            row.description = description.strip()
        # Keep local scenarios belonging to this group in sync with renamed group_name
        for lr in (
            db.query(LocalScenarioRecord)
            .filter(LocalScenarioRecord.site_code == site_code, LocalScenarioRecord.group_code == group_code)
            .all()
        ):
            lr.group_name = clean_name
        db.commit()
        return {
            "site_code": row.site_code,
            "group_code": row.group_code,
            "group_name": row.group_name,
            "description": row.description,
            "is_local_group": True,
        }

    def delete_local_group(self, db: Session, site_code: int, group_code: int) -> Dict[str, Any]:
        row = (
            db.query(LocalScenarioGroup)
            .filter(LocalScenarioGroup.site_code == site_code, LocalScenarioGroup.group_code == group_code)
            .first()
        )
        if not row:
            raise ValueError("삭제할 로컬 그룹이 없습니다.")
        has_children = (
            db.query(LocalScenarioRecord)
            .filter(
                LocalScenarioRecord.site_code == site_code,
                LocalScenarioRecord.group_code == group_code,
                LocalScenarioRecord.is_local_draft.is_(True),
            )
            .first()
            is not None
        )
        if has_children:
            raise ValueError("그룹 안에 로컬 시나리오가 남아 있습니다. 먼저 시나리오를 이동하거나 삭제하세요.")
        db.delete(row)
        db.commit()
        return {"ok": True}

    def get_scenario_tree(
        self, search: str = "", db: Optional[Session] = None, refresh: bool = False
    ) -> Dict[str, Any]:
        """Return Site -> Group -> Scenario tree + optional deep search across cached XMLs."""
        q = search.strip().lower()
        if refresh:
            self.oracle.clear_cache()
            self.sync_stale_cached_scenarios(force=True)
        elif q:
            self.sync_stale_cached_scenarios(force=False)
        source_mode = "ds-cache"
        sites_map: Dict[int, Dict[str, Any]] = {}

        oracle_scenarios: List[Dict[str, Any]] = []
        if self.oracle.is_configured:
            try:
                oracle_scenarios = self.oracle.get_scenarios()
                if oracle_scenarios:
                    source_mode = "oracle+ds"
            except Exception:
                oracle_scenarios = []

        # Quick index of cached xml files for deep search & cache badge
        cached_files: Dict[Tuple[int, int], Path] = {
            (s, sc): p for s, sc, p in self._list_cached_scenario_pairs()
        }
        by_code, _ = self._build_voice_maps()

        def _matches_deep(site_c: int, sce_c: int, title: str) -> Tuple[bool, List[str]]:
            if not q:
                return True, []
            reasons: List[str] = []
            fname = f"{site_c}-{sce_c}"
            if q in fname or q in title.lower():
                reasons.append("시나리오명")
            cpath = cached_files.get((site_c, sce_c))
            if cpath and cpath.is_file():
                try:
                    parsed = parse_scenario_xml(
                        cpath.read_bytes(), site_c, sce_c, voice_script_map=by_code
                    )
                    for n in parsed.nodes:
                        if q in (n.memo or "").lower() or q in (n.tabletext or "").lower():
                            reasons.append(f"노드[{n.key}]")
                            break
                        if n.transfer_info and (
                            q in (n.transfer_info.get("dn") or "").lower()
                            or q in (n.transfer_info.get("acd") or "").lower()
                        ):
                            reasons.append(f"RSI[{n.key}]")
                            break
                        for v in n.voices:
                            if q in (v.file_path or "").lower() or q in (v.script_text or "").lower():
                                reasons.append(f"멘트[{n.key}]")
                                break
                        if reasons:
                            break
                except Exception:
                    pass
            return bool(reasons), reasons

        local_records: Dict[Tuple[int, int], LocalScenarioRecord] = {}
        if db is not None:
            for lr in db.query(LocalScenarioRecord).all():
                local_records[(int(lr.site_code), int(lr.scenario_code))] = lr

        seen_pairs: Set[Tuple[int, int]] = set()
        if oracle_scenarios:
            for row in oracle_scenarios:
                sc_site = int(row.get("site_code") or 0)
                sc_code = int(row.get("scenario_code") or 0)
                seen_pairs.add((sc_site, sc_code))
                lr = local_records.get((sc_site, sc_code))
                grp_code = int(row.get("scenario_group_code") or 0)
                site_name = row.get("site_name") or f"Site #{sc_site}"
                grp_name = (lr.group_name if (lr and lr.group_name) else None) or row.get("scenario_group_name") or f"Group #{grp_code}"
                sce_name = (lr.scenario_name if (lr and lr.scenario_name) else None) or row.get("scenario_name") or f"{sc_site}-{sc_code}"
                desc = lr.description if lr else ""

                ok, reasons = _matches_deep(sc_site, sc_code, f"{site_name} {grp_name} {sce_name} {desc}")
                if not ok:
                    continue

                site_obj = sites_map.setdefault(
                    sc_site, {"site_code": sc_site, "site_name": site_name, "groups": {}}
                )
                grp_obj = site_obj["groups"].setdefault(
                    grp_code, {"group_code": grp_code, "group_name": grp_name, "scenarios": []}
                )
                grp_obj["scenarios"].append(
                    {
                        "site_code": sc_site,
                        "scenario_code": sc_code,
                        "file_name": f"{sc_site}-{sc_code}.xml",
                        "scenario_name": sce_name,
                        "description": desc,
                        "cached": (sc_site, sc_code) in cached_files,
                        "is_local_draft": False,
                        "has_local_draft": bool(lr and lr.xml_content),
                        "match_reasons": reasons,
                    }
                )
        else:
            # Build tree from live DS cache files
            for sc_site, sc_code, fpath in self._list_cached_scenario_pairs():
                seen_pairs.add((sc_site, sc_code))
                lr = local_records.get((sc_site, sc_code))
                title = f"{sc_site}-{sc_code}"
                node_cnt = 0
                warn_cnt = 0
                memo_hint = ""
                try:
                    parsed = parse_scenario_xml(fpath.read_bytes(), sc_site, sc_code)
                    node_cnt = len(parsed.nodes)
                    warn_cnt = len(parsed.warnings)
                    for n in parsed.nodes:
                        if n.memo:
                            memo_hint = n.memo.splitlines()[0][:40]
                            break
                except Exception:
                    pass

                sce_name = (lr.scenario_name if (lr and lr.scenario_name) else None) or memo_hint or f"시나리오 {sc_site}-{sc_code}"
                desc = lr.description if lr else ""
                ok, reasons = _matches_deep(sc_site, sc_code, f"{title} {sce_name} {desc}")
                if not ok:
                    continue

                site_obj = sites_map.setdefault(
                    sc_site, {"site_code": sc_site, "site_name": f"Site {sc_site}", "groups": {}}
                )
                grp_obj = site_obj["groups"].setdefault(
                    0, {"group_code": 0, "group_name": "DS 캐시 시나리오", "scenarios": []}
                )
                grp_obj["scenarios"].append(
                    {
                        "site_code": sc_site,
                        "scenario_code": sc_code,
                        "file_name": f"{sc_site}-{sc_code}.xml",
                        "scenario_name": sce_name,
                        "description": desc,
                        "node_count": node_cnt,
                        "warning_count": warn_cnt,
                        "cached": True,
                        "is_local_draft": False,
                        "has_local_draft": bool(lr and lr.xml_content),
                        "match_reasons": reasons,
                    }
                )

        # Merge locally created scenario groups (including empty groups so users see them immediately!)
        if db is not None:
            for lg in db.query(LocalScenarioGroup).all():
                sc_site = int(lg.site_code)
                gcode = int(lg.group_code)
                site_name = lg.site_name or sites_map.get(sc_site, {}).get("site_name") or f"Site #{sc_site}"
                haystack = f"{sc_site} {site_name} {lg.group_name} {lg.description}".lower()
                if q and q not in haystack:
                    continue
                site_obj = sites_map.setdefault(
                    sc_site, {"site_code": sc_site, "site_name": site_name, "groups": {}}
                )
                grp_obj = site_obj["groups"].setdefault(
                    gcode,
                    {
                        "group_code": gcode,
                        "group_name": lg.group_name,
                        "description": lg.description,
                        "is_local_group": True,
                        "scenarios": [],
                    },
                )
                grp_obj["group_name"] = lg.group_name
                grp_obj["description"] = lg.description
                grp_obj["is_local_group"] = True

        # Merge locally created / copied draft scenarios
        for (sc_site, sc_code), lr in local_records.items():
            if (sc_site, sc_code) in seen_pairs or not lr.is_local_draft:
                continue
            site_name = lr.site_name or sites_map.get(sc_site, {}).get("site_name") or f"Site #{sc_site}"
            grp_code = int(lr.group_code or 0)
            grp_name = lr.group_name or "신규 초안"
            sce_name = lr.scenario_name or f"{sc_site}-{sc_code}"
            desc = lr.description or ""
            haystack = f"{sc_site}-{sc_code} {site_name} {grp_name} {sce_name} {desc}".lower()
            if q and q not in haystack:
                continue
            site_obj = sites_map.setdefault(
                sc_site, {"site_code": sc_site, "site_name": site_name, "groups": {}}
            )
            grp_obj = site_obj["groups"].setdefault(
                grp_code, {"group_code": grp_code, "group_name": grp_name, "scenarios": []}
            )
            grp_obj["scenarios"].append(
                {
                    "site_code": sc_site,
                    "scenario_code": sc_code,
                    "file_name": f"{sc_site}-{sc_code}.xml",
                    "scenario_name": sce_name,
                    "description": desc,
                    "cached": True,
                    "is_local_draft": True,
                    "has_local_draft": True,
                    "match_reasons": ["로컬초안"] if q else [],
                }
            )

        sites_list = []
        total_scenarios = 0
        for sc_site in sorted(sites_map.keys()):
            s = sites_map[sc_site]
            groups_list = []
            for gcode in sorted(s["groups"].keys()):
                g = s["groups"][gcode]
                total_scenarios += len(g["scenarios"])
                groups_list.append(g)
            sites_list.append(
                {
                    "site_code": s["site_code"],
                    "site_name": s["site_name"],
                    "groups": groups_list,
                }
            )

        return {
            "source_mode": source_mode,
            "oracle_connected": self.oracle.is_configured,
            "site_count": len(sites_list),
            "scenario_count": total_scenarios,
            "cached_count": len(cached_files),
            "sites": sites_list,
        }

    def build_voice_catalog_and_usage(
        self, search: str = "", db: Optional[Session] = None, refresh: bool = False
    ) -> Dict[str, Any]:
        """Build searchable voice catalog + reverse lookup + local folder/edit/delete overlays."""
        if refresh:
            self.oracle.clear_cache()
        self.sync_stale_cached_scenarios(force=refresh)
        q = search.strip().lower()
        usage_map: Dict[str, List[Dict[str, Any]]] = {}
        discovered_from_xml: Dict[str, Dict[str, Any]] = {}

        for sc_site, sc_code, fpath in self._list_cached_scenario_pairs():
            try:
                parsed = parse_scenario_xml(fpath.read_bytes(), sc_site, sc_code)
            except Exception:
                continue
            for n in parsed.nodes:
                for v in n.voices:
                    if v.kind.lower() != "file" or not v.file_path:
                        continue
                    norm_p = v.file_path.replace("\\", "/").lstrip("/")
                    key = norm_p.lower()
                    usage_map.setdefault(key, []).append(
                        {
                            "site_code": sc_site,
                            "scenario_code": sc_code,
                            "file_name": f"{sc_site}-{sc_code}.xml",
                            "node_key": n.key,
                            "node_label": n.tabletext,
                            "node_memo": n.memo,
                            "source_field": v.source_field,
                            "is_orphan": n.is_orphan,
                        }
                    )
                    if key not in discovered_from_xml:
                        rdir, fname = norm_p.rsplit("/", 1) if "/" in norm_p else ("", norm_p)
                        discovered_from_xml[key] = {
                            "record_file_code": v.record_file_code,
                            "file_path": norm_p,
                            "record_dir": rdir,
                            "file_name": fname,
                            "class_name": rdir,
                            "script_text": "",
                            "source": "xml-scan",
                        }

        # Load local folders & voice overrides from studio.db
        own_session = db is None
        sess = SessionLocal() if own_session else db
        try:
            local_folders = sess.query(LocalVoiceFolder).order_by(LocalVoiceFolder.record_dir.asc()).all()
            local_overrides = sess.query(LocalVoiceOverride).all()
        finally:
            if own_session:
                sess.close()

        override_by_orig: Dict[str, LocalVoiceOverride] = {
            (ov.original_file_path or "").strip().replace("\\", "/").lstrip("/").lower(): ov
            for ov in local_overrides
        }
        consumed_override_keys: Set[str] = set()

        raw_items: List[Dict[str, Any]] = []
        source_mode = "ds-cache"

        if self.oracle.is_configured:
            try:
                rows = self.oracle.get_record_files()
                if rows:
                    source_mode = "oracle+ds"
                    for r in rows:
                        rdir = (r.get("record_class_dir") or "").strip().strip("/\\")
                        fname = (r.get("record_file_name") or "").strip().lstrip("/\\")
                        full_path = f"{rdir}/{fname}" if rdir and fname else fname
                        key = full_path.replace("\\", "/").lower()
                        script = (r.get("record_file_desc") or "").strip()
                        usages = usage_map.get(key, [])
                        raw_items.append(
                            {
                                "site_code": r.get("site_code"),
                                "site_name": r.get("site_name") or (f"Site {r.get('site_code')}" if r.get("site_code") is not None else ""),
                                "record_file_code": r.get("record_file_code"),
                                "original_file_path": full_path,
                                "file_path": full_path,
                                "record_dir": rdir,
                                "file_name": fname,
                                "class_name": r.get("record_class_name") or rdir,
                                "script_text": script,
                                "usage_count": len(usages),
                                "usages": usages,
                                "source": "oracle",
                                "is_locally_modified": False,
                                "has_local_audio": False,
                            }
                        )
            except Exception:
                pass

        if not raw_items:
            for key in sorted(discovered_from_xml.keys()):
                rec = dict(discovered_from_xml[key])
                usages = usage_map.get(key, [])
                rec["original_file_path"] = rec["file_path"]
                rec["usage_count"] = len(usages)
                rec["usages"] = usages
                rec["is_locally_modified"] = False
                rec["has_local_audio"] = False
                raw_items.append(rec)

        # Apply local edits / audio replacements / soft-deletes
        items: List[Dict[str, Any]] = []
        for it in raw_items:
            orig_key = (it.get("original_file_path") or it.get("file_path") or "").replace("\\", "/").lstrip("/").lower()
            ov = override_by_orig.get(orig_key)
            if ov is not None:
                consumed_override_keys.add(orig_key)
                if ov.is_deleted:
                    continue
                new_dir = (ov.record_dir or "").strip().strip("/\\")
                new_fname = (ov.file_name or it["file_name"]).strip().lstrip("/\\")
                new_path = f"{new_dir}/{new_fname}" if new_dir and new_fname else new_fname
                new_key = new_path.replace("\\", "/").lower()
                # Preserve usages from either original path or renamed path
                merged_usages = list(it.get("usages") or [])
                if new_key != orig_key and new_key in usage_map:
                    merged_usages.extend(usage_map[new_key])
                it = {
                    **it,
                    "record_dir": new_dir,
                    "file_name": new_fname,
                    "file_path": new_path,
                    "script_text": ov.script_text if ov.script_text is not None else it["script_text"],
                    "usage_count": len(merged_usages),
                    "usages": merged_usages,
                    "is_locally_modified": True,
                    "has_local_audio": bool(ov.local_vce_filename),
                    "updated_by": ov.updated_by,
                    "updated_at": iso_utc(ov.updated_at),
                }
            items.append(it)

        # Include purely local voice files created directly in Studio
        for orig_key, ov in override_by_orig.items():
            if orig_key in consumed_override_keys or ov.is_deleted or not ov.is_local_only:
                continue
            rdir = (ov.record_dir or "").strip().strip("/\\")
            fname = (ov.file_name or "").strip().lstrip("/\\")
            fpath = f"{rdir}/{fname}" if rdir and fname else fname
            usages = usage_map.get(fpath.replace("\\", "/").lower(), [])
            items.append(
                {
                    "site_code": ov.site_code,
                    "site_name": ov.site_name or (f"Site {ov.site_code}" if ov.site_code is not None else "로컬"),
                    "record_file_code": ov.record_file_code,
                    "original_file_path": ov.original_file_path or fpath,
                    "file_path": fpath,
                    "record_dir": rdir,
                    "file_name": fname,
                    "class_name": rdir,
                    "script_text": ov.script_text or "",
                    "usage_count": len(usages),
                    "usages": usages,
                    "source": "local",
                    "is_locally_modified": True,
                    "has_local_audio": bool(ov.local_vce_filename),
                    "updated_by": ov.updated_by,
                    "updated_at": iso_utc(ov.updated_at),
                }
            )

        # Build unified folder catalog (all Oracle record_classes including empty ones + file record_dirs + local folders)
        folder_map: Dict[str, Dict[str, Any]] = {}
        if self.oracle.is_configured:
            try:
                for rc in self.oracle.get_record_classes() or []:
                    d = (rc.get("record_class_dir") or "").strip().strip("/\\")
                    if not d:
                        continue
                    dk = d.lower()
                    if dk not in folder_map:
                        sc_val = rc.get("site_code")
                        folder_map[dk] = {
                            "id": None,
                            "record_dir": d,
                            "site_code": sc_val,
                            "site_name": rc.get("site_name") or (f"Site {sc_val}" if sc_val is not None else ""),
                            "class_name": rc.get("record_class_name") or d,
                            "description": "",
                            "is_local_folder": False,
                            "file_count": 0,
                        }
            except Exception:
                pass
        for it in items:
            d = (it.get("record_dir") or "").strip().strip("/\\")
            if not d:
                continue
            dk = d.lower()
            if dk not in folder_map:
                folder_map[dk] = {
                    "id": None,
                    "record_dir": d,
                    "site_code": it.get("site_code"),
                    "site_name": it.get("site_name") or "",
                    "class_name": it.get("class_name") or d,
                    "description": "",
                    "is_local_folder": False,
                    "file_count": 0,
                }
            folder_map[dk]["file_count"] += 1

        for lf in local_folders:
            d = (lf.record_dir or "").strip().strip("/\\")
            if not d:
                continue
            dk = d.lower()
            existing_cnt = folder_map[dk]["file_count"] if dk in folder_map else 0
            folder_map[dk] = {
                "id": lf.id,
                "record_dir": d,
                "site_code": lf.site_code,
                "site_name": lf.site_name or (f"Site {lf.site_code}" if lf.site_code is not None else ""),
                "class_name": lf.class_name or d,
                "description": lf.description or "",
                "is_local_folder": True,
                "file_count": existing_cnt,
            }

        folders = sorted(folder_map.values(), key=lambda x: x["record_dir"].lower())

        if q:
            items = [
                it
                for it in items
                if q in (it.get("file_path") or "").lower()
                or q in (it.get("file_name") or "").lower()
                or q in (it.get("script_text") or "").lower()
                or q in str(it.get("record_file_code") or "").lower()
                or q in (it.get("class_name") or "").lower()
                or q in (it.get("record_dir") or "").lower()
            ]

        # Authoritative unfiltered pending local change count (includes soft-deleted voices & new folders!)
        pending_deleted_count = sum(1 for ov in local_overrides if ov.is_deleted)
        pending_change_count = len(local_overrides) + len(local_folders)

        return {
            "source_mode": source_mode,
            "total": len(items),
            "pending_change_count": pending_change_count,
            "pending_deleted_count": pending_deleted_count,
            "folders": folders,
            "items": items,
        }

    def run_batch_scan(
        self,
        db: Session,
        actor: str = "system",
        force_refresh: bool = False,
        crawl_links: bool = True,
        max_crawl: int = 40,
    ) -> Dict[str, Any]:
        """Run full scenario scan (tablekind stats, orphans, holiday omissions, golden tests).

        When Oracle is connected, scans all active MASTER_SCENARIO rows.
        When Oracle is unconfigured, scans all cached DS scenarios (and optionally crawls
        linked sub-scenarios via polite read-only GETs up to `max_crawl`).
        """
        targets: List[Tuple[int, int, str]] = []
        source_mode = "ds-cache"

        if not force_refresh and self.oracle.is_configured:
            self.sync_stale_cached_scenarios(force=True)

        if self.oracle.is_configured:
            try:
                rows = self.oracle.get_scenarios()
                if rows:
                    source_mode = "oracle+ds"
                    for r in rows:
                        targets.append(
                            (
                                int(r["site_code"]),
                                int(r["scenario_code"]),
                                r.get("scenario_name") or f"{r['site_code']}-{r['scenario_code']}",
                            )
                        )
            except Exception:
                pass

        if not targets:
            cached = self._list_cached_scenario_pairs()
            if not cached:
                targets.append((1, 1, "1-1"))
            else:
                targets = [(s, sc, f"{s}-{sc}") for s, sc, _ in cached]

        by_code_all, by_path = self._build_voice_maps()
        # Also build per-site voice code map for exact site-scoped script resolution
        by_site_code: Dict[int, Dict[int, str]] = {}
        if by_path:
            for info in by_path.values():
                sc_i = info.get("site_code")
                fc_i = info.get("record_file_code")
                if sc_i is not None and fc_i is not None:
                    try:
                        by_site_code.setdefault(int(sc_i), {})[int(fc_i)] = info.get("script_text", "")
                    except (ValueError, TypeError):
                        pass

        # Preload UUI, Packet, and Variable tables once for the entire batch
        uui_lookup = self.oracle.get_uui_lookup() if self.oracle.is_configured else {}
        pkt_lookup = self.oracle.get_packet_lookup() if self.oracle.is_configured else {}
        vars_by_site = self.oracle.get_variable_names_by_site() if self.oracle.is_configured else {}

        def _resolvers_for(sc_num: int):
            def uui_res(pop_data: str) -> Optional[Dict[str, Any]]:
                return uui_lookup.get((sc_num, str(pop_data).strip()))

            def pkt_res(pkt_code: str) -> Optional[Dict[str, Any]]:
                return pkt_lookup.get((sc_num, str(pkt_code).strip()))

            kv = vars_by_site.get(sc_num) if vars_by_site else None
            return (uui_res if uui_lookup else None), (pkt_res if pkt_lookup else None), kv

        visited = set((s, sc) for s, sc, _ in targets)
        queue = list(targets)

        with self._scan_lock:
            self._scan_state["total"] = len(queue)
            self._scan_state["done"] = 0

        tablekind_stats: Dict[int, Dict[str, Any]] = {}
        orphan_report: List[Dict[str, Any]] = []
        holiday_report: List[Dict[str, Any]] = []
        missing_voice_report: List[Dict[str, Any]] = []
        golden_scenarios: List[Dict[str, Any]] = []
        failed_scenarios: List[Dict[str, Any]] = []

        scanned_ok = 0
        total_ref_forms = 0
        total_matched_forms = 0
        total_exact_forms = 0
        total_oracle_def_forms = 0
        total_diff_forms = 0
        delay_s = max(0.0, self.settings.ds_scan_delay_ms / 1000.0)

        idx = 0
        while idx < len(queue):
            site_c, sce_c, label = queue[idx]
            idx += 1
            with self._scan_lock:
                self._scan_state["done"] = idx
                self._scan_state["total"] = len(queue)
                self._scan_state["current_file"] = f"{site_c}-{sce_c}.xml"
            try:
                rx = self.ds.download_scenario_xml(site_c, sce_c, force_refresh=force_refresh)
                if not rx.from_cache and delay_s > 0:
                    time.sleep(delay_s)

                site_vmap = by_site_code.get(site_c) or by_code_all
                parsed = parse_scenario_xml(
                    rx.body,
                    site_code=site_c,
                    scenario_code=sce_c,
                    voice_script_map=site_vmap,
                    voice_path_map=by_path,
                )
                scanned_ok += 1

                # Crawl linked sub-scenarios when operating in ds-cache mode
                if source_mode == "ds-cache" and crawl_links and len(queue) < max_crawl:
                    for n in parsed.nodes:
                        if n.link_scenario:
                            m = re.match(r"^(\d+)-(\d+)\.vxml$", n.link_scenario.strip(), re.IGNORECASE)
                            if m:
                                pair = (int(m.group(1)), int(m.group(2)))
                                if pair not in visited and len(queue) < max_crawl:
                                    visited.add(pair)
                                    queue.append((pair[0], pair[1], f"{pair[0]}-{pair[1]}"))

                # Aggregate tablekind frequencies
                for n in parsed.nodes:
                    tk = n.tablekind
                    entry = tablekind_stats.setdefault(
                        tk,
                        {
                            "tablekind": tk,
                            "code": n.kind_code,
                            "label": n.kind_label,
                            "category": n.category,
                            "node_count": 0,
                            "scenario_set": set(),
                        },
                    )
                    entry["node_count"] += 1
                    entry["scenario_set"].add(f"{site_c}-{sce_c}")

                # Collect structured warnings
                for w in parsed.warnings:
                    rec = {
                        "site_code": site_c,
                        "scenario_code": sce_c,
                        "file_name": f"{site_c}-{sce_c}.xml",
                        "node_key": w.node_key,
                        "code": w.code,
                        "severity": w.severity,
                        "message": w.message,
                        "detail": w.detail,
                    }
                    if w.code == "ORPHAN_NODE":
                        orphan_report.append(rec)
                    elif w.code in ("MISSING_HOLIDAY_BRANCH", "MISSING_DEFINE_BRANCH"):
                        holiday_report.append(rec)
                    elif w.code in ("MISSING_VOICE_REF", "EMPTY_VOICE_NODE"):
                        missing_voice_report.append(rec)

                # Compile & Golden Test against DS .vxml (using Oracle UUI/Packet/Variable resolvers!)
                uui_res, pkt_res, known_vars = _resolvers_for(site_c)
                compiled, _ = compile_scenario_to_vxml(
                    parsed, uui_resolver=uui_res, packet_resolver=pkt_res, known_vars=known_vars
                )
                try:
                    rv = self.ds.download_scenario_vxml(site_c, sce_c, force_refresh=force_refresh)
                    if not rv.from_cache and delay_s > 0:
                        time.sleep(delay_s)
                    gt = compare_vxml_golden(
                        site_c, sce_c, rv.body, compiled, oracle_connected=self.oracle.is_configured
                    )
                    total_ref_forms += gt.total_ref_forms
                    total_matched_forms += gt.structural_match_forms
                    total_exact_forms += gt.exact_match_forms
                    total_oracle_def_forms += gt.oracle_deferred_forms
                    total_diff_forms += gt.diff_forms
                    golden_scenarios.append(
                        {
                            "site_code": site_c,
                            "scenario_code": sce_c,
                            "file_name": f"{site_c}-{sce_c}.vxml",
                            "ref_forms": gt.total_ref_forms,
                            "compiled_forms": gt.total_compiled_forms,
                            "exact_forms": gt.exact_match_forms,
                            "oracle_deferred_forms": gt.oracle_deferred_forms,
                            "diff_forms": gt.diff_forms,
                            "match_rate": gt.match_rate,
                            "parse_error": gt.parse_error,
                            "diff_form_ids": [
                                f.form_id for f in gt.forms if f.status not in ("MATCH", "MATCH_ORACLE_DEFERRED")
                            ],
                        }
                    )
                except Exception as vexc:
                    golden_scenarios.append(
                        {
                            "site_code": site_c,
                            "scenario_code": sce_c,
                            "file_name": f"{site_c}-{sce_c}.vxml",
                            "ref_forms": 0,
                            "compiled_forms": 0,
                            "exact_forms": 0,
                            "oracle_deferred_forms": 0,
                            "diff_forms": 0,
                            "match_rate": 0.0,
                            "parse_error": f"DS VXML download failed: {vexc}",
                            "diff_form_ids": [],
                        }
                    )

            except Exception as exc:
                failed_scenarios.append(
                    {
                        "site_code": site_c,
                        "scenario_code": sce_c,
                        "file_name": f"{site_c}-{sce_c}.xml",
                        "error": str(exc),
                    }
                )

        # Serialize tablekind list sorted by node_count descending
        tk_list = []
        for tk, info in tablekind_stats.items():
            tk_list.append(
                {
                    "tablekind": tk,
                    "code": info["code"],
                    "label": info["label"],
                    "category": info["category"],
                    "node_count": info["node_count"],
                    "scenario_count": len(info["scenario_set"]),
                }
            )
        tk_list.sort(key=lambda x: (-x["node_count"], x["tablekind"]))

        overall_match_rate = round((total_matched_forms / max(1, total_ref_forms)) * 100.0, 2)
        perfect_scenarios = sum(1 for g in golden_scenarios if g["diff_forms"] == 0 and not g["parse_error"])

        summary = {
            "source_mode": source_mode,
            "oracle_connected": self.oracle.is_configured,
            "total_scenarios": len(queue),
            "scanned_ok": scanned_ok,
            "failed_count": len(failed_scenarios),
            "tablekind_stats": tk_list,
            "orphan_count": len(orphan_report),
            "orphan_nodes": orphan_report[:500],
            "holiday_warning_count": len(holiday_report),
            "holiday_warnings": holiday_report[:500],
            "missing_voice_count": len(missing_voice_report),
            "missing_voices": missing_voice_report[:500],
            "golden_summary": {
                "tested_scenarios": len(golden_scenarios),
                "perfect_scenarios": perfect_scenarios,
                "total_ref_forms": total_ref_forms,
                "matched_forms": total_matched_forms,
                "exact_forms": total_exact_forms,
                "oracle_deferred_forms": total_oracle_def_forms,
                "diff_forms": total_diff_forms,
                "overall_match_rate": overall_match_rate,
            },
            "golden_scenarios": golden_scenarios,
            "failed_scenarios": failed_scenarios,
        }

        report_row = ScanReport(
            created_by=actor,
            source_mode=source_mode,
            total_scenarios=len(queue),
            scanned_ok=scanned_ok,
            failed_count=len(failed_scenarios),
            summary_json=json.dumps(summary, ensure_ascii=False),
        )
        db.add(report_row)
        db.commit()
        db.refresh(report_row)

        summary["report_id"] = report_row.id
        summary["created_at"] = report_row.created_at.isoformat()
        summary["created_by"] = report_row.created_by
        return summary

    def get_latest_scan_report(self, db: Session) -> Optional[Dict[str, Any]]:
        row = db.query(ScanReport).order_by(ScanReport.id.desc()).first()
        if not row:
            return None
        data = json.loads(row.summary_json)
        data["report_id"] = row.id
        data["created_at"] = row.created_at.isoformat()
        data["created_by"] = row.created_by
        return data


studio_service = ScenarioStudioService()
