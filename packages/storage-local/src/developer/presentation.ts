import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { decodeDocument } from '@freezeci/contracts/v1';
import type { Session } from '../ledger.js';
import { signature, authenticated } from '../keys.js';
import { bytes, create, homePath, stat, sync, write } from '../files.js';
import { room } from '../accounting.js';
import { sql } from '../database.js';
import { fail } from '../errors.js';

const defaults: Wire['Preferences'] = {
  schema: 'freezeci.presentation/1',
  source: 'defaults',
  revision: '0'.repeat(64),
  bounds: { minSplit: 25, maxSplit: 75, scales: '100/112.5/125' },
  values: {
    theme: 'System',
    density: 'Comfortable',
    motion: 'System',
    text: '100',
    code: '100',
    log: '100',
    layout: 'inspection',
    split: 65,
    rail: true,
  },
};

// The caller holds a short authenticated receipt snapshot. Never wait for the
// writer gate in reverse lock order. An unavailable gate ends this attempt.
export function presentation(
  s: Session,
  actor: string,
  guard: () => void,
  draft?: Wire['Draft'],
): Wire['Preferences'] {
  const path = join(s.root, 'presentation.v1');
  const seal = (doc: Buffer) =>
    Buffer.concat([Buffer.from('freezeci.presentation/1\0' + actor + '\0'), doc]);
  function read() {
    if (!stat(path)) return structuredClone(defaults);
    const raw = bytes(path, 8192);
    const proof = raw.subarray(0, 64).toString('hex'),
      doc = raw.subarray(64);
    if (raw.length <= 64 || !authenticated(s.ring.ledger.pub, seal(doc), proof)) fail('corrupt');
    const decoded = dto.Preferences.safeParse(decodeDocument(doc));
    if (
      !decoded.success ||
      decoded.data.source !== 'saved' ||
      !doc.equals(Buffer.from(JSON.stringify(decoded.data)))
    )
      fail('conflict');
    return decoded.data;
  }
  let gate: ReturnType<typeof sql> | undefined;
  try {
    gate = sql(join(s.root, 'gate.sqlite'), draft ? 'write' : 'read');
    gate.exec(draft ? 'BEGIN EXCLUSIVE' : 'BEGIN');
    if (gate.prepare('SELECT id FROM gate').get()?.id !== 1) fail('catalog');
    guard();
    const previous = read();
    if (!draft) return previous;
    const input = dto.Draft.parse(draft);
    if (previous.revision !== input.revision) fail('conflict');
    const saved = dto.Preferences.parse({
      ...previous,
      values: input.values,
      source: 'saved',
      revision: randomBytes(32).toString('hex'),
    });
    const doc = Buffer.from(JSON.stringify(saved));
    const record = Buffer.concat([
      Buffer.from(signature(s.ring.ledger.private, seal(doc)), 'hex'),
      doc,
    ]);
    room(s.root, s.state, 8192);
    const stage = join(s.root, randomUUID() + '.presentation-partial');
    const fd = create(stage);
    let published = false;
    try {
      try {
        write(fd, record);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      homePath(s.root);
      if (!bytes(stage, 8192).equals(record) || read().revision !== previous.revision)
        fail('conflict');
      guard();
      renameSync(stage, path);
      published = true;
      sync(s.root);
      return saved;
    } finally {
      if (!published && stat(stage)) {
        unlinkSync(stage);
        sync(s.root);
      }
    }
  } catch (error) {
    if ((error as { errcode?: number })?.errcode === 5) fail('busy');
    throw error;
  } finally {
    gate?.close();
  }
}
