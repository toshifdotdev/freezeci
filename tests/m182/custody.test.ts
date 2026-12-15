import { append } from '../../packages/storage-local/src/ledger.ts';
import * as journal from '../../packages/storage-local/src/exchange/journal.ts';
import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  existsSync,
  mkdirSync,
  renameSync,
  chmodSync,
  linkSync,
  symlinkSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  unlinkSync,
  closeSync,
  fstatSync,
  mkdtempSync,
  rmSync,
  truncateSync,
} from 'node:fs';
import { archiveLimits } from '@freezeci/contracts/v1';
import { initialize, library } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { fresh, sha } from '../../packages/storage-local/src/keys.ts';
import { StorageError } from '../../packages/storage-local/src/errors.ts';
import {
  describe,
  find,
  unique,
  publish,
  verifyCapture,
} from '../../packages/storage-local/src/evidence.ts';
import { block } from '../../packages/storage-local/src/objects.ts';
import * as files from '../../packages/storage-local/src/files.ts';
import * as age from '../../packages/storage-local/src/exchange/age.ts';
import { sample } from '../fixtures/library-sample.ts';

async function temporary(fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'm182-custody-'));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
const write = (file: string, data: Buffer) =>
  writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

it('Q4 rejects vault aliases, project paths, public modes and unsupported SQLite sidecars before use', async () => {
  await temporary(async (dir) => {
    const root = files.homePath(join(dir, 'private'), true);
    const alias = join(dir, 'alias');
    symlinkSync(root, alias);
    for (const wrong of [
      'relative',
      '/',
      dir + '/./private',
      dir + '/' + 'a'.repeat(1025),
      join(process.cwd(), 'private'),
      dirname(process.cwd()),
      alias,
      join(alias, 'private'),
    ])
      expect(() => files.homePath(wrong)).toThrow(/^unsafe$/);
    for (const marker of ['.git', 'freezeci.yaml']) {
      for (const place of [root, dir]) {
        const path = join(place, marker);
        write(path, Buffer.alloc(0));
        expect(() => files.homePath(root)).toThrow(/^unsafe$/);
        unlinkSync(path);
      }
    }
    for (const [path, mode] of [
      [root, 0o750],
      [dir, 0o770],
      [join(root, 'staging'), 0o755],
    ] as const) {
      chmodSync(path, mode);
      try {
        expect(() => files.homePath(root)).toThrow(/^unsafe$/);
      } finally {
        chmodSync(path, 0o700);
      }
    }
    expect(files.homePath(root)).toBe(root);
    const db = join(root, 'example.sqlite');
    write(db, Buffer.from('sample'));
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const side = db + suffix;
      write(side, Buffer.from('journal'));
      if (suffix === '-journal') {
        expect(files.sqlitePath(db)).toBe(db);
        // Sparse on the supported Linux filesystems. No large buffer or data write.
        truncateSync(side, 268435457);
      }
      expect(() => files.sqlitePath(db)).toThrow(/^unsupported$/);
      unlinkSync(side);
    }
    expect(files.bytes(files.sqlitePath(db)).toString()).toBe('sample');
    expect([...files.inventory(root)]).toEqual([['example.sqlite', 6]]);
  });
});

it('Q4 detects truncation after open, protects existing destinations and leaves unrelated files alone', async () => {
  await temporary(async (dir) => {
    const path = join(dir, 'original');
    const prior = Buffer.from('immutable');
    files.atomic(path, prior);
    expect(() => files.atomic(path, Buffer.from('substitute'))).toThrow(/^conflict$/);
    expect(files.bytes(path)).toEqual(prior);
    const partial = readdirSync(dir).filter((name) => name.endsWith('.partial'));
    expect(partial).toHaveLength(1);
    const copy = join(dir, 'copy');
    files.snapshot(path, copy);
    const peer = join(dir, 'peer');
    linkSync(copy, peer);
    expect(() => files.openInput(copy, 100)).toThrow(/^unsafe$/);
    unlinkSync(peer);
    const opened = files.openInput(copy, 100);
    try {
      truncateSync(copy, 2);
      expect(opened.check).toThrow(/^unsafe$/);
      expect(() => files.exact(opened.fd, opened.size)).toThrow(/^corrupt$/);
    } finally {
      closeSync(opened.fd);
    }
    files.erase(copy);
    files.erase(copy);
    expect(existsSync(copy)).toBe(false);
    expect(files.bytes(path)).toEqual(prior);
  });
});

