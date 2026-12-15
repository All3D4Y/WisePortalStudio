"""Local SQLAlchemy database (SQLite WAL default, PostgreSQL-compatible abstraction)."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from typing import Generator

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
    event,
)
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso_utc(dt: datetime | None) -> str | None:
    """Serialize SQLite naive UTC datetimes with explicit UTC offset so browsers convert to KST cleanly."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(64), unique=True, nullable=False, index=True)
    display_name = Column(String(128), nullable=False, default="")
    password_hash = Column(String(255), nullable=False)
    role = Column(String(16), nullable=False, default="VIEWER")  # ADMIN | EDITOR | VIEWER
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)
    last_login_at = Column(DateTime(timezone=True), nullable=True)


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    user_id = Column(Integer, nullable=True)
    username = Column(String(64), nullable=False, index=True)
    role = Column(String(16), nullable=False, default="")
    action = Column(String(64), nullable=False, index=True)
    target_type = Column(String(64), nullable=False, default="")
    target_id = Column(String(128), nullable=False, default="")
    status = Column(String(16), nullable=False, default="OK")
    summary = Column(String(512), nullable=False, default="")
    diff_json = Column(Text, nullable=True)
    client_ip = Column(String(64), nullable=True)

    __table_args__ = (
        Index("ix_audit_logs_action_created", "action", "created_at"),
    )


class ScanReport(Base):
    __tablename__ = "scan_reports"

    id = Column(Integer, primary_key=True, autoincrement=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    created_by = Column(String(64), nullable=False, default="system")
    source_mode = Column(String(32), nullable=False, default="cache")  # oracle+ds | cache
    total_scenarios = Column(Integer, nullable=False, default=0)
    scanned_ok = Column(Integer, nullable=False, default=0)
    failed_count = Column(Integer, nullable=False, default=0)
    summary_json = Column(Text, nullable=False, default="{}")


class ScenarioPreset(Base):
    """Reusable flow templates (e.g. Center Operating Hours) stored in local Studio SQLite."""

    __tablename__ = "scenario_presets"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(128), nullable=False, index=True)
    description = Column(String(512), nullable=False, default="")
    category = Column(String(64), nullable=False, default="일반")
    nodes_json = Column(Text, nullable=False, default="[]")
    edges_json = Column(Text, nullable=False, default="[]")
    is_builtin = Column(Boolean, nullable=False, default=False)
    created_by = Column(String(64), nullable=False, default="system")
    updated_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class LocalScenarioRecord(Base):
    """Local studio metadata, visual node groups, and locally created/copied draft XMLs.

    Never mutates Oracle DB or Deployment Server while WISE_READ_ONLY=true.
    """

    __tablename__ = "local_scenarios"

    id = Column(Integer, primary_key=True, autoincrement=True)
    site_code = Column(Integer, nullable=False, index=True)
    scenario_code = Column(Integer, nullable=False, index=True)
    group_code = Column(Integer, nullable=False, default=0)
    group_name = Column(String(128), nullable=False, default="기본 그룹")
    site_name = Column(String(128), nullable=False, default="")
    scenario_name = Column(String(256), nullable=False, default="")
    description = Column(String(1024), nullable=False, default="")
    is_local_draft = Column(Boolean, nullable=False, default=False)
    xml_content = Column(Text, nullable=True)  # Stored XML for created/copied/saved drafts
    groups_json = Column(Text, nullable=False, default="[]")  # Visual editor node groups
    locked_nodes_json = Column(Text, nullable=False, default="[]")  # Position-locked node keys
    created_by = Column(String(64), nullable=False, default="system")
    updated_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    __table_args__ = (
        UniqueConstraint("site_code", "scenario_code", name="uq_local_scenarios_site_sce"),
    )


