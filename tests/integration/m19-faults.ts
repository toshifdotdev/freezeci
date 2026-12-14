// Disposable authenticated mutations are assembled only in private runner memory.
// No unwrapped data, key or report is emitted by this harness.
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type ArchiveIndex, canonical } from '@freezeci/contracts/v1';
import { outgoing } from '../../packages/storage-local/dist/exchange/outgoing.js';
import { certificate, exportMessage } from '../../packages/storage-local/dist/exchange/proof.js';
import { decrypt } from '../../packages/storage-local/dist/exchange/age.js';
import { keyId } from '../../packages/storage-local/dist/exchange/proof.js';
import { authenticated, pair, signature, sha } from '../../packages/storage-local/dist/keys.js';
import { signed, find, describe } from '../../packages/storage-local/dist/evidence.js';
import { type Session } from '../../packages/storage-local/dist/ledger.js';

export async function verifyReports(s: Session, exporter: string) {
  for (const [kind, fields] of [
    ['diagnostic', ['capture', 'componentCount', 'order', 'verified']],
    ['log', ['events']],
    ['table', ['columns', 'rows']],
  ] as const) {
    const { answer } = await decrypt(
      join(s.root + '.exchange', kind + '.freezeci'),
      s.ring,
      () => {},
      async (stream) => {
        const chunks: Buffer[] = [];
        for await (const b of stream) chunks.push(b);
        return Buffer.concat(chunks);
      },
    );
    assert(answer.length <= 8192);
    const { signature: seal, ...report } = JSON.parse(answer.toString());
    assert.equal(report.schema, 'freezeci.' + kind + '/1');
    assert.equal(report.restorable, false);
    assert.equal(report.recipient, sha(s.ring.exchange!.recipient));
    assert.equal(keyId(report.exporter), exporter);
    assert(
      authenticated(report.exporter, Buffer.from('freezeci.report/1\0' + canonical(report)), seal),
    );
    assert.deepEqual(Object.keys(report.data).sort(), fields);
    if (kind === 'table') assert.deepEqual(report.data.columns, ['role', 'bytes']);
    if (kind === 'log')
      assert.deepEqual(
        report.data.events.map((x: { stage: string }) => x.stage),
        ['capture', 'cleanup'],
      );
    assert(!answer.includes(s.root));
    assert(!answer.includes('AGE-SECRET-KEY-'));
  }
}
export const cases = {
  version: 'archive-format',
  duplicate: 'archive-duplicate',
  absent: 'archive-component',
  short: 'archive-truncated',
  extra: 'archive-trailing',
  producer: 'producer',
  witness: 'producer',
  exporter: 'exporter',
  digest: 'archive-digest',
  manifest: 'archive-digest',
  hidden: 'archive-format',
  oversized: 'archive-limit',
  malformed: 'archive-format',
  nested: 'archive-format',
  length: 'archive-limit',
  role: 'archive-format',
  end: 'archive-format',
  identity: 'recipient',
  corrupt: 'authentication',
  truncated: 'authentication',
  wrong: 'authentication',
} as const;
function wrap(path: string, to: string, raw: Buffer) {
  const result = spawnSync('/usr/bin/age', ['-e', '-r', to], {
    input: raw,
    maxBuffer: 2097152,
    timeout: 10000,
  });
  assert.equal(result.status, 0);
  writeFileSync(path, result.stdout, { mode: 0o600, flag: 'wx' });
}
export async function mutations(s: Session, target: string, recipient: string) {
  const d = s.root + '.exchange';
  const bundle = await outgoing(s, {
    command: 'exchange export',
    target,
    recipient,
    file: 'scratch.freezeci',
    selection: 'database-only',
  });
  const buffers: Buffer[] = [];
  for await (const bytes of bundle.source(() => {})) buffers.push(bytes);
  const raw = Buffer.concat(buffers);
  const n = raw.readUInt32BE(),
    json = raw.subarray(4, 4 + n).toString();
  const header = JSON.parse(json) as ArchiveIndex;
  const c = find(s, target);
  assert.equal(header.signature, c.signature);
  assert(!json.includes(c.producer!.grant));
  assert(!json.includes(s.root));
  assert(!json.includes('PRIVATE KEY'));
  const db = raw.subarray(68 + n + header.parts[0]!.size, -15);
  assert.equal(db.length, header.parts[1]!.size);
  const manifest = raw.subarray(n + 68, n + 68 + header.parts[0]!.size);
  const tail = raw.subarray(-15);
  for (const name of [...Object.keys(cases), 'conflict', 'collision']) {
    const index = structuredClone(header);
    const path = join(d, name + '.freezeci');
    const parts = index.parts;
    let m = Buffer.from(manifest);
    if (name === 'version') Object.assign(index, { schema: 'freezeci.archive/2' });
    if (name === 'duplicate') parts.push(parts[1]!);
    if (name === 'absent') parts.pop();
    if (name === 'oversized') parts[1]!.size = 24000001;
    if (name === 'role') Object.assign(parts[1]!, { role: 'trace' });
    if (name === 'hidden') Object.assign(index, { path: '../file' });
    if (name === 'identity') index.recipient = sha('wrong');
    if (name === 'manifest') m[0] = 0;
    if (name === 'producer') index.signature = '0'.repeat(128);
    if (name === 'witness' || name === 'conflict' || name === 'collision') {
      const fresh = pair();
      if (name !== 'witness') {
        const doc = JSON.parse(manifest.toString());
        if (name === 'collision') {
          doc.attempt.captureId = index.capture = parts[0]!.component = randomUUID();
          doc.attempt.investigationId = index.investigation = randomUUID();
          doc.attempt.executionId = randomUUID();
          for (const x of doc.components)
            if (x.role !== 'image') {
              x.id = randomUUID();
              if (x.role === 'database') parts[1]!.component = x.id;
            }
        }
        m = Buffer.from(JSON.stringify(doc, null, 1));
        const info = await describe(m, false, s.id, c.signer);
        index.witness.attempt = info.attempt;
        parts[0]!.size = m.length;
        parts[0]!.hash = sha(m);
        index.signature = signature(s.ring.signer.private, signed(m, false));
      }
      index.witness.key = fresh.pub;
      index.witness.signature = signature(
        fresh.private,
        Buffer.from('freezeci.producer/1/' + index.witness.digest + '/' + sha(m)),
      );
    }
    if (['producer', 'conflict', 'collision'].includes(name))
      index.certificate = signature(s.ring.signer.private, certificate(index));
    const body = Buffer.from(
      name === 'malformed'
        ? '{"a":1,"a":2}'
        : name === 'nested'
          ? '['.repeat(28) + '0' + ']'.repeat(28)
          : canonical(index),
    );
    const count = Buffer.alloc(4);
    count.writeUInt32BE(name === 'length' ? 32769 : body.length);
    const sig = signature(s.ring.exchange!.exporter.private, exportMessage(index));
    const payload = Buffer.concat([
      count,
      body,
      Buffer.from(name === 'exporter' ? '0'.repeat(128) : sig, 'hex'),
      m,
      db,
      tail,
    ]);
    if (name === 'digest') payload[payload.length - 16] = payload[payload.length - 16]! ^ 1;
    if (name === 'end') payload[payload.length - 1] = 1;
    if (name === 'wrong') {
      wrap(path, s.ring.exchange!.recipient, raw);
      continue;
    }
    if (name === 'corrupt' || name === 'truncated') {
      const wire = readFileSync(join(d, 'checkout-db.freezeci'));
      wire[wire.length - 1] = wire[wire.length - 1]! ^ 1;
      writeFileSync(path, name === 'corrupt' ? wire : wire.subarray(0, -3), {
        mode: 0o600,
        flag: 'wx',
      });
      continue;
    }
    wrap(
      path,
      recipient,
      name === 'extra'
        ? Buffer.concat([payload, Buffer.from('x')])
        : name === 'short'
          ? payload.subarray(0, -10)
          : payload,
    );
  }
}
