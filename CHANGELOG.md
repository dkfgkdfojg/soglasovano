# Changelog

## 1.1.0 - 2026-11-29

- Added `SEED_DEMO=0` production mode with required `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `WORKSPACE_NAME` for an empty database. The password is not logged.
- Kept the two seeded demo workspaces as the default (`SEED_DEMO=1`).
- Added `.env.example`, `Dockerfile`, `docker-compose.yml`, `.dockerignore` and GitHub Actions CI for Node 26.
- Added an MIT license, commercial services draft and a static landing page with product screenshots.
- Added production-mode tests and rewrote the README for self-hosted use.

## 1.0.0-rc1 - 2026-11-22

- Verified the local quote workflow: create, publish, request changes, revise, publish and accept.
- Verified health check, login, tenant isolation, token/session protections, exports and immutable decision history.
- Verified graceful process stop, persistence after restart, SQLite online backup and restore to a separate database.
- Verified the browser flow with Chromium at 1280px and 390px, including keyboard submission and export.
- Added private release-candidate security boundaries and a repeatable local demo script.

This is a self-hosted technical release candidate. Market demand remains a hypothesis; no external API, deployment, outreach or real data was used.
