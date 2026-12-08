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
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.local_db import ScanReport
from app.db.oracle_repo import OracleReadOnlyRepository, oracle_repo
from app.services.ds_client import DsClient
from app.services.vxml_compiler import compare_vxml_golden, compile_scenario_to_vxml
from app.services.xml_parser import TABLEKIND_CATALOG, ParsedScenario, parse_scenario_xml
from app.services.xml_serializer import preview_scenario_edits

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
                    if site_code is None or r_site == site_code or c_int not in by_code:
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

    def load_scenario(
        self,
        site_code: int,
        scenario_code: int,
        force_refresh: bool = False,
        server_code: Optional[int] = None,
    ) -> Dict[str, Any]:
        xml_res = self.ds.download_scenario_xml(
            site_code, scenario_code, server_code=server_code, force_refresh=force_refresh
        )
        vxml_res = None
        vxml_err = None
        try:
            vxml_res = self.ds.download_scenario_vxml(
                site_code, scenario_code, server_code=server_code, force_refresh=force_refresh
            )
        except Exception as exc:
            vxml_err = str(exc)

        by_code, by_path = self._build_voice_maps(site_code=site_code)
        parsed = parse_scenario_xml(
            xml_res.body,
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
            from app.services.xml_parser import decode_wise_xml

            ref_vxml_text, _ = decode_wise_xml(vxml_res.body)
            golden = compare_vxml_golden(
                site_code=site_code,
                scenario_code=scenario_code,
                reference_vxml_bytes=vxml_res.body,
                compiled_vxml_text=compiled_vxml,
                oracle_connected=self.oracle.is_configured,
            ).to_dict()

        data = parsed.to_dict(include_raw=False)
        data["from_cache"] = xml_res.from_cache
        data["xml_size"] = len(xml_res.body)
        data["vxml_size"] = len(vxml_res.body) if vxml_res else 0
        data["vxml_error"] = vxml_err
        data["compiled_forms"] = forms_map
        data["golden"] = golden
        data["raw_xml"] = parsed.raw_xml
        data["compiled_vxml"] = compiled_vxml
        data["reference_vxml"] = ref_vxml_text
        data["server_code"] = self.settings.ds_default_server_code if server_code is None else server_code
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
    ) -> Dict[str, Any]:
        """Pure in-memory lossless XML serialization + VXML compilation + diff preview (ZERO writes)."""
        xml_res = self.ds.download_scenario_xml(
            site_code, scenario_code, server_code=server_code, force_refresh=False
        )
        vxml_bytes: Optional[bytes] = None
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
            original_xml_bytes=xml_res.body,
            edited_graph=edited_graph,
            original_vxml_bytes=vxml_bytes,
            uui_resolver=uui_res,
            packet_resolver=pkt_res,
            known_vars=known_vars,
            voice_script_map=by_code,
            voice_path_map=by_path,
            oracle_connected=self.oracle.is_configured,
        )

    def get_scenario_tree(self, search: str = "") -> Dict[str, Any]:
        """Return Site -> Group -> Scenario tree + optional deep search across cached XMLs."""
        q = search.strip().lower()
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

        if oracle_scenarios:
            for row in oracle_scenarios:
                sc_site = int(row.get("site_code") or 0)
                sc_code = int(row.get("scenario_code") or 0)
                grp_code = int(row.get("scenario_group_code") or 0)
                site_name = row.get("site_name") or f"Site #{sc_site}"
                grp_name = row.get("scenario_group_name") or f"Group #{grp_code}"
                sce_name = row.get("scenario_name") or f"{sc_site}-{sc_code}"

                ok, reasons = _matches_deep(sc_site, sc_code, f"{site_name} {grp_name} {sce_name}")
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
                        "cached": (sc_site, sc_code) in cached_files,
                        "match_reasons": reasons,
                    }
                )
        else:
            # Build tree from live DS cache files
            for sc_site, sc_code, fpath in self._list_cached_scenario_pairs():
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

                ok, reasons = _matches_deep(sc_site, sc_code, f"{title} {memo_hint}")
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
                        "scenario_name": memo_hint or f"시나리오 {sc_site}-{sc_code}",
                        "node_count": node_cnt,
                        "warning_count": warn_cnt,
                        "cached": True,
                        "match_reasons": reasons,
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

    def build_voice_catalog_and_usage(self, search: str = "") -> Dict[str, Any]:
        """Build searchable voice catalog + reverse lookup from cached scenarios."""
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

        items: List[Dict[str, Any]] = []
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
                        items.append(
                            {
                                "site_code": r.get("site_code"),
                                "site_name": r.get("site_name") or (f"Site {r.get('site_code')}" if r.get("site_code") is not None else ""),
                                "record_file_code": r.get("record_file_code"),
                                "file_path": full_path,
                                "record_dir": rdir,
                                "file_name": fname,
                                "class_name": r.get("record_class_name") or rdir,
                                "script_text": script,
                                "usage_count": len(usages),
                                "usages": usages,
                                "source": "oracle",
                            }
                        )
            except Exception:
                pass

        if not items:
            for key in sorted(discovered_from_xml.keys()):
                rec = dict(discovered_from_xml[key])
                usages = usage_map.get(key, [])
                rec["usage_count"] = len(usages)
                rec["usages"] = usages
                items.append(rec)

        if q:
            items = [
                it
                for it in items
                if q in (it.get("file_path") or "").lower()
                or q in (it.get("file_name") or "").lower()
                or q in (it.get("script_text") or "").lower()
                or q in str(it.get("record_file_code") or "").lower()
                or q in (it.get("class_name") or "").lower()
            ]

        return {
            "source_mode": source_mode,
            "total": len(items),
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
