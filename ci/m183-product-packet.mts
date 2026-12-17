// One stored ZIP32 archive. Build the entire inventory from reviewed code,
// including during receipt. Never interpret archive names as local paths.
import assert from 'node:assert/strict';
import { stored } from './m183-stored.mts';
import { productPlan } from './m183-product-plan.mts';
import { dimensions, sha } from './review18/packet.mts';

export const limit = 16000000;
const frameLimit = 512000;
export type Request = { revision: string; run: string; path: string };

export function checkedPlan({ revision, run, path }: Request) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.match(run, /^[1-9]\d{0,15}$/);
  assert.match(path, /^(?:(?:review|discover)-\d{7}|tools-\d{8})$/);
  const plan = productPlan(path);
  assert(plan.length > 0 && plan.length <= 80);
  const names = new Set<string>();
  for (const { name } of plan) {
    assert.match(name, /^[a-z0-9][a-z0-9-]{0,95}\.png$/);
    assert(!/^(con|prn|aux|nul|com\d|lpt\d)\./.test(name));
    assert(!names.has(name));
    names.add(name);
  }
  return plan;
}

export function stripped(frame: Buffer, width: number, height: number): Buffer {
  assert(Buffer.isBuffer(frame) && frame.length <= frameLimit);
  assert.deepEqual(dimensions(frame), { width, height });
  // dimensions permits only one optional sRGB chunk, immediately after IHDR.
  const parts = [frame.subarray(0, 8)];
  for (let i = 8; i < frame.length;) {
    const end = i + 12 + frame.readUInt32BE(i);
    const tag = frame.toString('latin1', i + 4, i + 8);
    if (tag !== 'sRGB') {
      assert(['IHDR', 'IDAT', 'IEND'].includes(tag));
      parts.push(frame.subarray(i, end));
    }
    i = end;
  }
  return Buffer.concat(parts);
}

export function packet(input: Request, frames: Buffer[]): Buffer {
  const plan = checkedPlan(input);
  assert(frames.length === plan.length);
  let total = 0;
  const records = plan.map(({ name, width, height }, i) => {
    const frame = frames[i]!;
    total += frame.length;
    assert(total <= limit && frame.equals(stripped(frame, width, height)));
    return { name, width, height, size: frame.length, sha256: sha(frame) };
  });
  const { revision, run, path } = input;
  const manifest = Buffer.from(
    JSON.stringify({
      schema: 'synthetic-review/1',
      fixture: 'product',
      revision,
      run,
      attempt: 1,
      path,
      frames: records,
    }),
  );
  assert(manifest.length <= 32768);
  const entries = plan.map(({ name }, i) => ({ name, bytes: frames[i]! }));
  entries.push({ name: 'index.json', bytes: manifest });
  return stored(entries, limit);
}

export function verifyPacket(input: Request, archive: Buffer, expected: string): Buffer[] {
  assert(Buffer.isBuffer(archive) && archive.length <= limit);
  assert.match(expected, /^[0-9a-f]{64}$/);
  assert(sha(archive) === expected);
  // Only read bounded sizes at expected offsets. Canonical re-encoding
  // verifies the index, headers, order, names, CRCs and exact EOF.
  let offset = 0;
  const frames = checkedPlan(input).map(({ name }) => {
    const start = offset + 30 + name.length;
    assert(start < archive.length);
    const size = archive.readUInt32LE(offset + 18);
    offset = start + size;
    assert(size >= 45 && size <= frameLimit && offset < archive.length);
    return archive.subarray(start, offset);
  });
  assert(archive.equals(packet(input, frames)));
  return frames;
}
