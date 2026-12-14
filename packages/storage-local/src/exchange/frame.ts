import { createHash } from 'node:crypto';
import { archiveLimits as limits, canonical, type ArchiveIndex } from '@freezeci/contracts/v1';
import { fail } from '../errors.js';
import { block, plaintext, type ObjectSpec, type Source } from '../objects.js';
import { type Session } from '../ledger.js';
import { type Capture } from '../model.js';
import { chunks, describe } from '../evidence.js';
import { profile } from '../restore/profiles.js';
import { bind, decodeIndex, keyId, verifyIndex, witness } from './proof.js';
import { type Guard } from './age.js';

const end = Buffer.from('freezeci.end/1\0');
export function prefix(index: ArchiveIndex, signature: string) {
  const raw = Buffer.from(canonical(index));
  if (raw.length > limits.index) fail('archive-limit');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(raw.length);
  return Buffer.concat([length, raw, Buffer.from(signature, 'hex')]);
}
export function length(index: ArchiveIndex, signature: string) {
  const n = index.parts.reduce((v, p) => v + p.size, prefix(index, signature).length + end.length);
  if (n > limits.plain) fail('archive-limit');
  return n;
}
export async function* encode(
  s: Session,
  c: Capture,
  index: ArchiveIndex,
  signature: string,
  check: Guard,
) {
  yield prefix(index, signature);
  for (const p of index.parts) {
    const obj = c.parts.find((x) => x.component === p.component) ?? fail('archive-component');
    for (const value of plaintext(s.root, s.ring, obj)) {
      check();
      yield value;
    }
  }
  yield end;
}
class Reader {
  private pending: Buffer = Buffer.alloc(0);
  private input: AsyncIterator<Buffer>;
  constructor(
    input: AsyncIterable<Buffer>,
    private guard: Guard,
  ) {
    this.input = input[Symbol.asyncIterator]();
  }
  async take(n: number) {
    const bytes = Buffer.alloc(n);
    for (let at = 0; at < n;) {
      this.guard();
      if (!this.pending.length) {
        const next = await this.input.next();
        if (next.done) fail('archive-truncated');
        this.pending = next.value;
      }
      const count = this.pending.copy(bytes, at, 0, n - at);
      this.pending = this.pending.subarray(count);
      at += count;
    }
    return bytes;
  }
  async *component(p: ObjectSpec) {
    const digest = createHash('sha256');
    for (let left = p.size; left > 0; left -= block) {
      const bytes = await this.take(Math.min(left, block));
      digest.update(bytes);
      yield bytes;
    }
    if (digest.digest('hex') !== p.hash) fail('archive-digest');
  }
  async finish() {
    if (!(await this.take(end.length)).equals(end)) fail('archive-format');
    if (this.pending.length || !(await this.input.next()).done) fail('archive-trailing');
  }
}
export type Decoded = {
  index: ArchiveIndex;
  signature: string;
  info: Awaited<ReturnType<typeof describe>>;
  selected: ObjectSpec[];
};
export type Sink = (item: ObjectSpec, source: Source) => Promise<void>;
export async function discard(_item: ObjectSpec, source: Source) {
  for await (const chunk of source) chunk.fill(0);
}
export async function read(
  s: Session,
  stream: AsyncIterable<Buffer>,
  guard: Guard,
  prepare: (value: Decoded) => Promise<Sink>,
) {
  const reader = new Reader(stream, guard);
  const size = (await reader.take(4)).readUInt32BE();
  if (size >>> 24 === 123) fail('archive-format'); // Plain JSON reports are never investigation frames.
  if (!size || size > limits.index) fail('archive-limit');
  const index = decodeIndex(await reader.take(size));
  const signature = (await reader.take(64)).toString('hex');
  verifyIndex(s.state.trusted, index, signature, s.ring.exchange?.recipient ?? fail('missing-key'));
  length(index, signature);
  const bytes = await reader.take(index.parts[0]!.size);
  witness(index, bytes);
  const info = await describe(bytes, false, s.id, keyId(index.signer));
  const { doc } = info,
    w = index.witness,
    a = doc.attempt;
  bind(index, info.specs);
  if (
    index.project !== a.projectId ||
    a.captureId !== index.capture ||
    index.investigation !== a.investigationId ||
    info.attempt !== w.attempt ||
    w.revision !== a.origin.checkout ||
    (a.origin.kind === 'github-actions' && a.origin.shard !== w.shard) ||
    (doc.build.state === 'verified' &&
      (doc.build.image !== w.image || doc.build.config !== w.config))
  )
    fail('producer');
  if (
    doc.timing.order !== 'proved' ||
    doc.recipe.mode === 'absent' ||
    (index.selection === 'full' && doc.recipe.mode !== 'full')
  )
    fail('unsupported');
  await profile(doc).catch(() => fail('unsupported'));
  const selected = index.parts.map((p) => info.specs.find((x) => x.component === p.component)!);
  const value = { index, signature, info, selected };
  const sink = await prepare(value);
  for (const p of selected)
    await sink(p, p.role === 'manifest' ? chunks(bytes) : reader.component(p));
  await reader.finish();
  return value;
}
