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


def truncate_cp949(text: Optional[str], max_bytes: int) -> str:
    """Safely truncate text to fit Oracle KO16MSWIN949 VARCHAR2(N BYTE) without splitting multibyte Hangul."""
    s = text or ""
    if max_bytes <= 0 or not s:
        return ""
    if len(s.encode("cp949", errors="replace")) <= max_bytes:
        return s
    out: List[str] = []
    used = 0
    for ch in s:
        b_len = len(ch.encode("cp949", errors="replace"))
        if used + b_len > max_bytes:
            break
        out.append(ch)
        used += b_len
    return "".join(out)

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
            15.0,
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
            15.0,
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
            15.0,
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
            15.0,
            lambda: self.query(
                "SELECT SITE_CODE, RECORD_CLASS_CODE, RECORD_CLASS_NAME, RECORD_CLASS_DIR "
                "FROM MASTER_RECORD_CLASS WHERE NVL(DEL_YN, 0) = 0 ORDER BY SITE_CODE, RECORD_CLASS_CODE"
            ),
        )

    def get_record_classes(self) -> List[Dict[str, Any]]:
        """Return all active Oracle MASTER_RECORD_CLASS folders (including empty ones with 0 files)."""
        if not self.is_configured:
            return []
        return self._cached(
            "record_classes",
            30.0,
            lambda: self.query(
                """
                SELECT c.SITE_CODE, c.RECORD_CLASS_CODE, c.RECORD_CLASS_NAME,
                       c.RECORD_CLASS_DIR, st.SITE_NAME
                FROM MASTER_RECORD_CLASS c
                LEFT JOIN MASTER_SITE st ON c.SITE_CODE = st.SITE_CODE
                WHERE NVL(c.DEL_YN, 0) = 0
                ORDER BY c.SITE_CODE, c.RECORD_CLASS_DIR
                """
            ),
        )

    def get_record_files(self) -> List[Dict[str, Any]]:
        if not self.is_configured:
            return []
        return self._cached(
            "record_files",
            15.0,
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
            30.0,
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

        return self._cached("uuis", 30.0, _load)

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
            30.0,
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

        return self._cached("packets", 30.0, _load)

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

    def get_recent_scenario_change_timestamps(self, days: int = 30) -> Dict[Tuple[int, int], float]:
        """Return latest Oracle modification epoch per (site_code, scenario_code) from DATA_DB_HISTORY & backups.

        Used to automatically detect scenarios edited in the legacy WISEPORTAL desktop editor
        so disk caches for reverse voice lookup and tree deep-search stay in sync.
        """
        if not self.is_configured:
            return {}

        def _load() -> Dict[Tuple[int, int], float]:
            latest: Dict[Tuple[int, int], float] = {}
            re_sce_sql = re.compile(r"SCENARIO_CODE\s*=\s*(\d+)", re.IGNORECASE)
            re_studio = re.compile(r"MASTER_SCENARIO\s+(\d+)-(\d+)", re.IGNORECASE)

            try:
                hist_rows = self.query(
                    """
                    SELECT SITE_CODE, HISTORY_DATETIME, HISTORY_DESC
                    FROM DATA_DB_HISTORY
                    WHERE HISTORY_TABLENAME = 'MASTER_SCENARIO'
                      AND HISTORY_DATETIME >= SYSDATE - :days
                    """,
                    {"days": int(days)},
                )
                for r in hist_rows:
                    dt = r.get("history_datetime")
                    if not hasattr(dt, "timestamp"):
                        continue
                    ts = float(dt.timestamp())
                    desc = str(r.get("history_desc") or "")
                    pair: Optional[Tuple[int, int]] = None
                    m1 = re_sce_sql.search(desc)
                    if m1 and r.get("site_code") is not None:
                        pair = (int(r["site_code"]), int(m1.group(1)))
                    else:
                        m2 = re_studio.search(desc)
                        if m2:
                            pair = (int(m2.group(1)), int(m2.group(2)))
                    if pair and (pair not in latest or ts > latest[pair]):
                        latest[pair] = ts
            except Exception:
                pass

            try:
                bkp_rows = self.query(
                    """
                    SELECT SITE_CODE, SCENARIO_CODE, MAX(BACKUP_DATETIME) AS LAST_DT
                    FROM MASTER_SCENARIO_BACKUP
                    WHERE NVL(DEL_YN, 0) = 0
                      AND BACKUP_DATETIME >= SYSDATE - :days
                    GROUP BY SITE_CODE, SCENARIO_CODE
                    """,
                    {"days": int(days)},
                )
                for r in bkp_rows:
                    dt = r.get("last_dt")
                    if not hasattr(dt, "timestamp"):
                        continue
                    if r.get("site_code") is None or r.get("scenario_code") is None:
                        continue
                    pair = (int(r["site_code"]), int(r["scenario_code"]))
                    ts = float(dt.timestamp())
                    if pair not in latest or ts > latest[pair]:
                        latest[pair] = ts
            except Exception:
                pass

            return latest

        return self._cached(f"recent_scenario_changes_{days}", 10.0, _load)

    def get_latest_voice_change_timestamp(self, days: int = 30) -> Optional[float]:
        """Return latest Oracle timestamp when MASTER_RECORD_FILE or MASTER_RECORD_CLASS changed."""
        if not self.is_configured:
            return None

        def _load() -> Optional[float]:
            try:
                rows = self.query(
                    """
                    SELECT MAX(HISTORY_DATETIME) AS LAST_DT
                    FROM DATA_DB_HISTORY
                    WHERE HISTORY_TABLENAME IN ('MASTER_RECORD_FILE', 'MASTER_RECORD_CLASS')
                      AND HISTORY_DATETIME >= SYSDATE - :days
                    """,
                    {"days": int(days)},
                )
                if rows and hasattr(rows[0].get("last_dt"), "timestamp"):
                    return float(rows[0]["last_dt"].timestamp())
            except Exception:
                pass
            return None

        return self._cached(f"latest_voice_change_{days}", 10.0, _load)

    # ------------------------------------------------------------------
    # Stage 3 Strictly Guarded & Audited Oracle Write Operations
    # (Blocked by ReadOnlyViolationError unless WISE_READ_ONLY=false AND
    #  WISE_ORACLE_WRITE_ENABLED=true)
    # ------------------------------------------------------------------

    def _connect_rw(self) -> oracledb.Connection:
        from app.services.runtime_mode import effective_deploy_state

        st = effective_deploy_state(self.settings)
        if self.settings.wise_read_only:
            raise ReadOnlyViolationError(
                "WISE_READ_ONLY=true: 읽기 전용 안전 잠금 상태에서는 Oracle DB 쓰기가 차단됩니다."
            )
        if st["test_mode"]:
            raise ReadOnlyViolationError(
                "테스트 모드가 켜져 있어 Oracle DB 쓰기가 차단되었습니다. 시스템 연동 상태에서 테스트 모드를 끄고 다시 시도하세요."
            )
        if not self.settings.wise_oracle_write_enabled:
            raise ReadOnlyViolationError(
                "WISE_ORACLE_WRITE_ENABLED=false: Oracle DB 메타데이터 쓰기 스위치가 비활성화되어 있습니다."
            )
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
        conn.autocommit = False
        return conn

    def _insert_db_history(
        self,
        cur: oracledb.Cursor,
        site_code: int,
        user_id: str,
        exec_kind: str,
        table_name: str,
        desc_text: str,
    ) -> None:
        """Append canonical audit row to `DATA_DB_HISTORY` inside the caller's transaction.

        `exec_kind`: '0'=INSERT, '1'=UPDATE, '2'=DELETE.
        """
        cur.execute(
            "SELECT NVL(MAX(HISTORY_CODE), 0) + 1 FROM DATA_DB_HISTORY WHERE SITE_CODE = :sc",
            {"sc": int(site_code)},
        )
        next_code = int(cur.fetchone()[0])
        cur.execute(
            """
            INSERT INTO DATA_DB_HISTORY(
                SITE_CODE, HISTORY_CODE, HISTORY_APP_CODE,
                HISTORY_USERID, HISTORY_DATETIME,
                HISTORY_DBEXEKIND, HISTORY_TABLENAME, HISTORY_DESC
            ) VALUES (
                :site_code, :history_code, 0,
                :user_id, SYSTIMESTAMP,
                :exec_kind, :table_name, :history_desc
            )
            """,
            {
                "site_code": int(site_code),
                "history_code": next_code,
                "user_id": truncate_cp949(user_id or "studio", 50),
                "exec_kind": truncate_cp949(str(exec_kind), 50),
                "table_name": truncate_cp949(table_name, 100),
                "history_desc": truncate_cp949(desc_text or "", 3900),
            },
        )

    @staticmethod
    def merge_device_code_string(existing: Optional[str], deployed_codes: List[int]) -> str:
        """Merge WISEPORTAL `MASTER_SCENARIO.DEVICE_CODE` tokens (e.g. 'L|0|1' + [2] -> 'L|0|1|2')."""
        tokens: List[str] = []
        seen: set[str] = set()
        for tok in (existing or "").split("|"):
            t = tok.strip()
            if t and t not in seen:
                seen.add(t)
                tokens.append(t)
        if "L" not in seen:
            tokens.insert(0, "L")
            seen.add("L")
        for sc in sorted({int(c) for c in deployed_codes}):
            s = str(sc)
            if s not in seen:
                seen.add(s)
                tokens.append(s)
        return "|".join(tokens)

    def record_scenario_deployment(
        self,
        site_code: int,
        scenario_code: int,
        group_code: int,
        group_name: str,
        scenario_name: str,
        deployed_device_codes: List[int],
        actor: str,
        backup_name: Optional[str] = None,
        backup_desc: str = "",
        client_ip: str = "",
    ) -> Dict[str, Any]:
        """Atomically update `MASTER_SCENARIO` (+ `MASTER_SCENARIO_GROUP` / `MASTER_SCENARIO_BACKUP` / `DATA_DB_HISTORY`)."""
        conn = self._connect_rw()
        try:
            with conn.cursor() as cur:
                # 1. Ensure scenario group exists if non-zero (reactivate if soft-deleted DEL_YN=1)
                if group_code > 0:
                    cur.execute(
                        "SELECT NVL(DEL_YN, 0) FROM MASTER_SCENARIO_GROUP "
                        "WHERE SITE_CODE = :sc AND SCENARIO_GROUP_CODE = :gc",
                        {"sc": int(site_code), "gc": int(group_code)},
                    )
                    grp_row = cur.fetchone()
                    gname = truncate_cp949(group_name or f"그룹 {group_code}", 100)
                    if grp_row is None:
                        cur.execute(
                            "INSERT INTO MASTER_SCENARIO_GROUP(SCENARIO_GROUP_CODE, SITE_CODE, SCENARIO_GROUP_NAME, DEL_YN) "
                            "VALUES (:gc, :sc, :gname, 0)",
                            {"gc": int(group_code), "sc": int(site_code), "gname": gname},
                        )
                        self._insert_db_history(
                            cur, site_code, actor, "0", "MASTER_SCENARIO_GROUP",
                            f"[Studio] INSERT GROUP {site_code}/{group_code}: {gname}",
                        )
                    elif int(grp_row[0] or 0) != 0:
                        cur.execute(
                            "UPDATE MASTER_SCENARIO_GROUP SET DEL_YN = 0, SCENARIO_GROUP_NAME = :gname "
                            "WHERE SITE_CODE = :sc AND SCENARIO_GROUP_CODE = :gc",
                            {"gname": gname, "sc": int(site_code), "gc": int(group_code)},
                        )
                        self._insert_db_history(
                            cur, site_code, actor, "1", "MASTER_SCENARIO_GROUP",
                            f"[Studio] REACTIVATE GROUP {site_code}/{group_code}: {gname}",
                        )

                # 2. Upsert MASTER_SCENARIO (reactivate if soft-deleted DEL_YN=1 to prevent ORA-00001)
                cur.execute(
                    "SELECT DEVICE_CODE, NVL(DEL_YN, 0) FROM MASTER_SCENARIO "
                    "WHERE SITE_CODE = :sc AND SCENARIO_CODE = :sce",
                    {"sc": int(site_code), "sce": int(scenario_code)},
                )
                row = cur.fetchone()
                xml_fname = f"{site_code}-{scenario_code}.xml"
                vxml_fname = f"{site_code}-{scenario_code}.vxml"
                sname = truncate_cp949(scenario_name or xml_fname, 200)

                if row:
                    merged_dev = self.merge_device_code_string(row[0], deployed_device_codes)
                    cur.execute(
                        "UPDATE MASTER_SCENARIO SET SCENARIO_GROUP_CODE = :gc, SCENARIO_NAME = :sname, "
                        "SCENARIO_XML_FILE = :xf, SCENARIO_VXML_FILE = :vf, DEL_YN = 0, DEVICE_CODE = :dev "
                        "WHERE SITE_CODE = :sc AND SCENARIO_CODE = :sce",
                        {
                            "gc": int(group_code),
                            "sname": sname,
                            "xf": truncate_cp949(xml_fname, 50),
                            "vf": truncate_cp949(vxml_fname, 50),
                            "dev": truncate_cp949(merged_dev, 200),
                            "sc": int(site_code),
                            "sce": int(scenario_code),
                        },
                    )
                    self._insert_db_history(
                        cur, site_code, actor, "1", "MASTER_SCENARIO",
                        f"[Studio] UPDATE MASTER_SCENARIO {site_code}-{scenario_code} ({sname}) DEVICE_CODE={merged_dev}",
                    )
                    scenario_op = "UPDATE"
                else:
                    merged_dev = self.merge_device_code_string(None, deployed_device_codes)
                    cur.execute(
                        "INSERT INTO MASTER_SCENARIO("
                        "SITE_CODE, SCENARIO_GROUP_CODE, SCENARIO_CODE, SCENARIO_NAME, "
                        "SCENARIO_XML_FILE, SCENARIO_VXML_FILE, DEL_YN, DEVICE_CODE"
                        ") VALUES (:sc, :gc, :sce, :sname, :xf, :vf, 0, :dev)",
                        {
                            "sc": int(site_code),
                            "gc": int(group_code),
                            "sce": int(scenario_code),
                            "sname": sname,
                            "xf": truncate_cp949(xml_fname, 50),
                            "vf": truncate_cp949(vxml_fname, 50),
                            "dev": truncate_cp949(merged_dev, 200),
                        },
                    )
                    self._insert_db_history(
                        cur, site_code, actor, "0", "MASTER_SCENARIO",
                        f"[Studio] INSERT MASTER_SCENARIO {site_code}-{scenario_code} ({sname}) DEVICE_CODE={merged_dev}",
                    )
                    scenario_op = "INSERT"

                # 3. Record MASTER_SCENARIO_BACKUP snapshot if backup was uploaded
                backup_code: Optional[int] = None
                if backup_name:
                    cur.execute(
                        "SELECT NVL(MAX(BACKUP_CODE), 0) + 1 FROM MASTER_SCENARIO_BACKUP WHERE SITE_CODE = :sc",
                        {"sc": int(site_code)},
                    )
                    backup_code = int(cur.fetchone()[0])
                    safe_bdesc = truncate_cp949(backup_desc or "WISE IVR Studio 자동 백업", 300)
                    cur.execute(
                        "INSERT INTO MASTER_SCENARIO_BACKUP("
                        "BACKUP_CODE, SCENARIO_CODE, BACKUP_NAME, BACKUP_DATETIME, "
                        "UPDATE_USER, BACKUP_DESC, CLIENT_IP, SITE_CODE, DEL_YN"
                        ") VALUES (:bcode, :sce, :bname, SYSDATE, :uuser, :bdesc, :cip, :sc, 0)",
                        {
                            "bcode": backup_code,
                            "sce": int(scenario_code),
                            "bname": truncate_cp949(backup_name, 50),
                            "uuser": truncate_cp949(actor or "studio", 10),
                            "bdesc": safe_bdesc,
                            "cip": truncate_cp949(client_ip or "", 23),
                            "sc": int(site_code),
                        },
                    )
                    self._insert_db_history(
                        cur, site_code, actor, "0", "MASTER_SCENARIO_BACKUP",
                        f"[Studio] INSERT BACKUP {backup_name} (code={backup_code}): {safe_bdesc}",
                    )

            conn.commit()
            self.clear_cache()
            return {
                "scenario_op": scenario_op,
                "device_code": merged_dev,
                "backup_code": backup_code,
            }
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def sync_voice_metadata(
        self,
        folders: List[Dict[str, Any]],
        items: List[Dict[str, Any]],
        actor: str,
    ) -> Dict[str, Any]:
        """Atomically upsert/delete `MASTER_RECORD_CLASS` and `MASTER_RECORD_FILE` + `DATA_DB_HISTORY`."""
        conn = self._connect_rw()
        created_classes = 0
        upserted_files = 0
        deleted_files = 0
        try:
            with conn.cursor() as cur:
                # 1. Ensure folders exist in MASTER_RECORD_CLASS (reactivate if soft-deleted)
                for fld in folders:
                    sc = int(fld.get("site_code") or 0)
                    rdir = truncate_cp949((fld.get("record_dir") or "").strip().strip("/"), 100)
                    cname = truncate_cp949(fld.get("class_name") or rdir, 50)
                    if sc <= 0 or not rdir:
                        continue
                    cur.execute(
                        "SELECT RECORD_CLASS_CODE, NVL(DEL_YN, 0) FROM MASTER_RECORD_CLASS "
                        "WHERE SITE_CODE = :sc AND LOWER(RECORD_CLASS_DIR) = LOWER(:rdir)",
                        {"sc": sc, "rdir": rdir},
                    )
                    rc_row = cur.fetchone()
                    if not rc_row:
                        cur.execute(
                            "SELECT NVL(MAX(RECORD_CLASS_CODE), 0) + 1 FROM MASTER_RECORD_CLASS WHERE SITE_CODE = :sc",
                            {"sc": sc},
                        )
                        next_cc = int(cur.fetchone()[0])
                        cur.execute(
                            "INSERT INTO MASTER_RECORD_CLASS(SITE_CODE, RECORD_CLASS_CODE, RECORD_CLASS_NAME, RECORD_CLASS_DIR, DEL_YN) "
                            "VALUES (:sc, :cc, :cname, :rdir, 0)",
                            {"sc": sc, "cc": next_cc, "cname": cname, "rdir": rdir},
                        )
                        self._insert_db_history(
                            cur, sc, actor, "0", "MASTER_RECORD_CLASS",
                            f"[Studio] INSERT RECORD_CLASS {sc}/{next_cc}: {rdir}",
                        )
                        created_classes += 1
                    elif int(rc_row[1] or 0) != 0:
                        cur.execute(
                            "UPDATE MASTER_RECORD_CLASS SET DEL_YN = 0, RECORD_CLASS_NAME = :cname "
                            "WHERE SITE_CODE = :sc AND RECORD_CLASS_CODE = :cc",
                            {"cname": cname, "sc": sc, "cc": int(rc_row[0])},
                        )
                        self._insert_db_history(
                            cur, sc, actor, "1", "MASTER_RECORD_CLASS",
                            f"[Studio] REACTIVATE RECORD_CLASS {sc}/{rc_row[0]}: {rdir}",
                        )

                # 2. Upsert or delete MASTER_RECORD_FILE rows
                for it in items:
                    sc = int(it.get("site_code") or 0)
                    rdir = truncate_cp949((it.get("record_dir") or "").strip().strip("/"), 100)
                    fname = truncate_cp949((it.get("file_name") or "").strip(), 50)
                    desc = truncate_cp949((it.get("script_text") or "").strip(), 2000)
                    rf_code = it.get("record_file_code")
                    is_deleted = bool(it.get("is_deleted"))
                    if sc <= 0 or not fname:
                        continue

                    if is_deleted:
                        if rf_code is not None:
                            cur.execute(
                                "DELETE FROM MASTER_RECORD_FILE WHERE SITE_CODE = :sc AND RECORD_FILE_CODE = :rfc",
                                {"sc": sc, "rfc": int(rf_code)},
                            )
                            if cur.rowcount:
                                deleted_files += int(cur.rowcount)
                                self._insert_db_history(
                                    cur, sc, actor, "2", "MASTER_RECORD_FILE",
                                    f"[Studio] DELETE RECORD_FILE {sc}/{rf_code} ({rdir}/{fname})",
                                )
                        else:
                            # Fallback delete by (SITE_CODE, RECORD_CLASS_CODE, LOWER(RECORD_FILE_NAME))
                            cur.execute(
                                "SELECT RECORD_CLASS_CODE FROM MASTER_RECORD_CLASS "
                                "WHERE SITE_CODE = :sc AND LOWER(RECORD_CLASS_DIR) = LOWER(:rdir)",
                                {"sc": sc, "rdir": rdir},
                            )
                            cc_hit = cur.fetchone()
                            if cc_hit:
                                cur.execute(
                                    "DELETE FROM MASTER_RECORD_FILE "
                                    "WHERE SITE_CODE = :sc AND RECORD_CLASS_CODE = :cc AND LOWER(RECORD_FILE_NAME) = LOWER(:fn)",
                                    {"sc": sc, "cc": int(cc_hit[0]), "fn": fname},
                                )
                                if cur.rowcount:
                                    deleted_files += int(cur.rowcount)
                                    self._insert_db_history(
                                        cur, sc, actor, "2", "MASTER_RECORD_FILE",
                                        f"[Studio] DELETE RECORD_FILE {sc}/dir={rdir} ({fname})",
                                    )
                        continue

                    # Resolve or create RECORD_CLASS_CODE for rdir
                    cur.execute(
                        "SELECT RECORD_CLASS_CODE, NVL(DEL_YN, 0) FROM MASTER_RECORD_CLASS "
                        "WHERE SITE_CODE = :sc AND LOWER(RECORD_CLASS_DIR) = LOWER(:rdir)",
                        {"sc": sc, "rdir": rdir},
                    )
                    cc_row = cur.fetchone()
                    if cc_row:
                        class_code = int(cc_row[0])
                        if int(cc_row[1] or 0) != 0:
                            cur.execute(
                                "UPDATE MASTER_RECORD_CLASS SET DEL_YN = 0 WHERE SITE_CODE = :sc AND RECORD_CLASS_CODE = :cc",
                                {"sc": sc, "cc": class_code},
                            )
                    else:
                        cur.execute(
                            "SELECT NVL(MAX(RECORD_CLASS_CODE), 0) + 1 FROM MASTER_RECORD_CLASS WHERE SITE_CODE = :sc",
                            {"sc": sc},
                        )
                        class_code = int(cur.fetchone()[0])
                        cur.execute(
                            "INSERT INTO MASTER_RECORD_CLASS(SITE_CODE, RECORD_CLASS_CODE, RECORD_CLASS_NAME, RECORD_CLASS_DIR, DEL_YN) "
                            "VALUES (:sc, :cc, :cname, :rdir, 0)",
                            {"sc": sc, "cc": class_code, "cname": truncate_cp949(rdir, 50), "rdir": rdir},
                        )
                        self._insert_db_history(
                            cur, sc, actor, "0", "MASTER_RECORD_CLASS",
                            f"[Studio] INSERT RECORD_CLASS {sc}/{class_code}: {rdir}",
                        )
                        created_classes += 1

                    # Check existing MASTER_RECORD_FILE by PK or (SITE_CODE, RECORD_CLASS_CODE, LOWER(RECORD_FILE_NAME))
                    existing_rfc = None
                    if rf_code is not None:
                        cur.execute(
                            "SELECT RECORD_FILE_CODE FROM MASTER_RECORD_FILE WHERE SITE_CODE = :sc AND RECORD_FILE_CODE = :rfc",
                            {"sc": sc, "rfc": int(rf_code)},
                        )
                        r_hit = cur.fetchone()
                        if r_hit:
                            existing_rfc = int(r_hit[0])
                    if existing_rfc is None:
                        cur.execute(
                            "SELECT RECORD_FILE_CODE FROM MASTER_RECORD_FILE "
                            "WHERE SITE_CODE = :sc AND RECORD_CLASS_CODE = :cc AND LOWER(RECORD_FILE_NAME) = LOWER(:fn)",
                            {"sc": sc, "cc": class_code, "fn": fname},
                        )
                        r_hit = cur.fetchone()
                        if r_hit:
                            existing_rfc = int(r_hit[0])

                    if existing_rfc is not None:
                        cur.execute(
                            "UPDATE MASTER_RECORD_FILE SET RECORD_CLASS_CODE = :cc, RECORD_FILE_NAME = :fn, "
                            "RECORD_FILE_DESC = :fdesc, RECORD_FILE_KIND = 0 "
                            "WHERE SITE_CODE = :sc AND RECORD_FILE_CODE = :rfc",
                            {
                                "cc": class_code,
                                "fn": fname,
                                "fdesc": desc,
                                "sc": sc,
                                "rfc": existing_rfc,
                            },
                        )
                        self._insert_db_history(
                            cur, sc, actor, "1", "MASTER_RECORD_FILE",
                            f"[Studio] UPDATE RECORD_FILE {sc}/{existing_rfc} ({rdir}/{fname})",
                        )
                    else:
                        cur.execute(
                            "SELECT NVL(MAX(RECORD_FILE_CODE), 0) + 1 FROM MASTER_RECORD_FILE WHERE SITE_CODE = :sc",
                            {"sc": sc},
                        )
                        next_rfc = int(cur.fetchone()[0])
                        cur.execute(
                            "INSERT INTO MASTER_RECORD_FILE("
                            "RECORD_FILE_CODE, SITE_CODE, RECORD_FILE_KIND, RECORD_CLASS_CODE, "
                            "RECORD_FILE_NAME, RECORD_FILE_DESC"
                            ") VALUES (:rfc, :sc, 0, :cc, :fn, :fdesc)",
                            {
                                "rfc": next_rfc,
                                "sc": sc,
                                "cc": class_code,
                                "fn": fname,
                                "fdesc": desc,
                            },
                        )
                        self._insert_db_history(
                            cur, sc, actor, "0", "MASTER_RECORD_FILE",
                            f"[Studio] INSERT RECORD_FILE {sc}/{next_rfc} ({rdir}/{fname})",
                        )
                    upserted_files += 1

            conn.commit()
            self.clear_cache()
            return {
                "created_classes": created_classes,
                "upserted_files": upserted_files,
                "deleted_files": deleted_files,
            }
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def apply_holiday_changes(
        self,
        changes: List[Dict[str, Any]],
        actor: str,
    ) -> Dict[str, Any]:
        """Atomically apply pending holiday inserts/updates/deletes to `MASTER_HOLIDAY` + `DATA_DB_HISTORY`."""
        conn = self._connect_rw()
        inserted = 0
        updated = 0
        deleted = 0
        try:
            with conn.cursor() as cur:
                for ch in changes:
                    sc = int(ch["site_code"])
                    ymd = truncate_cp949(str(ch["holiday_date"]).strip(), 8)
                    htype = int(str(ch.get("holiday_type") or "2").strip())
                    desc = truncate_cp949(str(ch.get("holiday_desc") or "").strip(), 50)
                    is_del = bool(ch.get("is_deleted"))

                    if is_del:
                        cur.execute(
                            "DELETE FROM MASTER_HOLIDAY WHERE SITE_CODE = :sc AND HOLIDAY_DATE = :hd",
                            {"sc": sc, "hd": ymd},
                        )
                        if cur.rowcount:
                            deleted += int(cur.rowcount)
                            self._insert_db_history(
                                cur, sc, actor, "2", "MASTER_HOLIDAY",
                                f"[Studio] DELETE HOLIDAY {sc}/{ymd}",
                            )
                        continue

                    cur.execute(
                        "SELECT COUNT(*) FROM MASTER_HOLIDAY WHERE SITE_CODE = :sc AND HOLIDAY_DATE = :hd",
                        {"sc": sc, "hd": ymd},
                    )
                    exists = int(cur.fetchone()[0]) > 0
                    if exists:
                        cur.execute(
                            "UPDATE MASTER_HOLIDAY SET HOLIDAY_DESC = :hdesc, HOLIDAY_TYPE = :htype "
                            "WHERE SITE_CODE = :sc AND HOLIDAY_DATE = :hd",
                            {"hdesc": desc, "htype": htype, "sc": sc, "hd": ymd},
                        )
                        updated += 1
                        self._insert_db_history(
                            cur, sc, actor, "1", "MASTER_HOLIDAY",
                            f"[Studio] UPDATE HOLIDAY {sc}/{ymd} type={htype} desc={desc}",
                        )
                    else:
                        cur.execute(
                            "INSERT INTO MASTER_HOLIDAY(HOLIDAY_DATE, SITE_CODE, HOLIDAY_DESC, HOLIDAY_TYPE) "
                            "VALUES (:hd, :sc, :hdesc, :htype)",
                            {"hd": ymd, "sc": sc, "hdesc": desc, "htype": htype},
                        )
                        inserted += 1
                        self._insert_db_history(
                            cur, sc, actor, "0", "MASTER_HOLIDAY",
                            f"[Studio] INSERT HOLIDAY {sc}/{ymd} type={htype} desc={desc}",
                        )

            conn.commit()
            self.clear_cache()
            return {"inserted": inserted, "updated": updated, "deleted": deleted}
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


oracle_repo = OracleReadOnlyRepository()