class LocalScenarioGroup(Base):
    """Locally created scenario tree groups (stored only in studio.db while WISE_READ_ONLY=true)."""

    __tablename__ = "local_scenario_groups"

    id = Column(Integer, primary_key=True, autoincrement=True)
    site_code = Column(Integer, nullable=False, index=True)
    group_code = Column(Integer, nullable=False)
    group_name = Column(String(128), nullable=False)
    site_name = Column(String(128), nullable=False, default="")
    description = Column(String(512), nullable=False, default="")
    created_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)

    __table_args__ = (
        UniqueConstraint("site_code", "group_code", name="uq_local_scenario_groups_site_grp"),
    )


class TtsSetting(Base):
    """Local Google Cloud TTS configuration (stored strictly in studio.db; never committed to Git)."""

    __tablename__ = "tts_settings"

    id = Column(Integer, primary_key=True, autoincrement=True)
    provider = Column(String(32), nullable=False, default="google")
    api_key = Column(Text, nullable=False, default="")
    default_voice = Column(String(64), nullable=False, default="ko-KR-Standard-A")
    default_rate = Column(String(16), nullable=False, default="1.0")
    default_pitch = Column(String(16), nullable=False, default="0.0")
    default_telephony = Column(Boolean, nullable=False, default=True)
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class TtsUsageLog(Base):
    """Monthly character usage tracking per voice tier for transparent free-tier monitoring."""

    __tablename__ = "tts_usage_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    month_key = Column(String(7), nullable=False, index=True)  # YYYY-MM
    provider = Column(String(32), nullable=False, default="google")
    model_tier = Column(String(32), nullable=False, default="neural2")
    voice_name = Column(String(64), nullable=False, default="")
    char_count = Column(Integer, nullable=False, default=0)
    from_cache = Column(Boolean, nullable=False, default=False)
    actor = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)


class TtsClip(Base):
    """Locally saved TTS test clips for A/B voice comparison and .vce export."""

    __tablename__ = "tts_clips"

    id = Column(Integer, primary_key=True, autoincrement=True)
    title = Column(String(160), nullable=False, default="")
    script_text = Column(Text, nullable=False)
    voice_name = Column(String(64), nullable=False)
    model_tier = Column(String(32), nullable=False, default="neural2")
    speaking_rate = Column(String(16), nullable=False, default="1.0")
    pitch = Column(String(16), nullable=False, default="0.0")
    telephony_opt = Column(Boolean, nullable=False, default=True)
    cache_key = Column(String(64), nullable=False, index=True)
    duration_sec = Column(String(16), nullable=False, default="0")
    vce_bytes_len = Column(Integer, nullable=False, default=0)
    created_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)


class LocalVoiceFolder(Base):
    """Locally created voice catalog folders (stored only in studio.db while WISE_READ_ONLY=true)."""

    __tablename__ = "local_voice_folders"

    id = Column(Integer, primary_key=True, autoincrement=True)
    site_code = Column(Integer, nullable=True, index=True)
    site_name = Column(String(128), nullable=False, default="")
    record_dir = Column(String(256), nullable=False, unique=True, index=True)
    class_name = Column(String(128), nullable=False, default="")
    description = Column(String(512), nullable=False, default="")
    created_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)


