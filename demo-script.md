# Demo script

Run on the local machine with synthetic data.

## Start and health check

```sh
cd /home/mesopfile/Projects/income/soglasovano
tmp=$(mktemp -d)
PORT=4174 DB_PATH="$tmp/demo.sqlite" npm start
```

In another terminal, while the server is running:

```sh
curl -fsS http://127.0.0.1:4174/healthz
```

Expected result: `{"status":"ok","database":"ok"}`. Stop the server with `Ctrl+C` after the demo.

## Browser workflow

1. Open `http://127.0.0.1:4174`.
2. Log in with `north@example.test` / `Synthetic-Only-2026!`.
3. Open the seeded quote or create one with a client, scope and USD line item.
4. Save and publish a 24-hour review link; open it in a separate private window.
5. Request changes with a comment, return to the supplier window, create a new version, edit it and publish again.
6. Open the new link and accept it. Show history and JSON/CSV export.
7. Log out, then log in as `lighthouse@example.test` with the same synthetic password; its workspace cannot see the first workspace's quotes.

## Production seed

With an empty database and no demo users:

```sh
tmp=$(mktemp -d)
SEED_DEMO=0 ADMIN_EMAIL=owner@company.example ADMIN_PASSWORD='long-unique-password' WORKSPACE_NAME='Demo company' PORT=4176 DB_PATH="$tmp/prod.sqlite" npm start
```

Expected result: one workspace and one user are created; the password is not printed. If any `ADMIN_*` or `WORKSPACE_NAME` variable is missing, startup fails with a clear error.

## Backup and restore

With the server stopped, run:

```sh
node maintenance.js backup "$tmp/demo.sqlite" "$tmp/backup.sqlite"
node maintenance.js restore "$tmp/backup.sqlite" "$tmp/restored.sqlite"
PORT=4175 DB_PATH="$tmp/restored.sqlite" npm start
```

Expected result: both maintenance commands report `integrity: "ok"` and matching counts; the restored server requires a new login. Remove the temporary directory when finished: `rm -rf "$tmp"`.

## Automated checks

```sh
npm test
npm run test:browser
```

The browser check uses a fresh temporary Chromium profile and leaves reports under `artifacts/`.
