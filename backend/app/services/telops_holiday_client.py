"""Pluggable localhost REST client for TelOps (CallInfraPortal) Genesys Holiday internal API.

When `TELOPS_INTERNAL_BASE_URL` is blank, operates in automatic `NoOp` mode so
WISE IVR Studio remains fully operable standalone without TelOps connectivity.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

from app.config import Settings, get_settings


class TelOpsClientError(RuntimeError):
    """Raised when a TelOps internal API call fails."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class TelOpsNotConfiguredError(TelOpsClientError):
    """Raised when write operations are attempted while TelOps client is in NoOp mode."""

    def __init__(self, message: str = "TELOPS_INTERNAL_BASE_URL이 설정되지 않아 NoOp 모드입니다."):
        super().__init__(message, status_code=503)


class TelOpsHolidayClient:
    def __init__(self, settings: Optional[Settings] = None):
        self._settings = settings

    @property
    def settings(self) -> Settings:
        return self._settings or get_settings()

    @property
    def base_url(self) -> str:
        return (self.settings.telops_internal_base_url or "").strip().rstrip("/")

    @property
    def is_configured(self) -> bool:
        return bool(self.base_url)

    def _request_json(
        self,
        method: str,
        path: str,
        payload: Optional[Dict[str, Any]] = None,
        actor: str = "wise-studio",
        timeout: Optional[int] = None,
    ) -> Any:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()

        url = f"{self.base_url}{path}"
        headers = {
            "Accept": "application/json",
            "X-Internal-Api-Key": (self.settings.telops_internal_api_key or "").strip(),
            "X-Actor": (actor or "wise-studio").strip()[:60],
        }
        data: Optional[bytes] = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"

        req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        eff_timeout = timeout or max(3, int(self.settings.telops_timeout_seconds or 15))
        try:
            with urllib.request.urlopen(req, timeout=eff_timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            msg = f"TelOps 내부 API 오류 (HTTP {exc.code})"
            try:
                parsed = json.loads(body)
                if isinstance(parsed, dict):
                    msg = str(parsed.get("message") or parsed.get("detail") or parsed.get("error") or msg)
            except Exception:
                if body.strip():
                    msg = f"{msg}: {body.strip()[:240]}"
            raise TelOpsClientError(msg, status_code=exc.code) from exc
        except urllib.error.URLError as exc:
            raise TelOpsClientError(f"TelOps 서버({self.base_url}) 연결 실패: {exc.reason}", status_code=503) from exc
        except Exception as exc:
            raise TelOpsClientError(f"TelOps 통신 오류: {exc}", status_code=502) from exc

    def ping(self) -> Dict[str, Any]:
        if not self.is_configured:
            return {
                "configured": False,
                "noop": True,
                "reachable": False,
                "base_url": "",
                "message": "NoOp 모드 (TELOPS_INTERNAL_BASE_URL 미설정)",
            }
        try:
            res = self._request_json("GET", "/api/internal/centers?ap_only=false", timeout=4)
            return {
                "configured": True,
                "noop": False,
                "reachable": True,
                "base_url": self.base_url,
                "center_count": int(res.get("totalCount") or 0),
                "ap_center_count": int(res.get("apCount") or 0),
                "message": "연결됨",
            }
        except TelOpsClientError as exc:
            return {
                "configured": True,
                "noop": False,
                "reachable": False,
                "base_url": self.base_url,
                "message": str(exc),
            }

    def list_centers(self, ap_only: bool = False, actor: str = "wise-studio") -> Dict[str, Any]:
        if not self.is_configured:
            return {"noop": True, "total_count": 0, "ap_count": 0, "centers": []}
        qs = "true" if ap_only else "false"
        raw = self._request_json("GET", f"/api/internal/centers?ap_only={qs}", actor=actor)
        centers = [
            {
                "center_code": c.get("centerCode") or "",
                "center_name": c.get("centerName") or "",
                "location": c.get("location") or "",
                "has_ap": bool(c.get("hasAp")),
                "ap_url": c.get("apUrl") or "",
                "ap_enabled": bool(c.get("apEnabled")),
                "use_ivr": bool(c.get("useIvr")),
                "in_dial_plan": bool(c.get("inDialPlan")),
                "note": c.get("note") or "",
            }
            for c in (raw.get("centers") or [])
        ]
        return {
            "noop": False,
            "total_count": int(raw.get("totalCount") or len(centers)),
            "ap_count": int(raw.get("apCount") or 0),
            "centers": centers,
        }

    def list_stat_tables(self, actor: str = "wise-studio") -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        raw = self._request_json("GET", "/api/internal/genesys/stat-tables", actor=actor)
        if not isinstance(raw, list):
            return []
        return [
            {
                "dbid": int(t.get("dbid") or 0),
                "name": t.get("name") or "",
                "type": t.get("type") or "",
                "state": t.get("state") or "",
                "stat_day_count": int(t.get("statDayCount") or 0),
                "stat_day_dbids": list(t.get("statDayDbids") or []),
            }
            for t in raw
        ]

    @staticmethod
    def _norm_stat_day_detail(d: Dict[str, Any]) -> Dict[str, Any]:
        linked = list(d.get("linkedTables") or [])
        return {
            "dbid": int(d.get("dbid") or 0),
            "name": d.get("name") or "",
            "date": d.get("date") or "",
            "formatted_date": d.get("formattedDate") or "",
            "desc": d.get("desc") or "",
            "state": d.get("state") or "",
            "enabled": bool(d.get("enabled", (d.get("state") or "") != "CFGDisabled")),
            "start_time": int(d.get("startTime") or 0),
            "end_time": int(d.get("endTime") or 0),
            "is_day_of_week": bool(d.get("isDayOfWeek")),
            "studio_managed": bool(d.get("studioManaged")),
            "linked_table_count": int(d.get("linkedTableCount") if d.get("linkedTableCount") is not None else len(linked)),
            "linked_tables": linked,
        }

    def list_stat_days(self, year: str = "all", actor: str = "wise-studio") -> Dict[str, Any]:
        norm_year = (year or "all").strip()
        if not self.is_configured:
            return {
                "connected": False,
                "noop": True,
                "year": norm_year,
                "total_count": 0,
                "available_years": [],
                "items": [],
                "message": "TELOPS_INTERNAL_BASE_URL 미설정 (NoOp 모드)",
            }
        q = urllib.parse.urlencode({"year": norm_year})
        raw = self._request_json("GET", f"/api/internal/genesys/stat-days?{q}", actor=actor)
        items = [self._norm_stat_day_detail(d) for d in (raw.get("items") or [])]
        return {
            "connected": bool(raw.get("connected")),
            "noop": False,
            "year": raw.get("year") or norm_year,
            "total_count": int(raw.get("totalCount") if raw.get("totalCount") is not None else len(items)),
            "available_years": list(raw.get("availableYears") or []),
            "items": items,
            "message": raw.get("message") or "",
        }

    def create_stat_day(
        self,
        date: str,
        desc: str = "",
        name: str = "",
        enabled: bool = True,
        actor: str = "wise-studio",
    ) -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        payload = {
            "date": date,
            "desc": desc or "",
            "name": name or "",
            "enabled": bool(enabled),
        }
        raw = self._request_json("POST", "/api/internal/genesys/stat-days", payload=payload, actor=actor, timeout=30)
        return self._norm_stat_day_detail(raw)

    def update_stat_day(
        self,
        dbid: int,
        date: Optional[str] = None,
        desc: Optional[str] = None,
        name: Optional[str] = None,
        enabled: Optional[bool] = None,
        actor: str = "wise-studio",
    ) -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        payload: Dict[str, Any] = {}
        if date is not None:
            payload["date"] = date
        if desc is not None:
            payload["desc"] = desc
        if name is not None:
            payload["name"] = name
        if enabled is not None:
            payload["enabled"] = bool(enabled)
        raw = self._request_json("PUT", f"/api/internal/genesys/stat-days/{int(dbid)}", payload=payload, actor=actor, timeout=30)
        return self._norm_stat_day_detail(raw)

    def delete_stat_day(self, dbid: int, actor: str = "wise-studio") -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        raw = self._request_json("DELETE", f"/api/internal/genesys/stat-days/{int(dbid)}", actor=actor, timeout=30)
        return {
            "ok": bool(raw.get("ok")),
            "dbid": int(raw.get("dbid") or dbid),
            "name": raw.get("name") or "",
            "detached_tables": list(raw.get("detachedTables") or []),
            "message": raw.get("message") or "",
        }

    def get_holidays(self, year: str = "all", actor: str = "wise-studio") -> Dict[str, Any]:
        norm_year = (year or "all").strip()
        if not self.is_configured:
            return {
                "connected": False,
                "noop": True,
                "year": norm_year,
                "available_years": [],
                "tables": [],
                "all_stat_days": [],
                "stat_table_names": [],
                "message": "TELOPS_INTERNAL_BASE_URL 미설정 (NoOp 모드)",
            }
        q = urllib.parse.urlencode({"year": norm_year})
        raw = self._request_json("GET", f"/api/internal/genesys/holidays?{q}", actor=actor)

        def _norm_day(d: Dict[str, Any]) -> Dict[str, Any]:
            return {
                "dbid": int(d.get("dbid") or 0),
                "name": d.get("name") or "",
                "date": d.get("date") or "",
                "formatted_date": d.get("formattedDate") or "",
                "desc": d.get("desc") or "",
                "state": d.get("state") or "",
                "start_time": int(d.get("startTime") or 0),
                "end_time": int(d.get("endTime") or 0),
                "is_day_of_week": bool(d.get("isDayOfWeek")),
            }

        tables = [
            {
                "table_name": t.get("tableName") or "",
                "table_dbid": int(t.get("tableDbid") or 0),
                "table_type": t.get("tableType") or "",
                "table_state": t.get("tableState") or "",
                "days": [_norm_day(d) for d in (t.get("days") or [])],
            }
            for t in (raw.get("tables") or [])
        ]
        return {
            "connected": bool(raw.get("connected")),
            "noop": False,
            "year": raw.get("year") or norm_year,
            "available_years": list(raw.get("availableYears") or []),
            "tables": tables,
            "all_stat_days": [_norm_day(d) for d in (raw.get("allStatDays") or [])],
            "stat_table_names": list(raw.get("statTableNames") or []),
            "message": raw.get("message") or "",
        }

    def sync_holidays(
        self,
        items: List[Dict[str, Any]],
        memo: str = "",
        actor: str = "wise-studio",
    ) -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        payload = {
            "items": [
                {
                    "date": it["date"],
                    "name": it.get("name", ""),
                    "enabled_stat_tables": list(it.get("enabled_stat_tables") or []),
                    "disabled_stat_tables": list(it.get("disabled_stat_tables") or []),
                    "auto_create_missing_tables": bool(it.get("auto_create_missing_tables", True)),
                }
                for it in items
            ],
            "memo": memo or "",
        }
        raw = self._request_json("POST", "/api/internal/genesys/holidays/sync", payload=payload, actor=actor, timeout=60)
        results = [
            {
                "date": r.get("date") or "",
                "table_name": r.get("tableName") or "",
                "action": r.get("action") or "",
                "status": r.get("status") or "FAILED",
                "created_table": bool(r.get("createdTable")),
                "stat_day_dbid": r.get("statDayDbid"),
                "stat_day_name": r.get("statDayName") or "",
                "message": r.get("message") or "",
            }
            for r in (raw.get("results") or [])
        ]
        return {
            "ok": bool(raw.get("ok")),
            "partial": bool(raw.get("partial")),
            "total": int(raw.get("total") or len(results)),
            "succeeded": int(raw.get("succeeded") or 0),
            "skipped": int(raw.get("skipped") or 0),
            "failed": int(raw.get("failed") or 0),
            "results": results,
        }

    def get_cleanup_config(self, actor: str = "wise-studio") -> Dict[str, Any]:
        if not self.is_configured:
            return {
                "noop": True,
                "enabled": False,
                "retention_days": 365,
                "last_run_at": "",
                "last_run_status": "",
                "last_deleted_count": 0,
                "last_message": "NoOp 모드",
            }
        raw = self._request_json("GET", "/api/internal/genesys/holidays/cleanup/config", actor=actor)
        return {
            "noop": False,
            "enabled": bool(raw.get("enabled")),
            "retention_days": int(raw.get("retentionDays") or 365),
            "last_run_at": raw.get("lastRunAt") or "",
            "last_run_status": raw.get("lastRunStatus") or "",
            "last_deleted_count": int(raw.get("lastDeletedCount") or 0),
            "last_message": raw.get("lastMessage") or "",
        }

    def save_cleanup_config(
        self,
        enabled: bool,
        retention_days: int,
        actor: str = "wise-studio",
    ) -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        raw = self._request_json(
            "PUT",
            "/api/internal/genesys/holidays/cleanup/config",
            payload={"enabled": bool(enabled), "retention_days": int(retention_days)},
            actor=actor,
        )
        return {
            "noop": False,
            "enabled": bool(raw.get("enabled")),
            "retention_days": int(raw.get("retentionDays") or retention_days),
            "last_run_at": raw.get("lastRunAt") or "",
            "last_run_status": raw.get("lastRunStatus") or "",
            "last_deleted_count": int(raw.get("lastDeletedCount") or 0),
            "last_message": raw.get("lastMessage") or "",
        }

    def execute_cleanup(
        self,
        older_than_days: Optional[int],
        dry_run: bool = True,
        actor: str = "wise-studio",
    ) -> Dict[str, Any]:
        if not self.is_configured:
            raise TelOpsNotConfiguredError()
        raw = self._request_json(
            "POST",
            "/api/internal/genesys/holidays/cleanup/execute",
            payload={"older_than_days": older_than_days, "dry_run": bool(dry_run)},
            actor=actor,
            timeout=60,
        )
        return {
            "dry_run": bool(raw.get("dryRun")),
            "older_than_days": int(raw.get("olderThanDays") or (older_than_days or 365)),
            "cutoff_date": raw.get("cutoffDate") or "",
            "candidate_count": int(raw.get("candidateCount") or 0),
            "detached_table_count": int(raw.get("detachedTableCount") or 0),
            "deleted_day_count": int(raw.get("deletedDayCount") or 0),
            "failed_count": int(raw.get("failedCount") or 0),
            "candidates": [
                {
                    "dbid": int(c.get("dbid") or 0),
                    "name": c.get("name") or "",
                    "date": c.get("date") or "",
                    "formatted_date": c.get("formattedDate") or "",
                    "linked_tables": list(c.get("linkedTables") or []),
                }
                for c in (raw.get("candidates") or [])
            ],
            "errors": list(raw.get("errors") or []),
        }


telops_holiday_client = TelOpsHolidayClient()
