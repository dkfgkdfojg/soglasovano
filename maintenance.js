import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { counts } from './db.js';

const root = dirname(fileURLToPath(import.meta.url));
export async function copyDatabase(source, destination, { restore = false } = {}) {
  source = resolve(source); destination = resolve(destination);
  if (!existsSync(source)) throw Error('Исходная база не существует.');
  if (existsSync(destination) || existsSync(`${destination}-wal`) || existsSync(`${destination}-shm`)) throw Error('Целевая база уже существует. Выбери новое имя; перезапись запрещена.');
  const sourceDb = new DatabaseSync(source, { readOnly: true });
  try {
    if (sourceDb.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Нарушена целостность исходной базы.');
    const expected = counts(sourceDb);
    mkdirSync(dirname(destination), { recursive: true });
    await backup(sourceDb, destination);
    const restored = new DatabaseSync(destination);
    try {
      if (restored.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Проверка копии не пройдена.');
      const actual = counts(restored);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) throw Error('Число записей изменилось во время копирования. Останови сервер и повтори.');
      // Restoring content must not resurrect a previously logged-out supplier session.
      if (restore) restored.exec('DELETE FROM sessions');
      return { integrity: 'ok', counts: actual, sessionsCleared: restore };
    } finally { restored.close(); }
  } finally { sourceDb.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, from, to] = process.argv.slice(2);
  if (!['backup', 'restore'].includes(command) || (command === 'restore' && (!from || !to))) {
    console.error('node maintenance.js backup [source.sqlite] [backup.sqlite]\nnode maintenance.js restore backup.sqlite new.sqlite'); process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(await copyDatabase(from ?? resolve(root, 'data/demo.sqlite'), to ?? resolve(root, `data/backup-${Date.now()}.sqlite`), { restore: command === 'restore' }), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
