from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(Path(__file__).resolve().parent.parent / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # CRITICAL SAFETY GUARD: Milestone 1 defaults strictly to Read-Only
    wise_read_only: bool = True

    # Server & storage
    app_env: str = "production"
    app_host: str = "127.0.0.1"
    app_port: int = 8100
    studio_data_dir: str = "/data/new-neo-scenario-editor/data"
    studio_cache_dir: str = "/data/new-neo-scenario-editor/cache"
    local_db_url: str = "sqlite:////data/new-neo-scenario-editor/data/studio.db"

    # Auth / JWT
    jwt_secret_key: str = "dev-insecure-change-me"
    jwt_algorithm: str = "HS256"
    jwt_access_token_minutes: int = 60
    jwt_refresh_token_days: int = 7
    initial_admin_username: str = "admin"
    initial_admin_password: str = "ucess123!"

    # Oracle DB (WISEPORTAL 5.0.8.0)
    oracle_host: str = "10.62.130.69"
    oracle_port: int = 1521
    oracle_service_name: str = "UPCTI01N"
    oracle_user: str = "ivr"
    oracle_password: str = ""
    oracle_charset: str = "KO16MSWIN949"
    oracle_instant_client_dir: str = ""

    # Deployment Server (DS TCP 7800)
    ds_host: str = "10.62.130.60"
    ds_port: int = 7800
    ds_upload_path: str = "vxml"
    ds_download_path: str = "vxml"
    ds_backup_path: str = "backupvxml"
    ds_default_server_code: int = 0
    ds_timeout_seconds: int = 10
    ds_scan_delay_ms: int = 80

    # Google Cloud Text-to-Speech (local test & .vce synthesis — zero Oracle/DS writes)
    tts_provider: str = "google"
    google_tts_api_key: str = ""

    @property
    def cache_root(self) -> Path:
        p = Path(self.studio_cache_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def data_root(self) -> Path:
        p = Path(self.studio_data_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()
