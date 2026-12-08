"""WISEPORTAL Oracle DB Read-Only Repository.

CRITICAL SAFETY POLICY (Milestone 1):
- Enforces SELECT/WITH-only SQL validation at the repository layer.
- Any attempt to run INSERT/UPDATE/DELETE/DDL/PLSQL raises `ReadOnlyViolationError`.
- Gracefully reports `UNCONFIGURED` when `ORACLE_PASSWORD` is empty so the studio
  can operate smoothly on DS live/cached data until DB credentials are configured.
"""
from __future__ import annotations

import re
import threading
from typing import Any, Dict, List, Optional, Tuple

import oracledb

from app.config import Settings, get_settings
from app.services.ds_client import ReadOnlyViolationError

_FORBIDDEN_SQL_RE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|EXEC|EXECUTE|BEGIN|DECLARE|CALL)\b",
    re.IGNORECASE,
)

# Fallback known MASTER_DEVICE list from verified WISEPORTAL spec (Section 4.1)
KNOWN_DEVICES_FALLBACK: List[Dict[str, Any]] = [
    {"device_code": 0, "device_name": "IVR#1", "device_ip": "10.62.130.61", "role": "운영", "is_test": False},
    {"device_code": 1, "device_name": "IVR#2", "device_ip": "10.62.130.62", "role": "운영", "is_test": False},
    {"device_code": 2, "device_name": "IVR#TEST", "device_ip": "10.62.130.63", "role": "테스트 전용", "is_test": True},
    {"device_code": 52, "device_name": "IVR#TTS", "device_ip": "10.62.130.60", "role": "DS (배포 서버)", "is_test": False},
]


def assert_select_only(sql: str) -> None:
    stripped = sql.strip().lstrip("(").strip()
    upper = stripped.upper()
    if not (upper.startswith("SELECT") or upper.startswith("WITH")):
        raise ReadOnlyViolationError(f"Only SELECT queries are permitted in Read-Only mode: {stripped[:40]}")
    if _FORBIDDEN_SQL_RE.search(stripped):
        raise ReadOnlyViolationError("Forbidden DML/DDL keyword detected in SQL query.")


