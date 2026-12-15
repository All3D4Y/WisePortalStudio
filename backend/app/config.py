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

    # CRITICAL SAFETY GUARD: Emergency global kill-switch (defaults strictly to Read-Only)
    wise_read_only: bool = True
    # Stage 3 granular deployment switches (ONLY active when wise_read_only=False)
    wise_deploy_enabled: bool = False
    wise_deploy_allowed_servers: str = "2"  # Comma-separated IVR server codes; default "2" (IVR#TEST ONLY)
    wise_oracle_write_enabled: bool = False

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

    # Pluggable TelOps (CallInfraPortal) localhost internal REST API (empty URL => automatic NoOp mode)
    telops_internal_base_url: str = ""
    telops_internal_api_key: str = ""
    telops_timeout_seconds: int = 15

    # Bidirectional WISE Studio internal REST API key (localhost-only, Nginx blocked)
    wise_internal_api_key: str = ""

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

    @property
    def allowed_deploy_server_codes(self) -> set[int]:
        if self.wise_read_only or not self.wise_deploy_enabled:
            return set()
        out: set[int] = set()
        for tok in (self.wise_deploy_allowed_servers or "").split(","):
            tok = tok.strip()
            if tok.isdigit():
                out.add(int(tok))
        return out

    @property
    def ds_deploy_active(self) -> bool:
        return (not self.wise_read_only) and self.wise_deploy_enabled and bool(self.allowed_deploy_server_codes)

    @property
    def oracle_writes_active(self) -> bool:
        return (not self.wise_read_only) and self.wise_oracle_write_enabled

    @property
    def telops_configured(self) -> bool:
        return bool((self.telops_internal_base_url or "").strip())

    @property
    def deploy_mode(self) -> str:
        """Return clear operational mode: READ_ONLY | TEST_ONLY | PROD_ENABLED | ORACLE_ONLY."""
        if self.wise_read_only:
            return "READ_ONLY"
        allowed = self.allowed_deploy_server_codes
        if allowed:
            if any(sc in (0, 1) for sc in allowed):
                return "PROD_ENABLED"
            return "TEST_ONLY"
        if self.oracle_writes_active:
            return "ORACLE_ONLY"
        return "READ_ONLY"


@lru_cache
def get_settings() -> Settings:
    return Settings()
