"""WISEPORTAL Oracle DB 11g/12c+ Read-Only Repository.

CRITICAL SAFETY POLICY (Milestone 1):
- Enforces SELECT/WITH-only SQL validation AND `SET TRANSACTION READ ONLY` per session.
- Any attempt to run INSERT/UPDATE/DELETE/DDL/PLSQL raises `ReadOnlyViolationError`.
- Supports isolated Oracle Instant Client Thick mode (11g) and Thin mode (12c+).
- Uses short TTL in-memory caching for heavy master tables to minimize production DB load.
"""
from __future__ import annotations

import re
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import oracledb

from app.config import Settings, get_settings
from app.services.ds_client import ReadOnlyViolationError

_FORBIDDEN_SQL_RE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|EXEC|EXECUTE|BEGIN|DECLARE|CALL)\b",
    re.IGNORECASE,
)

KNOWN_DEVICES_FALLBACK: List[Dict[str, Any]] = [
    {"device_code": 0, "device_desc": "IVR#1", "device_ip": "10.62.130.61", "device_type": 1, "role": "운영", "is_test": False},
    {"device_code": 1, "device_desc": "IVR#2", "device_ip": "10.62.130.62", "device_type": 1, "role": "운영", "is_test": False},
    {"device_code": 2, "device_desc": "IVR#TEST", "device_ip": "10.62.130.63", "device_type": 1, "role": "테스트 전용", "is_test": True},
    {"device_code": 52, "device_desc": "IVR#TTS", "device_ip": "10.62.130.60", "device_type": 99, "role": "DS (배포 서버)", "is_test": False},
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
        self._cache_lock = threading.Lock()
        self._ttl_cache: Dict[str, Tuple[float, Any]] = {}
        self._last_error: Optional[str] = None
        self._version_banner: Optional[str] = None

    @property
    def is_configured(self) -> bool:
        return bool(self.settings.oracle_host and self.settings.oracle_user and self.settings.oracle_password)

    def _cached(self, key: str, ttl_sec: float, loader):
        now = time.monotonic()
        with self._cache_lock:
            hit = self._ttl_cache.get(key)
            if hit and (now - hit[0]) < ttl_sec:
                return hit[1]
        val = loader()
        with self._cache_lock:
            self._ttl_cache[key] = (now, val)
        return val

    def clear_cache(self) -> None:
        with self._cache_lock:
            self._ttl_cache.clear()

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
            rows = self.query("SELECT banner FROM v$version WHERE ROWNUM <= 1")
            banner = str(rows[0].get("banner", "")) if rows else ""
            self._version_banner = banner
            self._last_error = None
            base["connected"] = True
            base["version"] = banner
            return base
        except Exception as exc:
            err_msg = str(exc)
            self._last_error = err_msg
            base["error"] = err_msg
            return base

    # ------------------------------------------------------------------
    # WISEPORTAL Read-Only Master Queries (aligned with live 11.2.0.4 schema)
    # ------------------------------------------------------------------

    def get_sites(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "sites",
            60.0,
            lambda: self.query(
                "SELECT SITE_CODE, CENTER_CODE, SITE_NAME, INBOUND_SCENARIO_CODE, OUTBOUND_SCENARIO_CODE, DEL_YN "
                "FROM MASTER_SITE WHERE NVL(DEL_YN, 0) = 0 ORDER BY SITE_CODE"
            ),
        )

    def get_scenario_groups(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "scenario_groups",
            60.0,
            lambda: self.query(
                "SELECT SCENARIO_GROUP_CODE, SITE_CODE, SCENARIO_GROUP_NAME, DEL_YN "
                "FROM MASTER_SCENARIO_GROUP WHERE NVL(DEL_YN, 0) = 0 ORDER BY SITE_CODE, SCENARIO_GROUP_CODE"
            ),
        )

    def get_scenarios(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "scenarios",
            60.0,
            lambda: self.query(
                """
                SELECT s.SITE_CODE, s.SCENARIO_CODE, s.SCENARIO_GROUP_CODE,
                       s.SCENARIO_NAME, s.SCENARIO_XML_FILE, s.SCENARIO_VXML_FILE,
                       s.DEVICE_CODE, g.SCENARIO_GROUP_NAME, st.SITE_NAME
                FROM MASTER_SCENARIO s
                LEFT JOIN MASTER_SCENARIO_GROUP g
                  ON s.SITE_CODE = g.SITE_CODE AND s.SCENARIO_GROUP_CODE = g.SCENARIO_GROUP_CODE
                LEFT JOIN MASTER_SITE st
                  ON s.SITE_CODE = st.SITE_CODE
                WHERE NVL(s.DEL_YN, 0) = 0
                ORDER BY s.SITE_CODE, s.SCENARIO_GROUP_CODE, s.SCENARIO_CODE
                """
            ),
        )

    def get_scenario_backups(
        self,
        site_code: Optional[int] = None,
        scenario_code: Optional[int] = None,
        limit: int = 300,
    ) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        clauses = ["NVL(DEL_YN, 0) = 0"]
        params: Dict[str, Any] = {"lim": limit}
        if site_code is not None:
            clauses.append("SITE_CODE = :site_code")
            params["site_code"] = site_code
        if scenario_code is not None:
            clauses.append("SCENARIO_CODE = :scenario_code")
            params["scenario_code"] = scenario_code
        where_sql = "WHERE " + " AND ".join(clauses)
        return self.query(
            f"""
            SELECT * FROM (
                SELECT SITE_CODE, SCENARIO_CODE, BACKUP_CODE, BACKUP_NAME,
                       UPDATE_USER, BACKUP_DATETIME, BACKUP_DESC, CLIENT_IP
                FROM MASTER_SCENARIO_BACKUP
                {where_sql}
                ORDER BY BACKUP_DATETIME DESC, BACKUP_CODE DESC
            ) WHERE ROWNUM <= :lim
            """,
            params,
        )

    def get_record_classes(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "record_classes",
            60.0,
            lambda: self.query(
                "SELECT SITE_CODE, RECORD_CLASS_CODE, RECORD_CLASS_NAME, RECORD_CLASS_DIR "
                "FROM MASTER_RECORD_CLASS WHERE NVL(DEL_YN, 0) = 0 ORDER BY SITE_CODE, RECORD_CLASS_CODE"
            ),
        )

    def get_record_files(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "record_files",
            60.0,
            lambda: self.query(
                """
                SELECT f.SITE_CODE, f.RECORD_FILE_CODE, f.RECORD_FILE_KIND,
                       f.RECORD_CLASS_CODE, f.RECORD_FILE_NAME, f.RECORD_FILE_DESC,
                       c.RECORD_CLASS_NAME, c.RECORD_CLASS_DIR, st.SITE_NAME
                FROM MASTER_RECORD_FILE f
                LEFT JOIN MASTER_RECORD_CLASS c
                  ON f.SITE_CODE = c.SITE_CODE AND f.RECORD_CLASS_CODE = c.RECORD_CLASS_CODE
                LEFT JOIN MASTER_SITE st
                  ON f.SITE_CODE = st.SITE_CODE
                WHERE f.RECORD_FILE_KIND = 0
                ORDER BY f.SITE_CODE, f.RECORD_FILE_CODE
                """
            ),
        )

    def get_holiday_years(self) -> List[str]:
        if not self.is_configured:
            return []
        rows = self._cached(
            "holiday_years",
            120.0,
            lambda: self.query(
                "SELECT DISTINCT SUBSTR(HOLIDAY_DATE, 1, 4) AS YR FROM MASTER_HOLIDAY "
                "WHERE LENGTH(HOLIDAY_DATE) >= 4 ORDER BY YR DESC"
            ),
        )
        return [str(r["yr"]) for r in rows if r.get("yr")]

    def get_holidays(self, year: Optional[str] = None) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        if not self.is_configured:
            return [], []
        sites = self.get_sites()
        if year:
            rows = self.query(
                "SELECT HOLIDAY_DATE, SITE_CODE, HOLIDAY_DESC, HOLIDAY_TYPE "
                "FROM MASTER_HOLIDAY WHERE HOLIDAY_DATE LIKE :yr ORDER BY HOLIDAY_DATE, SITE_CODE",
                {"yr": f"{year}%"},
            )
        else:
            rows = self.query(
                "SELECT HOLIDAY_DATE, SITE_CODE, HOLIDAY_DESC, HOLIDAY_TYPE "
                "FROM MASTER_HOLIDAY ORDER BY HOLIDAY_DATE DESC, SITE_CODE"
            )
        return sites, rows

    def get_dnis(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            """
            SELECT d.SITE_CODE, st.SITE_NAME, d.DNIS, d.DNIS_NAME, d.TELEOFFICE_CODE,
                   d.TASK_CODE, d.DIAL_USE_YN, d.CHANNEL_LIMIT
            FROM MASTER_DNIS d
            LEFT JOIN MASTER_SITE st ON d.SITE_CODE = st.SITE_CODE
            WHERE NVL(d.DEL_YN, 0) = 0
            ORDER BY d.SITE_CODE, d.DNIS
            """
        )

    def get_uuis(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []

        def _load():
            uuis = self.query(
                """
                SELECT u.SITE_CODE, st.SITE_NAME, u.UUI_CODE, u.UUI_NAME,
                       u.UUI_STRING, u.UUI_SECTION
                FROM MASTER_UUI u
                LEFT JOIN MASTER_SITE st ON u.SITE_CODE = st.SITE_CODE
                WHERE NVL(u.DEL_YN, 0) = 0
                ORDER BY u.SITE_CODE, u.UUI_CODE
                """
            )
            fields = self.query(
                """
                SELECT SITE_CODE, UUI_CODE, FIELD_ORDER, FIELD_CODE, FIELD_NAME,
                       FIELD_VAL_NAME, FIELD_LEN, FIELD_VAL_KIND, FIELD_DESC
                FROM MASTER_UUI_FIELD
                ORDER BY SITE_CODE, UUI_CODE, FIELD_ORDER
                """
            )
            by_key: Dict[Tuple[int, str], List[Dict[str, Any]]] = {}
            for f in fields:
                key = (int(f["site_code"]), str(f["uui_code"]).strip())
                by_key.setdefault(key, []).append(f)
            for u in uuis:
                key = (int(u["site_code"]), str(u["uui_code"]).strip())
                u["fields"] = by_key.get(key, [])
            return uuis

        return self._cached("uuis", 120.0, _load)

    def get_uui_lookup(self) -> Dict[Tuple[int, str], Dict[str, Any]]:
        """Map (site_code, uui_code) -> {expr, vars} for VXML compiler."""
        if not self.is_configured:
            return {}
        out: Dict[Tuple[int, str], Dict[str, Any]] = {}
        for u in self.get_uuis():
            sc = int(u["site_code"])
            code = str(u["uui_code"]).strip()
            expr = (u.get("uui_string") or "").strip()
            vars_list = [
                str(f["field_val_name"]).strip()
                for f in u.get("fields", [])
                if str(f.get("field_val_kind") or "").upper() == "V" and f.get("field_val_name")
            ]
            out[(sc, code)] = {
                "expr": expr,
                "vars": vars_list,
                "has_fields": bool(u.get("fields")),
                "name": u.get("uui_name", ""),
            }
        return out

    def get_variables(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "variables",
            120.0,
            lambda: self.query(
                """
                SELECT v.SITE_CODE, st.SITE_NAME, v.VARIABLE_NAME, v.VARIABLE_TYPE,
                       v.VARIABLE_LENGTH, v.VARIABLE_DESC, v.GROUP_CODE
                FROM MASTER_VARIABLE v
                LEFT JOIN MASTER_SITE st ON v.SITE_CODE = st.SITE_CODE
                WHERE NVL(v.DEL_YN, 0) = 0
                ORDER BY v.SITE_CODE, v.VARIABLE_NAME
                """
            ),
        )

    def get_variable_names_by_site(self) -> Dict[int, set]:
        if not self.is_configured:
            return {}
        out: Dict[int, set] = {}
        for v in self.get_variables():
            sc = int(v["site_code"])
            name = str(v.get("variable_name") or "").strip()
            if name:
                out.setdefault(sc, set()).add(name)
        return out

    def get_packets(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []

        def _load():
            pkts = self.query(
                """
                SELECT p.SITE_CODE, st.SITE_NAME, p.PACKET_CODE, p.PACKET_NAME,
                       p.SEND_PACKET_STRING, p.COMM_IP, p.COMM_PORT, p.PACKET_SECTION, p.RETURN_CODE
                FROM MASTER_PACKET p
                LEFT JOIN MASTER_SITE st ON p.SITE_CODE = st.SITE_CODE
                WHERE NVL(p.DEL_YN, 0) = 0
                ORDER BY p.SITE_CODE, p.PACKET_CODE
                """
            )
            fields = self.query(
                """
                SELECT SITE_CODE, PACKET_CODE, FIELD_ORDER, FIELD_CODE, FIELD_NAME,
                       FIELD_VAL_NAME, FIELD_LEN, FIELD_VAL_KIND, FIELD_DESC
                FROM MASTER_PACKET_FIELD
                ORDER BY SITE_CODE, PACKET_CODE, FIELD_ORDER
                """
            )
            by_key: Dict[Tuple[int, str], List[Dict[str, Any]]] = {}
            for f in fields:
                key = (int(f["site_code"]), str(f["packet_code"]).strip())
                by_key.setdefault(key, []).append(f)
            for p in pkts:
                key = (int(p["site_code"]), str(p["packet_code"]).strip())
                p["fields"] = by_key.get(key, [])
            return pkts

        return self._cached("packets", 120.0, _load)

    def get_packet_lookup(self) -> Dict[Tuple[int, str], Dict[str, Any]]:
        """Map (site_code, packet_code) -> {expr, vars, ip, port} for VXML compiler."""
        if not self.is_configured:
            return {}
        out: Dict[Tuple[int, str], Dict[str, Any]] = {}
        for p in self.get_packets():
            sc = int(p["site_code"])
            code = str(p["packet_code"]).strip()
            expr = (p.get("send_packet_string") or "").strip()
            vars_list = [
                str(f["field_val_name"]).strip()
                for f in p.get("fields", [])
                if str(f.get("field_val_kind") or "").upper() == "V" and f.get("field_val_name")
            ]
            out[(sc, code)] = {
                "expr": expr,
                "vars": vars_list,
                "ip": (p.get("comm_ip") or "127.0.0.1").strip(),
                "port": str(p.get("comm_port") or "8090").strip(),
                "name": p.get("packet_name", ""),
            }
        return out

    def get_service_codes(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            """
            SELECT sc.SITE_CODE, st.SITE_NAME, sc.SERVICE_CODE, sc.SERVICE_NAME,
                   sc.SERVICE_CODE_TYPE, sc.MONITORING_YN, sc.DUPLE_YN
            FROM MASTER_SERVICE_CODE sc
            LEFT JOIN MASTER_SITE st ON sc.SITE_CODE = st.SITE_CODE
            WHERE NVL(sc.DEL_YN, 0) = 0
            ORDER BY sc.SITE_CODE, sc.SERVICE_CODE
            """
        )

    def get_devices(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return KNOWN_DEVICES_FALLBACK
        rows = self.query(
            "SELECT DEVICE_CODE, DEVICE_DESC, DEVICE_IP, DEVICE_TYPE, LOG_LEVEL, "
            "CPU_CRITICAL, MEMORY_CRITICAL, HDD_CRITICAL "
            "FROM MASTER_DEVICE ORDER BY DEVICE_CODE"
        )
        for r in rows:
            dc = int(r.get("device_code", -1))
            r["is_test"] = dc == 2
            r["role"] = "테스트 전용" if dc == 2 else ("DS (배포 서버)" if dc == 52 else "운영")
        return rows or KNOWN_DEVICES_FALLBACK

    def get_db_history(self, limit: int = 250) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self.query(
            """
            SELECT * FROM (
                SELECT SITE_CODE, HISTORY_CODE, HISTORY_USERID, HISTORY_DATETIME,
                       HISTORY_DBEXEKIND, HISTORY_TABLENAME, HISTORY_DESC
                FROM DATA_DB_HISTORY
                ORDER BY HISTORY_DATETIME DESC, HISTORY_CODE DESC
            ) WHERE ROWNUM <= :lim
            """,
            {"lim": limit},
        )


oracle_repo = OracleReadOnlyRepository()