class OracleReadOnlyRepository:
    def __init__(self, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()
        self._thick_initialized = False
        self._lock = threading.Lock()
        self._last_error: Optional[str] = None
        self._version_banner: Optional[str] = None

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.oracle_host and self.settings.oracle_user and self.settings.oracle_password)

    def _ensure_client_mode(self) -> str:
        if self.settings.oracle_instant_client_dir:
            with self._lock:
                if not self._thick_initialized:
                    oracledb.init_oracle_client(lib_dir=self.settings.oracle_instant_client_dir)
                    self._thick_initialized = True
            return "thick"
        return "thin"

    def _connect(self) -> oracledb.Connection:
        if not self.is_configured:
            raise RuntimeError("ORACLE_PASSWORD is not configured in backend/.env")
        self._ensure_client_mode()
        dsn = oracledb.makedsn(
            self.settings.oracle_host,
            self.settings.oracle_port,
            service_name=self.settings.oracle_service_name,
        )
        conn = oracledb.connect(
            user=self.settings.oracle_user,
            password=self.settings.oracle_password,
            dsn=dsn,
        )
        # Force read-only transaction at the Oracle session level too!
        with conn.cursor() as cur:
            cur.execute("SET TRANSACTION READ ONLY")
        return conn

    def query(self, sql: str, params: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        assert_select_only(sql)
        if not self.is_configured:
            return []
        conn = self._connect()
        try:
            with conn.cursor() as cur:
                cur.execute(sql, params or {})
                cols = [d[0].lower() for d in cur.description]
                rows = cur.fetchall()
                return [dict(zip(cols, row)) for row in rows]
        finally:
            conn.close()

    def status(self) -> Dict[str, Any]:
        base = {
            "host": f"{self.settings.oracle_host}:{self.settings.oracle_port}",
            "service_name": self.settings.oracle_service_name,
            "user": self.settings.oracle_user,
            "charset": self.settings.oracle_charset,
            "configured": self.is_configured,
            "connected": False,
            "mode": "unconfigured" if not self.is_configured else ("thick" if self.settings.oracle_instant_client_dir else "thin"),
            "version": self._version_banner,
            "error": None,
        }
        if not self.is_configured:
            base["error"] = "ORACLE_PASSWORD 미설정 (DS 실시간/캐시 모드로 정상 동작 중)"
            return base
        try:
            rows = self.query("SELECT banner FROM v$version WHERE ROWNUM <= 2")
            banner = " | ".join(str(r.get("banner", "")) for r in rows if r.get("banner"))
            self._version_banner = banner
            self._last_error = None
            base["connected"] = True
            base["version"] = banner
            return base
        except Exception as exc:
            err_msg = str(exc)
            self._last_error = err_msg
            base["error"] = err_msg
            if "DPY-3010" in err_msg or "11.2" in err_msg or "not supported in python-oracledb thin mode" in err_msg:
                base["hint"] = "Oracle 11g 감지: ORACLE_INSTANT_CLIENT_DIR 설정 후 Thick 모드 활성화 필요"
            return base

    # ------------------------------------------------------------------
    # WISEPORTAL Read-Only Master Queries
    # ------------------------------------------------------------------

    def get_sites(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_SITE ORDER BY SITE_CODE")

    def get_scenario_groups(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_SCENARIO_GROUP ORDER BY SITE_CODE, SCENARIO_GROUP_CODE")

    def get_scenarios(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            """
            SELECT s.*, g.SCENARIO_GROUP_NAME, st.SITE_NAME
            FROM MASTER_SCENARIO s
            LEFT JOIN MASTER_SCENARIO_GROUP g
              ON s.SITE_CODE = g.SITE_CODE AND s.SCENARIO_GROUP_CODE = g.SCENARIO_GROUP_CODE
            LEFT JOIN MASTER_SITE st
              ON s.SITE_CODE = st.SITE_CODE
            ORDER BY s.SITE_CODE, s.SCENARIO_CODE
            """
        )

    def get_scenario_backups(
        self,
        site_code: Optional[int] = None,
        scenario_code: Optional[int] = None,
        limit: int = 200,
    ) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        clauses = []
        params: Dict[str, Any] = {"lim": limit}
        if site_code is not None:
            clauses.append("SITE_CODE = :site_code")
            params["site_code"] = site_code
        if scenario_code is not None:
            clauses.append("SCENARIO_CODE = :scenario_code")
            params["scenario_code"] = scenario_code
        where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        return self.query(
            f"SELECT * FROM (SELECT * FROM MASTER_SCENARIO_BACKUP {where_sql} ORDER BY 1 DESC) WHERE ROWNUM <= :lim",
            params,
        )

    def get_record_classes(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_RECORD_CLASS ORDER BY RECORD_CLASS_CODE")

    def get_record_files(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            """
            SELECT f.*, c.RECORD_CLASS_NAME, c.RECORD_CLASS_DIR
            FROM MASTER_RECORD_FILE f
            LEFT JOIN MASTER_RECORD_CLASS c ON f.RECORD_CLASS_CODE = c.RECORD_CLASS_CODE
            WHERE f.RECORD_FILE_KIND = 0
            ORDER BY f.RECORD_FILE_CODE
            """
        )

    def get_holidays(self, year: Optional[str] = None) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        if not self.is_configured:
            return [], []
        sites = self.get_sites()
        if year:
            rows = self.query(
                "SELECT * FROM MASTER_HOLIDAY WHERE HOLIDAY_DATE LIKE :yr ORDER BY HOLIDAY_DATE, SITE_CODE",
                {"yr": f"{year}%"},
            )
        else:
            rows = self.query("SELECT * FROM MASTER_HOLIDAY ORDER BY HOLIDAY_DATE DESC, SITE_CODE")
        return sites, rows

    def get_dnis(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_DNIS ORDER BY 1")

    def get_uuis(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        uuis = self.query("SELECT * FROM MASTER_UUI ORDER BY 1")
        fields = self.query("SELECT * FROM MASTER_UUI_FIELD ORDER BY 1, FIELD_ORDER")
        by_uui: Dict[Any, List[Dict[str, Any]]] = {}
        for f in fields:
            key = f.get("uui_code") or f.get("pop_code") or next(iter(f.values()), None)
            by_uui.setdefault(key, []).append(f)
        for u in uuis:
            key = u.get("uui_code") or u.get("pop_code") or next(iter(u.values()), None)
            u["fields"] = by_uui.get(key, [])
        return uuis

    def get_variables(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_VARIABLE ORDER BY 1")

    def get_packets(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        pkts = self.query("SELECT * FROM MASTER_PACKET ORDER BY 1")
        fields = self.query("SELECT * FROM MASTER_PACKET_FIELD ORDER BY 1, FIELD_ORDER")
        by_pkt: Dict[Any, List[Dict[str, Any]]] = {}
        for f in fields:
            key = f.get("packet_code") or next(iter(f.values()), None)
            by_pkt.setdefault(key, []).append(f)
        for p in pkts:
            key = p.get("packet_code") or next(iter(p.values()), None)
            p["fields"] = by_pkt.get(key, [])
        return pkts

    def get_service_codes(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query("SELECT * FROM MASTER_SERVICE_CODE ORDER BY 1")

    def get_devices(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return KNOWN_DEVICES_FALLBACK
        rows = self.query("SELECT * FROM MASTER_DEVICE ORDER BY DEVICE_CODE")
        return rows or KNOWN_DEVICES_FALLBACK

    def get_db_history(self, limit: int = 200) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            "SELECT * FROM (SELECT * FROM DATA_DB_HISTORY ORDER BY 1 DESC) WHERE ROWNUM <= :lim",
            {"lim": limit},
        )


oracle_repo = OracleReadOnlyRepository()