class LocalVoiceOverride(Base):
    """Local overlay for voice catalog edits, audio file replacements, and soft-deletes.

    Never mutates Oracle DB or Deployment Server while WISE_READ_ONLY=true.
    """

    __tablename__ = "local_voice_overrides"

    id = Column(Integer, primary_key=True, autoincrement=True)
    original_file_path = Column(String(320), nullable=False, unique=True, index=True)  # lowercase normalized key
    site_code = Column(Integer, nullable=True)
    site_name = Column(String(128), nullable=False, default="")
    record_file_code = Column(Integer, nullable=True)
    record_dir = Column(String(256), nullable=False, default="")
    file_name = Column(String(256), nullable=False, default="")
    file_path = Column(String(320), nullable=False, index=True)
    script_text = Column(Text, nullable=False, default="")
    local_vce_filename = Column(String(256), nullable=True)  # Stored under data/local_voices/
    is_local_only = Column(Boolean, nullable=False, default=False)
    is_deleted = Column(Boolean, nullable=False, default=False)
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class LocalHolidayOverride(Base):
    """Local overlay for 22-site holiday matrix edits, bulk additions, and soft-deletes.

    Never mutates Oracle MASTER_HOLIDAY while WISE_READ_ONLY=true.
    """

    __tablename__ = "local_holiday_overrides"

    id = Column(Integer, primary_key=True, autoincrement=True)
    site_code = Column(Integer, nullable=False, index=True)
    holiday_date = Column(String(8), nullable=False, index=True)  # YYYYMMDD
    holiday_type = Column(String(8), nullable=False, default="2")  # 1=공휴일, 2=지정휴일
    holiday_desc = Column(String(256), nullable=False, default="")
    is_deleted = Column(Boolean, nullable=False, default=False)
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    __table_args__ = (
        UniqueConstraint("site_code", "holiday_date", name="uq_local_holiday_site_date"),
    )


class IvrSiteHolidayConfig(Base):
    """Per-site enable/disable lock and default holiday policy for WISE IVR MASTER_HOLIDAY sites (local SQLite)."""

    __tablename__ = "ivr_site_holiday_config"

    site_code = Column(Integer, primary_key=True)
    is_active = Column(Boolean, nullable=False, default=True)
    default_holiday_policy = Column(String(24), nullable=False, default="HOLIDAY_OFF")  # HOLIDAY_OFF | ALWAYS_OPEN
    note = Column(String(512), nullable=False, default="")
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class CenterHolidayProfile(Base):
    """Unified center holiday profile bridging TelOps centers, WISE IVR sites, and Genesys CfgStatTables."""

    __tablename__ = "center_holiday_profile"

    id = Column(Integer, primary_key=True, autoincrement=True)
    center_name = Column(String(160), nullable=False, index=True)
    telops_center_code = Column(String(160), nullable=True, index=True)
    wise_site_code = Column(Integer, nullable=True, index=True)
    genesys_stat_table_name = Column(String(160), nullable=True, index=True)
    default_holiday_policy = Column(String(24), nullable=False, default="HOLIDAY_OFF")  # HOLIDAY_OFF | ALWAYS_OPEN
    has_ap = Column(Boolean, nullable=False, default=False)
    ap_url = Column(String(320), nullable=False, default="")
    location = Column(String(120), nullable=False, default="")
    sort_order = Column(Integer, nullable=False, default=0)
    is_active = Column(Boolean, nullable=False, default=True)
    note = Column(String(512), nullable=False, default="")
    created_by = Column(String(64), nullable=False, default="system")
    updated_by = Column(String(64), nullable=False, default="system")
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


class LocalGenesysHolidayOverride(Base):
    """2-stage local staging overlay for Genesys CfgStatTable holidays (never touches CME until explicit sync)."""

    __tablename__ = "local_genesys_holiday_overrides"

    id = Column(Integer, primary_key=True, autoincrement=True)
    profile_id = Column(Integer, nullable=False, index=True)
    holiday_date = Column(String(8), nullable=False, index=True)  # YYYYMMDD
    holiday_desc = Column(String(256), nullable=False, default="")
    is_deleted = Column(Boolean, nullable=False, default=False)
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)

    __table_args__ = (
        UniqueConstraint("profile_id", "holiday_date", name="uq_local_genesys_holiday_profile_date"),
    )


