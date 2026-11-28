import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { openDatabase, transaction, randomToken, hash, passwordMatches } from './db.js';

const root = dirname(fileURLToPath(import.meta.url));
const MAX_TOTAL = 1_000_000_000_000;
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };
const text = (value, name, max, required = true) => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(400, `${name}: проверь текст (до ${max} символов).`);
  return value.trim();
};
export function validateQuote(input) {
  if (!input || typeof input !== 'object') fail(400, 'Нужны данные сметы.');
  const body = { client: text(input.client, 'Клиент', 160), scope: text(input.scope, 'Объём работ', 5000), privateNote: text(input.privateNote ?? '', 'Заметка', 2000, false), items: [] };
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50) fail(400, 'Добавь от 1 до 50 позиций.');
  let total = 0;
  for (const item of input.items) {
    if (!item || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000 || !Number.isSafeInteger(item.price) || item.price < 0 || item.price > MAX_TOTAL) fail(400, 'Количество — целое от 1 до 1 000 000; цена — целые центы от 0 до 1 000 000 000 000.');
    total += item.quantity * item.price;
    if (!Number.isSafeInteger(total) || total > MAX_TOTAL) fail(400, 'Сумма превышает предел 1 000 000 000 000 центов.');
    body.items.push({ description: text(item.description, 'Название позиции', 300), quantity: item.quantity, price: item.price });
  }
  return { body, total };
}
export function csvCell(value) {
  let s = String(value ?? '');
  if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = `'${s}`;
  return `"${s.replaceAll('"', '""')}"`;
}
async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'Используй application/json.');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 65536) fail(413, 'Запрос слишком большой (максимум 64 КБ).'); chunks.push(chunk); }
  try { const body = JSON.parse(Buffer.concat(chunks).toString()); if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error(); return body; }
  catch { fail(400, 'Некорректный JSON.'); }
}

