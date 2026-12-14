"""Runtime Deploy Test-Mode Switch (persisted in `studio.db` `system_settings`).

Safety Invariant:
- `.env` (`WISE_READ_ONLY`, `WISE_DEPLOY_ENABLED`, `WISE_DEPLOY_ALLOWED_SERVERS`,
  `WISE_ORACLE_WRITE_ENABLED`) defines the HARD CEILING.
- Turning `test_mode=True` at runtime STRICTLY RESTRICTS operations to `IVR#TEST (2)` ONLY
  and BLOCKS ALL Oracle DB writes — regardless of `.env` allowing production!
- Turning `test_mode=False` restores `.env`-permitted servers & Oracle writes (never exceeds `.env`).
"""
from __future__ import annotations

import threading
from typing import Any, Dict, Optional, Set

from sqlalchemy.orm import Session

from app.config import Settings, get_settings

SETTING_KEY_TEST_MODE = "deploy_test_mode"

_lock = threading.Lock()
_cached_test_mode: Optional[bool] = None


def reset_runtime_test_mode_cache(value: Optional[bool] = None) -> None:
    """Explicitly set or clear the in-memory test-mode cache (useful in tests)."""
    global _cached_test_mode
    with _lock:
        _cached_test_mode = value


def get_deploy_test_mode(db: Optional[Session] = None) -> bool:
    """Read persisted `deploy_test_mode` flag from `studio.db` (cached in memory)."""
    global _cached_test_mode
    with _lock:
        if _cached_test_mode is not None:
            return _cached_test_mode

    val = False
    try:
        from app.db.local_db import SessionLocal, SystemSetting

        if db is not None:
            row = db.query(SystemSetting).filter(SystemSetting.key == SETTING_KEY_TEST_MODE).first()
            if row:
                val = str(row.value).strip().lower() in ("1", "true", "yes", "on")
        else:
            with SessionLocal() as sess:
                row = sess.query(SystemSetting).filter(SystemSetting.key == SETTING_KEY_TEST_MODE).first()
                if row:
                    val = str(row.value).strip().lower() in ("1", "true", "yes", "on")
    except Exception:
        # Fail-closed (TEST_ONLY) on transient SQLite error and DO NOT cache the fallback
        # so the next request retries SQLite once the lock/IO recovers.
        return True

    with _lock:
        _cached_test_mode = val
    return val


def set_deploy_test_mode(db: Session, enabled: bool, actor: str = "admin") -> bool:
    """Persist `deploy_test_mode` to `studio.db` and update in-memory cache atomically."""
    global _cached_test_mode
    from app.db.local_db import SystemSetting, utcnow

    val_str = "true" if enabled else "false"
    row = db.query(SystemSetting).filter(SystemSetting.key == SETTING_KEY_TEST_MODE).first()
    if not row:
        row = SystemSetting(
            key=SETTING_KEY_TEST_MODE,
            value=val_str,
            updated_by=actor,
        )
        db.add(row)
    else:
        row.value = val_str
        row.updated_by = actor
        row.updated_at = utcnow()
    db.commit()

    with _lock:
        _cached_test_mode = bool(enabled)
    return bool(enabled)


def effective_deploy_state(settings: Optional[Settings] = None, db: Optional[Session] = None) -> Dict[str, Any]:
    """Compute effective runtime deployment permissions combining `.env` ceiling + runtime test_mode."""
    s = settings or get_settings()
    env_allowed: Set[int] = set(s.allowed_deploy_server_codes)
    env_oracle: bool = s.oracle_writes_active
    env_prod_capable: bool = (not s.wise_read_only) and (
        any(c in (0, 1) for c in env_allowed) or env_oracle
    )

    if s.wise_read_only:
        return {
            "mode": "READ_ONLY",
            "read_only": True,
            "test_mode": False,
            "can_toggle_test_mode": False,
            "ds_deploy_active": False,
            "oracle_writes_active": False,
            "allowed_servers": set(),
            "env_allowed_servers": env_allowed,
            "env_oracle_write_enabled": False,
        }

    test_mode = get_deploy_test_mode(db)
    if test_mode:
        eff_allowed = env_allowed & {2}
        eff_oracle = False
        eff_ds = s.wise_deploy_enabled and bool(eff_allowed)
        mode = "TEST_ONLY" if eff_ds else "READ_ONLY"
    else:
        eff_allowed = env_allowed
        eff_oracle = env_oracle
        eff_ds = s.wise_deploy_enabled and bool(eff_allowed)
        if eff_ds and any(c in (0, 1) for c in eff_allowed):
            mode = "PROD_ENABLED"
        elif eff_ds:
            mode = "TEST_ONLY"
        elif eff_oracle:
            mode = "ORACLE_ONLY"
        else:
            mode = "READ_ONLY"

    return {
        "mode": mode,
        "read_only": False,
        "test_mode": test_mode,
        "can_toggle_test_mode": env_prod_capable,
        "ds_deploy_active": eff_ds,
        "oracle_writes_active": eff_oracle,
        "allowed_servers": eff_allowed,
        "env_allowed_servers": env_allowed,
        "env_oracle_write_enabled": env_oracle,
    }