class DeployHistory(Base):
    """Stage 3 deployment, automatic snapshot backup, and rollback audit trail."""

    __tablename__ = "deploy_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    actor = Column(String(64), nullable=False, index=True)
    role = Column(String(16), nullable=False, default="")
    deploy_type = Column(String(24), nullable=False, index=True)  # SCENARIO | ROLLBACK | VOICE | HOLIDAY
    target_id = Column(String(128), nullable=False, index=True)  # e.g. "19-4" or "voices" or "holidays:2026"
    target_name = Column(String(256), nullable=False, default="")
    server_codes_json = Column(Text, nullable=False, default="[]")
    backup_name = Column(String(128), nullable=False, default="")  # e.g. "19-4_20261209154500.xmlback"
    backup_xml = Column(Text, nullable=True)  # Local safety copy of pre-deploy server XML for instant rollback
    deployed_xml_sha256 = Column(String(64), nullable=False, default="")
    deployed_vxml_sha256 = Column(String(64), nullable=False, default="")
    oracle_synced = Column(Boolean, nullable=False, default=False)
    readback_verified = Column(Boolean, nullable=False, default=False)
    status = Column(String(16), nullable=False, default="OK")  # OK | PARTIAL | FAILED
    memo = Column(String(512), nullable=False, default="")
    detail_json = Column(Text, nullable=False, default="{}")
    client_ip = Column(String(64), nullable=True)

    __table_args__ = (
        Index("ix_deploy_history_type_created", "deploy_type", "created_at"),
    )


class SystemSetting(Base):
    """Persisted runtime studio settings (e.g. deploy_test_mode safety switch)."""

    __tablename__ = "system_settings"

    key = Column(String(64), primary_key=True)
    value = Column(String(256), nullable=False, default="")
    updated_by = Column(String(64), nullable=False, default="system")
    updated_at = Column(DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow)


def _build_engine():
    settings = get_settings()
    settings.data_root.mkdir(parents=True, exist_ok=True)
    url = settings.local_db_url
    connect_args = {}
    if url.startswith("sqlite"):
        connect_args = {"check_same_thread": False, "timeout": 30}
    eng = create_engine(url, connect_args=connect_args, future=True)

    if url.startswith("sqlite"):
        @event.listens_for(eng, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record):
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

    return eng


