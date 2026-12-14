import { createRequire } from 'node:module';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { closeSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { create, homePath, sqlitePath, stat, sync } from './files.js';
import { fail } from './errors.js';

export function sql(path: string, mode: 'create' | 'read' | 'write') {
  sqlitePath(path);
  if (mode === 'create') closeSync(create(path));
  if (!stat(path)) fail('catalog');
  const sqlite: typeof NodeSqlite = createRequire(import.meta.url)('node:sqlite');
  const db = new sqlite.DatabaseSync(path, { readOnly: mode === 'read', allowExtension: false });
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=0;',
    );
    // A reader may be authenticating a short, consistent receipt snapshot
    // while a different process finishes a write. Let SQLite wait within
    // this statement. Do not reissue application requests or mutations.
    if (path.endsWith('/receipts.sqlite')) db.exec('PRAGMA busy_timeout=500;');
    if (mode !== 'read') db.exec('PRAGMA synchronous=EXTRA;');
    if (db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete') fail('unsupported');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
export function healthy(db: DatabaseSync) {
  if (
    db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    fail('catalog');
}
export function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw e;
  }
}
export function createGate(root: string) {
  const gate = sql(join(root, 'gate.sqlite'), 'create');
  try {
    gate.exec('CREATE TABLE gate(id INTEGER PRIMARY KEY); INSERT INTO gate VALUES(1)');
  } finally {
    gate.close();
  }
  sync(root);
}
// Dedicated lock database. There are no data changes on this connection.
// Shared readers and one exclusive writer, including during file promotion.
// OS lock release on process death fences abandoned operations.
export async function locked<T>(home: string, write: boolean, fn: () => Promise<T>): Promise<T> {
  const root = homePath(home);
  let gate: DatabaseSync | undefined;
  try {
    const until = Date.now() + 15000;
    for (;;) {
      try {
        gate = sql(join(root, 'gate.sqlite'), write ? 'write' : 'read');
        gate.exec(write ? 'BEGIN EXCLUSIVE' : 'BEGIN');
        gate.prepare('SELECT id FROM gate').get();
        break;
      } catch (e) {
        gate?.close();
        gate = undefined;
        if ((e as { errcode?: number }).errcode !== 5) throw e;
        if (Date.now() > until) fail('busy');
        await delay(15);
      }
    }
    return await fn();
  } finally {
    gate?.close();
  }
}