export function createApp({ dbPath = resolve(root, 'data/demo.sqlite'), clock = Date.now, seedDemo, adminEmail, adminPassword, workspaceName } = {}) {
  const db = openDatabase(dbPath, { seedDemo, adminEmail, adminPassword, workspaceName });
  const loginAttempts = new Map();
  const dummyPassword = db.prepare('SELECT password FROM users LIMIT 1').get().password;
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const event = (q, r, action) => run('INSERT INTO events(quote_id,revision_id,action,created) VALUES(?,?,?,?)', q, r, action, clock());
  function owned(id, user) {
    const quote = one('SELECT * FROM quotes WHERE id=? AND workspace_id=?', id, user.workspace_id);
    if (!quote) fail(404, 'Смета не найдена.');
    return quote;
  }
  function revisionView(r, guest = false) {
    const body = JSON.parse(r.body);
    if (guest) delete body.privateNote;
    const publication = one('SELECT created,expires FROM publications WHERE revision_id=?', r.id);
    const decision = one('SELECT action,comment,created FROM decisions WHERE revision_id=?', r.id);
    const revoked = !!one('SELECT 1 FROM revocations WHERE revision_id=?', r.id);
    const q = one('SELECT published_revision FROM quotes WHERE id=?', r.quote_id);
    const status = decision?.action ?? (!publication ? 'DRAFT' : revoked ? 'REVOKED' : q.published_revision !== r.id ? 'SUPERSEDED' : publication.expires <= clock() ? 'EXPIRED' : 'PUBLISHED');
    return { id: r.id, number: r.number, ...body, total: r.total, created: r.created, publication: publication ?? null, decision: decision ?? null, revoked, status };
  }
  function quoteView(q) {
    return { id: q.id, publishedRevision: q.published_revision, revisions: all('SELECT * FROM revisions WHERE quote_id=? ORDER BY number', q.id).map(r => revisionView(r)), events: all('SELECT e.id,r.number AS revision,e.action,e.created FROM events e JOIN revisions r ON r.id=e.revision_id WHERE e.quote_id=? ORDER BY e.id', q.id) };
  }
  function review(req) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(404, 'Ссылка не найдена.');
    const pub = one('SELECT * FROM publications WHERE token_hash=?', hash(token));
    if (!pub) fail(404, 'Ссылка не найдена.');
    const r = one('SELECT * FROM revisions WHERE id=?', pub.revision_id);
    const q = one('SELECT * FROM quotes WHERE id=?', r.quote_id);
    if (one('SELECT 1 FROM revocations WHERE revision_id=?', r.id)) fail(410, 'Ссылка отозвана. Запроси новую у поставщика.');
    if (pub.expires <= clock()) fail(410, 'Срок ссылки истёк. Запроси новую версию.');
    if (q.published_revision !== r.id) fail(410, 'Эта версия устарела. Используй ссылку на новую версию.');
    return { r, pub, csrf: hash(`review-csrf:${token}`) };
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data, type = 'application/json; charset=utf-8') => { res.writeHead(status, { 'Content-Type': type }); res.end(type.startsWith('application/json') ? JSON.stringify(data) : data); };
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      if (req.headers.host !== new URL(origin).host) fail(403, 'Открой приложение по адресу 127.0.0.1 и правильному порту.');
      if (req.headers['sec-fetch-site'] === 'cross-site') fail(403, 'Межсайтовый запрос запрещён.');
      const path = new URL(req.url, origin).pathname;
      if (path === '/healthz' && req.method === 'GET') {
        const integrity = one('PRAGMA integrity_check')?.integrity_check;
        if (integrity !== 'ok') fail(503, 'Проверка базы данных не пройдена.');
        return send(200, { status: 'ok', database: 'ok' });
      }
      const mutation = !['GET', 'HEAD'].includes(req.method);
      if (mutation && req.headers.origin !== origin) fail(403, 'Origin не совпадает. Обнови страницу приложения.');
      if (req.method === 'GET' && ['/', '/review', '/app.js', '/style.css'].includes(path)) {
        const file = path === '/' || path === '/review' ? 'index.html' : path.slice(1);
        const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
        return send(200, readFileSync(resolve(root, 'public', file)), `${type}; charset=utf-8`);
      }
      if (path === '/api/login' && req.method === 'POST') {
        const body = await readBody(req);
        const email = text(body.email, 'Email', 160).toLowerCase();
        const password = text(body.password, 'Пароль', 200);
        const now = clock();
        for (const [key, entry] of loginAttempts) if (entry.until <= now) loginAttempts.delete(key);
        const key = req.socket.remoteAddress;
        const attempt = loginAttempts.get(key) ?? { count: 0, until: now + 60000 };
        if (++attempt.count > 12) fail(429, 'Слишком много входов. Подожди минуту.');
        loginAttempts.set(key, attempt);
        const user = one('SELECT * FROM users WHERE email=?', email);
        const matches = passwordMatches(password, user?.password ?? dummyPassword);
        if (!user || !matches) fail(401, 'Неверный email или пароль.');
        const token = randomToken(), csrf = randomToken();
        run('DELETE FROM sessions WHERE expires<=?', now);
        const old = /(?:^|;\s*)session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
        if (old) run('DELETE FROM sessions WHERE hash=?', hash(old));
        run('INSERT INTO sessions VALUES(?,?,?,?)', hash(token), user.id, csrf, now + 8 * 3600000);
        res.setHeader('Set-Cookie', `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
        return send(200, { csrf });
      }
      if (path === '/api/review' && ['GET', 'POST'].includes(req.method)) {
        // Recheck the capability inside the decision transaction, after reading the body.
        if (req.method === 'GET') { const { r, csrf } = review(req); return send(200, { revision: revisionView(r, true), csrf }); }
        const body = await readBody(req);
        const result = transaction(db, () => {
          const { r, csrf } = review(req);
          if (req.headers['x-csrf-token'] !== csrf) fail(403, 'Не пройдена проверка CSRF. Обнови страницу.');
          if (!['ACCEPTED', 'CHANGES_REQUESTED'].includes(body.action)) fail(400, 'Выбери допустимое решение.');
          const comment = text(body.comment ?? '', 'Комментарий', 2000, body.action === 'CHANGES_REQUESTED');
          const previous = one('SELECT * FROM decisions WHERE revision_id=?', r.id);
          if (previous) {
            if (previous.action !== body.action || previous.comment !== comment) fail(409, 'Решение уже зафиксировано; изменить его нельзя.');
            return { decision: previous, repeated: true };
          }
          const id = run('INSERT INTO decisions(revision_id,action,comment,created) VALUES(?,?,?,?)', r.id, body.action, comment, clock()).lastInsertRowid;
          event(r.quote_id, r.id, body.action);
          return { decision: one('SELECT * FROM decisions WHERE id=?', id), repeated: false };
        });
        return send(200, result);
      }
      if (!path.startsWith('/api/')) fail(404, 'Страница не найдена.');
      const cookie = /(?:^|;\s*)session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
      const user = cookie && one('SELECT u.id,u.workspace_id,u.email,s.csrf,w.name FROM sessions s JOIN users u ON u.id=s.user_id JOIN workspaces w ON w.id=u.workspace_id WHERE s.hash=? AND s.expires>?', hash(cookie), clock());
      if (!user) fail(401, 'Войди в демо-пространство.');
      if (mutation && req.headers['x-csrf-token'] !== user.csrf) fail(403, 'Не пройдена проверка CSRF. Обнови страницу.');
      if (path === '/api/me' && req.method === 'GET') return send(200, user);
      if (path === '/api/logout' && req.method === 'POST') {
        run('DELETE FROM sessions WHERE hash=?', hash(cookie));
        res.setHeader('Set-Cookie', 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
        return send(200, { ok: true });
      }
      if (path === '/api/metrics' && req.method === 'GET') {
        const metrics = one(`SELECT count(p.revision_id) AS published, count(CASE WHEN d.action='ACCEPTED' THEN 1 END) AS accepted, count(d.id) AS decisions, avg(d.created-p.created) AS decisionLatencyMs FROM publications p JOIN revisions r ON r.id=p.revision_id JOIN quotes q ON q.id=r.quote_id LEFT JOIN decisions d ON d.revision_id=r.id WHERE q.workspace_id=?`, user.workspace_id);
        return send(200, { ...metrics, synthetic: true });
      }
      if (path === '/api/quotes' && req.method === 'GET') return send(200, all('SELECT * FROM quotes WHERE workspace_id=? ORDER BY id DESC', user.workspace_id).map(quoteView));
      if (path === '/api/quotes' && req.method === 'POST') {
        const { body, total } = validateQuote(await readBody(req));
        const id = transaction(db, () => {
          const q = run('INSERT INTO quotes(workspace_id,created) VALUES(?,?)', user.workspace_id, clock()).lastInsertRowid;
          const r = run('INSERT INTO revisions(quote_id,number,body,total,created) VALUES(?,1,?,?,?)', q, JSON.stringify(body), total, clock()).lastInsertRowid;
          event(q, r, 'DRAFT_CREATED'); return Number(q);
        });
        return send(201, quoteView(owned(id, user)));
      }
      const match = /^\/api\/quotes\/([1-9]\d*)(?:\/(draft|revise|publish|revoke|export\.json|export\.csv))?$/.exec(path);
      if (!match) fail(404, 'Маршрут не найден.');
      if (!Number.isSafeInteger(Number(match[1]))) fail(404, 'Смета не найдена.');
      const q = owned(Number(match[1]), user), action = match[2];
      if (!action && req.method === 'GET') return send(200, quoteView(q));
      if (action?.startsWith('export.') && req.method === 'GET') {
        const data = quoteView(q);
        res.setHeader('Content-Disposition', `attachment; filename="quote-${q.id}.${action.split('.')[1]}"`);
        if (action === 'export.json') return send(200, { format: 1, currency: 'USD', tax: 'not calculated', quote: data });
        const rows = [['quote', 'revision', 'client', 'scope', 'total_cents', 'currency', 'status', 'decision', 'comment', 'decision_at'], ...data.revisions.map(r => [q.id, r.number, r.client, r.scope, r.total, 'USD', r.status, r.decision?.action, r.decision?.comment, r.decision ? new Date(r.decision.created).toISOString() : ''])];
        return send(200, '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv; charset=utf-8');
      }
      if (req.method !== 'POST') fail(405, 'Метод не поддерживается.');
      const input = await readBody(req);
      const result = transaction(db, () => {
        if (action === 'revoke') {
          const target = one('SELECT r.id FROM revisions r JOIN publications p ON p.revision_id=r.id WHERE r.id=? AND r.quote_id=?', Number.isSafeInteger(input.revisionId) ? input.revisionId : -1, q.id);
          if (!target) fail(404, 'Опубликованная версия не найдена.');
          if (!one('SELECT 1 FROM revocations WHERE revision_id=?', target.id)) {
            run('INSERT INTO revocations VALUES(?,?)', target.id, clock()); event(q.id, target.id, 'REVOKED');
          }
          return { ok: true };
        }
        const latest = one('SELECT * FROM revisions WHERE quote_id=? ORDER BY number DESC LIMIT 1', q.id);
        if (input.revisionId !== latest.id) fail(409, 'Смета изменилась. Обнови страницу и повтори действие.');
        const pub = one('SELECT * FROM publications WHERE revision_id=?', latest.id);
        if (action === 'draft') {
          if (pub) fail(409, 'Опубликованная версия неизменяема. Создай новую.');
          const { body, total } = validateQuote(input);
          run('UPDATE revisions SET body=?,total=? WHERE id=?', JSON.stringify(body), total, latest.id);
          event(q.id, latest.id, 'DRAFT_SAVED');
        } else if (action === 'revise') {
          if (!pub) fail(409, 'У сметы уже есть черновик.');
          const id = run('INSERT INTO revisions(quote_id,number,body,total,created) VALUES(?,?,?,?,?)', q.id, latest.number + 1, latest.body, latest.total, clock()).lastInsertRowid;
          event(q.id, id, 'REVISED');
        } else if (action === 'publish') {
          if (pub) fail(409, 'Версия уже опубликована. Ссылка выдаётся один раз.');
          if (!Number.isInteger(input.expiresHours) || input.expiresHours < 1 || input.expiresHours > 720) fail(400, 'Срок ссылки — целое число часов от 1 до 720.');
          const token = randomToken();
          run('INSERT INTO publications VALUES(?,?,?,?)', latest.id, hash(token), clock() + input.expiresHours * 3600000, clock());
          run('UPDATE quotes SET published_revision=? WHERE id=?', latest.id, q.id);
          event(q.id, latest.id, 'PUBLISHED');
          return { url: `${origin}/review#${token}` };
        } else fail(404, 'Действие не найдено.');
        return { ok: true };
      });
      return send(200, { ...result, quote: quoteView(owned(q.id, user)) });
    } catch (error) {
      if (!error.status) console.error('Request failed:', error.code ?? error.name);
      if (!res.headersSent) send(error.status ?? 500, { error: error.status ? error.message : 'Внутренняя ошибка. Повтори запрос позже.' });
      else res.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return { server, db, listen: (port = 4173, host = process.env.HOST || '127.0.0.1') => new Promise(resolve => server.listen(port, host, () => resolve(`http://127.0.0.1:${server.address().port}`))), close: () => new Promise((resolve, reject) => { server.close(error => { db.close(); error ? reject(error) : resolve(); }); server.closeIdleConnections(); }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = createApp({ dbPath: process.env.DB_PATH ? resolve(process.env.DB_PATH) : undefined });
    const url = await app.listen(Number(process.env.PORT ?? 4173));
    const mode = process.env.SEED_DEMO === '0' ? 'production' : 'демо';
    console.log(`Согласовано · режим ${mode}: ${url}`);
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { await app.close(); process.exit(0); });
  } catch (error) {
    console.error(`Не удалось запустить «Согласовано»: ${error.message}`);
    process.exitCode = 1;
  }
}
