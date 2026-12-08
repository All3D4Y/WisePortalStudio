# WISE IVR Studio (`new-neo-scenario-editor`)

디오티스 WISEPORTAL 차세대 웹 비주얼 시나리오 편집기 & 음성/휴일 통합 관리 시스템.

## 아키텍처
- **Frontend**: React 18 + TypeScript + Vite + `@xyflow/react` + Dagre + Tailwind CSS (`frontend/`) → 호스트 Nginx (`https://<host>:9444`) 정적 서빙 및 `/api/` 프록시
- **Backend**: Python 3.12 + FastAPI + Uvicorn (`backend/`) → `127.0.0.1:8100` (`systemd`: `wise-ivr-studio.service`)
- **자체 DB**: SQLite (WAL 모드, SQLAlchemy 추상화) — 인증(JWT + bcrypt + RBAC) 및 감사로그(`audit_logs`)
- **연동 대상 (M1 100% 읽기 전용 `WISE_READ_ONLY=true`)**:
  - Oracle DB (`10.62.130.69:1521` / `UPCTI01N` / `ivr`) — `SELECT` 전용
  - DS 서버 (`10.62.130.60:7800`) — `DOWNLOAD(GET)` 전용 TCP 바이너리 프로토콜

## 안전 원칙
- `WISE_READ_ONLY=true`가 기본 강제되어 있으며, 마일스톤 1에서는 Oracle 쓰기 쿼리 및 DS 업로드/동기화 송신 경로가 코드 레벨에서 원천 차단됩니다.
- 기존 `10.62.130.240:9443` (`Call Infra Portal`) 및 `/data` 내 모든 기존 서비스와 완전 격리 운영됩니다.