it('Q4 authenticates private archive bytes against the opened inode and rechecks after consumption', async () => {
  await temporary(async (dir) => {
    const original = join(dir, 'source'),
      second = join(dir, 'second'),
      held = join(dir, 'held');
    for (const root of [original, second]) mkdirSync(root, { mode: 0o700 });
    const path = join(original, 'wire'),
      peer = join(second, 'wire');
    const guard = vi.fn(() => {});
    const key = age.initialize(),
      other = age.initialize();
    const ring = { ...fresh(), exchange: key };
    const body = Buffer.alloc(block + 3, 67);
    const expected = age.wireSize(body.length);
    const opened = (fd: number) => {
      expect(fstatSync(fd).nlink).toBe(1);
    };
    expect(() => age.inspectWire(path, guard)).toThrow(/^unavailable$/);
    await expect(age.decrypt(path, ring, guard, collect)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(() =>
      age.identity({ ...ring, exchange: { ...key, recipient: other.recipient } }),
    ).toThrow(/^recipient$/);
    expect(() => age.identity({ ...ring, exchange: { ...key, identity: 'invalid' } })).toThrow(
      /^age-required$/,
    );
    const receipt = await age.encrypt(path, key.recipient, pieces(body), expected, guard, opened);
    expect(receipt.bytes).toBe(expected);
    const data = readFileSync(path);
    expect(sha(data)).toBe(receipt.wire);
    write(peer, data);
    const independent = files.openInput(peer, expected);
    try {
      expect(() => age.inspectWire(path, guard, independent)).toThrow(/^ownership$/);
    } finally {
      closeSync(independent.fd);
    }
    const approved = vi.fn();
    const control = await age.decrypt(path, ring, guard, collect, approved);
    expect(approved).toHaveBeenCalledTimes(1);
    expect(approved).toHaveBeenCalledWith(receipt);
    expect(control.file).toEqual(receipt);
    expect(control.answer.equals(body)).toBe(true);
    await expect(
      age.decrypt(path, { ...ring, exchange: other }, guard, collect),
    ).rejects.toMatchObject({ reason: 'authentication' });
    // Swapping the parent directories preserves the open file's ctime.
    // Check both an identical-byte substitution and a different wire digest.
    for (const same of [true, false]) {
      if (!same) {
        const replacement = Buffer.from(data);
        replacement[replacement.length - 1] = replacement.at(-1)! ^ 1;
        writeFileSync(peer, replacement);
      }
      let swapped = false;
      try {
        const guarded = age.decrypt(path, ring, guard, async (source) => {
          const bytes = await collect(source);
          expect(bytes.equals(body)).toBe(true);
          renameSync(original, held);
          renameSync(second, original);
          swapped = true;
          return bytes;
        });
        await expect(guarded).rejects.toMatchObject({ reason: 'ownership' });
        expect(swapped).toBe(true);
      } finally {
        if (swapped) {
          renameSync(original, second);
          renameSync(held, original);
        }
      }
    }
    await expect(age.decrypt(peer, ring, guard, collect)).rejects.toMatchObject({
      reason: 'authentication',
    });
    expect(sha(readFileSync(path))).toBe(receipt.wire);
    expect(guard).toHaveBeenCalled();
  });
});

async function* pieces(bytes: Buffer) {
  yield bytes;
}

async function collect(source: AsyncIterable<Buffer>) {
  const parts: Buffer[] = [];
  for await (const b of source) parts.push(b);
  return Buffer.concat(parts);
}

it('Q4 enforces wire boundaries, authentication failures and private-output cancellation without adopting any bytes', async () => {
  await temporary(async (dir) => {
    const path = join(dir, 'malformed');
    const exchange = age.initialize();
    const ring = { ...fresh(), exchange };
    const guard = () => {};
    write(path, Buffer.alloc(age.wireSize(1) - 1));
    expect(() => age.inspectWire(path, guard)).toThrow(/^archive-truncated$/);
    truncateSync(path, age.wireSize(1));
    expect(() => age.inspectWire(path, guard)).toThrow(/^archive-format$/);
    truncateSync(path, archiveLimits.wire + 1);
    expect(() => age.inspectWire(path, guard)).toThrow(/^archive-limit$/);
    await expect(age.decrypt(path, ring, guard, collect)).rejects.toMatchObject({
      reason: 'archive-limit',
    });
    files.erase(path);
    const message = Buffer.from('synthetic');
    const expected = age.wireSize(message.length);
    for (const [recipient, size, reason] of [
      [exchange.recipient, expected - 1, 'archive-limit'],
      [exchange.recipient, expected + 1, 'archive-truncated'],
      ['invalid', expected, 'recipient'],
    ] as const) {
      await expect(
        age.encrypt(path, recipient, pieces(message), size, guard, () => {}),
      ).rejects.toMatchObject({ reason });
      expect(files.stat(path)?.size).toBeLessThanOrEqual(expected);
      files.erase(path);
    }
    async function* interrupted() {
      yield message;
      throw new StorageError('cancelled');
    }
    await expect(
      age.encrypt(path, exchange.recipient, interrupted(), expected, guard, () => {}),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    files.erase(path);
    expect(readdirSync(dir)).toEqual([]);
  });
});

it('Q4 separates manifest shape, identifier collisions, revoked custody and component inventory before publication', async () => {
  await temporary(async (dir) => {
    const store = { home: join(dir, 'primary'), provider: 'disposable' as const };
    await initialize(store, async (choice) => choice.home === store.home);
    const vault = library(store);
    try {
      const original = sample('first');
      const plan = await vault.plan(original.input);
      await vault.execute(plan, async (p) => p.digest === plan.digest, original.parts);
      const before = await vault.list();
      await access(store, false, async (s) => {
        const id = s.ring.signer.id;
        const reference = find(s, original.id);
        expect(() => find(s, 'invalid')).toThrow(/^unavailable$/);
        expect(() =>
          find({ ...s, state: { ...s.state, dead: new Set([original.id]) } }, original.id),
        ).toThrow(/^unavailable$/);
        await expect(
          verifyCapture(s, { ...reference, signer: sha('missing') }),
        ).rejects.toMatchObject({ reason: 'untrusted' });
        await expect(verifyCapture(s, { ...reference, fixture: false })).rejects.toMatchObject({
          reason: 'untrusted',
        });
        await expect(describe(Buffer.alloc(262145), true, s.id, id)).rejects.toMatchObject({
          reason: 'unsupported',
        });
        await expect(describe(Buffer.from('{'), true, s.id, id)).rejects.toMatchObject({
          reason: 'corrupt',
        });
        const second = sample('next');
        const body = second.input.manifest;
        const doc = await describe(body, true, s.id, id);
        const prior = await describe(original.input.manifest, true, s.id, id);
        expect(() => unique(s, doc)).not.toThrow();
        expect(() => unique(s, prior)).toThrow(/^conflict$/);
        expect(() => unique(s, prior, original.id)).not.toThrow();
        const duplicate = structuredClone(doc);
        duplicate.doc.components[0]!.id = duplicate.doc.attempt.captureId;
        expect(() => unique(s, duplicate)).toThrow(/^conflict$/);
        for (const other of [reference.investigation, reference.parts[0]!.component]) {
          const clash = structuredClone(doc);
          clash.doc.attempt.investigationId = other;
          expect(() => unique(s, clash)).toThrow(/^conflict$/);
        }
        const publication = { fixture: true, manifest: body, parts: second.parts };
        const nonce = randomUUID();
        await expect(publish(s, publication, nonce, sha('different'))).rejects.toMatchObject({
          reason: 'conflict',
        });
        await expect(
          publish(s, { ...publication, parts: {} }, nonce, doc.hash),
        ).rejects.toMatchObject({ reason: 'conflict' });
        await expect(
          publish(
            s,
            { ...publication, manifest: original.input.manifest, parts: original.parts },
            nonce,
            prior.hash,
          ),
        ).rejects.toMatchObject({ reason: 'conflict' });
        const revoked = { ...s, ring: { ...s.ring, revoked: [id] } };
        await expect(publish(revoked, publication, nonce, doc.hash)).rejects.toMatchObject({
          reason: 'revoked',
        });
        const used = { ...reference, componentIds: [doc.doc.components[0]!.id] };
        const reserved = { ...s, state: { ...s.state, captures: new Map([[reference.id, used]]) } };
        expect(() => unique(reserved, doc)).toThrow(/^conflict$/);
        await expect(publish(reserved, publication, nonce, doc.hash)).rejects.toMatchObject({
          reason: 'conflict',
        });
      });
      expect(await vault.list()).toEqual(before);
      expect((await vault.operations()).length).toBe(1);
      expect((await vault.check()).healthy).toBe(true);
    } finally {
      vault.close();
    }
  });
});

it('Q6 rejects empty, oversized, truncated and substituted deduplicated streams and reconciles only the failed claim', async () => {
  await temporary(async (dir) => {
    const store = { home: join(dir, 'primary'), provider: 'disposable' as const };
    await initialize(store, async (choice) => choice.home === store.home);
    const vault = library(store);
    try {
      const length = block + 1;
      const original = sample('retained', length);
      const initial = await vault.plan(original.input);
      await vault.execute(initial, async (p) => p.digest === initial.digest, original.parts);
      const before = await vault.list();
      for (const fault of ['empty', 'chunk', 'overflow', 'short', 'digest']) {
        const next = sample('rejected-' + fault, length);
        const info = await describe(
          next.input.manifest,
          true,
          initial.library,
          initial.details.signer,
        );
        const image = info.specs.find((x) => x.role === 'image')!;
        const target = await vault.plan(next.input);
        expect(target.details.destinations.length).toBe(info.specs.length - 1);
        const objects = join(store.home, 'objects');
        const inventory = () => readdirSync(objects).sort();
        const prior = inventory();
        const baseline = await vault.usage();
        expect(target.details.destinations.length).toBe(2);
        const expected = [...prior, ...target.details.destinations].sort();
        let reads = 0;
        let consumed = false;
        async function* malformed() {
          reads++;
          if (fault === 'chunk') yield Buffer.alloc(length, 93);
          else {
            if (fault === 'empty') yield Buffer.alloc(0);
            yield Buffer.alloc(block, fault === 'digest' ? 61 : 93);
            if (fault !== 'short') yield Buffer.alloc(fault === 'overflow' ? 2 : 1, 93);
          }
          consumed = true;
        }
        await expect(
          vault.execute(target, async (p) => p.digest === target.digest, {
            ...next.parts,
            [image.component]: malformed(),
          }),
        ).rejects.toMatchObject({ reason: 'corrupt' });
        expect(reads).toBe(1);
        expect(consumed).toBe(fault === 'short' || fault === 'digest');
        expect(inventory()).toEqual(expected);
        const orphaned = target.details.destinations.map((name) =>
          readFileSync(join(objects, name)),
        );
        const bytes = orphaned.reduce((n, b) => n + b.length, 0);
        expect(bytes).toBeGreaterThan(0);
        expect(await vault.list()).toEqual(before);
        const held = await vault.check();
        expect(held.healthy).toBe(false);
        expect(held.repair.map((op) => op.operation)).toEqual([target.nonce]);
        const recovery = await vault.plan({ action: 'reconcile' });
        await vault.execute(recovery, async (p) => p.digest === recovery.digest);
        const check = await vault.check();
        expect(check.repair).toEqual([]);
        expect(check.catalog).toBe('ok');
        expect(check.accounting.reserved).toBe(0);
        // A settled claim never adopts or erases a promoted orphan.
        expect(check.healthy).toBe(false);
        expect(inventory()).toEqual(expected);
        expect(
          target.details.destinations.map((name) => sha(readFileSync(join(objects, name)))),
        ).toEqual(orphaned.map((b) => sha(b)));
        expect(check.accounting.residualFiles).toBe(baseline.residualFiles + 2);
        expect(check.accounting.quarantined).toBe(baseline.quarantined + bytes);
        expect((await vault.operations()).find((op) => op.operation === target.nonce)?.status).toBe(
          'aborted',
        );
        expect((await vault.verify(original.id)).status).toBe('verified');
        expect(await vault.list()).toEqual(before);
      }
    } finally {
      vault.close();
    }
  });
});

it('Q6 verifies publication after a cut at the final link and never deletes an adopted name', async () => {
  await temporary(async (dir) => {
    const store = { home: join(dir, 'vault'), provider: 'disposable' as const };
    await initialize(store, async (p) => p.home === store.home);
    const exchange = age.initialize();
    const message = Buffer.from('runner-local wire check');
    const count = age.wireSize(message.length);
    const receipts = await access(store, true, async (s) => {
      mkdirSync(s.root + '.exchange', { mode: 0o700 });
      append(s, { type: 'exchange', directory: journal.directory(s.root) });
      const receipts = new Map<string, string>();
      for (const phase of ['linked', 'installed']) {
        const id = randomUUID();
        const out = phase + '.freezeci';
        journal.record(s, {
          id,
          capture: randomUUID(),
          peak: count,
          files: { archive: 'pending' },
          direction: 'export',
          out,
        });
        const path = journal.partial(s, id),
          target = journal.destination(s, out);
        const wire = await age.encrypt(
          path,
          exchange.recipient,
          pieces(message),
          count,
          () => {},
          (fd) => journal.track(s, id, fd, 'archive'),
        );
        const t = s.state.transfers.get(id)!;
        expect(() => journal.install(s, randomUUID(), 'archive')).toThrow(/^ownership$/);
        expect(() => journal.install(s, id, 'foreign')).toThrow(/^ownership$/);
        expect(() => journal.externalStage(s.root, s.state, { ...t, files: {} })).toThrow(
          /^ownership$/,
        );
        const ready = journal.record(s, { ...t, published: wire.wire });
        linkSync(path, target);
        const before = s.state.hash;
        // A separate missing-proof view must not grant recovery authority.
        const missing = { ...s, state: { ...s.state, transfers: new Map([[id, t]]) } };
        expect(() => journal.recovery(missing, id, true)).toThrow(/^ownership$/);
        expect(s.state.hash).toBe(before);
        expect(existsSync(path) && existsSync(target)).toBe(true);
        if (phase === 'installed') {
          unlinkSync(path);
          const good = readFileSync(target);
          const changed = Buffer.from(good);
          changed[changed.length - 1] = changed.at(-1)! ^ 1;
          writeFileSync(target, changed);
          const held = s.state.hash;
          expect(() => journal.recovery(s, id, true)).toThrow(/^ownership$/);
          expect(s.state.hash).toBe(held);
          expect(readFileSync(target).equals(changed)).toBe(true);
          writeFileSync(target, good);
        }
        expect(journal.externalStage(s.root, s.state, ready)).toBe(count);
        expect(journal.recovery(s, id)).toMatchObject({
          state: 'verify-publication',
          receipt: wire.wire,
          reclaimed: 0,
        });
        expect(journal.recovery(s, id, true)).toMatchObject({
          state: 'published',
          receipt: wire.wire,
          reclaimed: 0,
        });
        expect(existsSync(path)).toBe(false);
        const published = files.stat(target)!;
        expect(published.nlink).toBe(1);
        expect(String(published.ino)).toBe(wire.inode);
        expect(sha(readFileSync(target))).toBe(wire.wire);
        receipts.set(id, wire.wire);
      }
      return receipts;
    });
    await access(store, false, async (s) => {
      expect(s.state.transfers.size).toBe(0);
      expect(s.state.settled).toEqual(receipts);
      for (const [id, receipt] of receipts)
        expect(journal.recovery(s, id)).toMatchObject({ state: 'settled', receipt, reclaimed: 0 });
    });
  });
});

it('Q4 detects an input switch and a short read during inspection without closing the caller handle', async () => {
  await temporary(async (dir) => {
    const input = join(dir, 'input'),
      other = join(dir, 'other');
    const bytes = Buffer.alloc(age.wireSize(2));
    write(input, bytes);
    write(other, bytes);
    const h = files.openInput(input, archiveLimits.wire);
    try {
      const guard = vi.fn();
      expect(() => age.inspectWire(other, guard, h)).toThrow(/^ownership$/);
      expect(guard).not.toHaveBeenCalled();
      for (const size of [167, 0]) {
        truncateSync(input, bytes.length);
        let visits = 0;
        expect(() =>
          age.inspectWire(
            input,
            () => {
              visits++;
              truncateSync(input, size);
            },
            h,
          ),
        ).toThrow(size === 0 ? /^archive-truncated$/ : /^archive-format$/);
        expect(visits).toBe(1);
        expect(fstatSync(h.fd).size).toBe(size);
        expect(readFileSync(other)).toEqual(bytes);
      }
    } finally {
      closeSync(h.fd);
    }
    files.erase(input);
    files.erase(other);
    expect(readdirSync(dir)).toEqual([]);
  });
});
