import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fresh, sha } from '../../packages/storage-local/src/keys.ts';
import { block, plaintext, store, verifyObject } from '../../packages/storage-local/src/objects.ts';
import fc from 'fast-check';
import { admission } from '../../packages/storage-local/src/developer/dispatch.ts';
import { permission, reserveRows } from '../../packages/storage-local/src/developer/records.ts';
import { defaults } from '../../packages/storage-local/src/model.ts';

it('Q6 keeps a slot and repair capacity for an admitted pin including at the last eligible boundary', () => {
  const one = 1048576;
  const base = {
    entries: 4094,
    sequence: 19992,
    pending: 0,
    minimum: defaults.minimumFree,
    reserved: one,
    available: one,
    disk: defaults.minimumFree + 6 * one,
  };
  expect(() => admission(base, true)).not.toThrow();
  reserveRows(base.entries, 0, true);
  const full = {
    ...base,
    available: 0,
    disk: base.minimum + 2 * one,
    entries: 4095,
    sequence: 20000,
  };
  expect(() => admission(full, true)).toThrow('quota');
  admission(full, false);
  expect(() => reserveRows(4095, 1, false)).toThrow('quota');
  expect(() => reserveRows(4095, 0, false)).not.toThrow();
  expect(() => admission({ ...full, disk: full.disk - 1 }, false)).toThrow('reserve');
  for (const [key, delta, error] of [
    ['available', -1, 'quota'],
    ['disk', -1, 'reserve'],
    ['entries', 1, 'quota'],
    ['sequence', 1, 'quota'],
    ['pending', 1, 'quota'],
    ['reserved', 1, 'reserve'],
    ['minimum', 1, 'reserve'],
  ] as const)
    expect(() => admission({ ...base, [key]: base[key] + delta }, true)).toThrow(error);
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 4096 }),
      fc.integer({ min: 0, max: 16 }),
      fc.boolean(),
      (entries, open, pin) => {
        let admitted = true;
        try {
          reserveRows(entries, open, pin);
        } catch (error) {
          expect(error).toMatchObject({ reason: 'quota' });
          admitted = false;
        }
        return admitted === entries + open + Number(pin) < 4096;
      },
    ),
    { seed: 182, numRuns: 300 },
  );
});
it('Q5 requires a unique, exact, unexpired native confirmation independently of browser proof', async () => {
  const info = {
    operation: randomUUID(),
    principal: 'operator',
    project: 'checkout',
    target: randomUUID(),
    recipient: 'local',
    epoch: 1,
    generation: 2,
    revision: 3,
    digest: 'a'.repeat(64),
    lock: 'pin',
    effect: 'pin',
  };
  const ctl = new AbortController();
  const issue = () =>
    permission(
      async (preview) => {
        preview.summary = 'changed';
        preview.digest = '0'.repeat(64);
        return true;
      },
      'pin',
      info.target,
      info,
      ctl.signal,
    );
  for (const key of Object.keys(info)) {
    const apply = await issue();
    expect(() => apply({ ...info, [key]: 'changed' })).toThrow('conflict');
  }
  const once = await issue();
  once(info);
  expect(() => once(info)).toThrow('conflict');
  await expect(permission(undefined, 'pin', info.target, info, ctl.signal)).rejects.toMatchObject({
    reason: 'denied',
  });
  await expect(
    permission(async () => true, 'pin', info.target, info, ctl.signal, Date.now() - 1),
  ).rejects.toMatchObject({ reason: 'expired' });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const exact = await issue();
    vi.setSystemTime(Date.now() + 300000);
    expect(() => exact(info)).toThrow('expired');
    const clock = await issue();
    vi.setSystemTime(Date.now() - 1);
    expect(() => clock(info)).toThrow('expired');
  } finally {
    vi.useRealTimers();
  }
  const cancelled = await issue();
  ctl.abort();
  expect(() => cancelled(info)).toThrow('cancelled');
  await expect(issue()).rejects.toMatchObject({ reason: 'cancelled' });
  const other = new AbortController();
  await expect(
    permission(
      async () => {
        other.abort();
        return true;
      },
      'pin',
      info.target,
      info,
      other.signal,
    ),
  ).rejects.toMatchObject({ reason: 'cancelled' });
});

it('Q6 authenticates each image block and the end marker without aliasing caller-visible data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-frames-'));
  try {
    mkdirSync(join(root, 'staging'), { mode: 0o700 });
    const ring = fresh();
    const source = Buffer.concat([
      Buffer.alloc(block, 17),
      Buffer.alloc(block, 34),
      Buffer.alloc(19, 51),
    ]);
    async function* chunks() {
      for (let i = 0; i < source.length; i += block) yield source.subarray(i, i + block);
    }
    for (const streaming of [false, true]) {
      const op = randomUUID();
      const obj = await store(
        root,
        ring,
        {
          role: 'image',
          component: randomUUID(),
          scope: 'fixture',
          hash: sha(source),
          size: source.length,
        },
        chunks(),
        op,
        streaming,
      );
      const file = join(root, 'staging', op + '-' + obj.file);
      const data = readFileSync(file);
      const pieces = Array.from(plaintext(root, ring, obj, file));
      expect(pieces.map((p) => p.length)).toEqual([block, block, 19]);
      expect(Buffer.concat(pieces).equals(source)).toBe(true);
      pieces[0]!.fill(0);
      expect(pieces[1]!.equals(source.subarray(block, 2 * block))).toBe(true);
      for (const [offset, visible] of [
        [block + 27, 0],
        [block + 28, 1],
        [data.length - 1, 3],
      ] as const) {
        const changed = Buffer.from(data);
        changed[offset] = changed[offset]! ^ 1;
        writeFileSync(file, changed);
        let calls = 0;
        expect(() =>
          verifyObject(root, ring, obj, file, () => {
            calls++;
          }),
        ).toThrow(/^corrupt$/);
        expect(calls).toBe(visible);
      }
      writeFileSync(file, data.subarray(0, -1));
      expect(() => verifyObject(root, ring, obj, file)).toThrow(/^corrupt$/);
      writeFileSync(file, data);
      expect(() => verifyObject(root, ring, { ...obj, wire: '0'.repeat(64) }, file)).toThrow(
        /^corrupt$/,
      );
      expect(verifyObject(root, ring, obj, file)).toHaveLength(0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
});
