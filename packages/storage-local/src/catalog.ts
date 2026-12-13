import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { sql, healthy, transaction } from './database.js';
import { stat, sync, atomic, bytes } from './files.js';
import { fail } from './errors.js';
import type { State } from './model.js';

const tables = [
  ['head', 'sequence INTEGER PRIMARY KEY, digest TEXT NOT NULL'],
  [
    'captures',
    'id TEXT PRIMARY KEY, investigation TEXT UNIQUE, attempt TEXT UNIQUE, manifest TEXT, project TEXT, pinned INTEGER, tombstone INTEGER',
  ],
  ['objects', 'id TEXT PRIMARY KEY, length INTEGER NOT NULL, digest TEXT NOT NULL'],
  [
    'components',
    'id TEXT PRIMARY KEY, capture TEXT REFERENCES captures(id), object TEXT REFERENCES objects(id), role TEXT, UNIQUE(capture,role)',
  ],
  [
    'operations',
    'nonce TEXT PRIMARY KEY, scope TEXT UNIQUE, digest TEXT, fence INTEGER UNIQUE, status TEXT, reservation INTEGER',
  ],
] as const;
function rows(s: State) {
  const objects = new Map<string, [string, number, string]>();
  const components: string[][] = [];
  const captures = [...s.captures.values()].map((c) => {
    if (!s.dead.has(c.id))
      for (const b of c.parts) {
        objects.set(b.file, [b.file, b.size, b.wire]);
        components.push([b.component, c.id, b.file, b.role]);
      }
    return [
      c.id,
      c.investigation,
      c.attempt,
      c.manifest,
      c.project,
      Number(s.pins.has(c.id)),
      Number(s.dead.has(c.id)),
    ];
  });
  return {
    head: [[s.seq, s.hash]],
    captures,
    objects: [...objects.values()],
    components,
    operations: [...s.ops.values()].map((op) => [
      op.nonce,
      op.scope,
      op.digest,
      op.fence,
      op.status,
      op.status === 'claimed' ? op.peak : 0,
    ]),
  };
}
export function populate(db: DatabaseSync, s: State) {
  const values = rows(s);
  transaction(db, () => {
    for (const [name] of [...tables].reverse()) db.exec('DELETE FROM ' + name);
    for (const [name] of tables) {
      for (const row of values[name]) {
        db.prepare('INSERT INTO ' + name + ' VALUES(' + row.map(() => '?').join(',') + ')').run(
          ...row,
        );
      }
    }
  });
  healthy(db);
}
export function drift(root: string, s: State) {
  const path = join(root, 'catalog.sqlite');
  if (!stat(path)) return 'missing';
  let db: DatabaseSync | undefined;
  try {
    db = sql(path, 'read');
    const v = db.prepare('PRAGMA user_version').get()?.user_version;
    if (v === 1) return 'migration';
    if (v !== 2) return 'unsupported';
    healthy(db);
    const values = rows(s);
    for (const [name] of tables) {
      const result = db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').iterate();
      let n = 0;
      for (const row of result) {
        if (JSON.stringify(Object.values(row)) !== JSON.stringify(values[name][n++]))
          return 'drift';
      }
      if (n !== values[name].length) return 'drift';
    }
    return 'ok';
  } catch {
    return 'corrupt';
  } finally {
    db?.close();
  }
}
export function snapshotCatalog(root: string) {
  const path = join(root, 'catalog.sqlite');
  if (stat(path)) atomic(join(root, 'recovery', randomUUID() + '.catalog'), bytes(path, 16777216));
}
export function rebuild(root: string, state: State) {
  const path = join(root, 'catalog.sqlite');
  const file = join(root, randomUUID() + '.building');
  if (drift(root, state) === 'unsupported') fail('unsupported');
  if (stat(path)) {
    // Opening for authorized recovery rolls back an SQLite hot journal before swapping.
    if (stat(path + '-journal')) {
      const db = sql(path, 'write');
      try {
        db.prepare('PRAGMA user_version').get();
      } finally {
        db.close();
      }
      if (stat(path + '-journal')) fail('catalog');
    }
    snapshotCatalog(root);
  }
  const fresh = sql(file, 'create');
  try {
    transaction(fresh, () => {
      for (const [name, cols] of tables)
        fresh.exec('CREATE TABLE ' + name + '(' + cols + ') STRICT');
      fresh.exec('PRAGMA user_version=2');
    });
    populate(fresh, state);
  } finally {
    fresh.close();
  }
  renameSync(file, path);
  sync(root);
  if (drift(root, state) !== 'ok') fail('catalog');
}
export function update(root: string, state: State) {
  const db = sql(join(root, 'catalog.sqlite'), 'write');
  try {
    populate(db, state);
  } finally {
    db.close();
  }
}
