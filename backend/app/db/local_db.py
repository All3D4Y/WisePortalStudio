"""Local SQLAlchemy database (SQLite WAL default, PostgreSQL-compatible abstraction)."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Generator

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    create_engine,
    event,
)
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings


class Base(DeclarativeBase):
    pass


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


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


def init_local_db() -> None:
    from app.auth.security import hash_password

    Base.metadata.create_all(bind=engine)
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


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
