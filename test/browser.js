// Standalone Chromium/CDP check using Node's WebSocket, with a fresh isolated profile.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

const artifacts = resolve('artifacts'); mkdirSync(artifacts, { recursive: true });
const temp = mkdtempSync(join(artifacts, 'browser-'));
const app = createApp({ dbPath: join(temp, 'browser.sqlite') });
const base = await app.listen(0);
const child = spawn(process.env.CHROMIUM ?? '/usr/bin/chromium', ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${join(temp, 'profile')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let browserErrors = ''; child.stderr.on('data', chunk => { browserErrors = (browserErrors + chunk).slice(-5000); });
let socket;
const errors = [], networkFailures = [], checks = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try { port = readFileSync(join(temp, 'profile/DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch {}
    if (child.exitCode !== null) throw Error(`Chromium exited: ${browserErrors}`);
    await sleep(100);
  }
  assert(port, `Chromium did not start: ${browserErrors}`);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0; const pending = new Map();
  socket.onmessage = message => {
    const payload = JSON.parse(message.data);
    if (payload.id) { const entry = pending.get(payload.id); if (entry) { pending.delete(payload.id); payload.error ? entry.reject(Error(JSON.stringify(payload.error))) : entry.resolve(payload.result); } }
    if (payload.method === 'Runtime.exceptionThrown') errors.push(payload.params.exceptionDetails.text);
    if (payload.method === 'Log.entryAdded' && payload.params.entry.level === 'error') {
      const entry = payload.params.entry;
      if (!entry.text.includes('401') && !entry.url?.endsWith('/favicon.ico')) errors.push(entry.text);
    }
    if (payload.method === 'Network.loadingFailed') networkFailures.push(payload.params.errorText);
  };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 15000);
    pending.set(id, { resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? 'Browser evaluation failed');
    return result.result.value;
  };
  async function wait(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await sleep(60); }
    await shot('browser-failure');
    throw Error(`UI timeout: ${expression}; body: ${await evaluate('document.body.innerText.slice(0,700)')}`);
  }
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill = (selector, value) => evaluate(`(() => { const e=document.querySelector(${JSON.stringify(selector)}); e.value=${JSON.stringify(value)}; e.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  async function shot(name) {
    await evaluate('document.getAnimations().forEach(animation => animation.finish())');
    await sleep(300);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(join(artifacts, `${name}.png`), Buffer.from(data, 'base64'));
  }
  async function viewport(width, height = 1000) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(100);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `Horizontal page overflow at ${width}`);
  }
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('Network.enable');
  await cdp('Page.bringToFront');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await viewport(1280);
  await cdp('Page.navigate', { url: base }); await wait('!!document.querySelector("#login")');
  await shot('login-desktop');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.activeElement.className'), 'skip');
  checks.push('Keyboard Tab reaches skip link');
  await viewport(390, 844); await shot('login-mobile');
  await viewport(1280);
  await evaluate('document.querySelector("#login button[type=submit]").focus()');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait('!!document.querySelector("#detail")');
  checks.push('Keyboard Enter submits login; editor focuses client input');
  await shot('dashboard-desktop');
  await click('[data-action="new"]'); await wait('!!document.querySelector("#editor")');
  assert.equal(await evaluate('document.activeElement.name'), 'client');
  await fill('[name="client"]', 'Демо: браузерный сценарий');
  await fill('[name="scope"]', 'Исследование и прототип. Проверка <img src=x onerror=alert(1)>');
  await fill('[name="description"]', 'Дизайн страницы'); await fill('[name="quantity"]', '2'); await fill('[name="price"]', '250.50');
  await fill('[name="privateNote"]', 'PRIVATE_BROWSER_NOTE');
  await viewport(390, 844); await shot('editor-mobile');
  await click('#editor button[type="submit"]'); await wait('!!document.querySelector("[data-action=publish]")');
  assert.equal(await evaluate('document.querySelectorAll("#detail img").length'), 0);
  await click('[data-action="publish"]'); await wait('!!document.querySelector("#review-link")');
  const review1 = await evaluate('document.querySelector("#review-link").value');
  await cdp('Page.navigate', { url: review1 }); await wait('!!document.querySelector("#decision")');
  assert.equal(await evaluate('document.body.innerText.includes("PRIVATE_BROWSER_NOTE")'), false);
  await shot('review-mobile');
  await fill('#comment', 'Добавь передачу исходников');
  await click('[value="CHANGES_REQUESTED"]'); await wait('!!document.querySelector(".decision-box")');
  assert((await evaluate('document.querySelector(".decision-box").innerText')).includes('Нужны изменения'));
  await cdp('Page.navigate', { url: base }); await wait('!!document.querySelector("[data-action=revise]")');
  await click('[data-action="revise"]'); await wait('!!document.querySelector("#editor")');
  await fill('[name="scope"]', 'Исследование, прототип и передача исходников.');
  await click('#editor button[type="submit"]'); await wait('!!document.querySelector("[data-action=publish]")');
  await click('[data-action="publish"]'); await wait('!!document.querySelector("#review-link")');
  const review2 = await evaluate('document.querySelector("#review-link").value');
  assert.notEqual(review1, review2);
  await cdp('Page.navigate', { url: review2 }); await wait('!!document.querySelector("#decision")');
  await viewport(1280); await shot('review-desktop');
  await click('[value="ACCEPTED"]'); await wait('!!document.querySelector(".decision-box")');
  assert((await evaluate('document.querySelector(".decision-box").innerText')).includes('Согласовано'));
  await cdp('Page.navigate', { url: base }); await wait('!!document.querySelector("#detail")');
  await viewport(390, 844); await shot('dashboard-mobile');
  assert((await evaluate('document.querySelector(".history").innerText')).includes('Версия 2'));
  checks.push('UI create → publish → request changes → revise → publish → accept');
  checks.push('Private note absent in client view; HTML input rendered as text');
  checks.push('1280px and 390px layouts: no document horizontal overflow');
  const exportCheck = await evaluate(`(async()=>{const url=document.querySelector('.exports a').href;const r=await fetch(url);const j=await r.json();return {status:r.status,versions:j.quote.revisions.length,action:j.quote.revisions.at(-1).decision.action}})()`);
  assert.deepEqual(exportCheck, { status: 200, versions: 2, action: 'ACCEPTED' });
  checks.push('Authenticated UI export returns both versions and acceptance');
  assert.deepEqual(errors, []); assert.deepEqual(networkFailures, []);
  const report = { passed: true, browser: (await cdp('Browser.getVersion')).product, checks, consoleErrors: errors, networkFailures, screenshots: ['login-desktop', 'login-mobile', 'dashboard-desktop', 'editor-mobile', 'review-mobile', 'review-desktop', 'dashboard-mobile'] };
  writeFileSync(join(artifacts, 'browser-report.json'), JSON.stringify(report, null, 2));
  rmSync(join(artifacts, 'browser-failure.png'), { force: true });
  console.log(JSON.stringify(report, null, 2));
} finally {
  socket?.close();
  if (child.exitCode === null) { child.kill('SIGTERM'); await Promise.race([once(child, 'exit'), sleep(5000)]); }
  if (child.exitCode === null) child.kill('SIGKILL');
  await app.close();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