engine = _build_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def _builtin_preset_seeds():
    def _mk_node(k, tk, code, label, cat, memo, x, y, extra=None):
        n = {
            "key": k,
            "tablekind": tk,
            "kind_code": code,
            "kind_label": label,
            "category": cat,
            "tabletext": f"[{k}]{label}",
            "memo": memo,
            "x": x,
            "y": y,
            "width": 106.2656,
            "height": 51,
            "is_orphan": False,
            "is_memo": tk == 40,
            "component_tag": None if tk in (4, 8, 9) else f"{code}4",
            "common": {"itemkey": k, "itemkind": str(tk), "itemname": f"[{k}]{label}", "itemtext": memo},
            "properties": {},
            "voices": [],
            "variables": [],
            "transfer_info": None,
            "link_scenario": None,
            "server_comm": None,
            "raw_xml": "",
        }
        if extra:
            n.update(extra)
        return n

    def _mk_edge(idx, src, dst, ok, dk, tt, tv, text, label, cond=""):
        tag = f"N|{idx}|" if tt == "N" else (f"D|{idx}|{tv}|" if tt == "D" else f"{tt}|{idx}|{tv}")
        return {
            "id": f"pe-{src}-{dst}-{idx}",
            "source": src,
            "target": dst,
            "org_kind": ok,
            "dst_kind": dk,
            "text": text,
            "tag": tag,
            "tag_type": tt,
            "tag_index": str(idx),
            "tag_value": tv,
            "condition": f"{text}|||||||{cond}|" if cond else "",
            "condition_expr": cond,
            "label": label,
            "enabled": True,
            "points": [],
        }

    # 1. 센터 운영시간 표준 흐름 (지정휴일/공휴일 → 요일 → 운영시간 → 점심시간 → 상담사 전환)
    p1_nodes = [
        _mk_node("p1", 8, "FLOWDAY", "요일비교", "schedule", "휴일·요일 확인", 0, 120),
        _mk_node("p2", 9, "FLOWTIME", "시간비교", "schedule", "센터 운영시간 (09:00~18:00)", 220, 40),
        _mk_node("p3", 9, "FLOWTIME", "시간비교", "schedule", "점심시간 확인 (12:00~13:00)", 440, 0),
        _mk_node("p4", 6, "CALLTRANS", "콜전환", "call", "상담사 연결", 660, 0, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}},
            "transfer_info": {"dn": "", "acd": "", "pop_data": "", "uui_token": "|", "uui_type": "0", "transfer_mode": "1", "transfer_reason": "", "transfer_result": "", "wait_sound": ""},
        }),
        _mk_node("p5", 5, "CALLEND", "콜종료", "call", "점심시간 안내 후 종료", 660, 110, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
        _mk_node("p6", 5, "CALLEND", "콜종료", "call", "업무시간 외 안내 후 종료", 440, 140, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
        _mk_node("p7", 5, "CALLEND", "콜종료", "call", "휴일·주말 안내 후 종료", 220, 220, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
    ]
    p1_edges = [
        _mk_edge(1, "p1", "p7", 8, 5, "A", "define", "Day : define", "지정휴일(define)"),
        _mk_edge(2, "p1", "p7", 8, 5, "A", "holiday", "Day : holiday", "공휴일(holiday)"),
        _mk_edge(3, "p1", "p7", 8, 5, "A", "saturday", "Day : saturday", "토요일(saturday)"),
        _mk_edge(4, "p1", "p7", 8, 5, "A", "sunday", "Day : sunday", "일요일(sunday)"),
        _mk_edge(5, "p1", "p2", 8, 9, "A", "normal", "Day : normal", "평일(normal)"),
        _mk_edge(6, "p2", "p3", 9, 9, "T", "09001800", "Time : 09-18", "시간 0900-1800"),
        _mk_edge(7, "p2", "p6", 9, 5, "T", "", "Time : 이외", "이외(else)"),
        _mk_edge(8, "p3", "p5", 9, 5, "T", "12001300", "Time : 12-13", "시간 1200-1300"),
        _mk_edge(9, "p3", "p4", 9, 6, "T", "", "Time : 이외", "이외(else)"),
    ]

    # 2. 메뉴 DTMF 기본 분기
    p2_nodes = [
        _mk_node("m1", 2, "FLOWDTMF", "DTMF분기", "voice", "메인 안내 메뉴", 0, 80, {
            "properties": {
                "PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"},
                "ERR": {"ErrMaxTime": "5", "ErrMaxCount": "3", "ErrLastBargein": "0"},
                "FLOWDTMF": {"VarName": "", "BargeinDTMF": "1", "BargeinSwitch": "0", "PrevDTMF": "0", "ClearDigitBuffer": "0"},
            }
        }),
        _mk_node("m2", 6, "CALLTRANS", "콜전환", "call", "1번 상담사 연결", 240, 0, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}},
            "transfer_info": {"dn": "", "acd": "", "pop_data": "", "uui_token": "|", "uui_type": "0", "transfer_mode": "1", "transfer_reason": "", "transfer_result": "", "wait_sound": ""},
        }),
        _mk_node("m3", 5, "CALLEND", "콜종료", "call", "2번 안내 후 종료", 240, 140, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
    ]
    p2_edges = [
        _mk_edge(1, "m1", "m2", 2, 6, "D", "1", "DTMF : 1", "DTMF 1"),
        _mk_edge(2, "m1", "m3", 2, 5, "D", "2", "DTMF : 2", "DTMF 2"),
        _mk_edge(3, "m1", "m1", 2, 2, "D", "*", "DTMF : *", "DTMF *"),
    ]

    # 3. 콜백 접수 기본 흐름
    p3_nodes = [
        _mk_node("c1", 3, "INPUTDTMF", "DTMF입력", "voice", "콜백 번호 입력", 0, 60, {
            "properties": {
                "PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"},
                "ERR": {"ErrMaxTime": "5", "ErrMaxCount": "3", "ErrLastBargein": "0"},
                "INPUTDTMF": {"VarName": "input_cbk_num", "VarLength": "11", "EndDigits": "#", "EndCheck": "1", "BargeinDTMF": "1", "Password": "0", "ClearDigitBuffer": "0"},
            }
        }),
        _mk_node("c2", 13, "SERVERTCPIP", "서버통신", "server", "콜백 저장 전문", 240, 60, {
            "server_comm": {"send_packet": None, "recv_packet": None, "timeout": "15", "connect": "1", "close": "1", "send_token": "|", "recv_token": "|", "recv_length_type": "1", "recv_length": "4", "async_stop": "1", "async_timeout": "15"}
        }),
        _mk_node("c3", 5, "CALLEND", "콜종료", "call", "접수 완료 종료", 480, 0, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
        _mk_node("c4", 5, "CALLEND", "콜종료", "call", "접수 실패 종료", 480, 120, {
            "properties": {"PLAYVOICE": {"Async": "0", "BargeinDTMF": "1", "ClearDTMF": "0", "BargeinSwitch": "0"}, "CALLEND": {"LineKind": "2", "ReSwitchCall": "0", "ScenarioEnd": "0"}},
        }),
    ]
    p3_edges = [
        _mk_edge(1, "c1", "c2", 3, 13, "D", "", "이외", "이외(else)"),
        _mk_edge(2, "c2", "c3", 13, 5, "C", "1", "성공", "성공", "rt_code == '00'"),
        _mk_edge(3, "c2", "c4", 13, 5, "C", "", "조건외(else)", "이외(else)"),
    ]

    return [
        ("센터 운영시간 표준 흐름", "지정휴일·공휴일·요일 → 운영시간(09~18) → 점심시간(12~13) → 상담사 라우팅", "운영시간", p1_nodes, p1_edges),
        ("메뉴 DTMF 기본 분기", "DTMF 안내 메뉴 (1번 상담사 / 2번 종료 / *번 다시듣기)", "메뉴", p2_nodes, p2_edges),
        ("콜백 접수 기본 흐름", "콜백 번호 입력 → 서버통신 저장 → 성공/실패 안내 종료", "콜백", p3_nodes, p3_edges),
    ]


