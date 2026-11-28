import { DatabaseSync, backup } from 'node:sqlite';
import { randomBytes, scryptSync, createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const randomToken = () => randomBytes(32).toString('base64url');
export const hash = value => createHash('sha256').update(value).digest('hex');
export function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function passwordMatches(password, stored) {
  const [salt, digest] = stored.split(':');
  return timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(passwordHash(password, salt).split(':')[1], 'hex'));
}

function seedDemoWorkspaces(db) {
  transaction(db, () => {
    for (const [id, name, email] of [[1, 'Бюро Север · демо', 'north@example.test'], [2, 'Студия Маяк · демо', 'lighthouse@example.test']]) {
      db.prepare('INSERT INTO workspaces VALUES(?,?)').run(id, name);
      db.prepare('INSERT INTO users VALUES(?,?,?,?)').run(id, id, email, passwordHash('Synthetic-Only-2026!'));
      const now = Date.now();
      const quote = db.prepare('INSERT INTO quotes(workspace_id,created) VALUES(?,?)').run(id, now).lastInsertRowid;
      const body = { client: id === 1 ? 'Демо: Лесная мастерская' : 'Демо: Компания Вектор', scope: 'Исследование, структура и прототип страницы услуги. Два раунда обратной связи включены.', privateNote: 'Синтетическая внутренняя заметка, клиенту не видна.', items: [{ description: 'Исследование и структура', quantity: 1, price: 45000 }, { description: 'Прототип страницы', quantity: 2, price: 30000 }] };
      const revision = db.prepare('INSERT INTO revisions(quote_id,number,body,total,created) VALUES(?,1,?,?,?)').run(quote, JSON.stringify(body), 105000, now).lastInsertRowid;
      db.prepare('INSERT INTO events(quote_id,revision_id,action,created) VALUES(?,?,?,?)').run(quote, revision, 'DRAFT_CREATED', now);
    }
  });
}

function seedProductionWorkspace(db, { adminEmail, adminPassword, workspaceName }) {
  const missing = [];
  const email = typeof adminEmail === 'string' ? adminEmail.trim().toLowerCase() : '';
  const password = typeof adminPassword === 'string' ? adminPassword : '';
  const name = typeof workspaceName === 'string' ? workspaceName.trim() : '';
  if (!email) missing.push('ADMIN_EMAIL');
  if (!password.trim()) missing.push('ADMIN_PASSWORD');
  if (!name) missing.push('WORKSPACE_NAME');
  if (missing.length) throw Error(`Пустая база в production-режиме (SEED_DEMO=0) требует переменные: ${missing.join(', ')}. Задай их в .env или окружении и перезапусти сервер.`);
  transaction(db, () => {
    const id = db.prepare('INSERT INTO workspaces(name) VALUES(?)').run(name).lastInsertRowid;
    db.prepare('INSERT INTO users(workspace_id,email,password) VALUES(?,?,?)').run(id, email, passwordHash(password));
  });
}

export function openDatabase(file, {
  seedDemo = process.env.SEED_DEMO !== '0',
  adminEmail = process.env.ADMIN_EMAIL,
  adminPassword = process.env.ADMIN_PASSWORD,
  workspaceName = process.env.WORKSPACE_NAME
} = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS workspaces(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id), email TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS quotes(id INTEGER PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id), published_revision INTEGER, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY, quote_id INTEGER NOT NULL REFERENCES quotes(id), number INTEGER NOT NULL, body TEXT NOT NULL, total INTEGER NOT NULL CHECK(total>=0), created INTEGER NOT NULL, UNIQUE(quote_id,number));
    CREATE TABLE IF NOT EXISTS publications(revision_id INTEGER PRIMARY KEY REFERENCES revisions(id), token_hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS revocations(revision_id INTEGER PRIMARY KEY REFERENCES publications(revision_id), created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS decisions(id INTEGER PRIMARY KEY, revision_id INTEGER UNIQUE NOT NULL REFERENCES publications(revision_id), action TEXT NOT NULL CHECK(action IN ('ACCEPTED','CHANGES_REQUESTED')), comment TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, quote_id INTEGER NOT NULL REFERENCES quotes(id), revision_id INTEGER NOT NULL REFERENCES revisions(id), action TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS quotes_workspace ON quotes(workspace_id);
    CREATE INDEX IF NOT EXISTS revisions_quote ON revisions(quote_id);
    CREATE TRIGGER IF NOT EXISTS frozen_revision_update BEFORE UPDATE ON revisions WHEN EXISTS(SELECT 1 FROM publications WHERE revision_id=OLD.id) BEGIN SELECT RAISE(ABORT,'Published revision is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS frozen_revision_delete BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT,'Revision history is immutable'); END;
    PRAGMA user_version=1;
  `);
  for (const table of ['publications', 'revocations', 'decisions', 'events']) {
    for (const operation of ['UPDATE', 'DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_${operation} BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT,'History is immutable'); END;`);
  }
  if (!db.prepare('SELECT id FROM workspaces LIMIT 1').get()) {
    if (seedDemo) seedDemoWorkspaces(db);
    else seedProductionWorkspace(db, { adminEmail, adminPassword, workspaceName });
  }
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function counts(db) {
  return Object.fromEntries(['quotes', 'revisions', 'publications', 'decisions', 'events'].map(table => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]));
}
export { backup };
