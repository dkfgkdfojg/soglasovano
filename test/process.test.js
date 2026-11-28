import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';

test('real server process: HTTP, graceful stop, persistent restart, backup/restore CLI and restored login', async () => {
  mkdirSync(resolve('artifacts'), { recursive: true });
  const temp = mkdtempSync(resolve('artifacts/process-'));
  let child;
  async function start(db) {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '0', DB_PATH: db }, stdio: ['ignore', 'pipe', 'pipe'] });
    return new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(Error('Server startup timeout')), 10000);
      child.stdout.on('data', chunk => { output += chunk; const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0]; if (url) { clearTimeout(timeout); resolve(url); } });
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('exit', code => { clearTimeout(timeout); if (!output.includes('http://')) reject(Error(`Server exited: ${code}`)); });
    });
  }
  async function stop() { if (child && child.exitCode === null) { const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; } }
  async function login(base) {
    const response = await fetch(base + '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'north@example.test', password: 'Synthetic-Only-2026!' }) });
    assert.equal(response.status, 200); const { csrf } = await response.json();
    return { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-CSRF-Token': csrf, Origin: base, 'Content-Type': 'application/json' };
  }
  try {
    const source = join(temp, 'source.sqlite'), backup = join(temp, 'backup.sqlite'), restored = join(temp, 'restored.sqlite');
    let base = await start(source), headers = await login(base);
    const response = await fetch(base + '/api/quotes', { method: 'POST', headers, body: JSON.stringify({ client: 'Демо: перезапуск', scope: 'Сохранить между процессами', items: [{ description: 'Услуга', quantity: 1, price: 500 }] }) });
    assert.equal(response.status, 201); const quote = await response.json();
    await stop(); base = await start(source);
    assert.equal((await (await fetch(base + `/api/quotes/${quote.id}`, { headers })).json()).revisions[0].client, 'Демо: перезапуск');
    await stop();
    const execute = promisify(execFile);
    const backupResult = JSON.parse((await execute(process.execPath, ['maintenance.js', 'backup', source, backup])).stdout);
    const restoreResult = JSON.parse((await execute(process.execPath, ['maintenance.js', 'restore', backup, restored])).stdout);
    assert.deepEqual(backupResult.counts, { quotes: 3, revisions: 3, publications: 0, decisions: 0, events: 3 });
    assert.deepEqual(restoreResult.counts, backupResult.counts);
    assert.equal(restoreResult.integrity, 'ok');
    base = await start(restored);
    assert.equal((await fetch(base + '/api/me', { headers })).status, 401);
    headers = await login(base);
    assert.equal((await (await fetch(base + `/api/quotes/${quote.id}`, { headers })).json()).revisions[0].total, 500);
  } finally { await stop(); rmSync(temp, { recursive: true, force: true }); }
});