def init_local_db() -> None:
    from sqlalchemy import text
    from app.auth.security import hash_password

    Base.metadata.create_all(bind=engine)
    # Non-destructive column migration for existing studio.db files
    if str(engine.url).startswith("sqlite"):
        with engine.begin() as conn:
            cols = {row[1] for row in conn.execute(text("PRAGMA table_info(local_scenarios)")).fetchall()}
            if "locked_nodes_json" not in cols:
                conn.execute(text("ALTER TABLE local_scenarios ADD COLUMN locked_nodes_json TEXT NOT NULL DEFAULT '[]'"))
    settings = get_settings()
    with SessionLocal() as db:
        existing = db.query(User).filter(User.username == settings.initial_admin_username).first()
        if not existing:
            admin = User(
                username=settings.initial_admin_username,
                display_name="시스템 관리자",
                password_hash=hash_password(settings.initial_admin_password),
                role="ADMIN",
                is_active=True,
            )
            db.add(admin)
            db.commit()

        if db.query(ScenarioPreset).count() == 0:
            for name, desc, cat, nodes, edges in _builtin_preset_seeds():
                db.add(
                    ScenarioPreset(
                        name=name,
                        description=desc,
                        category=cat,
                        nodes_json=json.dumps(nodes, ensure_ascii=False),
                        edges_json=json.dumps(edges, ensure_ascii=False),
                        is_builtin=True,
                        created_by="system",
                        updated_by="system",
                    )
                )
            db.commit()


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
