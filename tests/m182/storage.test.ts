import { StorageError as PackagedError } from '@freezeci/storage-local';
import { StorageError as NativeError } from '../../packages/storage-local/src/errors.ts';
import { expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  openSync,
  closeSync,
  chmodSync,
  linkSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fresh, sha, signature } from '../../packages/storage-local/src/keys.ts';
import { block, plaintext, store, verifyObject } from '../../packages/storage-local/src/objects.ts';
import fc from 'fast-check';
import { canonical, type Envelope } from '@freezeci/contracts/v1';
import { initialize } from '../../packages/storage-local/src/index.ts';
import { append, type Session } from '../../packages/storage-local/src/ledger.ts';
import { transaction } from '../../packages/storage-local/src/database.ts';
import { drift } from '../../packages/storage-local/src/catalog.ts';
import {
  access,
  validate,
  proposeChange,
  enroll,
  control,
  perform,
  type Run,
  type Store,
} from '../../packages/storage-local/src/developer/plans.ts';
import {
  events,
  recovery as planRecovery,
} from '../../packages/storage-local/src/developer/views.ts';
import {
  directory,
  outbox,
  destination,
  record,
  install,
  track,
  externalStage,
  recovery,
  partial,
} from '../../packages/storage-local/src/exchange/journal.ts';
import { failure, outcomeOf } from '../../packages/local/src/outcomes.ts';
import { admission } from '../../packages/storage-local/src/developer/dispatch.ts';
import {
  permission,
  reserveRows,
  history,
  checkGrant,
  put,
  get,
  brief,
  push,
  start,
} from '../../packages/storage-local/src/developer/records.ts';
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

