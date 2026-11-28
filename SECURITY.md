# Security boundaries

«Согласовано» — self-hosted приложение для синтетических или рабочих данных заказчика. По умолчанию сервер слушает `127.0.0.1`. В Docker процесс слушает `0.0.0.0` внутри контейнера, но порт публикуется только на `127.0.0.1` хоста. Для внешнего доступа нужен HTTPS-прокси и отдельная проверка периметра.

## Verified protections

- Supplier sessions use random tokens stored only as SHA-256 hashes, HttpOnly/SameSite cookies, an eight-hour lifetime and a per-session CSRF token.
- Mutating requests require the exact loopback Origin. Host allowlisting, Fetch Metadata checks, CSP, `no-store`, `no-referrer` and `nosniff` headers are enabled.
- Passwords use `scrypt` with a per-password salt. Login attempts are throttled in memory per loopback address.
- Review links are bearer capabilities: the URL fragment contains a random token, while SQLite stores only its hash. Tokens are scoped to one revision, can expire, and can be revoked.
- Workspace ownership is checked for supplier API access. Client review responses omit private notes and workspace data.
- Published revisions, decisions, publications and events are immutable through SQLite triggers and state checks. Concurrent decisions are serialized and duplicate retries are idempotent.
- JSON and CSV exports are restricted to the supplier session; CSV formula-like values are escaped.
- Production seed (`SEED_DEMO=0`) requires `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `WORKSPACE_NAME` for an empty database. The admin password is never logged.

## Operational boundaries

- There is no TLS, registration, password recovery, MFA, role management, distributed rate limiting, external identity check or certified electronic signature.
- A review link is a bearer capability; possession is not client identity verification.
- SQLite files and backups are not encrypted. A local file owner can modify the database or code.
- The Docker container runs as the non-root `node` user, but the host directory mounted at `./data` must also be protected.
- Backup/restore is manual and must use a stopped server for a reproducible count comparison. Restore writes a separate destination and clears supplier sessions.
- Docker build, HTTPS termination, firewall rules and host hardening must be verified in the target environment.

## Reporting

Report reproducible issues through GitHub Issues with the command, synthetic input, expected result and actual result. Do not include credentials, database files or real personal data.
