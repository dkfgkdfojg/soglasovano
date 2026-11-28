import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import { createApp, csvCell } from '../server.js';
import { counts, hash } from '../db.js';
import { copyDatabase } from '../maintenance.js';

const data = (overrides = {}) => ({ client: 'Демо: клиент', scope: 'Прототип и исследование', privateNote: 'ONLY_SUPPLIER_SECRET', items: [{ description: 'Прототип', quantity: 2, price: 12345 }, { description: 'Передача', quantity: 1, price: 0 }], ...overrides });
async function fixture(t) {
  const parent = resolve('artifacts'); mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'test-')), dbPath = join(dir, 'test.sqlite');
  let app = createApp({ dbPath, clock: () => now }), now = Date.now(), base = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  async function request(path, { method = 'GET', body, auth, token, headers = {} } = {}) {
    const response = await fetch(base + path, { method, headers: { ...(method !== 'GET' ? { Origin: base, 'Content-Type': 'application/json' } : {}), ...(auth ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}), ...(token ? { Authorization: `Bearer ${token}`, 'X-CSRF-Token': hash(`review-csrf:${token}`) } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const content = await response.text();
    return { status: response.status, body: response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(content) : content, headers: response.headers };
  }
  async function login(email = 'north@example.test') {
    const r = await request('/api/login', { method: 'POST', body: { email, password: 'Synthetic-Only-2026!' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { cookie: r.headers.get('set-cookie').split(';')[0], csrf: r.body.csrf };
  }
  async function create(auth, body = data()) {
    const r = await request('/api/quotes', { method: 'POST', auth, body }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body;
  }
  async function action(auth, q, name, body = {}) {
    return request(`/api/quotes/${q.id}/${name}`, { method: 'POST', auth, body: { revisionId: q.revisions.at(-1).id, ...body } });
  }
  async function publish(auth, q, hours = 24) {
    const r = await action(auth, q, 'publish', { expiresHours: hours }); assert.equal(r.status, 200, JSON.stringify(r.body));
    return { token: new URL(r.body.url).hash.slice(1), quote: r.body.quote };
  }
  return { request, login, create, action, publish, dir, dbPath, get base() { return base; }, get db() { return app.db; }, advance: ms => now += ms, async restart() { await app.close(); app = createApp({ dbPath, clock: () => now }); base = await app.listen(0); } };
}

test('happy path: create → publish → changes → revise → publish → accept → exports, metrics, restart and restore', async t => {
  const f = await fixture(t), auth = await f.login();
  let q = await f.create(auth, data({ client: '=HYPERLINK("synthetic")', scope: 'Строка 1\nСтрока 2, "кавычки"' }));
  assert.equal(q.revisions[0].total, 24690);
  let pub = await f.publish(auth, q); q = pub.quote;
  const firstSnapshot = JSON.stringify(q.revisions[0].items);
  let guest = await f.request('/api/review', { token: pub.token });
  assert.equal(guest.status, 200); assert.equal(guest.body.revision.privateNote, undefined);
  assert(!JSON.stringify(guest.body).includes('ONLY_SUPPLIER_SECRET'));
  assert.equal((await f.request('/api/review', { method: 'POST', token: pub.token, body: { action: 'CHANGES_REQUESTED', comment: ' ' } })).status, 400);
  f.advance(5000);
  assert.equal((await f.request('/api/review', { method: 'POST', token: pub.token, body: { action: 'CHANGES_REQUESTED', comment: 'Добавь передачу макета' } })).status, 200);
  assert.equal((await f.action(auth, q, 'draft', data())).status, 409);
  let changed = await f.action(auth, q, 'revise'); assert.equal(changed.status, 200); q = changed.body.quote;
  changed = await f.action(auth, q, 'draft', data({ client: '=HYPERLINK("synthetic")', items: [{ description: 'Новая работа', quantity: 1, price: 35000 }] }));
  assert.equal(changed.status, 200); q = changed.body.quote;
  pub = await f.publish(auth, q); q = pub.quote;
  f.advance(10000);
  const decision = await f.request('/api/review', { method: 'POST', token: pub.token, body: { action: 'ACCEPTED', comment: '' } });
  assert.equal(decision.status, 200);
  const exported = await f.request(`/api/quotes/${q.id}/export.json`, { auth });
  assert.equal(exported.status, 200); assert.equal(exported.body.quote.revisions.length, 2);
  assert.equal(JSON.stringify(exported.body.quote.revisions[0].items), firstSnapshot);
  assert.equal(exported.body.quote.revisions[0].decision.action, 'CHANGES_REQUESTED');
  assert.equal(exported.body.quote.revisions[1].decision.action, 'ACCEPTED');
  assert.equal(exported.body.quote.events.filter(e => ['ACCEPTED', 'CHANGES_REQUESTED'].includes(e.action)).length, 2);
  const csv = await f.request(`/api/quotes/${q.id}/export.csv`, { auth });
  assert.equal(csv.status, 200); assert(csv.body.includes('"\'=HYPERLINK(""synthetic"")"'));
  assert(csv.body.includes('"Строка 1\nСтрока 2, ""кавычки"""'));
  const metrics = await f.request('/api/metrics', { auth });
  assert.deepEqual(metrics.body, { published: 2, accepted: 1, decisions: 2, decisionLatencyMs: 7500, synthetic: true });
  const before = counts(f.db);
  assert.deepEqual(before, { quotes: 3, revisions: 4, publications: 2, decisions: 2, events: 9 });
  await f.restart();
  assert.equal((await f.request(`/api/quotes/${q.id}`, { auth })).body.revisions[1].decision.action, 'ACCEPTED');
  const backup = join(f.dir, 'backup.sqlite'), restored = join(f.dir, 'restored.sqlite');
  assert.deepEqual((await copyDatabase(f.dbPath, backup)).counts, before);
  const result = await copyDatabase(backup, restored, { restore: true });
  assert.deepEqual(result.counts, before); assert.equal(result.sessionsCleared, true);
  const restoredDb = new DatabaseSync(restored);
  assert.equal(restoredDb.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
  assert.equal(restoredDb.prepare('PRAGMA foreign_key_check').all().length, 0); restoredDb.close();
  await assert.rejects(copyDatabase(backup, restored), /уже существует/);
  const restoredApp = createApp({ dbPath: restored }), restoredUrl = await restoredApp.listen(0);
  try { const response = await fetch(restoredUrl + '/api/login', { method: 'POST', headers: { Origin: restoredUrl, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'north@example.test', password: 'Synthetic-Only-2026!' }) }); assert.equal(response.status, 200); }
  finally { await restoredApp.close(); }
});

test('isolation: foreign workspace cannot read, edit, publish, revoke or export; guest sees only its revision', async t => {
  const f = await fixture(t), a = await f.login(), b = await f.login('lighthouse@example.test');
  const q = await f.create(a), pub = await f.publish(a, q);
  for (const suffix of ['', '/export.json', '/export.csv']) assert.equal((await f.request(`/api/quotes/${q.id}${suffix}`, { auth: b })).status, 404);
  for (const action of ['draft', 'revise', 'publish', 'revoke']) assert.equal((await f.action(b, q, action, { ...data(), expiresHours: 24 })).status, 404);
  assert.equal((await f.request('/api/quotes', { auth: b })).body.some(item => item.id === q.id), false);
  assert.equal((await f.request('/api/metrics', { auth: b })).body.published, 0);
  assert.equal((await f.request('/api/quotes', { token: pub.token })).status, 401);
  assert.equal((await f.request(`/api/quotes/${q.id}/export.json`, { token: pub.token })).status, 401);
  const guest = await f.request('/api/review', { token: pub.token });
  assert.equal(guest.body.revision.id, q.revisions[0].id);
  assert(!JSON.stringify(guest.body).includes('workspace'));
  assert.equal((await f.request('/api/review', { token: 'a'.repeat(43) })).status, 404);
  assert.equal((await f.request('/api/review', { token: pub.token.slice(1) })).status, 404);
});

test('security: session expiry/logout, CSRF, Origin, Host, malformed payloads and CSP', async t => {
  const f = await fixture(t), a = await f.login();
  assert.equal((await f.request('/api/quotes')).status, 401);
  assert.equal((await f.request('/api/quotes', { auth: { cookie: 'session=' + 'x'.repeat(43), csrf: a.csrf } })).status, 401);
  assert.equal((await f.request('/api/quotes', { method: 'POST', auth: a, body: data(), headers: { 'X-CSRF-Token': '' } })).status, 403);
  for (const origin of ['', 'null', 'https://evil.example', 'http://localhost:4173']) {
    assert.equal((await f.request('/api/quotes', { method: 'POST', auth: a, body: data(), headers: { Origin: origin } })).status, 403);
    assert.equal((await f.request('/api/login', { method: 'POST', body: { email: 'north@example.test', password: 'Synthetic-Only-2026!' }, headers: { Origin: origin } })).status, 403);
  }
  // fetch normalizes Host; use raw HTTP to actually send a rebinding-style host.
  const hostileHostStatus = await new Promise((resolve, reject) => {
    http.get(f.base + '/api/me', { headers: { Host: 'evil.example', Cookie: a.cookie } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(hostileHostStatus, 403);
  assert.equal((await f.request('/api/me', { auth: a, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await f.request('/api/quotes', { method: 'POST', auth: a, body: '{broken' })).status, 400);
  assert.equal((await f.request('/api/quotes', { method: 'POST', auth: a, body: data(), headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await f.request('/api/quotes', { method: 'POST', auth: a, body: { scope: 'x'.repeat(70000) } })).status, 413);
  const page = await f.request('/'); assert.equal(page.status, 200);
  assert(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const q = await f.create(a), pub = await f.publish(a, q);
  assert.equal((await f.request('/api/review', { method: 'POST', token: pub.token, body: { action: 'ACCEPTED' }, headers: { 'X-CSRF-Token': 'bad' } })).status, 403);
  assert.equal((await f.request('/api/logout', { method: 'POST', auth: a, body: {} })).status, 200);
  assert.equal((await f.request('/api/me', { auth: a })).status, 401);
  const b = await f.login(); f.advance(8 * 3600000);
  assert.equal((await f.request('/api/me', { auth: b })).status, 401);
});

test('stale, revoked and expired links reject both reads and decisions; newer draft does not silently edit published data', async t => {
  const f = await fixture(t), auth = await f.login();
  const q = await f.create(auth), first = await f.publish(auth, q);
  const next = (await f.action(auth, first.quote, 'revise')).body.quote;
  assert.equal((await f.request('/api/review', { token: first.token })).status, 200);
  const second = await f.publish(auth, next);
  for (const method of ['GET', 'POST']) assert.equal((await f.request('/api/review', { method, token: first.token, ...(method === 'POST' ? { body: { action: 'ACCEPTED' } } : {}) })).status, 410);
  assert.equal((await f.action(auth, second.quote, 'revoke')).status, 200);
  assert.equal((await f.action(auth, second.quote, 'revoke')).status, 200);
  assert.equal((await f.request('/api/review', { token: second.token })).status, 410);
  assert.equal((await f.request('/api/review', { method: 'POST', token: second.token, body: { action: 'ACCEPTED' } })).status, 410);
  const expiring = await f.publish(auth, await f.create(auth), 1);
  f.advance(3600000);
  assert.equal((await f.request('/api/review', { token: expiring.token })).status, 410);
  assert.equal((await f.request('/api/review', { method: 'POST', token: expiring.token, body: { action: 'CHANGES_REQUESTED', comment: 'test' } })).status, 410);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM decisions').get().n, 0);
});

test('atomic decisions: concurrent duplicate retries create exactly one event, conflicts fail, accepted content stays immutable', async t => {
  const f = await fixture(t), auth = await f.login(), q = await f.create(auth), pub = await f.publish(auth, q);
  const decide = (action, comment = '') => f.request('/api/review', { method: 'POST', token: pub.token, body: { action, comment } });
  const duplicates = await Promise.all(Array.from({ length: 10 }, () => decide('ACCEPTED')));
  assert(duplicates.every(r => r.status === 200));
  assert.equal(duplicates.filter(r => !r.body.repeated).length, 1);
  assert.equal((await decide('CHANGES_REQUESTED', 'Изменить')).status, 409);
  assert.equal((await decide('ACCEPTED', 'Другой комментарий')).status, 409);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM decisions').get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM events WHERE action='ACCEPTED'").get().n, 1);
  assert.equal((await f.action(auth, pub.quote, 'draft', data())).status, 409);
  const id = q.revisions[0].id;
  assert.throws(() => f.db.prepare('UPDATE revisions SET total=1 WHERE id=?').run(id), /immutable/);
  for (const table of ['decisions', 'events', 'publications']) {
    assert.throws(() => f.db.exec(`DELETE FROM ${table}`), /immutable/);
  }
  const next = (await f.action(auth, pub.quote, 'revise')).body.quote;
  assert.equal(next.revisions[0].decision.action, 'ACCEPTED');
  const second = await f.publish(auth, next);
  const results = await Promise.all(['ACCEPTED', 'CHANGES_REQUESTED'].map(action => f.request('/api/review', { method: 'POST', token: second.token, body: { action, comment: 'Конкурентный запрос' } })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('boundaries: strict integer cents, safe sums, input size and SQL injection text', async t => {
  const f = await fixture(t), auth = await f.login();
  const invalid = [data({ client: '' }), data({ scope: '  ' }), data({ items: [] }), data({ items: [null] }), data({ items: [{ description: 'a', quantity: 1.5, price: 1 }] }), data({ items: [{ description: 'a', quantity: '1', price: 1 }] }), data({ items: [{ description: 'a', quantity: 0, price: 1 }] }), data({ items: [{ description: 'a', quantity: 1, price: -1 }] }), data({ items: [{ description: 'a', quantity: 1, price: 1.5 }] }), data({ items: [{ description: 'a', quantity: 1000000, price: 1000000000000 }] }), data({ items: Array(51).fill({ description: 'a', quantity: 1, price: 1 }) }), data({ privateNote: 'x'.repeat(2001) })];
  for (const body of invalid) assert.equal((await f.request('/api/quotes', { method: 'POST', auth, body })).status, 400, JSON.stringify(body).slice(0, 150));
  const q = await f.create(auth, data({ client: "'; DROP TABLE quotes; --", scope: '<img src=x onerror=alert(1)>', total: 1 }));
  assert.equal(q.revisions[0].total, 24690);
  assert.equal(q.revisions[0].client, "'; DROP TABLE quotes; --");
  const boundary = await f.create(auth, data({ items: [{ description: 'Максимум', quantity: 1, price: 1000000000000 }] }));
  assert.equal(boundary.revisions[0].total, 1000000000000);
  for (const expiresHours of [0, 721, 1.5, '24']) assert.equal((await f.action(auth, q, 'publish', { expiresHours })).status, 400);
  assert.equal((await f.action(auth, q, 'draft', { ...data(), revisionId: -1 })).status, 409);
});

test('CSV escaping covers formulas, leading whitespace, quotes, commas and newlines', () => {
  for (const value of ['=SUM(A1)', '+1', '-1', '@x', '  =1', '\tvalue', '\rvalue', '\nvalue']) assert(csvCell(value).startsWith('"\''));
  assert.equal(csvCell('a,"b"\nc'), '"a,""b""\nc"');
  assert.equal(csvCell('Простой текст'), '"Простой текст"');
});

test('token is bound to a revision; supplier can revoke current publication while a new draft exists', async t => {
  const f = await fixture(t), auth = await f.login();
  const first = await f.publish(auth, await f.create(auth));
  const other = await f.publish(auth, await f.create(auth));
  const decision = await f.request('/api/review', { method: 'POST', token: first.token, body: { action: 'ACCEPTED', revisionId: other.quote.revisions[0].id } });
  assert.equal(decision.status, 200);
  assert.equal(decision.body.decision.revision_id, first.quote.revisions[0].id);
  assert.equal((await f.request('/api/review', { token: other.token })).body.revision.decision, null);
  assert.equal((await f.action(auth, other.quote, 'revise')).status, 200);
  assert.equal((await f.action(auth, other.quote, 'revoke')).status, 200);
  assert.equal((await f.request('/api/review', { token: other.token })).status, 410);
  assert.equal((await f.request('/api/quotes/999999999999999999999999', { auth })).status, 404);
  const stored = f.db.prepare('SELECT token_hash FROM publications').all();
  assert(stored.every(row => row.token_hash !== first.token && row.token_hash !== other.token));
});

test('login rejects wrong credentials and throttles repeated guesses', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 12; i++) assert.equal((await f.request('/api/login', { method: 'POST', body: { email: 'nobody@example.test', password: 'incorrect' } })).status, 401);
  assert.equal((await f.request('/api/login', { method: 'POST', body: { email: 'north@example.test', password: 'Synthetic-Only-2026!' } })).status, 429);
  f.advance(60001); await f.login();
});
