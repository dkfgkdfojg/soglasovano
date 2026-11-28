import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createApp } from '../server.js';

const artifacts = resolve('artifacts');
mkdirSync(artifacts, { recursive: true });

function tempDatabase(t) {
  const dir = mkdtempSync(join(artifacts, 'production-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return join(dir, 'test.sqlite');
}

function withEnvironment(t, values) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function login(base, email, password) {
  const response = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const body = await response.json();
  return { status: response.status, body, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

test('production seed: empty database with SEED_DEMO=0 and ADMIN_* creates one workspace and user', async t => {
  const dbPath = tempDatabase(t);
  withEnvironment(t, {
    SEED_DEMO: '0',
    ADMIN_EMAIL: 'Owner@Company.Example',
    ADMIN_PASSWORD: 'Production-Only-Password-2026!',
    WORKSPACE_NAME: 'ООО Тестовая мастерская'
  });
  const app = createApp({ dbPath });
  t.after(async () => { await app.close(); });
  const base = await app.listen(0);

  assert.equal(app.db.prepare('SELECT count(*) AS n FROM workspaces').get().n, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM quotes').get().n, 0);
  assert.equal(app.db.prepare('SELECT name FROM workspaces').get().name, 'ООО Тестовая мастерская');
  assert.equal(app.db.prepare('SELECT email FROM users').get().email, 'owner@company.example');

  const auth = await login(base, 'owner@company.example', 'Production-Only-Password-2026!');
  assert.equal(auth.status, 200, JSON.stringify(auth.body));
  const me = await fetch(`${base}/api/me`, { headers: { Cookie: auth.cookie } });
  assert.equal(me.status, 200);
  const profile = await me.json();
  assert.equal(profile.email, 'owner@company.example');
  assert.equal(profile.name, 'ООО Тестовая мастерская');

  const quotes = await fetch(`${base}/api/quotes`, { headers: { Cookie: auth.cookie } });
  assert.deepEqual(await quotes.json(), []);

  const demo = await login(base, 'north@example.test', 'Synthetic-Only-2026!');
  assert.equal(demo.status, 401);
});

test('production seed: missing ADMIN_* on an empty database fails clearly and creates no workspace', t => {
  const dbPath = tempDatabase(t);
  withEnvironment(t, {
    SEED_DEMO: '0',
    ADMIN_EMAIL: undefined,
    ADMIN_PASSWORD: undefined,
    WORKSPACE_NAME: undefined
  });

  assert.throws(
    () => createApp({ dbPath }),
    error => /SEED_DEMO=0/.test(error.message) && /ADMIN_EMAIL/.test(error.message) && /ADMIN_PASSWORD/.test(error.message) && /WORKSPACE_NAME/.test(error.message)
  );
});

test('demo mode remains the default and still seeds two synthetic workspaces', async t => {
  const dbPath = tempDatabase(t);
  withEnvironment(t, {
    SEED_DEMO: undefined,
    ADMIN_EMAIL: undefined,
    ADMIN_PASSWORD: undefined,
    WORKSPACE_NAME: undefined
  });
  const app = createApp({ dbPath });
  t.after(async () => { await app.close(); });
  const base = await app.listen(0);

  assert.equal(app.db.prepare('SELECT count(*) AS n FROM workspaces').get().n, 2);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM users').get().n, 2);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM quotes').get().n, 2);

  const north = await login(base, 'north@example.test', 'Synthetic-Only-2026!');
  assert.equal(north.status, 200);
  const quotes = await fetch(`${base}/api/quotes`, { headers: { Cookie: north.cookie } });
  assert.equal((await quotes.json()).length, 1);
});