async function exchangeFixture(test: (s: Session) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'm182-ownership-'));
  try {
    const options = { home: join(dir, 'vault'), provider: 'disposable' as const };
    await initialize(options, async () => true);
    const previous = await access(options, true, async (s) => {
      const anchor = s.state.hash;
      test(s);
      expect(s.state.hash).not.toBe(anchor);
      expect(s.state.transfers.size).toBe(0);
      expect(s.state.captures.size).toBe(0);
      return { head: s.state.hash, settled: [...s.state.settled] };
    });
    await access(options, false, async (s) => {
      expect(s.state.hash).toBe(previous.head);
      expect([...s.state.settled]).toEqual(previous.settled);
      expect(s.state.transfers.size).toBe(0);
      expect(s.state.captures.size).toBe(0);
      expect(drift(s.root, s.state)).toBe('ok');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
function staged(s: Session, out?: string) {
  const id = randomUUID();
  const file = out ? 'archive' : sha(id);
  const src = out ? partial(s, id) : join(s.root, 'staging', id + '-' + file);
  const target = out ? destination(s, out) : join(s.root, 'objects', file);
  record(s, {
    id,
    capture: randomUUID(),
    peak: 128,
    files: { [file]: 'pending' },
    ...(out ? { out } : {}),
    direction: out ? 'export' : 'import',
  });
  const fd = openSync(src, 'wx', 0o600);
  try {
    writeFileSync(fd, 'synthetic');
    expect(() => track(s, randomUUID(), fd, file)).toThrow(/^ownership$/);
    expect(() => track(s, id, fd, 'missing')).toThrow(/^ownership$/);
    track(s, id, fd, file);
    expect(() => track(s, id, fd, file)).toThrow(/^ownership$/);
  } finally {
    closeSync(fd);
  }
  return { src, target, id, file };
}
it('Q6 recovers only the tracked bytes across interrupted link and unlink boundaries', async () => {
  await exchangeFixture((s) => {
    expect(() => recovery(s, randomUUID())).toThrow(/^unavailable$/);
    for (const cut of ['staged', 'linked', 'installed']) {
      const { src, target, id, file } = staged(s);
      const prior = s.state.hash;
      expect(externalStage(s.root, s.state, s.state.transfers.get(id)!)).toBe(0);
      if (cut === 'linked') linkSync(src, target);
      if (cut === 'installed') install(s, id, file);
      const preview = recovery(s, id);
      expect(preview).toMatchObject({
        operation: id,
        state: 'unfinished',
        reclaimable: 9,
        reclaimed: 0,
      });
      expect(preview.temporary.map((t) => t.location)).toEqual(
        cut === 'linked' ? ['staged', 'unadopted'] : [cut === 'installed' ? 'unadopted' : 'staged'],
      );
      const interruption = new Error('interruption');
      let passes = 0;
      expect(() =>
        recovery(s, id, true, (boundary) => {
          expect(boundary).toBe(true);
          if (++passes === (cut === 'linked' ? 2 : 1)) throw interruption;
        }),
      ).toThrow(interruption);
      expect(s.state.hash).toBe(prior);
      expect(readFileSync(cut === 'staged' ? src : target, 'utf8')).toBe('synthetic');
      expect(recovery(s, id, true)).toMatchObject({ state: 'aborted', reclaimed: 9 });
      expect(existsSync(src) || existsSync(target)).toBe(false);
      const complete = s.state.hash;
      expect(recovery(s, id, true)).toMatchObject({
        state: 'settled',
        receipt: 'aborted',
        reclaimed: 0,
      });
      expect(s.state.hash).toBe(complete);
    }
  });
});
it('Q6 refuses substituted inodes, extra links and unsafe modes before recovery', async () => {
  await exchangeFixture((s) => {
    const { src, target, id, file } = staged(s);
    const alias = src + '.alt';
    const before = s.state.hash;
    const refuse = () => {
      expect(() => install(s, id, file)).toThrow(/^ownership$/);
      expect(() => recovery(s, id, true)).toThrow(/^ownership$/);
      expect(s.state.hash).toBe(before);
      expect(existsSync(target)).toBe(false);
      expect(readFileSync(src, 'utf8')).toBe('synthetic');
    };
    linkSync(src, alias);
    refuse();
    unlinkSync(alias);
    chmodSync(src, 0o644);
    refuse();
    chmodSync(src, 0o600);
    renameSync(src, alias);
    writeFileSync(src, 'synthetic', { flag: 'wx', mode: 0o600 });
    refuse();
    unlinkSync(src);
    renameSync(alias, src);
    expect(recovery(s, id, true)).toMatchObject({ state: 'aborted', reclaimed: 9 });
    expect(existsSync(src)).toBe(false);
  });
});
it('Q6 preserves a colliding external name and fences a replaced destination directory', async () => {
  await exchangeFixture((s) => {
    expect(() => outbox(s)).toThrow(/^destination$/);
    const dir = s.root + '.exchange';
    mkdirSync(dir, { mode: 0o700 });
    append(s, { type: 'exchange', directory: directory(s.root) });
    const { src, target, id, file } = staged(s, 'review.freezeci');
    const transfer = s.state.transfers.get(id)!;
    expect(externalStage(s.root, s.state, transfer)).toBe(9);
    const before = s.state.hash;
    renameSync(dir, dir + '.saved');
    mkdirSync(dir, { mode: 0o700 });
    expect(() => outbox(s)).toThrow(/^destination$/);
    expect(() => externalStage(s.root, s.state, transfer)).toThrow(/^destination$/);
    expect(() => recovery(s, id, true)).toThrow(/^destination$/);
    rmdirSync(dir);
    renameSync(dir + '.saved', dir);
    writeFileSync(target, 'foreign', { flag: 'wx', mode: 0o600 });
    expect(() => destination(s, 'review.freezeci')).toThrow(/^destination$/);
    expect(() => install(s, id, file)).toThrow(/^ownership$/);
    expect(recovery(s, id)).toMatchObject({
      state: 'unfinished',
      externalCollisionPreserved: true,
      reclaimable: 9,
    });
    expect(s.state.hash).toBe(before);
    expect(recovery(s, id, true)).toMatchObject({
      state: 'aborted',
      externalCollisionPreserved: true,
      reclaimed: 9,
    });
    expect(existsSync(src)).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('foreign');
    expect(externalStage(s.root, s.state, transfer)).toBe(0);
  });
});

const change = {
  command: 'storage limits' as const,
  limits: { ...defaults, days: 12, warning: 73, critical: 93 },
};
async function nativeStore(test: (o: Store) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'm182-native-'));
  try {
    const o = { home: join(dir, 'library'), provider: 'disposable' as const };
    await initialize(o, async () => true);
    await test(o);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
function inventory(o: Store) {
  return access(o, false, async (s) => ({
    head: s.state.hash,
    claims: s.state.ops.size,
    limits: s.state.limits,
    records: history(s),
    pins: s.state.pins.size,
    captures: s.state.captures.size,
    catalog: drift(s.root, s.state),
  }));
}
function run(o: Store, p: Envelope, r: Run) {
  return perform(
    o,
    p,
    r,
    (v) => outcomeOf(p.action.command, p.id, v),
    // The source instrumenter and built facade own separate constructors.
    // Preserve the exact native reason across the test's module boundary.
    (error) =>
      failure(
        p.action.command,
        p.id,
        error instanceof NativeError ? new PackagedError(error.reason) : error,
        true,
      ),
  );
}
it('Q4 authenticates a plan before approval and rejects a valid signature bound to another home', async () => {
  await nativeStore(async (o) => {
    const original = await inventory(o);
    const p = await proposeChange(o, change, randomUUID());
    const decide = vi.fn(async () => true);
    const signal = new AbortController().signal;
    await access(o, false, async (s) => {
      validate(s, p);
      const { signature: seal, digest, ...body } = p;
      expect(digest).toBe(sha(canonical(body)));
      const invalid = { ...p, signature: (seal.startsWith('1') ? '0' : '1') + seal.slice(1) };
      expect(() => validate(s, invalid), 'm182-signature-denial').toThrow(/^untrusted$/);
      for (const key of ['library', 'principal', 'id', 'project', 'owner', 'scope'] as const)
        expect(() => validate(s, { ...p, [key]: randomUUID() })).toThrow(/^untrusted$/);
      const signed = (patch: Partial<typeof body>) => {
        const next = { ...body, ...patch };
        const hash = sha(canonical(next));
        return {
          ...next,
          digest: hash,
          signature: signature(s.ring.ledger.private, Buffer.from('freezeci.local-plan/1/' + hash)),
        };
      };
      for (const patch of [{ home: sha('elsewhere') }, { machine: sha('foreign-machine') }])
        expect(() => validate(s, signed(patch))).toThrow(/^denied$/);
      for (const patch of [
        { epoch: p.epoch + 1 },
        { library: randomUUID() },
        { principal: randomUUID() },
        { head: sha('alternate') },
      ])
        expect(() => validate(s, signed(patch))).toThrow(/^conflict$/);
      for (const delta of [-310000, 60000])
        expect(
          () => validate(s, signed({ created: p.created + delta, expires: p.expires + delta })),
          'm182-clock-denial',
        ).toThrow(/^expired$/);
    });
    await expect(run(o, { ...p, details: {} }, { decide, signal })).rejects.toMatchObject({
      reason: 'untrusted',
    });
    await expect(run(o, p, { signal })).rejects.toMatchObject({ reason: 'denied' });
    await expect(run(o, p, { signal, grant: randomUUID(), decide })).rejects.toMatchObject({
      reason: 'denied',
    });
    await expect(run(o, p, { signal, grant: randomUUID() })).rejects.toMatchObject({
      reason: 'denied',
    });
    await expect(enroll(o, p, decide, signal)).rejects.toMatchObject({ reason: 'denied' });
    expect(decide).not.toHaveBeenCalled();
    expect(await inventory(o)).toEqual(original);
  });
});
it('Q5 revalidates approval after an intervening commit, reports one native effect and rejects replay', async () => {
  await nativeStore(async (o) => {
    const stale = await proposeChange(o, change, randomUUID());
    const winner = await proposeChange(
      o,
      { ...change, limits: { ...change.limits, days: 9 } },
      randomUUID(),
    );
    const signal = new AbortController().signal;
    const observed: string[] = [];
    const decide = vi.fn(async () => true);
    const result = await run(o, stale, {
      signal,
      decide: async (review) => {
        expect(review).toEqual(stale);
        const response = await run(o, winner, {
          decide,
          signal,
          onEvent: (n) => {
            observed.push(n.stage);
            n.sequence = 999;
            throw Error('disconnected observer');
          },
        });
        expect(response).toMatchObject({
          status: 'complete',
          ok: true,
          exit: 0,
          requestId: winner.id,
        });
        return true;
      },
    }).catch((e: unknown) => e);
    expect(result).toMatchObject({ reason: 'conflict' });
    expect(observed).toEqual(['authorized', 'finished']);
    const done = await inventory(o);
    expect(done).toMatchObject({
      claims: 1,
      limits: { days: 9 },
      pins: 0,
      captures: 0,
      catalog: 'ok',
    });
    expect(done.records.map((x) => x.id)).toEqual([winner.id]);
    const receipt = await events(o, winner.id);
    expect(receipt.events.map((n) => [n.stage, n.sequence, n.terminal])).toEqual([
      ['authorized', 1, false],
      ['finished', 2, true],
    ]);
    expect(receipt.result).toMatchObject({ ok: true, exit: 0 });
    expect((await events(o, winner.id, receipt.cursors[0]!)).events).toEqual(
      receipt.events.slice(1),
    );
    await expect(events(o, stale.id)).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(planRecovery(o, winner.id)).rejects.toMatchObject({ reason: 'already-finished' });
    const replay = await run(o, winner, { decide, signal }).catch((e: unknown) => e);
    expect(replay, 'm182-replay-plan-denial').toMatchObject({ reason: 'replayed' });
    await expect(proposeChange(o, change, winner.id)).rejects.toMatchObject({ reason: 'conflict' });
    expect(decide).toHaveBeenCalledOnce();
    expect(await inventory(o)).toEqual(done);
  });
});
it('Q8 distinguishes refusal from cancellation before, during and after the decision', async () => {
  await nativeStore(async (o) => {
    const initial = await inventory(o);
    for (const point of ['before', 'during', 'denial', 'authorized']) {
      const p = await proposeChange(o, change, randomUUID());
      const c = new AbortController();
      const decide = vi.fn(async () => {
        if (point === 'during') c.abort();
        return point !== 'denial';
      });
      if (point === 'before') c.abort();
      const result = run(o, p, {
        signal: c.signal,
        decide,
        onEvent: (n) => {
          if (n.stage === 'authorized') c.abort();
        },
      });
      if (point === 'authorized') {
        const answer = await result;
        expect(answer).toMatchObject({ exit: 130, ok: false, status: 'cancelled' });
        expect((await events(o, p.id)).result).toEqual(answer);
        await expect(
          control(o, 'cancel', p.id, async () => true, new AbortController().signal),
        ).rejects.toMatchObject({ reason: 'conflict' });
        expect(await inventory(o)).toMatchObject({
          head: initial.head,
          claims: 0,
          limits: initial.limits,
          records: [{ result: answer }],
        });
      } else {
        await expect(result).rejects.toMatchObject({
          reason: point === 'denial' ? 'denied' : 'cancelled',
        });
        expect(await inventory(o)).toEqual(initial);
      }
      expect(decide).toHaveBeenCalledTimes(point === 'before' ? 0 : 1);
    }
  });
});

it('Q4 binds grant lookup to command, scope, project, principal and digest and refuses a revoked decision', async () => {
  await nativeStore(async (o) => {
    const p = await proposeChange(o, change, randomUUID());
    // Exercise signed grant selection in isolation. This envelope is not a
    // valid execution request and never enters the protected-handle path.
    const intent: Envelope = {
      ...p,
      action: { command: 'restore', target: randomUUID(), mode: 'database-only', idleMinutes: 0 },
    };
    const id = randomUUID(),
      signal = new AbortController().signal;
    await access(o, true, async (s) => {
      const grant = {
        kind: 'grant' as const,
        id,
        digest: p.digest,
        command: 'restore',
        project: p.project,
        principal: p.principal,
        scope: p.scope,
        created: p.created,
        expires: p.expires,
        proof: sha('synthetic grant'),
        state: 'active' as const,
      };
      const write = (g: Parameters<typeof put>[1]) => transaction(s.db, () => put(s, g));
      expect(() => checkGrant(s, intent, id)).toThrow(/^denied$/);
      write(grant);
      expect(checkGrant(s, intent, id)).toEqual(grant);
      for (const patch of [
        { command: 'ci run' },
        { project: randomUUID() },
        { principal: randomUUID() },
        { scope: randomUUID() },
        { digest: sha('other') },
      ]) {
        write({ ...grant, ...patch });
        expect(() => checkGrant(s, intent, id)).toThrow(/^denied$/);
      }
      write({ ...grant, state: 'spent' });
      expect(() => checkGrant(s, intent, id)).toThrow(/^conflict$/);
      write({ ...grant, expires: p.created - 1 });
      expect(() => checkGrant(s, intent, id)).toThrow(/^expired$/);
      expect(brief(get(s, id)!).status).toBe('expired');
      write(grant);
    });
    await expect(control(o, 'cancel', id, async () => true, signal)).rejects.toMatchObject({
      reason: 'denied',
    });
    await expect(control(o, 'revoke', id, async () => false, signal)).rejects.toMatchObject({
      reason: 'denied',
    });
    expect(await control(o, 'revoke', id, async () => true, signal)).toMatchObject({
      id,
      status: 'revoked',
    });
    await access(o, false, async (s) => {
      expect(() => checkGrant(s, intent, id)).toThrow(/^revoked$/);
      expect(s.state.hash).toBe(p.head);
      expect(s.state.ops.size).toBe(0);
    });
  });
});
it('Q8 retains redaction across cancellation, ordered progress and duplicate terminal delivery', async () => {
  await nativeStore(async (o) => {
    const plan = await proposeChange(o, change, randomUUID());
    const signal = new AbortController().signal;
    await access(o, true, async (s) => {
      // Model an in-flight sensitive command directly at the record boundary.
      start(s, plan, undefined);
      const row = get(s, plan.id);
      if (row?.kind !== 'operation') throw Error('missing operation');
      transaction(s.db, () => put(s, { ...row, command: 'db rows' }));
    });
    await expect(control(o, 'revoke', plan.id, async () => true, signal)).rejects.toMatchObject({
      reason: 'denied',
    });
    const cancel = await control(o, 'cancel', plan.id, async () => true, signal);
    expect(cancel).toMatchObject({ cancelRequested: true });
    await access(o, true, async (s) => {
      const entry = {
        schema: 'freezeci.progress/1' as const,
        operation: plan.id,
        stream: plan.id,
        stage: 'authorized' as const,
        sequence: 1,
        elapsedMs: 0,
        terminal: false,
        result: null,
      };
      expect(() => push(s, { ...entry, sequence: 2 })).toThrow(/^conflict$/);
      expect(push(s, entry)).toBe(true);
      expect(() => push(s, entry)).toThrow(/^conflict$/);
      const result = {
        ...failure('db rows', plan.id, Error('disconnected'), true),
        data: { privateRow: 'never echo' },
      };
      const end = { ...entry, sequence: 2, terminal: true, stage: 'finished' as const, result };
      expect(push(s, end)).toBe(true);
      expect(() => push(s, end)).toThrow(/^conflict$/);
      expect(result.data).toEqual({ privateRow: 'never echo' });
      expect(s.state.hash).toBe(plan.head);
    });
    const record = await events(o, plan.id);
    expect(record.result?.data).toEqual({ redacted: true });
    expect(record.events.map((e) => e.result?.data)).toEqual([undefined, { redacted: true }]);
    expect(JSON.stringify(record)).not.toContain('never echo');
  });
});
