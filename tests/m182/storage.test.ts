import { openService, type LocalOptions } from '../../packages/local/src/service.ts';
import * as sampleCapture from '../../packages/storage-local/src/capture/sample.ts';
import { Readable, PassThrough } from 'node:stream';
import { parse as parseCli, transport } from '../../apps/cli/src/interface.ts';
import * as records from '../../packages/storage-local/src/developer/records.ts';
import { execute as runRestore } from '../../packages/storage-local/src/restore/execute.ts';
import { propose, claimFor, request } from '../../packages/storage-local/src/authorization.ts';
import { custody, retention } from '../../packages/storage-local/src/retention.ts';
import { execFileSync } from 'node:child_process';
import { type Study } from '@freezeci/contracts/v1';
import {
  captureSample,
  previewCapture,
  type SampleOptions,
  type SampleReview,
} from '../../packages/storage-local/src/capture/sample.ts';
import {
  reviewTarget,
  origin,
  type Target,
} from '../../packages/storage-local/src/capture/profile.ts';
import { active } from '../../packages/storage-local/src/lab/generations.ts';
import {
  reviewStudy,
  resources,
  investigate,
} from '../../packages/storage-local/src/lab/operations.ts';
import {
  dependents,
  reduceStudy,
  type Snapshot,
  type StudyEvent,
} from '../../packages/storage-local/src/lab/state.ts';
import { hashRows } from '../../packages/storage-local/src/lab/checkpoints.ts';
import { prepareEdit } from '../../packages/storage-local/src/lab/edits.ts';
import { browse, compare } from '../../packages/storage-local/src/lab/explorer.ts';
import { type Work } from '../../packages/storage-local/src/restore/types.ts';
import { projects } from '../../packages/storage-local/src/restore/profiles.ts';
import { ArchiveCheck } from '../../packages/storage-local/src/capture/archive.ts';
import * as engine from '../../packages/storage-local/src/capture/process.ts';
import {
  inventory as verifyInventory,
  isolated,
  remove as removeResources,
} from '../../packages/storage-local/src/restore/resources.ts';
import {
  machine,
  verifyHeader,
  authenticate,
  qualify,
  loaded,
} from '../../packages/storage-local/src/restore/eligibility.ts';
import {
  StorageError as PackagedError,
  Rejection as PackagedRejection,
} from '@freezeci/storage-local';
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
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fresh, sha, signature, validateRing } from '../../packages/storage-local/src/keys.ts';
import {
  promote,
  block,
  plaintext,
  store,
  verifyObject,
} from '../../packages/storage-local/src/objects.ts';
import fc from 'fast-check';
import {
  Manifest,
  Component,
  completeness,
  matchesPolicy,
  canonical,
  type Envelope,
} from '@freezeci/contracts/v1';
import { sample } from '../fixtures/library-sample.ts';
import { environments } from '../../packages/storage-local/src/restore/api.ts';
import { verifyCapture } from '../../packages/storage-local/src/evidence.ts';
import { initialize, library } from '../../packages/storage-local/src/index.ts';
import { append, type Session } from '../../packages/storage-local/src/ledger.ts';
import { sql, transaction } from '../../packages/storage-local/src/database.ts';
import { drift, update } from '../../packages/storage-local/src/catalog.ts';
import {
  access,
  validate,
  proposeChange,
  policyView,
  storageHealth,
  Rejection as PlanRejection,
  enroll,
  control,
  perform,
  type Run,
  type Store,
} from '../../packages/storage-local/src/developer/plans.ts';
import {
  page as readPage,
  activity,
  events,
  recovery as planRecovery,
  overview,
  investigations,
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
  valid,
  mark,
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
        error instanceof NativeError
          ? new PackagedError(error.reason)
          : error instanceof PlanRejection
            ? new PackagedRejection(error.reason)
            : error,
        true,
      ),
  );
}
it('Q4 accepts only the approved signed plan from a private file or a bounded noninteractive stream', async () => {
  await nativeStore(async (o) => {
    const original = await inventory(o);
    const action = {
      command: 'capture run' as const,
      project: 'checkout' as const,
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      retries: 1,
      shard: 'single',
    };
    const plan = await proposeChange(o, action, randomUUID());
    const bytes = Buffer.from(JSON.stringify(plan));
    const args = (profile = 'checkout', digest = plan.digest) => [
      'operation',
      'apply',
      '--non-interactive',
      '--apply',
      '--profile',
      profile,
      '--request-id',
      plan.id,
      '--approve-plan',
      digest,
      '--grant',
      randomUUID(),
    ];
    const file = join(o.home, '..', 'review');
    const signal = new AbortController().signal;
    const fileInput = parseCli([...args(), '--plan-file', file]);
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    const parsed = await transport(fileInput, signal);
    expect(parsed).toEqual(plan);
    await access(o, false, async (s) => validate(s, parsed));
    linkSync(file, file + '.alias');
    await expect(transport(fileInput, signal)).rejects.toMatchObject({ reason: 'unsafe-input' });
    unlinkSync(file + '.alias');
    chmodSync(file, 0o644);
    await expect(transport(fileInput, signal)).rejects.toMatchObject({ reason: 'unsafe-input' });
    unlinkSync(file);
    mkdirSync(file, { mode: 0o700 });
    await expect(transport(fileInput, signal)).rejects.toMatchObject({ reason: 'unsafe-input' });
    // Parse only. This fixture never passes the plan or synthetic grant to an executor.
    async function stream(input: Readable, flags = args(), abort = false) {
      vi.stubGlobal('process', Object.create(process, { stdin: { value: input } }));
      try {
        const c = new AbortController();
        const result = transport(parseCli([...flags, '--plan-stdin']), c.signal);
        if (abort) c.abort();
        return await result;
      } finally {
        vi.unstubAllGlobals();
        if (!abort) input.destroy();
      }
    }
    const split = () => Readable.from([bytes.subarray(0, 6), bytes.subarray(6)]);
    expect(await stream(split())).toEqual(plan);
    await expect(stream(split(), args('reservation'))).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(stream(split(), args('checkout', sha('other')))).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(
      stream(Readable.from([Buffer.alloc(262144), Buffer.alloc(1)])),
    ).rejects.toMatchObject({ reason: 'unsafe-input' });
    const waiting = new PassThrough();
    try {
      await expect(stream(waiting, args(), true)).rejects.toMatchObject({ reason: 'cancelled' });
      expect(waiting.destroyed).toBe(true);
    } finally {
      waiting.destroy();
    }
    await expect(stream(Object.assign(split(), { isTTY: true }))).rejects.toMatchObject({
      reason: 'denied',
    });
    const altered = await stream(
      Readable.from([Buffer.from(JSON.stringify({ ...plan, action: { ...action, retries: 2 } }))]),
    );
    await expect(access(o, false, async (s) => validate(s, altered))).rejects.toMatchObject({
      reason: 'untrusted',
    });
    await expect(control(o, 'cancel', plan.id, async () => true, signal)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(await inventory(o)).toEqual(original);
  });
});
it('Q4 refuses incomplete restore graphs and incompatible saved components even for database-only requests', () => {
  const { full, database, db } = restoreShape();
  const missing = () => ({ state: 'failed' as const, reason: 'missing' as const });
  const changed = (m: Manifest, role: Component['role'], result: Component['result']) => {
    const components = m.components.map((c) => (c.role === role ? { ...c, result } : c));
    return { ...m, components, completeness: completeness({ components, timing: m.timing }) };
  };
  const trace = changed(full, 'trace', { state: 'saved', bytes: 1, sha256: sha('t') });
  trace.policy = { ...trace.policy, capture: { ...trace.policy.capture, trace: 'approved' } };
  for (const [candidate, reason] of [
    [{ ...full, recipe: { ...full.recipe, smoke: 'writable' } }, 'graph'],
    [
      {
        ...database,
        policy: {
          ...database.policy,
          application: { ...database.policy.application, mocks: ['other'] },
        },
      },
      'graph',
    ],
    [changed(full, 'database', missing()), 'dump'],
    [trace, 'dump'],
    [changed(full, 'image', missing()), 'image'],
  ] as const) {
    // Contract-valid variants at the eligibility boundary only.
    const doc = Manifest.parse(candidate);
    expect(() => qualify(doc, 'database-only', db)).toThrow(new RegExp('^' + reason + '$'));
  }
  expect(() => qualify(database, 'database-only', db)).not.toThrow();
});
it('Q6 preserves the running copy while an idle stop is premature or a client is busy, then stops only after a fresh idle probe', async () => {
  await nativeStore(async (o) => {
    const capture = await publishFixture(o, 'idle-stop');
    await inspectModel(async (ctx) => {
      const { w, app, db } = ctx;
      const saved = await access(o, false, async (s) =>
        structuredClone(s.state.captures.get(capture)!),
      );
      w.capture = capture;
      w.manifest = saved.manifest;
      w.originalChecks = [{ name: 'original', status: 'pass', ms: 1, reason: null }];
      w.action = 'idle-stop';
      const { stopped, removed } = lifecycle(ctx);
      const docker = vi.mocked(engine.docker);
      const daemon = docker.getMockImplementation()!;
      let busy = true;
      const probes: string[] = [];
      docker.mockImplementation(async (args, input, ...rest) => {
        if (
          args[0] === 'exec' &&
          args[2] === db.Id &&
          args.includes('psql') &&
          input?.includes("pid<>pg_backend_pid() and state<>'idle'")
        ) {
          probes.push(db.Id);
          return busy ? '1' : '0';
        }
        return daemon(args, input, ...rest);
      });
      const prior = await inventory(o);
      const attempt = () =>
        access(o, true, async (s) =>
          runRestore(s, w, undefined, new AbortController().signal, performance.now()),
        );
      await expect(attempt()).rejects.toMatchObject({ issue: 'idle' });
      expect(probes).toEqual([]);
      w.lastActive = Date.now() - w.idleMinutes * 60000 - 1;
      await expect(attempt()).rejects.toMatchObject({ issue: 'busy' });
      expect(probes).toEqual([db.Id]);
      expect(stopped).toEqual([]);
      expect(w.phase).toBe('running');
      expect(await inventory(o)).toEqual(prior);
      busy = false;
      expect(await attempt()).toMatchObject({
        action: 'idle-stop',
        result: 'complete',
        phase: 'stopped',
        ready: false,
        next: 'resume-or-remove',
      });
      expect(probes).toEqual([db.Id, db.Id]);
      expect(stopped).toEqual([app.Id, db.Id]);
      expect(removed).toEqual([]);
      await access(o, false, async (s) => {
        expect(s.state.work.get(w.copy)).toMatchObject({
          intent: 'receipt',
          phase: 'stopped',
          result: 'complete',
        });
        expect(s.state.captures.get(capture)).toEqual(saved);
        expect(drift(s.root, s.state)).toBe('ok');
      });
    }, true);
  });
});
it('Q4 rejects unsafe transfer handles and revalidates ownership after the last recovery decision', async () => {
  await exchangeFixture((s) => {
    for (const fault of ['directory', 'public', 'alias']) {
      const id = randomUUID(),
        file = sha(id);
      record(s, {
        id,
        capture: randomUUID(),
        peak: 128,
        files: { [file]: 'pending' },
        direction: 'import',
      });
      const path = join(s.root, 'staging', id + '-' + file),
        alias = path + '.link';
      const fd =
        fault === 'directory'
          ? openSync(join(s.root, 'staging'), 'r')
          : openSync(path, 'wx', 0o600);
      try {
        if (fault === 'alias') linkSync(path, alias);
        if (fault === 'public') chmodSync(path, 0o644);
        const before = s.state.hash;
        expect(() => track(s, id, fd, file)).toThrow(/^ownership$/);
        expect(s.state.hash).toBe(before);
        expect(s.state.transfers.get(id)?.files[file]).toBe('pending');
      } finally {
        closeSync(fd);
      }
      if (fault === 'alias') unlinkSync(alias);
      if (fault !== 'directory') unlinkSync(path);
      expect(recovery(s, id, true)).toMatchObject({ state: 'aborted', reclaimed: 0 });
    }
    for (const race of ['missing', 'substituted']) {
      const { src, id } = staged(s);
      const previous = s.state.hash;
      const guard = vi.fn(() => {
        renameSync(src, src + '.held');
        if (race === 'substituted') writeFileSync(src, 'replacement', { mode: 0o600, flag: 'wx' });
      });
      expect(() => recovery(s, id, true, guard)).toThrow(/^ownership$/);
      expect(guard).toHaveBeenCalledExactlyOnceWith(true);
      expect(s.state.hash).toBe(previous);
      expect(s.state.transfers.has(id)).toBe(true);
      expect(readFileSync(src + '.held', 'utf8')).toBe('synthetic');
      unlinkSync(src + '.held');
      if (race === 'substituted') {
        expect(readFileSync(src, 'utf8')).toBe('replacement');
        unlinkSync(src);
      }
      expect(recovery(s, id, true)).toMatchObject({ state: 'aborted', reclaimed: 0 });
    }
  });
});
it('Q4 rejects crossed restore modes and unexpected evidence before any application access', () => {
  const { full, database, db } = restoreShape();
  const original = structuredClone([full, database]);
  const noImage = structuredClone(full);
  noImage.components = noImage.components.filter((x) => x.role !== 'image');
  const noDb = structuredClone(full);
  noDb.components = noDb.components.filter((x) => x.role !== 'database');
  const extra = structuredClone(full);
  const trace = extra.components.find((x) => x.role === 'trace')!;
  trace.result = { state: 'saved', bytes: 12, sha256: sha('unexpected') };
  expect(() => qualify(noImage, 'full', db)).toThrow(/^image$/);
  for (const value of [noDb, extra]) expect(() => qualify(value, 'full', db)).toThrow(/^dump$/);
  const absent = { ...full, recipe: { mode: 'absent' as const, reason: 'unavailable' as const } };
  expect(() => qualify(absent, 'full', db)).toThrow(/^graph$/);
  expect(() => qualify({ ...database, build: full.build }, 'database-only', db)).toThrow(/^graph$/);
  const unsafe = structuredClone(database);
  if (unsafe.build.state !== 'unavailable') throw Error('fixture');
  unsafe.build.reason = 'unsafe';
  expect(() => qualify(unsafe, 'database-only', db)).toThrow(/^graph$/);
  expect(() => qualify({ ...database, components: full.components }, 'database-only', db)).toThrow(
    /^graph$/,
  );
  expect(() => qualify({ ...full, build: database.build }, 'full', db)).toThrow(/^image$/);
  expect([full, database]).toEqual(original);
  expect(() => qualify(full, 'full', db)).not.toThrow();
  expect(() => qualify(database, 'database-only', db)).not.toThrow();
});
it('Q8 reports a lost terminal write separately from a committed change or cancellation and refuses replay', async () => {
  for (const cancelled of [false, true]) {
    await nativeStore(async (o) => {
      const original = await inventory(o);
      const p = await proposeChange(o, change, randomUUID());
      const controller = new AbortController();
      const decide = vi.fn(async () => true);
      const persist = records.push;
      const fault = vi.spyOn(records, 'push').mockImplementation((s, n) => {
        if (n.terminal) throw Error('private fault');
        return persist(s, n);
      });
      try {
        const result = await run(o, p, {
          signal: controller.signal,
          decide,
          onEvent: (n) => {
            if (cancelled && n.stage === 'authorized') controller.abort();
          },
        });
        expect(result).toMatchObject({
          status: 'degraded',
          ok: false,
          problem: { reason: 'receipt-recovery', recovery: true },
        });
        expect(JSON.stringify(result)).not.toContain('private fault');
        expect(fault.mock.calls.map(([, n]) => n.stage)).toEqual(['authorized', 'finished']);
        const originalAnswer = fault.mock.calls.at(-1)![1].result!;
        expect(originalAnswer.ok).toBe(!cancelled);
        expect(originalAnswer.exit).toBe(cancelled ? 130 : 0);
        expect(result.data).toEqual(originalAnswer.data);
        if (cancelled) expect(result.exit).toBe(130);
        else expect(result.exit).toBeGreaterThan(0);
      } finally {
        fault.mockRestore();
      }
      const state = await inventory(o);
      expect(state.records).toHaveLength(1);
      expect(state.records[0]).toMatchObject({
        events: [{ stage: 'authorized', terminal: false }],
        result: null,
      });
      expect(state.limits).toEqual(cancelled ? original.limits : change.limits);
      expect(state.head === original.head).toBe(cancelled);
      expect(state.catalog).toBe('ok');
      await expect(
        run(o, p, { signal: new AbortController().signal, decide }),
      ).rejects.toMatchObject({ reason: 'replayed' });
      expect(decide).toHaveBeenCalledOnce();
      expect(await inventory(o)).toEqual(state);
    });
  }
});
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

function modelWork(capture: string): Work {
  const id = randomUUID(),
    hash = sha(capture);
  return {
    copy: id,
    generation: 1,
    machine: hash,
    owner: randomUUID(),
    operation: randomUUID(),
    plan: hash,
    action: 'restore',
    expiry: Date.now() + 300000,
    capture,
    manifest: hash,
    mode: 'full',
    image: hash,
    dbImage: sha('database'),
    profile: hash,
    phase: 'running',
    intent: 'restore',
    volume: id,
    volumeStamp: hash,
    sentinel: hash,
    db: id + '-db',
    app: id + '-app',
    dbCreated: 'earlier',
    appCreated: 'later',
    sealed: true,
    deleting: false,
    detach: null,
    version: 1,
    decryptMs: 5,
    volumeCleared: false,
    diskBytes: 4096,
    idleMinutes: 30,
    lastActive: Date.now(),
    promoted: false,
    verified: true,
    facts: hash,
    schemaDigest: hash,
    originalChecks: [],
    checks: [],
    result: 'complete',
    reason: null,
    cache: 'cold',
    elapsedMs: 310,
    verifiedAt: Date.now(),
  };
}
// Deliberately in-memory projections. No effect, container or signed capture
// is created by these reducer and native plan cases.
function modelCapture(s: Session, p: (typeof projects)[keyof typeof projects]) {
  const id = randomUUID(),
    hash = sha(id);
  s.state.captures.set(id, {
    id,
    investigation: randomUUID(),
    attempt: randomUUID(),
    project: p.definition.projectId,
    policy: hash,
    manifest: hash,
    created: Date.now(),
    days: 7,
    signer: s.ring.signer.id,
    signature: 'a'.repeat(128),
    fixture: true,
    completeness: 'complete',
    parts: [],
  });
  const work = modelWork(id);
  s.state.work.set(work.copy, work);
  return work;
}
it('Q6 publishes a complete successor atomically, fences stale generations and keeps retired resources visible', async () => {
  await nativeStore(async (o) =>
    access(o, false, async (s) => {
      const old = modelCapture(s, projects.checkout);
      const slot = randomUUID();
      const next: Work = {
        ...old,
        generation: 2,
        slot,
        side: 'candidate',
        owner: randomUUID(),
        operation: randomUUID(),
      };
      const publish = { type: 'publish' as const, slot, copy: old.copy, previous: 1 };
      const oldSummary = structuredClone(old);
      for (const patch of [
        { slot: randomUUID() },
        { side: 'temporary' },
        { copy: randomUUID() },
        { result: 'failed' },
        { verified: false },
        { phase: 'starting' },
        { generation: 3 },
        { capture: randomUUID() },
        { machine: sha('foreign') },
        { owner: old.owner },
      ] satisfies Partial<Work>[]) {
        const candidate = { ...next, ...patch };
        s.state.work.set(slot, candidate);
        for (const preview of [true, false]) {
          expect(() => reduceStudy(s.state, publish, preview)).toThrow(/^conflict$/);
          expect(s.state.work.get(old.copy)).toEqual(oldSummary);
          expect(s.state.work.get(slot)).toBe(candidate);
        }
      }
      s.state.work.set(slot, next);
      expect(() => reduceStudy(s.state, { ...publish, previous: 0 }, false)).toThrow(/^conflict$/);
      reduceStudy(s.state, publish, true);
      expect(s.state.work.get(old.copy)).toEqual(oldSummary);
      expect(() => active(s, old.copy)).toThrow(/^busy$/);
      reduceStudy(s.state, publish, false);
      expect(s.state.work.get(old.copy)).toMatchObject({ generation: 2, owner: next.owner });
      expect(s.state.work.get(old.copy)).not.toHaveProperty('slot');
      expect(s.state.work.get(slot)).toEqual({ ...oldSummary, side: 'retired', slot });
      expect(resources(s).find((r) => r.role === 'retired')).toMatchObject({
        generation: 1,
        next: 'env reconcile',
      });
      expect(
        reviewStudy(s, { command: 'env reconcile', target: old.copy }, randomUUID()).details
          .inactive,
      ).toMatchObject([{ role: 'retired', generation: 1 }]);
      expect(() => reduceStudy(s.state, publish, false)).toThrow(/^conflict$/);
      expect(() => active(s, old.copy)).toThrow(/^busy$/);
      s.state.work.get(slot)!.phase = 'removed';
      expect(active(s, old.copy)).toMatchObject({ owner: next.owner, generation: 2 });
      expect(resources(s)).toHaveLength(1);
    }),
  );
});
it('Q6 scopes native study plans to active resources and forbids edits across pending, mode and browser boundaries', async () => {
  await nativeStore(async (o) =>
    access(o, false, async (s) => {
      for (const p of Object.values(projects)) {
        const w = modelCapture(s, p),
          target = w.copy,
          id = randomUUID();
        const review = (action: Study) => reviewStudy(s, action, id).details;
        const preview = review({ command: 'env duplicate', target });
        expect(preview).toMatchObject({
          authorization: 'single owner decision',
          capture: w.capture,
          profile: p.selector,
          destination: { copy: id, generation: 1, peakBytes: 1073741824 },
        });
        expect(preview.source).toMatchObject({
          copy: target,
          generation: 1,
          role: 'active',
          modified: false,
        });
        for (const loss of ['safety', 'discard'] as const) {
          const plan = review({ command: 'env reset', target, source: 'original', loss });
          expect(plan.destination).toMatchObject({ copy: target, generation: 2 });
          expect(plan.effects).toContain(loss === 'safety' ? 'safety checkpoint' : 'Discard');
        }
        expect(() =>
          review({ command: 'env reset', target, source: randomUUID(), loss: 'safety' }),
        ).toThrow(/^state$/);
        expect(() => review({ command: 'app replace', target, build: randomUUID() })).toThrow(
          /^image$/,
        );
        expect(() => review({ command: 'db reconcile', target })).toThrow(/^state$/);
        for (const browser of ['headed', 'debug'] as const)
          expect(() => review({ command: 'app interact', target, browser })).toThrow(
            /^unsupported$/,
          );
        expect(
          review({ command: 'app preview', target, browser: 'chromium' }).destination,
        ).toBeNull();
        expect(
          review({ command: 'app interact', target, browser: 'chromium' }).destination?.copy,
        ).toBe(id);
        const edit = review({
          command: 'db edit',
          target,
          edit: { kind: 'update', before: 5, after: 7 },
        });
        expect(edit.edit).toMatchObject({
          table: p.db === 'orders' ? 'sales.orders' : 'warehouse.inventory',
          expectedRows: 1,
          current: 5,
          proposed: 7,
        });
        expect(edit.destination).toBeNull();
        w.mode = 'database-only';
        expect(review({ command: 'env duplicate', target }).destination?.peakBytes).toBe(536870912);
        expect(() => review({ command: 'app inspect', target })).toThrow(/^mode$/);
        expect(() =>
          review({ command: 'rerun', target, from: 'captured', browser: 'chromium' }),
        ).toThrow(/^mode$/);
        w.pending = {
          id: randomUUID(),
          digest: sha('pending'),
          revision: 1,
          before: sha('old'),
          after: sha('new'),
          kind: 'update',
        };
        expect(() => review({ command: 'env duplicate', target })).toThrow(/^busy$/);
        expect(review({ command: 'db reconcile', target }).pending).toBe(w.pending.id);
        expect(resources(s).find((r) => r.copy === target)?.next).toBe('db reconcile');
        expect(w.generation).toBe(1);
      }
      expect(s.state.ops.size).toBe(0);
    }),
  );
});

it('Q4 isolates signed row cursors across copies, generations, revisions and filters and never discloses masked keys', async () => {
  await nativeStore(async (o) =>
    access(o, false, async (s) => {
      const p = projects.checkout,
        w = modelCapture(s, p),
        marker = 'purchase-' + randomUUID();
      const a = marker + '\tpending\t2400',
        b = 'debug-3\tpending\t17';
      const rows = new Map([['orders', [a, b]]]);
      const q = { table: 'orders', direction: 'asc', limit: 1 } as const;
      const first = browse(s, w, p, rows, q);
      const cursor = first.next!;
      expect(cursor).toBeTruthy();
      const last = browse(s, w, p, rows, { ...q, cursor });
      expect(last.next).toBeNull();
      expect(last.total).toBe(2);
      expect(first.items[0]!.values.marker).toBe('[masked]');
      expect(last.items[0]!.values.marker).toBe('[masked]');
      expect(first.items[0]!.record).not.toBe(last.items[0]!.record);
      expect(browse(s, w, p, rows, { ...q, direction: 'desc' }).items).toEqual(last.items);
      expect(JSON.stringify([first, last])).not.toContain(marker);
      for (const change of [
        { copy: randomUUID() },
        { revision: 1 },
        { generation: 2 },
        { facts: sha('changed') },
      ]) {
        expect(() => browse(s, { ...w, ...change }, p, rows, { ...q, cursor })).toThrow(
          /^conflict$/,
        );
      }
      for (const invalid of ['.', cursor + '.more', cursor.slice(0, -1), 'invalid.12.missing']) {
        expect(() => browse(s, w, p, rows, { ...q, cursor: invalid })).toThrow(/^conflict$/);
      }
      expect(() => browse(s, w, p, rows, { ...q, limit: 2, cursor })).toThrow(/^conflict$/);
      expect(() =>
        browse(s, w, p, rows, { ...q, filter: { field: 'marker', equals: 'hidden' } }),
      ).toThrow(/^permissions$/);
      expect(
        browse(s, w, p, rows, { ...q, filter: { field: 'status', equals: 'confirmed' } }),
      ).toMatchObject({ total: 0, items: [], next: null });
      expect(() => browse(s, w, p, new Map(), { ...q, cursor })).toThrow(/^stale$/);
      expect(() => browse(s, w, p, new Map([['orders', [a, a]]]), q)).toThrow(/^facts$/);
      const diff = compare(
        p,
        rows,
        new Map([['orders', [marker + '\tconfirmed\t2400', 'debug-4\tpending\t19']]]),
      );
      expect(diff.find((v) => v.table === 'orders')!.changes).toHaveLength(3);
      expect(JSON.stringify(diff)).not.toContain(marker);
      const sample = Array.from(
        { length: 21 },
        (_, index) => 'debug-' + (index + 3) + '\tpending\t' + index,
      );
      const many = new Map([['orders', sample]]);
      const delta = (page: number) =>
        compare(p, new Map(), many, { table: 'orders', page, changesOnly: true })[0]!;
      const firstDelta = delta(1),
        lastDelta = delta(2);
      expect(firstDelta.added).toBe(21);
      expect(firstDelta.page?.total).toBe(21);
      expect(firstDelta.page?.rows).toHaveLength(20);
      expect(lastDelta.page?.rows).toHaveLength(1);
      expect(
        new Set(
          [...firstDelta.page!.rows, ...lastDelta.page!.rows].map((x) => x.after?.amount_cents),
        ).size,
      ).toBe(21);
      expect(JSON.stringify(lastDelta.page)).not.toContain('debug-');
      expect(() => delta(3)).toThrow(/^stale$/);
      expect(() => compare(p, many, new Map([['orders', [a, a]]]))).toThrow(/^facts$/);
      expect(diff.filter((v) => v.table !== 'orders').every((v) => v.changes.length === 0)).toBe(
        true,
      );
    }),
  );
});
it('Q4 binds filtered payment pages to the reader, library, exact query and five-minute deadline', async () => {
  await nativeStore(async (o) =>
    access(o, false, async (s) => {
      const p = projects.checkout,
        w = { ...modelCapture(s, p), revision: 3 };
      const rows = new Map([
        [
          'payments',
          [
            'purchase-private\tsucceeded\tevent-a',
            'purchase-private\tfailed\tevent-b',
            'purchase-private\tsucceeded\tevent-c',
          ],
        ],
      ]);
      const q = {
        table: 'payments',
        direction: 'asc',
        filter: { field: 'status', equals: 'succeeded' },
        limit: 1,
      } as const;
      for (const field of ['event_id', 'amount_cents'])
        expect(() => browse(s, w, p, rows, { ...q, filter: { field, equals: 'event-a' } })).toThrow(
          /^permissions$/,
        );
      expect(() =>
        browse(s, w, p, rows, { table: 'inventory', direction: 'asc', limit: 1 }),
      ).toThrow(/^permissions$/);

      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const first = browse(s, w, p, rows, q);
        const cursor = first.next!;
        expect(cursor).toBeTruthy();
        const resume = { ...q, cursor };
        for (const change of [{ id: randomUUID() }, { principal: randomUUID() }])
          expect(() => browse({ ...s, ...change }, w, p, rows, resume)).toThrow(/^conflict$/);
        expect(() => browse(s, w, p, rows, { ...resume, direction: 'desc' })).toThrow(/^conflict$/);
        expect(() =>
          browse(s, w, p, rows, { ...resume, filter: { field: 'status', equals: 'failed' } }),
        ).toThrow(/^conflict$/);
        const [key, expires, proof] = cursor.split('.');
        for (const invalid of [
          [key, '', proof],
          [key, expires, ''],
        ])
          expect(() => browse(s, w, p, rows, { ...q, cursor: invalid.join('.') })).toThrow(
            /^conflict$/,
          );
        vi.setSystemTime(Date.now() + 299999);
        const last = browse(s, w, p, rows, resume);
        expect(first.total).toBe(2);
        expect(last.next).toBeNull();
        const values = { marker: '[masked]', status: 'succeeded', event_id: '[masked]' };
        expect([...first.items, ...last.items].map((item) => item.values)).toEqual([
          values,
          values,
        ]);
        expect(first.items[0]!.record).not.toBe(last.items[0]!.record);
        expect(JSON.stringify([first, last])).not.toMatch(/purchase-private|event-[abc]/);
        vi.setSystemTime(Date.now() + 1);
        expect(() => browse(s, w, p, rows, resume)).toThrow(/^conflict$/);
      } finally {
        vi.useRealTimers();
      }
    }),
  );
});
it('Q4 aligns masked reservation keys before filtering and paging paired checkpoint rows', () => {
  const same = Array.from({ length: 20 }, (_, i) => 'hold_same_' + i + '\t77\t1\theld');
  const before = new Map([
    ['reservations', ['hold_old\t77\t2\theld', 'hold_edit\t77\t3\theld', ...same]],
    ['adjustments', ['1\thold_edit\t-3']],
  ]);
  const after = new Map([
    ['reservations', [...same, 'hold_edit\t77\t4\theld', 'hold_new\t77\t5\theld']],
    ['adjustments', ['1\thold_edit\t-4']],
  ]);
  const read = (changesOnly: boolean, page: number) =>
    compare(projects.reservation, before, after, { table: 'reservations', changesOnly, page });
  const summary = read(true, 1);
  const reservations = summary.find((t) => t.table === 'reservations')!;
  expect(reservations).toMatchObject({ left: 22, right: 22, added: 1, removed: 1, modified: 1 });
  const row = (qty: string) => ({ reference: '[masked]', sku: '77', qty, status: 'held' });
  expect(reservations.page?.total).toBe(3);
  expect(reservations.page?.rows).toHaveLength(3);
  expect(reservations.page?.rows).toEqual(
    expect.arrayContaining([
      { before: row('2'), after: null },
      { before: row('3'), after: row('4') },
      { before: null, after: row('5') },
    ]),
  );
  const adjustments = summary.find((t) => t.table === 'adjustments')!;
  expect(adjustments).not.toHaveProperty('page');
  expect(adjustments.changes[0]!.after?.ref).toBe('[masked]');
  expect(JSON.stringify(summary)).not.toContain('hold_');
  const full = read(false, 2).find((t) => t.table === 'reservations')!;
  expect(full.page?.total).toBe(23);
  expect(full.page?.rows).toHaveLength(3);
  expect(full.changes).toEqual(reservations.changes);
  expect(() => read(true, 2)).toThrow(/^stale$/);
  for (const page of [0, 1.5, 12]) expect(() => read(false, page)).toThrow(/^stale$/);
});
it('Q6 computes the next row digest without writing, rejects stale comparisons and scopes edits on both profiles', () => {
  for (const p of Object.values(projects)) {
    const sales = p.primary === 'orders';
    const key = sales ? 'purchase-' + randomUUID() : '77';
    const prefix = key + (sales ? '\tpending\t' : '\t');
    const added = (sales ? 'debug-3\tpending\t' : '1003\t') + '9';
    const table = (...values: string[]) => new Map([[p.primary, values.sort()]]);
    const rows = table(prefix + '7');
    const updated = prepareEdit(p, rows, { kind: 'update', before: 7, after: 8 });
    expect(updated.after).toBe(hashRows(table(prefix + '8')));
    expect(updated.sql).toContain(sales ? 'AND amount_cents=7' : 'AND available=7');
    expect(() => prepareEdit(p, rows, { kind: 'update', before: 6, after: 8 })).toThrow(/^stale$/);
    expect(() => prepareEdit(p, rows, { kind: 'update', before: 7, after: 7 })).toThrow(/^state$/);
    const insert = { kind: 'insert' as const, key: 3, value: 9 };
    const both = table(prefix + '7', added);
    expect(prepareEdit(p, rows, insert).after).toBe(hashRows(both));
    expect(() => prepareEdit(p, both, insert)).toThrow(/^stale$/);
    const remove = { kind: 'delete' as const, key: 3, before: 9, confirm: 'delete-one' as const };
    expect(() => prepareEdit(p, rows, remove)).toThrow(/^stale$/);
    expect(prepareEdit(p, both, remove).after).toBe(hashRows(rows));
    expect(rows).toEqual(table(prefix + '7'));
    expect(both).toEqual(table(prefix + '7', added));
  }
});

it('Q4 verifies both tracked capture profiles, binds their distinct policies and refuses malformed or stale source identities', async () => {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = {
    mode: 'local' as const,
    project: 'checkout',
    revision,
    shard: 'single',
    retries: 1,
  };
  for (const patch of [
    { retries: -1 },
    { retries: 7 },
    { initialFailures: 3 },
    { shard: 'invalid shard' },
    { revision: 'bad' },
    { project: '../outside' },
  ]) {
    await expect(reviewTarget({ ...input, ...patch })).rejects.toThrow(/^profile$/);
  }
  await expect(reviewTarget({ ...input, revision: '0'.repeat(40) })).rejects.toThrow(/^origin$/);
  const enrollment = await reviewTarget(input);
  const other = await reviewTarget({ ...input, project: 'reservation' });
  for (const record of [enrollment, other]) {
    expect(record.profile.projectId).toBe(
      projects[record.policy.project as keyof typeof projects].definition.projectId,
    );
    expect(record.policy.capture.boundary).toBe('before-owned-cleanup');
    expect(record.origin).toMatchObject({ kind: 'local', checkout: revision, dirty: false });
    expect(record.profileDigest).toMatch(/^[a-f0-9]{64}$/);
  }
  expect(other.profileDigest).not.toBe(enrollment.profileDigest);
  expect(other.policyDigest).not.toBe(enrollment.policyDigest);
  const manual = await reviewTarget({ ...input, manualCleanup: true });
  expect(manual.policy.capture.boundary).toBe('manual');
  expect(manual.profileDigest).toBe(enrollment.profileDigest);
  expect(manual.policyDigest).not.toBe(enrollment.policyDigest);
});
it('Q4 requires the exact reviewed database header and profile schema before import', () => {
  for (const p of Object.values(projects)) {
    const prefix = Buffer.from([80, 71, 68, 77, 80, 1, 16, 0, 0, 0, 1, 0]);
    const fields = Object.entries({ ...p.columns, consistency_probe: 'id' });
    const ddls = fields.map(([name, columns]) => {
      const table = p.definition.schema + '.' + name;
      return 'CREATE TABLE ' + table + ' (\nCOPY ' + table + ' (' + columns + ') FROM stdin;\n';
    });
    const dump = Buffer.concat([prefix, Buffer.from(ddls.join(''))]);
    expect(() => verifyHeader(dump, p)).not.toThrow();
    for (const i of [0, 5, 6, 10, 11]) {
      const bad = Buffer.from(dump);
      bad[i] = bad[i]! ^ 1;
      expect(() => verifyHeader(bad, p)).toThrow(/^dump$/);
    }
    for (const ddl of ddls) {
      const missing = Buffer.concat([prefix, Buffer.from(ddls.filter((x) => x !== ddl).join(''))]);
      expect(() => verifyHeader(missing, p)).toThrow(/^schema$/);
    }
    expect(() =>
      verifyHeader(Buffer.concat([dump, Buffer.from('CREATE EXTENSION unapproved')]), p),
    ).toThrow(/^extensions$/);
  }
});

function imageRecord(name: string, payload: Buffer, type = '0') {
  const h = Buffer.alloc(512);
  h.write(name);
  h.write('0000444', 100);
  h.write('0001750', 108);
  h.write('0001750', 116);
  h.write(payload.length.toString(8).padStart(11, '0'), 124);
  h.write(type, 156);
  h.fill(32, 148, 156);
  h.write(
    h
      .reduce((n, x) => n + x, 0)
      .toString(8)
      .padStart(6, '0') + '\0 ',
    148,
  );
  return Buffer.concat([h, payload, Buffer.alloc((512 - (payload.length % 512)) % 512)]);
}
it('Q4 validates segmented OCI blob hashes, member boundaries and zero padding before accepting the next header', () => {
  const body = Buffer.from('synthetic image layer');
  const name = 'blobs/sha256/' + sha(body);
  const blob = imageRecord(name, body);
  const dir = imageRecord('blobs/sha256/', Buffer.alloc(0), '5');
  const index = imageRecord('index.json', Buffer.from('{}'));
  const split = (input: Buffer, step: number) => {
    const parser = new ArchiveCheck();
    for (let n = 0; n < input.length; n += step) parser.push(input.subarray(n, n + step));
    return parser;
  };
  for (const step of [1, 31, 511, 512, 513, 4096]) {
    const parser = split(Buffer.concat([dir, blob, index]), step);
    expect(() => parser.push(blob)).toThrow(/^archive$/);
    for (const offset of [0, 512, 512 + body.length, 1023]) {
      const damaged = Buffer.from(blob);
      damaged[offset] = damaged[offset]! ^ 1;
      expect(() => split(damaged, step)).toThrow(/^archive$/);
    }
    expect(() => split(Buffer.concat([blob, Buffer.alloc(1024), index]), step)).toThrow(
      /^archive$/,
    );
  }
});
it('Q4 refuses OCI members outside the reviewed shape even with a valid header checksum', () => {
  const tiny = Buffer.from('{}');
  for (const record of [
    imageRecord('index.json', tiny, '2'),
    imageRecord('../index.json', tiny),
    imageRecord('blobs/sha256/', tiny, '5'),
    imageRecord('blobs/sha256/' + sha('other'), tiny),
    imageRecord('oci-layout', Buffer.alloc(0)),
    imageRecord('manifest.json\0extra', tiny),
    imageRecord('nested/', Buffer.alloc(0), '5'),
  ])
    expect(() => new ArchiveCheck().push(record)).toThrow(/^archive$/);
});

// Replay only the process boundary. The inventory, policy, machine binding,
// generation marker and isolation decisions run through the real verifier.
async function inspectModel(
  check: (ctx: ReturnType<typeof resourceModel>) => Promise<void>,
  changes = false,
) {
  const ctx = resourceModel();
  const { w, db, app, vol, info, mark, external } = ctx;
  const call = vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
    const arg = args.join(' ');
    if (arg === 'info --format {{json .}}') return JSON.stringify(info);
    if (arg === 'ps -aq --no-trunc --filter label=io.freezeci.m15.owner=' + w.owner)
      return [w.db, w.app, ...external.family].filter(Boolean).join('\n');
    if (arg === 'ps -aq --no-trunc --filter volume=' + w.volume)
      return [w.db, ...external.users].filter(Boolean).join('\n');
    if (arg === 'ps -aq --no-trunc')
      return [w.db, w.app, external.neighbor].filter(Boolean).join('\n');
    if (
      arg ===
      'inspect --type container --format {{.HostConfig.NetworkMode}} ' + external.neighbor
    )
      return external.mode;
    throw Error('unexpected inventory request');
  });
  try {
    vi.spyOn(engine, 'inspect').mockImplementation(async (kind, id) => {
      if (kind === 'volume' && id === w.volume) return structuredClone(vol);
      if (kind === 'container' && id === w.db) return structuredClone(db);
      if (kind === 'container' && id === w.app) return structuredClone(app);
      throw Error('unexpected inspection');
    });
    vi.spyOn(engine, 'run').mockImplementation(async (file, args) => {
      expect(file).toBe('docker');
      expect(args).toEqual(
        engine.dockerArgs(['cp', w.db + ':/var/lib/postgresql/data/.freeze-generation', '-']),
      );
      return Buffer.from(mark);
    });
    w.machine = await machine();
    await check(ctx);
    expect(call.mock.calls.length).toBeGreaterThan(0);
    if (!changes)
      expect(call.mock.calls.every(([a]) => ['info', 'ps', 'inspect'].includes(a[0]!))).toBe(true);
  } finally {
    vi.restoreAllMocks();
  }
}
function resourceModel() {
  const w = modelWork(randomUUID());
  w.db = sha(w.db);
  w.app = sha(w.app);
  w.sentinel = sha('a') + sha('b');
  const info = {
    ID: randomUUID(),
    DockerRootDir: '/var/lib/docker',
    OSType: 'linux',
    Architecture: 'x86_64',
  };

  const labels = {
    'io.freezeci.m15.owner': w.owner,
    'io.freezeci.m15.generation': w.copy + '-' + w.generation,
  };
  const vol = {
    Name: w.volume,
    Driver: 'local',
    Scope: 'local',
    CreatedAt: 'today',
    Mountpoint: '/model',
    Options: {},
    Labels: { ...labels },
  };
  w.volumeStamp = sha(
    JSON.stringify([w.volume, vol.CreatedAt, vol.Driver, vol.Mountpoint, w.owner]),
  );
  const mark = Buffer.alloc(2048);
  mark.write('.freeze-generation');
  mark.write('00000000200', 124);
  mark.write('0', 156);
  mark.write(w.sentinel, 512);
  const node = (app: boolean) => ({
    Id: app ? w.app : w.db,
    Name: '/fz15-' + w.copy + (app ? '-app' : '-db'),
    Image: app ? w.image : w.dbImage,
    Created: app ? w.appCreated : w.dbCreated,
    Config: { Labels: { ...labels }, User: app ? '1000:1000' : 'postgres' },
    HostConfig: {
      Privileged: false,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      RestartPolicy: { Name: 'no' },
      LogConfig: { Type: 'none' },
      IpcMode: 'private',
      PidsLimit: 96,
      NanoCpus: 1000000000,
      Memory: app ? 201326592 : 402653184,
      NetworkMode: app ? 'container:' + w.db : 'none',
    },
    NetworkSettings: { Networks: app ? {} : { none: {} } },
    Mounts: app
      ? []
      : [{ Type: 'volume', Name: w.volume, Destination: '/var/lib/postgresql/data', RW: true }],
    State: { Running: true },
  });
  return {
    w,
    db: node(false),
    app: node(true),
    info,
    vol,
    mark,
    external: {
      family: [] as string[],
      users: [] as string[],
      neighbor: sha('neighbor'),
      mode: 'none',
    },
  };
}
it('Q6 verifies running and stopped owners and refuses a replaced volume, image or generation marker', async () => {
  await inspectModel(async ({ w, db, app, info, vol, mark, external }) => {
    const original = structuredClone(w);
    expect(await verifyInventory(w)).toEqual({ db: true, app: true });
    app.State.Running = false;
    expect(await verifyInventory(w)).toEqual({ db: true, app: false });
    db.State.Running = false;
    expect(await verifyInventory(w)).toEqual({ db: false, app: false });
    for (const [obj, field] of [
      [vol, 'CreatedAt'],
      [app, 'Image'],
      [db, 'Created'],
      [app.Config.Labels, 'io.freezeci.m15.owner'],
      [db.Config.Labels, 'io.freezeci.m15.generation'],
    ] as const) {
      const saved = Reflect.get(obj, field);
      Reflect.set(obj, field, 'other');
      await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
      Reflect.set(obj, field, saved);
    }
    external.family.push(external.neighbor);
    await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
    external.family.pop();
    external.users.push(external.neighbor);
    await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
    external.users.pop();
    for (const pos of [0, 124, 156, 512, 639, 640]) {
      const byte = mark[pos]!;
      mark[pos] = pos === 124 ? 49 : 1;
      await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
      mark[pos] = byte;
    }
    expect(await verifyInventory(w)).toEqual({ db: false, app: false });
    info.ID = randomUUID();
    await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'daemon' });
    expect(w).toEqual(original);
  });
});
it('Q6 rejects policy drift, unexpected mounts and stopped namespace sharers without cleanup side effects', async () => {
  await inspectModel(async ({ w, db, app, external }) => {
    const original = structuredClone(w);
    for (const item of [db, app]) {
      const h = item.HostConfig;
      for (const delta of [
        { Privileged: true },
        { ReadonlyRootfs: false },
        { CapDrop: [] },
        { CapAdd: ['NET_ADMIN'] },
        { SecurityOpt: [] },
        { RestartPolicy: { Name: 'always' } },
        { LogConfig: { Type: 'json-file' } },
        { PublishAllPorts: true },
        { PortBindings: { '80/tcp': [] } },
        { Devices: ['extra'] },
        { Binds: ['extra'] },
        { PidMode: 'host' },
        { IpcMode: 'host' },
        { PidsLimit: 0 },
        { NanoCpus: 0 },
        { Memory: 0 },
        { NetworkMode: 'bridge' },
      ]) {
        item.HostConfig = { ...h, ...delta };
        await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'isolation' });
      }
      item.HostConfig = h;
    }
    app.Mounts.push({ ...db.Mounts[0]! });
    await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
    app.Mounts.pop();
    for (const id of [w.app, w.db]) {
      external.mode = 'container:' + id;
      await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'isolation' });
    }
    external.mode = 'none';
    expect(await verifyInventory(w)).toEqual({ db: true, app: true });
    expect(w).toEqual(original);
  });
});

// Structural preflight only. Signing, provenance and real database checks are
// separate, and this manifest is never admitted for execution.
function restoreShape() {
  const m = Manifest.parse(JSON.parse(readFileSync('docs/examples/capture.json', 'utf8')));
  if (m.recipe.mode !== 'full') throw Error('full fixture required');
  const recipe = {
    ...m.recipe,
    services: m.recipe.services.map((s) => ({
      ...s,
      pids: 96,
      cpuMilli: 1000,
      memoryBytes: s.role === 'database' ? 402653184 : 201326592,
    })),
  };
  const runtime = {
    ...m.runtime,
    server: '17.11',
    exportTool: '17.11',
    importTool: '17.11',
    engine: '0.1.0-m1.3',
    adapter: '0.1.0-m1.3',
    integration: '1.66.0',
  };
  const full = Manifest.parse({ ...m, runtime, recipe });
  const database = Manifest.parse({
    ...full,
    recipe: { ...recipe, mode: 'database-only', services: [recipe.services[0]] },
    build: { state: 'unavailable', reason: 'missing' },
    components: full.components.map((c) =>
      c.role === 'image' ? { ...c, result: { state: 'failed', reason: 'missing' } } : c,
    ),
    completeness: 'partial',
  });
  return { full, database, db: 'sha256:' + recipe.services[0]!.image };
}
it('Q4 checks the restore graph, distinguishes missing from interrupted images and refuses full mode for a partial capture', () => {
  const { full, database, db } = restoreShape();
  expect(() => qualify(full, 'full', db)).not.toThrow();
  expect(() => qualify(full, 'database-only', db)).not.toThrow();
  expect(() => qualify(database, 'database-only', db)).not.toThrow();
  expect(() => qualify(database, 'full', db)).toThrow(/^mode$/);
  for (const doc of [full, database]) {
    expect(() => qualify(doc, 'database-only', 'sha256:' + sha('different'))).toThrow(/^graph$/);
    if (doc.recipe.mode === 'absent') throw Error('fixture');
    for (const service of doc.recipe.services) {
      for (const field of ['memoryBytes', 'cpuMilli', 'pids'] as const) {
        const copy = structuredClone(doc);
        if (copy.recipe.mode === 'absent') throw Error('fixture');
        copy.recipe.services.find((s) => s.name === service.name)![field]++;
        expect(() => qualify(Manifest.parse(copy), 'database-only', db)).toThrow(/^graph$/);
      }
    }
  }
  const interrupted = Manifest.parse({
    ...database,
    components: database.components.map((c) =>
      c.role === 'image' ? { ...c, result: { state: 'failed', reason: 'interrupted' } } : c,
    ),
  });
  expect(() => qualify(interrupted, 'database-only', db)).toThrow(/^graph$/);
  const mismatch = Manifest.parse({ ...full, build: { ...full.build, platform: 'linux-arm64' } });
  expect(() => qualify(mismatch, 'full', db)).toThrow(/^image$/);
});
it('Q4 refuses drift in restore timing, export and import tools, adapter and data encoding', () => {
  const { full, db } = restoreShape();
  const unproved = Manifest.parse({
    ...full,
    timing: { ...full.timing, before: null, order: 'unproved' },
    completeness: 'partial',
  });
  expect(() => qualify(unproved, 'full', db)).toThrow(/^timing$/);
  for (const field of [
    'server',
    'exportTool',
    'importTool',
    'integration',
    'engine',
    'adapter',
    'host',
    'locale',
    'encoding',
  ]) {
    const changed = Manifest.parse({ ...full, runtime: { ...full.runtime, [field]: '2.9.9' } });
    expect(() => qualify(changed, 'full', db)).toThrow(/^tools$/);
  }
  expect(() =>
    qualify({ ...full, runtime: { ...full.runtime, extensions: ['other'] } }, 'full', db),
  ).toThrow(/^extensions$/);
});
it('Q6 checks a cached application against manifest identity, platform, runtime user, entrypoint and layer order before reuse', async () => {
  const e = {
    image: 'sha256:' + sha('image'),
    config: 'sha256:' + sha('config'),
    manifest: 'sha256:' + sha('manifest'),
    layers: [sha('base'), sha('app')],
  };
  const image = {
    Id: e.image,
    Os: 'linux',
    Architecture: 'amd64',
    Config: { User: '1000:1000', Entrypoint: ['node', '/app.cjs'] },
    RootFS: { Layers: e.layers },
  };
  const list = vi.spyOn(engine, 'docker').mockResolvedValue('sha256:' + sha('unrelated'));
  try {
    const probe = vi.spyOn(engine, 'inspect').mockResolvedValue(image);
    expect(await loaded(e)).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    for (const ref of [e.image, e.config, e.manifest]) {
      list.mockResolvedValue(ref);
      expect(await loaded(e)).toBe(true);
      expect(probe).toHaveBeenLastCalledWith('image', e.manifest);
    }
    for (const patch of [
      { Id: e.config },
      { Os: 'other' },
      { Architecture: 'arm64' },
      { Config: { ...image.Config, User: 'root' } },
      { Config: { ...image.Config, Entrypoint: ['sh'] } },
      { RootFS: { Layers: [...e.layers].reverse() } },
    ]) {
      probe.mockResolvedValueOnce({ ...image, ...patch });
      await expect(loaded(e)).rejects.toMatchObject({ issue: 'image' });
    }
    expect(list.mock.calls.every(([args]) => args.join(' ') === 'image ls -aq --no-trunc')).toBe(
      true,
    );
  } finally {
    vi.restoreAllMocks();
  }
});

async function publishFixture(o: Store, key: string) {
  const vault = library(o);
  try {
    const { id, input, parts } = sample(key);
    const plan = await vault.plan(input);
    expect(await vault.execute(plan, async () => true, parts)).toMatchObject({
      status: 'committed',
    });
    return id;
  } finally {
    vault.close();
  }
}
it('Q4 binds investigation cursors to page, project, row set and authenticated history across two libraries', async () => {
  await nativeStore(async (o) => {
    const one = await publishFixture(o, 'first');
    const two = await publishFixture(o, 'second');
    const page = await investigations(o, { limit: 1 });
    expect(page.total).toBe(2);
    const cursor = page.next;
    if (!cursor) throw Error('missing cursor');
    const next = await investigations(o, { limit: 1, cursor });
    expect(next.next).toBeNull();
    expect([page.items[0]!.id, next.items[0]!.id].sort()).toEqual([one, two].sort());
    for (const item of [...page.items, ...next.items]) {
      expect(item).toMatchObject({ origin: 'fixture', integrity: 'verified', pinned: false });
      expect(await overview(o, item.id)).toMatchObject({
        eligible: 'blocked',
        origin: 'fixture',
        retries: [],
      });
    }
    const before = await inventory(o);
    const project = page.items[0]!.projectId;
    expect((await investigations(o, { project })).total).toBe(2);
    expect((await investigations(o, { project: randomUUID() })).total).toBe(0);
    for (const opts of [
      { limit: 2, cursor },
      { limit: 1, cursor, project },
      { limit: 1, cursor: 'invalid' },
    ])
      await expect(investigations(o, opts)).rejects.toThrow(/^cursor$/);
    for (const limit of [0, 51, 1.1])
      await expect(investigations(o, { limit })).rejects.toThrow(/^unsupported$/);
    await nativeStore(async (foreign) => {
      await expect(investigations(foreign, { limit: 1, cursor })).rejects.toThrow(/^cursor$/);
    });
    expect(await inventory(o)).toEqual(before);
    const decision = await proposeChange(o, change, randomUUID());
    expect(
      await run(o, decision, { decide: async () => true, signal: new AbortController().signal }),
    ).toMatchObject({ status: 'complete' });
    await expect(investigations(o, { limit: 1, cursor })).rejects.toThrow(/^cursor$/);
    expect((await investigations(o)).items.every((x) => x.integrity === 'verified')).toBe(true);
  });
});
it('Q4 blocks fixture provenance and rejects signature or component substitution without altering the signed original', async () => {
  await nativeStore(async (o) => {
    const id = await publishFixture(o, 'custody');
    const before = await inventory(o);
    await access(o, false, async (s) => {
      const c = s.state.captures.get(id)!;
      const original = structuredClone(c);
      await expect(authenticate(s, id, 'full')).rejects.toMatchObject({ issue: 'provenance' });
      const copy = structuredClone(c);
      copy.signature = (copy.signature.startsWith('a') ? 'b' : 'a') + copy.signature.slice(1);
      await expect(verifyCapture(s, copy)).rejects.toThrow(/^untrusted$/);
      await expect(verifyCapture(s, { ...c, fixture: false })).rejects.toThrow(/^untrusted$/);
      await expect(
        verifyCapture(s, { ...c, parts: c.parts.filter((p) => p.role !== 'manifest') }),
      ).rejects.toThrow(/^incomplete$/);
      for (const patch of [
        { project: randomUUID() },
        { attempt: sha('other') },
        { investigation: randomUUID() },
        { policy: sha('other') },
        { id: randomUUID() },
        { parts: c.parts.filter((p) => p.role !== 'image') },
      ]) {
        await expect(verifyCapture(s, { ...c, ...patch })).rejects.toThrow(/^corrupt$/);
      }
      for (const field of ['hash', 'scope', 'component']) {
        const altered = structuredClone(c);
        const image = altered.parts.find((x) => x.role === 'image')!;
        Reflect.set(image, field, sha('other'));
        await expect(verifyCapture(s, altered)).rejects.toThrow(/^corrupt$/);
      }
      expect((await verifyCapture(s, c)).attempt.captureId).toBe(id);
      expect(c).toEqual(original);
    });
    expect(await inventory(o)).toEqual(before);
  });
});
it('Q4 removes trusted detail on ciphertext tampering and reports missing bytes independently', async () => {
  await nativeStore(async (o) => {
    const id = await publishFixture(o, 'damage');
    const root = join(o.home, 'objects');
    const files = readdirSync(root);
    expect(files.length).toBe(3);
    const old = await overview(o, id);
    expect(old).toMatchObject({ integrity: 'verified', timing: 'proved' });
    const state = await inventory(o);
    for (const file of files) {
      const path = join(root, file);
      const original = readFileSync(path);
      const damaged = Buffer.from(original);
      damaged[0] = damaged[0]! ^ 1;
      try {
        writeFileSync(path, damaged);
        expect(await overview(o, id)).toMatchObject({
          integrity: 'corrupt',
          eligible: 'blocked',
          manifest: null,
          signer: null,
          components: [],
          timing: 'unverified',
          observation: 'unavailable',
        });
        unlinkSync(path);
        expect(await overview(o, id)).toMatchObject({
          integrity: 'unavailable',
          eligible: 'blocked',
          manifest: null,
          signer: null,
          components: [],
        });
      } finally {
        writeFileSync(path, original, { mode: 0o600 });
      }
      expect(await overview(o, id)).toEqual(old);
    }
    expect(await inventory(o)).toEqual(state);
  });
});
it('Q5 rejects unknown generations and closed restoration handles before any resource request', async () => {
  await nativeStore(async (o) => {
    const before = await inventory(o);
    const service = environments(o);
    const copy = randomUUID();
    const approve = vi.fn(async () => true);
    const guard = vi.spyOn(engine, 'docker').mockRejectedValue(Error('unexpected process'));
    try {
      expect(await service.status()).toEqual({ result: 'status', copies: [] });
      for (const action of [
        'inspect',
        'remove',
        'stop',
        'resume',
        'idle-stop',
        'recover',
        'promote',
      ] as const)
        expect(await service.preview({ action, copy, generation: 1 })).toMatchObject({
          result: 'blocked',
          reason: 'stale',
          ready: false,
        });
      expect(
        await service.preview({ action: 'restore', capture: copy, mode: 'full' }),
      ).toMatchObject({ result: 'blocked', reason: 'unavailable' });
      expect(await service.watch(copy, 1, approve, new AbortController().signal)).toMatchObject({
        result: 'inactive',
      });
      service.close();
      expect(await service.status()).toMatchObject({ result: 'blocked', reason: 'authority' });
      expect(await service.preview({ action: 'inspect', copy, generation: 1 })).toMatchObject({
        result: 'blocked',
        reason: 'authority',
      });
      expect(guard).not.toHaveBeenCalled();
      expect(approve).not.toHaveBeenCalled();
    } finally {
      service.close();
      guard.mockRestore();
    }
    expect(await inventory(o)).toEqual(before);
  });
});

it('Q6 preserves checkpoint dependencies, guards build reuse and validates generation ownership before committing', async () => {
  await nativeStore(async (o) =>
    access(o, false, async (s) => {
      const current = modelCapture(s, projects.checkout);
      const { capture, copy, machine, manifest, profile, facts, image } = current;
      const state = s.state;
      const seed = randomUUID();
      const root: Snapshot = {
        schema: 'freezeci.checkpoint/1',
        id: seed,
        library: s.id,
        label: 'baseline',
        capture,
        manifest,
        machine,
        profile,
        facts,
        image,
        source: { copy, generation: 1, revision: 0, operation: seed, checkpoint: null },
        epoch: 1,
        mode: 'full',
        configuration: current.schemaDigest,
        bytes: 64,
        seal: 'a'.repeat(128),
        digest: sha('model'),
        build: null,
        created: Date.now(),
        omissions: [],
      };
      const retain = (snapshot: Snapshot) => ({ type: 'retain' as const, snapshot });
      const child = { ...root, id: randomUUID(), source: { ...root.source, checkpoint: root.id } };
      const fail = (event: StudyEvent, reason: RegExp) => {
        const before = structuredClone([state.snapshots, state.notes, state.builds, state.work]);
        for (const check of [true, false]) {
          expect(() => reduceStudy(state, event, check)).toThrow(reason);
          expect([state.snapshots, state.notes, state.builds, state.work]).toEqual(before);
        }
      };
      const commit = (event: StudyEvent) => {
        const before = structuredClone([state.snapshots, state.notes, state.builds, state.work]);
        reduceStudy(state, event, true);
        expect([state.snapshots, state.notes, state.builds, state.work]).toEqual(before);
        reduceStudy(state, event, false);
      };
      fail(retain(child), /^conflict$/);
      fail(retain({ ...root, capture: randomUUID() }), /^conflict$/);
      state.dead.add(capture);
      fail(retain(root), /^conflict$/);
      state.dead.delete(capture);
      commit(retain(root));
      fail(retain(root), /^conflict$/);
      commit(retain(child));
      const forget = { type: 'forget' as const, id: root.id };
      fail(forget, /^pinned$/);
      const slot = randomUUID(),
        clone = modelWork(capture);
      const publish = { type: 'publish' as const, slot, copy: clone.copy, previous: 0 };
      fail(publish, /^conflict$/);
      state.work.set(slot, { ...clone, slot, side: 'candidate', parent: child.source });
      commit(publish);
      expect(state.work.has(slot)).toBe(false);
      expect(dependents(state, seed)).toEqual([clone.copy, child.id]);
      const preview = (a: Study) => reviewStudy(s, a, randomUUID()).details;
      const branch = preview({ command: 'checkpoint branch', target: seed });
      expect(branch.dependents).toEqual([clone.copy, child.id]);
      expect(branch.destination).toMatchObject({ generation: 1, peakBytes: 1073741824 });
      expect(preview({ command: 'checkpoint restore', target: seed }).effects).toContain(
        'separate persistent',
      );
      expect(
        preview({ command: 'checkpoint compare', target: seed, other: child.id }).other?.id,
      ).toBe(child.id);
      expect(
        preview({ command: 'env reset', target: copy, source: seed, loss: 'safety' }).other?.id,
      ).toBe(seed);
      expect(
        preview({ command: 'env compare', target: copy, other: clone.copy }).second?.copy,
      ).toBe(clone.copy);
      commit({ type: 'forget', id: child.id });
      fail(forget, /^pinned$/);
      state.work.get(clone.copy)!.phase = 'removed';
      expect(dependents(state, seed)).toEqual([]);
      commit(forget);
      fail(forget, /^pinned$/);
      expect(state.snapshots.size).toBe(0);
      const build = {
        id: randomUUID(),
        capture,
        image: sha('candidate'),
        original: image,
        source: sha('source'),
        revision: '0'.repeat(40),
        recipe: sha('recipe'),
        manifest,
        config: sha('config'),
        bundle: sha('bundle'),
        layers: [sha('layer')],
      };
      commit({ type: 'build', build });
      fail({ type: 'build', build }, /^conflict$/);
      const change = preview({ command: 'app replace', target: copy, build: build.id });
      expect(change.build).toEqual(build);
      expect(change.destination).toMatchObject({ copy, generation: 2 });
      const note = {
        kind: 'finding' as const,
        capture,
        copy,
        generation: 1,
        id: randomUUID(),
        revision: 0,
        fields: { review: 'open' },
        at: Date.now(),
      };
      commit({ type: 'note', note });
      fail({ type: 'note', note: { ...note, fields: { review: 'superseded' } } }, /^conflict$/);
      expect(state.notes.get(note.id)).toEqual(note);
      expect(active(s, copy)).toEqual(current);
    }),
  );
});

it('Q6 authenticates work identity and fences stale writers before ledger or recovery state changes', async () => {
  await nativeStore(async (o) => {
    const first = await publishFixture(o, 'primary');
    const other = await publishFixture(o, 'separate');
    const work = { ...modelWork(first), revision: 3 };
    const final = await access(o, true, async (s) => {
      const write = (value: Work) => append(s, { type: 'work', value });
      write(work);
      const head = s.state.hash;
      const seq = s.state.seq;
      const stored = () => s.db.prepare('SELECT head,proof FROM vault').get();
      const signed = stored();
      for (const change of [
        { capture: randomUUID() },
        { copy: randomUUID(), slot: work.copy },
        { slot: work.copy },
        { side: 'retired' },
        { revision: 2 },
        { generation: 2 },
        { owner: randomUUID() },
        { capture: other },
        { mode: 'database-only' },
        { machine: sha('foreign') },
      ] satisfies Partial<Work>[]) {
        expect(() => write({ ...work, ...change })).toThrow(/^conflict$/);
      }
      const claim = [...s.state.ops.values()][0]!;
      const bad: Parameters<typeof append>[1][] = [
        { type: 'exchange', closed: randomUUID() },
        { type: 'claim', claim },
        { type: 'claim', claim: { ...claim, nonce: randomUUID() } },
        { type: 'released', nonce: claim.nonce },
        { type: 'abort', nonce: randomUUID() },
      ];
      for (const e of bad) expect(() => append(s, e)).toThrow(/^conflict$/);
      expect(() => append(s, { type: 'exchange', directory: 'x'.repeat(1048576) })).toThrow(
        /^quota$/,
      );
      expect(() =>
        append(s, { type: 'work', value: work }, false, () => {
          s.db.prepare('UPDATE vault SET head=?').run(sha('raced'));
        }),
      ).toThrow(/^conflict$/);
      expect(stored()).toEqual(signed);
      expect([s.state.hash, s.state.seq, s.state.work.get(work.copy)]).toEqual([head, seq, work]);
      expect(s.db.isTransaction).toBe(false);
      write({ ...work, phase: 'removed' });
      expect(() => write(work)).toThrow(/^conflict$/);
      return s.state.hash;
    });
    await access(o, false, async (s) => {
      expect(s.state.hash).toBe(final);
      expect([...s.state.work.values()]).toEqual([{ ...work, phase: 'removed' }]);
      expect([...s.state.captures.keys()]).toEqual([first, other]);
      expect(s.state.pins.size).toBe(0);
    });
  });
});

it('Q8 resolves interrupted work to one specific recovery command and never replays it during inspection', async () => {
  await nativeStore(async (o) => {
    const capture = await publishFixture(o, 'interrupted');
    const work = modelWork(capture);
    const id = work.operation;
    const plan = await proposeChange(o, change, id);
    await expect(planRecovery(o, id)).rejects.toThrow(/^unavailable$/);
    const inspect = async (expected: object) => {
      const before = await inventory(o);
      expect(await planRecovery(o, id)).toEqual(expected);
      expect(await inventory(o)).toEqual(before);
    };
    const write = (value: Work) => access(o, true, async (s) => append(s, { type: 'work', value }));
    // Commit only synthetic receipt shapes in the disposable store. The
    // work is never submitted to a daemon or to the effect dispatcher.
    await access(o, true, async (s) => {
      start(s, plan, undefined);
      const row = get(s, id);
      if (row?.kind !== 'operation') throw Error('missing activity');
      transaction(s.db, () => put(s, { ...row, scope: work.copy, command: 'restore' }));
    });
    await expect(planRecovery(o, id)).rejects.toThrow(/^outcome-unknown$/);
    const recover = { command: 'env recover', target: work.copy, generation: 1 };
    await write({ ...work, result: null, phase: 'creating' });
    await inspect(recover);
    await write({ ...work, phase: 'attention', result: 'failed' });
    await inspect(recover);
    const pending = {
      id,
      digest: sha(id),
      revision: 1,
      before: sha('before'),
      after: sha('after'),
      kind: 'insert',
    };
    await write({ ...work, pending });
    await inspect({ command: 'db reconcile', target: work.copy });
    await write(work);
    await expect(planRecovery(o, id)).rejects.toThrow(/^outcome-unknown$/);
    const slot: Work = {
      ...work,
      slot: randomUUID(),
      side: 'candidate',
      generation: 2,
      operation: randomUUID(),
    };
    await write(slot);
    await inspect({ command: 'env reconcile', target: work.copy });
    await write({ ...slot, phase: 'removed' });
    await expect(planRecovery(o, id)).rejects.toThrow(/^outcome-unknown$/);
    await access(o, true, async (s) =>
      record(s, { id, capture, peak: 128, files: {}, direction: 'import' }),
    );
    const storage = { command: 'storage recover', target: id };
    await inspect(storage);
    await access(o, true, async (s) => append(s, { type: 'exchange', closed: id }));
    await inspect(storage);
    await access(o, false, async (s) => {
      expect(s.state.settled.get(id)).toBe('aborted');
      expect(s.state.transfers.size).toBe(0);
      expect(s.state.work.get(work.copy)).toEqual(work);
    });
  });
});

it('Q5 binds both the cancellation decision and the start transaction to the same current vault and signed owner', async () => {
  await nativeStore(async (o) => {
    const p = await proposeChange(o, change, randomUUID());
    await access(o, true, async (s) => {
      valid(s, p);
      for (const forged of [
        { epoch: p.epoch + 1 },
        { principal: randomUUID() },
        { library: randomUUID() },
        { head: sha('other') },
      ]) {
        expect(() => valid(s, { ...p, ...forged })).toThrow(/^conflict$/);
      }
      expect(() => valid(s, { ...p, created: Date.now() + 60000 })).toThrow(/^expired$/);
      expect(() => valid(s, { ...p, expires: Date.now() })).toThrow(/^expired$/);
      start(s, p, undefined);
      const row = get(s, p.id);
      if (row?.kind !== 'operation' || !row.owner) throw Error('missing owner');
      expect(() => start(s, p, undefined)).toThrow(/^conflict$/);
      expect(() =>
        start(s, p, undefined, {
          digest: p.digest,
          start: () => {
            throw Error('entered');
          },
          effect: () => {
            throw Error('executed');
          },
        }),
      ).toThrow(/^conflict$/);
      const decision = vi.fn();
      const identity = s.db.prepare('SELECT head,expected,id FROM vault').get()!;
      // Simulate a second writer between authorization and consumption.
      // Alter only the disposable database and restore each field before reopening it.
      for (const field of ['head', 'expected', 'id'] as const) {
        const update = s.db.prepare('UPDATE vault SET ' + field + '=?');
        try {
          update.run(field === 'id' ? randomUUID() : sha('drift'));
          if (field !== 'expected') expect(() => valid(s, p)).toThrow(/^conflict$/);
          expect(() => mark(s, p.id, 'cancel', p.digest, decision)).toThrow(/^conflict$/);
        } finally {
          update.run(String(identity[field]));
        }
      }
      expect(decision).not.toHaveBeenCalled();
      expect(history(s)).toEqual([row]);
      expect(s.state.hash).toBe(p.head);
    });
    const before = await inventory(o);
    expect(await events(o, p.id)).toMatchObject({ status: 'pending', events: [] });
    await access(o, true, async (s) => {
      const row = get(s, p.id);
      if (row?.kind !== 'operation' || !row.owner) throw Error('missing owner');
      const write = (item: typeof row) => transaction(s.db, () => put(s, item));
      for (const patch of [
        { principal: randomUUID() },
        { library: randomUUID() },
        { machine: sha('other') },
        { home: sha('other') },
      ]) {
        write({ ...row, owner: { ...row.owner, ...patch } });
        await expect(events(o, p.id)).rejects.toThrow(/^unavailable$/);
        expect((await activity(o, 'operation', { project: p.project })).total).toBe(0);
      }
      const legacy = { ...row, expires: Date.now() - 1 };
      delete legacy.owner;
      write(legacy);
      expect(await events(o, p.id)).toMatchObject({ status: 'outcome-unknown', events: [] });
      const raw = Buffer.from(
        [
          'freezeci.cursor/1',
          s.id,
          sha('watch/' + p.id + '/' + p.digest + '/legacy'),
          1,
          Date.now() + 60000,
        ].join('/'),
      );
      const cursor = raw.toString('base64url') + '.' + signature(s.ring.ledger.private, raw);
      for (const token of [cursor, 'a'.repeat(513)])
        await expect(events(o, p.id, token)).rejects.toThrow(/^cursor$/);
      write(row);
    });
    expect((await activity(o, 'operation', { project: p.project })).total).toBe(1);
    expect(await inventory(o)).toEqual(before);
  });
});

it('Q4 selects only matching local grants and rejects stale or cross-project watch evidence', async () => {
  await nativeStore(async (o) => {
    const p = await proposeChange(o, change, randomUUID());
    const grant = {
      kind: 'grant' as const,
      id: randomUUID(),
      scope: p.scope,
      digest: p.digest,
      command: 'restore',
      project: p.project,
      principal: p.principal,
      created: p.created,
      expires: p.expires,
      proof: sha('placeholder'),
      state: 'active' as const,
    };
    await access(o, true, async (s) => {
      for (const value of [
        grant,
        { ...grant, id: randomUUID(), principal: randomUUID() },
        { ...grant, id: randomUUID(), project: randomUUID() },
      ])
        transaction(s.db, () => put(s, value));
    });
    const before = await inventory(o);
    expect((await activity(o, 'grant')).total).toBe(3);
    expect((await activity(o, 'grant', { project: p.project })).items).toEqual([brief(grant)]);
    await expect(events(o, grant.id)).rejects.toThrow(/^unavailable$/);
    await expect(planRecovery(o, grant.id)).rejects.toThrow(/^unavailable$/);
    expect(await inventory(o)).toEqual(before);
  });
});

it('Q5 refuses stale, busy, unverified, inactive and dirty restore states before contacting the daemon', async () => {
  await nativeStore(async (o) => {
    const capture = await publishFixture(o, 'restore-guards');
    const work = modelWork(capture);
    const service = environments(o);
    const guard = vi.spyOn(engine, 'docker').mockRejectedValue(Error('unexpected daemon'));
    try {
      const changes = (...values: Work[]) =>
        access(o, true, async (s) => {
          for (const value of values) append(s, { type: 'work', value });
          update(s.root, s.state);
        });
      const reject = async (action: Exclude<Work['action'], 'restore'>, reason: string) => {
        const before = await inventory(o);
        expect(await service.preview({ action, copy: work.copy, generation: 1 })).toEqual({
          result: 'blocked',
          reason,
          ready: false,
        });
        expect(await inventory(o)).toEqual(before);
      };
      expect(
        await service.preview({ action: 'restore', capture, mode: 'full', idleMinutes: -1 }),
      ).toMatchObject({ result: 'blocked', reason: 'mode' });
      await changes(work);
      await reject('resume', 'state');
      await reject('recover', 'state');
      await reject('idle-stop', 'idle');
      for (const patch of [
        { dirty: true },
        { promoted: true },
        { verified: false },
        { result: 'failed' },
        { phase: 'attention' },
        { result: null },
      ] satisfies Partial<Work>[]) {
        await changes({ ...work, ...patch });
        await reject('promote', 'authority');
      }
      await changes({ ...work, phase: 'stopped', result: 'degraded' });
      await reject('resume', 'state');
      await reject('inspect', 'state');
      await reject('stop', 'state');
      await changes({ ...work, phase: 'attention' });
      await reject('stop', 'state');
      await changes({
        ...work,
        pending: {
          id: randomUUID(),
          kind: 'insert',
          before: sha('a'),
          after: sha('b'),
          revision: 1,
          digest: sha('x'),
        },
      });
      await reject('inspect', 'busy');
      const slot: Work = { ...work, slot: randomUUID(), side: 'candidate', generation: 2 };
      await changes(work, slot);
      await reject('remove', 'busy');
      await changes({ ...slot, phase: 'removed' }, { ...work, phase: 'removed' });
      await reject('remove', 'stale');
      expect(guard).not.toHaveBeenCalled();
    } finally {
      service.close();
      guard.mockRestore();
    }
  });
});
it('Q5 consumes scoped stop and recovery plans on refusal, tamper, cancellation or ledger drift without issuing effects', async () => {
  await nativeStore(async (o) => {
    const capture = await publishFixture(o, 'plan-replay');
    // Only daemon identity is supplied. Real evidence, catalog, plan,
    // approval and consumption logic must refuse before a Docker effect.
    const api = vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
      if (args.join(' ') !== 'info --format {{json .}}') throw Error('unexpected effect');
      return JSON.stringify({
        OSType: 'linux',
        Architecture: 'amd64',
        ID: 'synthetic',
        DockerRootDir: '/synthetic',
      });
    });
    const service = environments(o);
    try {
      const w = modelWork(capture);
      const write = async (value: Work) =>
        access(o, true, async (s) => {
          append(s, { type: 'work', value });
          update(s.root, s.state);
        });
      const request = { copy: w.copy, generation: 1, action: 'stop' as const };
      await write(w);
      expect(await service.preview(request)).toMatchObject({
        result: 'blocked',
        reason: 'ownership',
      });
      w.machine = await machine();
      w.manifest = await access(o, false, async (s) => s.state.captures.get(capture)!.manifest);
      w.revision = 1;
      w.dirty = true;
      const target = { ...w, copy: randomUUID() };
      await write(target);
      const preview = async (action: 'stop' | 'recover' | 'remove' = 'stop') => {
        const res = await service.preview({ ...request, copy: target.copy, action });
        expect(res.result).toBe('preview');
        if (res.result !== 'preview') throw Error('missing preview');
        expect(res.plan).toMatchObject({
          action,
          copy: target.copy,
          authenticated: 'signed-ownership-history',
          mutation: 1,
          dirty: true,
          peakBytes: 0,
          original: 'immutable',
        });
        return res.plan;
      };
      const before = await inventory(o);
      const refuse = vi.fn(async () => false);
      const original = await preview();
      expect(await service.apply({ ...original, digest: sha('altered') }, refuse)).toMatchObject({
        reason: 'stale',
      });
      expect(await service.apply(original, refuse)).toMatchObject({ reason: 'stale' });
      expect(await service.apply(await preview(), refuse, AbortSignal.abort())).toMatchObject({
        result: 'cancelled',
        reason: 'cancelled',
      });
      expect(refuse).not.toHaveBeenCalled();
      const removal = await preview('remove');
      expect(removal.effect).toBe('destroy-exact-working-generation');
      expect(await service.apply(removal, refuse)).toMatchObject({ reason: 'approval' });
      expect(await service.apply(removal, refuse)).toMatchObject({ reason: 'stale' });
      expect(refuse).toHaveBeenCalledTimes(1);
      expect(await inventory(o)).toEqual(before);
      const stop = await preview();
      const interrupted: Work = {
        ...target,
        phase: 'attention',
        result: null,
        originalChecks: [{ name: 'original', status: 'pass', ms: 1, reason: null }],
      };
      await write(interrupted);
      const changed = await inventory(o);
      expect(
        await service.apply(
          stop,
          async (plan) => plan.digest === stop.digest && plan.operation === stop.operation,
        ),
      ).toMatchObject({ reason: 'stale' });
      expect((await preview('recover')).effect).toBe('preserve-volume-and-stop');
      expect((await preview()).previous).toBe('attention');
      expect(await inventory(o)).toEqual(changed);
      await write({ ...interrupted, deleting: true });
      expect((await preview('recover')).effect).toBe('destroy-exact-working-generation');
      await write({ ...target, lastActive: Date.now() - 61000, idleMinutes: 1 });
      expect(
        await service.watch(target.copy, 1, refuse, new AbortController().signal),
      ).toMatchObject({ reason: 'approval' });
      expect(refuse).toHaveBeenCalledTimes(2);
      expect(api.mock.calls.every(([args]) => args.join(' ') === 'info --format {{json .}}')).toBe(
        true,
      );
    } finally {
      service.close();
      api.mockRestore();
    }
  });
});

it('Q4 fences damaged key rings, signer substitution and missing wrapping epochs before any evidence is opened', () => {
  const original = fresh(),
    other = fresh();
  validateRing(original);
  for (const patch of [{ schema: 2 }, { epoch: 0 }, { epoch: 1025 }, { epoch: 1.5 }])
    expect(() => validateRing({ ...original, ...patch })).toThrow(/^unsupported$/);
  expect(() => validateRing({ ...original, signer: { ...original.signer, private: '' } })).toThrow(
    /^lost-signer$/,
  );
  for (const entries of [
    { [other.signer.id]: original.signer.pub },
    { [original.ledger.id]: original.ledger.pub },
    { [other.signer.id]: other.signer.pub },
    { invalid: other.signer.pub },
  ])
    expect(() => validateRing({ ...original, public: entries })).toThrow(/^untrusted$/);
  expect(() =>
    validateRing({ ...original, ledger: { ...original.ledger, id: other.ledger.id } }),
  ).toThrow(/^lost-signer$/);
  expect(() =>
    validateRing({ ...original, signer: { ...original.signer, private: other.signer.private } }),
  ).toThrow(/^lost-signer$/);
  expect(() => validateRing({ ...original, epoch: 2 })).toThrow(/^missing-key$/);
  validateRing(original);
});

it('Q6 keeps incomplete transfers, unverified bytes and modified generations out of automatic retention', async () => {
  await nativeStore(async (o) => {
    const id = await publishFixture(o, 'custody');
    const before = await inventory(o);
    const policy = await policyView(o);
    expect(policy).toMatchObject({ total: 1, unattended: false, warning: 80, critical: 95 });
    expect(policy.investigations[0]).toMatchObject({
      capture: id,
      expired: false,
      eligible: false,
      protected: [],
    });
    await expect(
      proposeChange(o, { command: 'storage sweep', target: id }, randomUUID()),
    ).rejects.toThrow(/^protected$/);
    expect(await storageHealth(o)).toMatchObject({
      inventoryHealthy: true,
      operations: [],
      transfers: [],
    });
    const work = { ...modelWork(id), dirty: true };
    await access(o, true, async (s) => {
      const capture = s.state.captures.get(id)!;
      const part = capture.parts[0]!;
      const file = join(s.root, 'objects', part.file);
      const displaced = join(s.root, 'staging', randomUUID());
      const stamp = custody(s.root, part.file);
      const eligible = retention(s, { ...capture, created: 1 });
      expect(eligible).toMatchObject({ eligible: true, protected: [] });
      expect(eligible.reclaimable).toBeGreaterThan(0);
      renameSync(file, displaced);
      try {
        expect(() => custody(s.root, part.file)).toThrow(/^incomplete$/);
        const review = retention(s, { ...capture, created: 1 });
        expect(review).toMatchObject({ eligible: false, protected: ['missing-or-wrong-length'] });
        expect(review.objects[0]).toMatchObject({ present: false, reclaimable: 0 });
        expect((await storageHealth(o)).inventoryHealthy).toBe(false);
      } finally {
        renameSync(displaced, file);
      }
      expect(stamp).toMatch(/^[a-f0-9]{64}$/);
      expect(retention(s, capture).reclaimable).toBe(eligible.reclaimable);
      expect(await inventory(o)).toEqual(before);
      append(s, { type: 'work', value: work });
      update(s.root, s.state);
      const t = record(s, {
        id: randomUUID(),
        capture: id,
        peak: 0,
        files: { [part.file]: 'pending' },
        direction: 'import',
      });
      const blocked = retention(s, { ...capture, created: 1 });
      expect(blocked).toMatchObject({
        eligible: false,
        reclaimable: 0,
        protected: ['working-copy', 'modified-or-pending', 'operation'],
      });
      expect(() => recovery(s, t.id, true)).toThrow(/^protected$/);
      expect(existsSync(file)).toBe(true);
      expect(await storageHealth(o)).toMatchObject({
        inventoryHealthy: false,
        advice: 'Review exact transfer recovery.',
      });
      await expect(proposeChange(o, change, randomUUID())).rejects.toThrow(/^incomplete$/);
      append(s, { type: 'exchange', closed: t.id });
      update(s.root, s.state);
      await expect(
        proposeChange(o, { command: 'cleanup', target: id }, randomUUID()),
      ).rejects.toThrow(/^pinned$/);
      expect(await verifyCapture(s, capture)).toMatchObject({ attempt: { captureId: id } });
    });
    expect((await inventory(o)).captures).toBe(1);
    expect((await overview(o, id)).integrity).toBe('verified');
  });
});

it('Q4 checks canonical service order, exact image and build custody and required dependencies independently of policy matching', async () => {
  const { full, database } = restoreShape();
  if (full.recipe.mode !== 'full' || full.build.state !== 'verified') throw Error('full fixture');
  const [db, app] = full.recipe.services;
  if (!db || !app) throw Error('missing services');
  const mock = { ...app, name: 'fixture', role: 'mock' as const, dependsOn: [] };
  const policy = {
    ...full.policy,
    application: { ...full.policy.application, mocks: [mock.name] },
  };
  const wired = { ...app, dependsOn: [db.name, mock.name] };
  const recipe = full.recipe;
  const valid = Manifest.parse({
    ...full,
    policy,
    recipe: { ...recipe, services: [db, mock, wired] },
  });
  expect(await matchesPolicy(valid)).toBe(false);
  expect(await matchesPolicy(full)).toBe(true);
  const refused = (value: unknown) => {
    const r = Manifest.safeParse(value);
    expect(r.success).toBe(false);
    expect(r.error?.issues).toContainEqual(expect.objectContaining({ code: 'custom', path: [] }));
  };
  for (const services of [
    [db, db, app],
    [db, { ...app, dependsOn: [db.name, db.name] }],
    [app, db],
    [{ ...db, name: 'other' }, app],
    [db, { ...app, name: 'other' }],
    [db, { ...app, image: sha('substitution') }],
    [db, { ...app, dependsOn: [] }],
    [db, mock, app],
    [db],
  ])
    refused({ ...full, recipe: { ...recipe, services } });
  for (const services of [
    [mock, { ...db, dependsOn: [mock.name] }, wired],
    [db, mock, app],
    [mock],
  ])
    refused({ ...valid, recipe: { ...recipe, services } });
  refused({ ...database, recipe: { ...recipe, mode: 'database-only' } });
  refused({ ...database, recipe });
  refused({ ...full, build: { ...full.build, service: 'other' } });
  refused({ ...full, build: database.build });
  expect(Manifest.parse(full)).toEqual(full);
});

it('Q4 distinguishes missing exports, policy exclusions, impossible timing and explicitly compared retries', () => {
  const { full } = restoreShape();
  const { timing, components, policy } = full;
  const invalid = (patch: object, path: string[] = []) => {
    const result = Manifest.safeParse({ ...full, ...patch });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ code: 'custom', path }));
  };
  for (const patch of [
    { exportStart: null },
    { exportStart: null, snapshotAt: timing.detectedAt },
    { exportEnd: null },
    { cleanupStart: null },
    { cleanupStart: null, cleanupEnd: null, cleanup: 'unknown' },
    { cleanupEnd: null },
    { before: false },
    { after: true },
    { cleanup: 'failed' },
  ])
    invalid({ timing: { ...timing, ...patch } }, ['timing']);
  invalid({
    timing: { ...timing, order: 'unproved', exportStart: null, exportEnd: null },
    completeness: 'partial',
  });
  invalid({ createdAt: '2026-12-14T00:00:00.000Z' });
  invalid({ finalizedAt: '2026-12-12T00:00:00.000Z' });
  invalid({ timing: { ...timing, order: 'manual' }, completeness: 'partial' });
  invalid({
    policy: { ...policy, capture: { ...policy.capture, framework: 'manual', boundary: 'manual' } },
  });
  invalid({ attempt: { ...full.attempt, browser: null } });
  invalid({ attempt: { ...full.attempt, project: 'unrelated' } });
  const comparison = {
    outcome: { ...full.outcome, status: 'passed', assertion: 'matched' },
    comparisonOf: randomUUID(),
  };
  const retryPolicy = { ...policy, capture: { ...policy.capture, retryComparison: true } };
  invalid(comparison);
  invalid({ ...comparison, policy: retryPolicy });
  const retry = {
    ...full,
    ...comparison,
    policy: retryPolicy,
    attempt: { ...full.attempt, retry: 1 },
  };
  expect(Manifest.parse(retry).comparisonOf).toBe(comparison.comparisonOf);
  const trace = components.find((c) => c.role === 'trace')!;
  const failed = { state: 'failed' as const, reason: 'missing' as const };
  const forgery = { ...trace, result: failed };
  invalid({
    components: components.map((c) => (c === trace ? forgery : c)),
    completeness: 'partial',
  });
  for (const role of ['log', 'screenshot'])
    invalid({
      components: [...components, { ...forgery, id: randomUUID(), role }],
      completeness: 'partial',
    });
  const lost = components.map((c) => (c.role === 'trace' ? c : { ...c, result: failed }));
  expect(completeness({ timing, components: lost })).toBe('failed');
  expect(Manifest.parse({ ...full, components: lost, completeness: 'failed' }).completeness).toBe(
    'failed',
  );
  invalid({ components: lost, completeness: 'partial' });
  for (const part of components.filter((c) => c.role !== 'trace')) {
    expect(Component.safeParse({ ...part, result: trace.result }).success).toBe(false);
    expect(Component.safeParse({ ...part, requiredFor: 'optional' }).success).toBe(false);
  }
});

it('Q4 rejects interrupted OCI streams, ambiguous references and mismatched config identity before releasing a manifest', () => {
  const blob = (digest: string) => 'blobs/sha256/' + digest.slice(7);
  const config = Buffer.from(
    JSON.stringify({ os: 'linux', architecture: 'amd64', rootfs: { diff_ids: [] } }),
  );
  const configDigest = 'sha256:' + sha(config);
  const layers = Array.from({ length: 6 }, (_, i) => Buffer.from('layer-' + i));
  const entries = layers.map((data) => ({ digest: 'sha256:' + sha(data), size: data.length }));
  const manifest = Buffer.from(
    JSON.stringify({ config: { digest: configDigest, size: config.length }, layers: entries }),
  );
  const digest = 'sha256:' + sha(manifest);
  const legacy = { Config: blob(configDigest), Layers: entries.map((entry) => blob(entry.digest)) };
  const reference = { digest, size: manifest.length };
  const index = { schemaVersion: 2, manifests: [reference] };
  const prepared = {
    image: digest,
    config: configDigest,
    manifest: digest,
    layers: entries.map((x) => x.digest),
    daemon: '28',
    compose: '2',
    database: 'fixture',
    bundle: sha('test'),
    inputs: sha('source'),
  };
  const tar = (front: unknown = index, old: unknown = [legacy], layout = '1.0.0', extra = false) =>
    Buffer.concat([
      imageRecord('index.json', Buffer.from(JSON.stringify(front))),
      imageRecord('manifest.json', Buffer.from(JSON.stringify(old))),
      imageRecord('oci-layout', Buffer.from(JSON.stringify({ imageLayoutVersion: layout }))),
      imageRecord(blob(digest), manifest),
      imageRecord(blob(configDigest), config),
      ...layers.map((data, i) => imageRecord(blob(entries[i]!.digest), data)),
      ...(extra ? [imageRecord('blobs/sha256/' + sha('other'), Buffer.from('other'))] : []),
      Buffer.alloc(1024),
    ]);
  const never = vi.fn();
  const refuse = (
    bytes: Buffer,
    overrides: Partial<typeof prepared> = {},
    reachesPlatform = false,
  ) => {
    const parser = new ArchiveCheck();
    parser.push(bytes);
    // A linked control reaches the diff-ID comparison. Every broken link must
    // stop earlier, even though both failures are reported as "archive".
    const observed = vi.fn(() => prepared.layers);
    const input = {
      ...prepared,
      ...overrides,
      get layers() {
        return observed();
      },
    };
    expect(() => parser.finish(input, never)).toThrow(/^archive$/);
    expect(observed).toHaveBeenCalledTimes(reachesPlatform ? 1 : 0);
    expect(never).not.toHaveBeenCalled();
  };
  const unqualified = tar();
  for (const cut of [1, 512, 513, 520, 1024, unqualified.length - 512])
    refuse(unqualified.subarray(0, cut));
  for (const invalid of [
    { ...index, schemaVersion: 1 },
    { ...index, manifests: [] },
    { ...index, manifests: [{ digest: 'bad' }] },
  ])
    refuse(tar(invalid));
  for (const old of [
    [],
    [{ ...legacy, RepoTags: ['unapproved'] }],
    [{ ...legacy, Config: 'other' }],
    [{ ...legacy, Layers: legacy.Layers.slice().reverse() }],
  ])
    refuse(tar(index, old));
  refuse(tar(index, [legacy], '1.1.0'));
  refuse(tar(index, [legacy], '1.0.0', true));
  for (const name of ['manifest', 'image', 'config'])
    refuse(unqualified, { [name]: 'sha256:' + sha('wrong') });
  // Even correctly digested and linked members cannot authorize an incomplete platform config.
  refuse(unqualified, {}, true);
});

it('Q4 identifies each historical synthetic workflow from inert reported metadata and refuses malformed profile input', async () => {
  const revision = 'a'.repeat(40);
  const input = {
    mode: 'ci' as const,
    project: 'checkout',
    revision,
    retries: 1,
    shard: 'history',
  };
  for (const workflow of ['m1-3', 'm1-5', 'm1-6', 'm1-7', 'm1-9a']) {
    // Pure parser inputs only. Never set the actual runner environment.
    const metadata = {
      GITHUB_REPOSITORY_ID: '1494777878',
      GITHUB_RUN_ID: '11',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_JOB: 'check',
      GITHUB_ACTIONS: 'true',
      RUNNER_ENVIRONMENT: 'github-hosted',
      GITHUB_REPOSITORY: 'toshifdotdev/freezeci',
      GITHUB_ACTOR_ID: '222249489',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_SHA: revision,
      FREEZECI_APPROVED_SHA: revision,
      GITHUB_WORKFLOW_REF:
        'toshifdotdev/freezeci/.github/workflows/' + workflow + '.yml@refs/heads/main',
    };
    expect(origin(input, metadata)).toMatchObject({
      kind: 'github-actions',
      authority: 'runner-reported',
      workflow: workflow + '.yml',
      workflowAttempt: 1,
      runId: '11',
    });
    expect(() => origin({ ...input, mode: 'other' } as unknown as Target, metadata)).toThrow(
      /^origin$/,
    );
  }
  for (const patch of [
    { project: 1 },
    { revision: null },
    { shard: [] },
    { omitComparison: false },
    { omitImage: false },
  ])
    await expect(reviewTarget({ ...input, ...patch } as unknown as Target)).rejects.toThrow(
      /^profile$/,
    );
  const options = { ...input, home: '/unused', provider: 'disposable' as const, enabled: false };
  for (const patch of [
    { home: 'relative' },
    { home: '/bad\0path' },
    { home: false },
    { enabled: 0 },
    { provider: 'env' },
  ])
    await expect(
      previewCapture({ ...options, ...patch } as unknown as SampleOptions),
    ).rejects.toThrow(/^profile$/);
});
it('Q5 distinguishes a disabled capture, a blocked catalog and refusal after review without launching a producer', async () => {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  await nativeStore(async (o) => {
    const input = {
      ...o,
      mode: 'local' as const,
      project: 'checkout',
      revision,
      shard: 'refusal',
      retries: 1,
    };
    const before = await inventory(o);
    const see: SampleReview[] = [];
    const decline = async (review: SampleReview) => {
      see.push(review);
      return false;
    };
    await expect(captureSample({ ...input, enabled: false }, decline)).rejects.toThrow(
      /^approval$/,
    );
    expect(see[0]).toMatchObject({
      enabled: false,
      head: null,
      epoch: null,
      principal: 'test-only',
      signer: 'none',
      library: 'none',
      blocked: null,
      permissions: ['isolated-build', 'run-synthetic-test', 'remove-owned-services'],
    });
    const controller = new AbortController();
    await expect(
      captureSample(
        { ...input, enabled: true },
        async (r) => {
          see.push(r);
          controller.abort();
          return true;
        },
        controller.signal,
      ),
    ).rejects.toThrow(/^approval$/);
    expect(see[1]).toMatchObject({ enabled: true, head: before.head, blocked: null });
    expect(await inventory(o)).toEqual(before);
    for (const project of ['checkout', 'reservation']) {
      const reviews: SampleReview[] = [];
      await expect(
        captureSample({ ...input, project, enabled: true }, async (review) => {
          reviews.push(review);
          return false;
        }),
      ).rejects.toThrow(/^approval$/);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ enabled: true, head: before.head, blocked: null });
      expect(await inventory(o)).toEqual(before);
    }
    await access(o, true, async (s) =>
      append(s, { type: 'exchange', trust: { scope: sha('other'), allowed: true } }),
    );
    const stale = await inventory(o);
    expect(stale.catalog).toBe('drift');
    await expect(captureSample({ ...input, enabled: true }, decline)).rejects.toThrow(/^approval$/);
    expect(see).toHaveLength(3);
    expect(see[2]).toMatchObject({
      enabled: false,
      library: 'none',
      head: null,
      blocked: 'incomplete',
      permissions: see[0]!.permissions,
    });
    expect(await inventory(o)).toEqual(stale);
  });
}, 30000);

it('Q4 binds library consent to an exact plan, revokes it on abort and refuses malformed selections before any claim', async () => {
  await nativeStore(async (o) => {
    const target = await publishFixture(o, 'decision');
    const before = await inventory(o);
    await access(o, false, async (s) => {
      const input = { action: 'pin' as const, target };
      const plan = await propose(s, input);
      const decide = vi.fn(async (p: typeof plan) => p.digest === plan.digest);
      const stop = new AbortController();
      await expect(
        claimFor({ ...plan, nonce: randomUUID() }, decide, stop.signal),
      ).rejects.toMatchObject({ reason: 'denied' });
      expect(decide).not.toHaveBeenCalled();
      expect(() => request({ ...plan, request: 'invalid' })).toThrow(/^denied$/);
      await expect(propose(s, { ...input, requestId: 'invalid' })).rejects.toMatchObject({
        reason: 'denied',
      });
      const take = await claimFor(plan, decide, stop.signal);
      expect(decide).toHaveBeenCalledTimes(1);
      expect(decide).toHaveBeenCalledWith(plan);
      stop.abort();
      expect(take).toThrow(/^denied$/);
      const accept = await claimFor(
        plan,
        async (p) => p.digest === plan.digest,
        new AbortController().signal,
      );
      expect(accept()).toMatchObject({
        request: {
          requestId: plan.request,
          principal: s.principal,
          kind: 'edit',
          target,
          inputDigest: plan.digest,
          policyDigest: plan.details.policy,
        },
        action: 'pin',
        nonce: plan.nonce,
        digest: plan.digest,
      });
      expect(accept).toThrow(/^expired$/);
      for (const bad of [
        { action: 'pin' },
        { action: 'backup', target },
        { action: 'pin', target, manifest: new Uint8Array(1) },
        { action: 'publish', manifest: new Uint8Array(1), fixture: false },
        { action: 'backup', limits: defaults },
        { action: 'backup', fixture: false },
        { action: 'limits' },
      ] as const)
        await expect(propose(s, bad)).rejects.toMatchObject({ reason: 'denied' });
      for (const limits of [
        { ...defaults, days: 0 },
        { ...defaults, days: 36501 },
        { ...defaults, warning: 92, critical: 92 },
      ])
        await expect(propose(s, { action: 'limits', limits })).rejects.toMatchObject({
          reason: 'unsupported',
        });
      for (const key of ['malformed', sha('unknown-signer')])
        await expect(propose(s, { action: 'revoke', target: key })).rejects.toMatchObject({
          reason: 'untrusted',
        });
      await expect(propose(s, { action: 'migrate' })).rejects.toMatchObject({ reason: 'conflict' });
      const nonce = randomUUID();
      const transfer = {
        id: nonce,
        capture: target,
        peak: 128,
        files: { [sha(nonce)]: 'pending' },
        direction: 'import' as const,
      };
      const held = { ...s, state: { ...s.state, transfers: new Map([[nonce, transfer]]) } };
      await expect(propose(held, input)).rejects.toMatchObject({ reason: 'incomplete' });
      const running = modelWork(target);
      const busy = { ...s, state: { ...s.state, work: new Map([[running.copy, running]]) } };
      await expect(propose(busy, { action: 'remove', target })).rejects.toMatchObject({
        reason: 'pinned',
      });
      const full = {
        ...s,
        state: { ...s.state, limits: { ...s.state.limits, minimumFree: Number.MAX_SAFE_INTEGER } },
      };
      await expect(propose(full, { action: 'backup' })).rejects.toMatchObject({
        reason: 'reserve',
      });
      const revoked = { ...s, ring: { ...s.ring, revoked: [s.ring.signer.id] } };
      await expect(propose(revoked, sample('revoked').input)).rejects.toMatchObject({
        reason: 'revoked',
      });
    });
    expect(await inventory(o)).toEqual(before);
    expect((await overview(o, target)).integrity).toBe('verified');
  });
});

it('Q6 distinguishes stale, migratable and future catalogs and preserves pinned evidence through an approved migration', async () => {
  await nativeStore(async (o) => {
    const target = await publishFixture(o, 'migration');
    const pin = await proposeChange(o, { command: 'pin', target }, randomUUID());
    expect(
      (
        await run(o, pin, {
          decide: async (p) => p.digest === pin.digest,
          signal: new AbortController().signal,
        })
      ).ok,
    ).toBe(true);
    const original = await overview(o, target);
    expect(original.pinned).toBe(true);
    const catalog = join(o.home, 'catalog.sqlite');
    const inject = (change: string) => {
      const db = sql(catalog, 'write');
      try {
        db.exec(change);
      } finally {
        db.close();
      }
    };
    const action = { command: 'storage migrate' } as const;
    const blocked = async (reason: string) => {
      await expect(
        proposeChange(o, { command: 'unpin', target }, randomUUID()),
      ).rejects.toMatchObject({ reason });
      expect((await inventory(o)).pins).toBe(1);
    };
    inject('PRAGMA user_version=3');
    expect(await storageHealth(o)).toMatchObject({
      catalog: 'unsupported',
      inventoryHealthy: false,
    });
    await blocked('unsupported');
    await expect(proposeChange(o, action, randomUUID())).rejects.toMatchObject({
      reason: 'unsupported',
    });
    inject('PRAGMA user_version=2');
    const before = await inventory(o);
    expect(before.catalog).toBe('ok');
    inject("UPDATE head SET digest='drift'");
    expect(await storageHealth(o)).toMatchObject({ catalog: 'drift', inventoryHealthy: false });
    await blocked('catalog');
    inject('PRAGMA user_version=1');
    expect(await storageHealth(o)).toMatchObject({ catalog: 'migration', inventoryHealthy: false });
    await blocked('catalog');
    const plan = await proposeChange(o, action, randomUUID());
    expect(plan.action).toEqual(action);
    const result = await run(o, plan, {
      decide: async (p) => p.id === plan.id && p.digest === plan.digest,
      signal: new AbortController().signal,
    });
    expect(result.ok).toBe(true);
    const after = await inventory(o);
    expect(after).toMatchObject({ catalog: 'ok', pins: 1, captures: 1, claims: before.claims + 1 });
    expect((await storageHealth(o)).inventoryHealthy).toBe(true);
    expect(await overview(o, target)).toEqual(original);
    await expect(proposeChange(o, action, randomUUID())).rejects.toMatchObject({
      reason: 'conflict',
    });
  });
});

it('Q6 rejects substituted volume metadata, generation ownership and database mount drift before probing connectivity', async () => {
  await inspectModel(async ({ w, db, app, vol }) => {
    const before = structuredClone(w);
    for (const [target, key, value, issue = 'ownership'] of [
      [vol, 'Driver', 'remote'],
      [vol, 'Scope', 'global'],
      [vol, 'Options', { o: 'bind' }],
      [vol, 'Name', 'foreign'],
      [vol.Labels, 'io.freezeci.m15.owner', randomUUID()],
      [vol, 'CreatedAt', ''],
      [w, 'sentinel', ''],
      [w, 'sealed', false],
      [app, 'Id', db.Id],
      [db, 'Name', app.Name],
      [db.Config, 'User', 'root', 'isolation'],
      [app.NetworkSettings, 'Networks', { other: {} }, 'isolation'],
      [db.Mounts[0]!, 'Type', 'bind'],
      [db.Mounts[0]!, 'Name', 'other'],
      [db.Mounts[0]!, 'Destination', '/other'],
      [db.Mounts[0]!, 'RW', false],
    ] as const) {
      const saved = Reflect.get(target, key);
      Reflect.set(target, key, value);
      await expect(verifyInventory(w), key).rejects.toMatchObject({ issue });
      Reflect.set(target, key, saved);
    }
    vi.mocked(engine.run).mockResolvedValueOnce(Buffer.alloc(512));
    await expect(verifyInventory(w)).rejects.toMatchObject({ issue: 'ownership' });
    await expect(isolated(w, false)).rejects.toMatchObject({ issue: 'isolation' });
    expect(await verifyInventory(w)).toEqual({ db: true, app: true });
    expect(w).toEqual(before);
  });
});

// Observe effects against a separate in-memory daemon inventory. The ledger,
// catalog, checkpoint order and recovery implementation are real.
function lifecycle(ctx: ReturnType<typeof resourceModel>) {
  const { w, db, app, vol } = ctx;
  const running = new Set([app.Id, db.Id]);
  const ids = new Set(running);
  const volumes = new Set([vol.Name]);
  const removed: string[] = [];
  const stopped: string[] = [];
  const names = new Set<string>();
  const fault = { after: '', stuck: '', size: '18' };
  const daemon = vi.mocked(engine.docker);
  const original = daemon.getMockImplementation()!;
  daemon.mockImplementation(async (args, ...rest) => {
    const arg = args.join(' ');
    if (
      arg === 'ps -aq --no-trunc --filter label=io.freezeci.m15.owner=' + w.owner ||
      arg === 'ps -aq --no-trunc'
    )
      return [...ids].join('\n');
    if (arg === 'ps -aq --no-trunc --filter volume=' + vol.Name) return ids.has(db.Id) ? db.Id : '';
    if (arg === 'ps -a --format {{.Names}}') return [...names].join('\n');
    if (arg === 'volume ls -q') return [...volumes].join('\n');
    if (arg === 'exec ' + db.Id + ' du -sk /var/lib/postgresql/data') return fault.size + ' /data';
    if (args[0] === 'exec' && args[1] === db.Id && args[2] === 'sh' && args[4]?.includes('pg_ctl'))
      return '';
    if (arg === 'stop --time 2 ' + app.Id || arg === 'stop --time 1 ' + db.Id) {
      const id = args.at(-1)!;
      expect(running.has(id)).toBe(true);
      stopped.push(id);
      if (fault.stuck !== id) {
        running.delete(id);
        (id === app.Id ? app : db).State.Running = false;
      }
      return '';
    }
    if (arg === 'rm ' + db.Id || arg === 'rm ' + app.Id || arg === 'volume rm ' + vol.Name) {
      const id = args.at(-1)!;
      expect(running.has(id)).toBe(false);
      if (id === vol.Name) expect(ids.size).toBe(0);
      expect((id === vol.Name ? volumes : ids).delete(id)).toBe(true);
      removed.push(id);
      if (fault.after === id) throw Error('lost removal receipt');
      return id;
    }
    return original(args, ...rest);
  });
  return { running, removed, stopped, ids, volumes, names, fault };
}
it('Q6 resumes each lost removal receipt from its signed checkpoint without repeating an acknowledged daemon effect', async () => {
  for (const cut of ['app', 'db', 'volume'] as const)
    await nativeStore(async (o) => {
      const capture = await publishFixture(o, 'resume-' + cut);
      await inspectModel(async (ctx) => {
        const { w, db, app, vol } = ctx;
        w.capture = capture;
        const saved = await access(o, false, async (s) =>
          structuredClone(s.state.captures.get(capture)!),
        );
        w.manifest = saved.manifest;
        w.originalChecks = [{ name: 'original', status: 'pass', ms: 1, reason: null }];
        w.phase = 'removing';
        w.action = 'remove';
        w.result = null;
        const { ids, volumes, removed, stopped, names, fault } = lifecycle(ctx);
        fault.after = w[cut];
        const order = [app.Id, db.Id, vol.Name];
        await access(o, true, async (s) => {
          await expect(removeResources(s, w)).rejects.toThrow(/^lost removal receipt$/);
        });
        expect(removed).toEqual(order.slice(0, order.indexOf(fault.after) + 1));
        const checkpoint = await access(o, false, async (s) =>
          structuredClone(s.state.work.get(w.copy)!),
        );
        expect(checkpoint).toMatchObject({
          deleting: true,
          detach: cut,
          intent: cut === 'db' ? 'detach-db' : 'remove-' + cut,
        });
        expect(checkpoint[cut]).toBe(fault.after);
        expect(checkpoint.volumeCleared).toBe(cut !== 'app');
        const effects = () => structuredClone({ removed, stopped, ids, volumes });
        const before = effects();
        const prior = await inventory(o);
        fault.after = '';
        if (cut !== 'volume') {
          names.add('fz15-' + w.copy + '-' + cut);
          await access(o, true, async (s) => {
            await expect(removeResources(s, structuredClone(checkpoint))).rejects.toMatchObject({
              issue: 'ownership',
            });
          });
          expect(effects()).toEqual(before);
          names.clear();
        }
        if (cut !== 'app') {
          await access(o, true, async (s) => {
            await expect(
              removeResources(s, { ...checkpoint, volumeCleared: false }),
            ).rejects.toMatchObject({ issue: 'ownership' });
          });
        }
        expect(effects()).toEqual(before);
        expect(await inventory(o)).toEqual(prior);
        checkpoint.action = 'recover';
        checkpoint.operation = randomUUID();
        const receipt = await access(o, true, async (s) =>
          runRestore(s, checkpoint, undefined, new AbortController().signal, performance.now()),
        );
        expect(receipt).toMatchObject({
          action: 'recover',
          result: 'complete',
          phase: 'removed',
          verified: false,
          persistent: false,
          next: 'none',
        });
        expect(checkpoint).toMatchObject({
          db: '',
          app: '',
          volumeStamp: '',
          detach: null,
          phase: 'removed',
          diskBytes: 0,
        });
        expect(removed).toEqual(order);
        expect(stopped).toEqual([app.Id, db.Id]);
        expect(ids.size + volumes.size).toBe(0);
        await access(o, false, async (s) => {
          expect(s.state.work.get(w.copy)).toMatchObject({
            intent: 'receipt',
            result: 'complete',
            phase: 'removed',
            db: '',
            app: '',
            detach: null,
            volumeStamp: '',
          });
          expect(drift(s.root, s.state)).toBe('ok');
          expect(s.state.dead.has(capture)).toBe(false);
          const current = s.state.captures.get(capture)!;
          expect(current).toEqual(saved);
          expect((await verifyCapture(s, current)).attempt.captureId).toBe(capture);
        });
      }, true);
    });
});
it('Q6 only records a clean stop after valid disk accounting and a second inventory shows both services stopped', async () => {
  for (const scenario of ['capacity', 'db', 'app', 'clean'])
    await nativeStore(async (o) => {
      const capture = await publishFixture(o, 'stop-' + scenario);
      await inspectModel(async (ctx) => {
        const { w, app, db } = ctx;
        w.capture = capture;
        w.action = 'stop';
        w.originalChecks = [{ name: 'original', status: 'pass', ms: 1, reason: null }];
        const { fault, stopped, removed } = lifecycle(ctx);
        const reason =
          scenario === 'clean' ? null : scenario === 'capacity' ? 'capacity' : 'cleanup';
        if (scenario === 'db' || scenario === 'app') fault.stuck = w[scenario];
        if (scenario === 'capacity') fault.size = '-1';
        const saved = await access(o, false, async (s) =>
          structuredClone(s.state.captures.get(capture)!),
        );
        w.manifest = saved.manifest;
        const execute = () =>
          access(o, true, async (s) =>
            runRestore(s, w, undefined, new AbortController().signal, performance.now()),
          );
        const expected = {
          phase: reason ? 'attention' : 'stopped',
          result: reason ? 'failed' : 'complete',
          reason,
          verified: false,
          diskBytes: scenario === 'capacity' ? 4096 : 18432,
        };
        const answer = await execute();
        expect(answer).toMatchObject({
          ...expected,
          action: 'stop',
          ready: false,
          next: reason ? 'review-recovery' : 'resume-or-remove',
        });
        expect(answer.checks).toMatchObject([
          { name: 'stop', status: reason ? 'failed' : 'pass', reason },
        ]);
        expect(stopped).toEqual(scenario === 'capacity' ? [app.Id] : [app.Id, db.Id]);
        expect(await verifyInventory(w)).toEqual({
          app: scenario === 'app',
          db: scenario === 'db' || scenario === 'capacity',
        });
        await access(o, false, async (s) => {
          expect(s.state.work.get(w.copy)).toMatchObject({
            ...expected,
            intent: 'receipt',
            app: app.Id,
            db: db.Id,
          });
          expect(drift(s.root, s.state)).toBe('ok');
        });
        if (reason) {
          fault.stuck = '';
          fault.size = '18';
          w.action = 'recover';
          w.operation = randomUUID();
          const recovered = await execute();
          expect(recovered).toMatchObject({
            phase: 'stopped',
            action: 'recover',
            reason: null,
            result: 'complete',
            verified: false,
            diskBytes: 18432,
          });
          expect(recovered.checks).toMatchObject([{ name: 'safe-stop', status: 'pass' }]);
          expect(stopped.at(-1)).toBe(scenario === 'app' ? app.Id : db.Id);
          expect(await verifyInventory(w)).toEqual({ app: false, db: false });
        }
        expect(removed).toEqual([]);
        await access(o, false, async (s) => {
          expect(s.state.dead.has(capture)).toBe(false);
          const current = s.state.captures.get(capture)!;
          expect(current).toEqual(saved);
          expect((await verifyCapture(s, current)).attempt.captureId).toBe(capture);
          expect(s.state.work.get(w.copy)).toMatchObject({
            phase: 'stopped',
            intent: 'receipt',
            reason: null,
            result: 'complete',
          });
        });
      }, true);
    });
});

it('Q4 blocks launch on daemon, snapshotter, host, Compose or free-space drift without issuing a service command', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-daemon-'));
  const info = {
    ID: randomUUID() as string,
    DockerRootDir: root,
    OSType: 'linux',
    Architecture: 'amd64',
    ServerVersion: '28.0.1',
    DriverStatus: [['driver-type', 'io.containerd.snapshotter.v1']],
  };
  let compose = '2.27.1';
  const commands: string[] = [];
  const docker = vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
    const name = args.join(' ');
    commands.push(name);
    if (name === 'info --format {{json .}}') return JSON.stringify(info);
    if (name === 'compose version --short') return compose;
    throw Error('unexpected daemon command');
  });
  try {
    const signature = await machine();
    expect(await machine(true, 0)).toBe(signature);
    for (const [key, value, issue] of [
      ['ID', '', 'daemon'],
      ['DockerRootDir', '', 'daemon'],
      ['OSType', 'windows', 'platform'],
      ['Architecture', 'arm64', 'platform'],
      ['ServerVersion', '27.5', 'daemon'],
      ['DriverStatus', [], 'daemon'],
    ] as const) {
      const saved = info[key];
      const before = commands.length;
      Reflect.set(info, key, value);
      await expect(machine(true, 0), key).rejects.toMatchObject({ issue });
      expect(commands.slice(before)).toEqual(['info --format {{json .}}']);
      Reflect.set(info, key, saved);
    }
    await expect(machine(true, 2 ** 50)).rejects.toMatchObject({ issue: 'capacity' });
    compose = '1.29.2';
    await expect(machine(true, 0)).rejects.toMatchObject({ issue: 'daemon' });
    compose = '2.27.1';
    expect(await machine(true, 0)).toBe(signature);
    expect(commands.filter((name) => name === 'compose version --short')).toHaveLength(3);
  } finally {
    docker.mockRestore();
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
});

it('Q6 rejects corrupt object streams and reclaims only the still-owned private staging inode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fz-stream-'));
  const stage = join(root, 'staging'),
    objects = join(root, 'objects');
  try {
    mkdirSync(stage, { mode: 0o700 });
    mkdirSync(objects, { mode: 0o700 });
    const ring = fresh();
    const payload = Buffer.alloc(block, 7);
    const spec = {
      role: 'image',
      component: randomUUID(),
      scope: 'fixture',
      hash: sha(payload),
      size: block,
    };
    async function* chunks(...blocks: Uint8Array[]) {
      yield* blocks;
    }
    for (const [parts, reason] of [
      [[], 'incomplete'],
      [[Buffer.alloc(0)], 'corrupt'],
      [[Buffer.alloc(block + 1)], 'corrupt'],
      [[payload, Buffer.from('x')], 'corrupt'],
      [[null as unknown as Uint8Array], 'corrupt'],
    ] as const) {
      await expect(
        store(root, ring, spec, chunks(...parts), randomUUID(), true),
      ).rejects.toMatchObject({ reason });
      expect(readdirSync(stage)).toEqual([]);
    }
    for (const state of ['unlinked', 'replaced', 'shared']) {
      const op = randomUUID(),
        alias = join(root, 'alias');
      const expected = Buffer.from('other writer');
      await expect(
        store(root, ring, spec, chunks(Buffer.alloc(0)), op, true, (_, name) => {
          const path = join(stage, op + '-' + name);
          if (state === 'shared') linkSync(path, alias);
          else {
            unlinkSync(path);
            if (state === 'replaced') writeFileSync(path, expected, { flag: 'wx', mode: 0o600 });
          }
        }),
      ).rejects.toMatchObject({ reason: 'corrupt' });
      const names = readdirSync(stage);
      expect(names.length).toBe(state === 'unlinked' ? 0 : 1);
      if (names.length) {
        const path = join(stage, names[0]!);
        expect(readFileSync(path)).toEqual(state === 'replaced' ? expected : Buffer.alloc(0));
        if (state === 'shared') {
          expect(existsSync(alias)).toBe(true);
          unlinkSync(alias);
        }
        unlinkSync(path);
      }
    }
    for (const bad of [payload.subarray(1), Buffer.alloc(block, 8)]) {
      const op = randomUUID();
      await expect(store(root, ring, spec, chunks(bad), op)).rejects.toMatchObject({
        reason: 'corrupt',
      });
      const names = readdirSync(stage);
      expect(names).toHaveLength(1);
      expect(names[0]!.startsWith(op + '-')).toBe(true);
      unlinkSync(join(stage, names[0]!));
    }
    const op = randomUUID(),
      entry = await store(root, ring, spec, chunks(payload), op);
    const src = join(stage, op + '-' + entry.file),
      dst = join(objects, entry.file);
    writeFileSync(dst, 'preserve', { flag: 'wx', mode: 0o600 });
    expect(() => promote(root, entry, op)).toThrow(/^conflict$/);
    expect(readFileSync(dst, 'utf8')).toBe('preserve');
    expect(() => verifyObject(root, ring, { ...entry, wire: sha('wrong') }, src)).toThrow(
      /^corrupt$/,
    );
    expect(() => verifyObject(root, ring, entry, src)).not.toThrow();
    expect(readFileSync(dst, 'utf8')).toBe('preserve');
  } finally {
    rmSync(root, { force: true, recursive: true });
    expect(existsSync(root)).toBe(false);
  }
});
it('Q8 preserves child failure and recovery advice without surfacing private diagnostic text', () => {
  const id = randomUUID(),
    target = randomUUID();
  const receipt = { schema: 'freezeci.study/1' as const, target, issue: 'provenance', payload: {} };
  for (const [exit, code] of [
    [{ kind: 'exit', code: 21 }, 21],
    [{ kind: 'signal', signal: 'SIGTERM' }, 143],
    [{ kind: 'signal', signal: 'unknown' }, 130],
  ] as const) {
    const value = { ...receipt, payload: { exit } };
    expect(outcomeOf('rerun', id, value)).toMatchObject({
      exit: code,
      ok: false,
      status: 'failed',
      data: value,
      problem: {
        reason: 'provenance',
        changed: 'possible',
        recovery: true,
        next: expect.stringContaining('Restore the reviewed checkout'),
      },
    });
    expect(outcomeOf('rerun', id, { ...value, issue: null })).toMatchObject({
      exit: code,
      status: 'complete',
      ok: true,
    });
  }
  const recovery = outcomeOf('rerun', id, { ...receipt, issue: 'receipt-recovery' });
  expect(recovery.status).toBe('degraded');
  expect(recovery.problem?.next).toContain('freezeci env resources');
  for (const [command, reason, next] of [
    ['list', 'unavailable', 'Preview freezeci storage init'],
    ['operation apply', 'denied', 'unspent grant'],
    ['inspect', 'ambiguous', 'choose an exact ID'],
  ] as const) {
    const result = failure(command, id, new PackagedRejection(reason));
    expect(result.problem).toMatchObject({
      reason,
      original: 'unchanged',
      changed: 'none',
      next: expect.stringContaining(next),
    });
  }
  for (const [error, reason] of [
    [Object.assign(Error('private message'), { code: 'EACCES' }), 'unavailable'],
    [new PackagedRejection('malformed-document'), 'usage'],
    [new PackagedRejection('private message'), 'internal'],
    ['private message', 'internal'],
    [Error('private message'), 'internal'],
  ] as const) {
    const result = failure('operation show', id, error);
    expect(result.problem?.reason).toBe(reason);
    expect(JSON.stringify(result)).not.toContain('private message');
  }
});
it('Q8 returns the retained recovery target after interruption without starting another study', async () => {
  await nativeStore(async (o) => {
    const original = await inventory(o);
    await access(o, false, async (s) => {
      const w = modelCapture(s, projects.checkout);
      const { copy: target, capture } = w;
      const id = randomUUID();
      const action = {
        command: 'rerun' as const,
        target,
        from: 'clean' as const,
        browser: 'chromium' as const,
      };
      const stop = vi.fn(() => {
        throw new NativeError('denied');
      });
      const context = {
        s,
        id,
        expires: Date.now() + 300000,
        digest: sha(id),
        action,
        signal: new AbortController().signal,
        check: stop,
      };
      expect(await investigate(context)).toEqual({
        schema: 'freezeci.study/1',
        target,
        issue: 'denied',
        payload: { classification: 'unable-to-run' },
      });
      expect(await investigate({ ...context, signal: AbortSignal.abort() })).toMatchObject({
        issue: 'cancelled',
        payload: { classification: 'interrupted' },
      });
      expect(stop).toHaveBeenCalledTimes(2);
      const slot = randomUUID();
      const other = modelCapture(s, projects.reservation);
      other.phase = 'attention';
      other.sealed = false;
      const unrelated = randomUUID();
      s.state.work.set(unrelated, {
        ...other,
        operation: randomUUID(),
        slot: unrelated,
        side: 'candidate',
      });
      s.state.work.set(slot, {
        ...w,
        slot,
        copy: id,
        side: 'temporary',
        generation: 1,
        operation: id,
        owner: randomUUID(),
      });
      s.state.notes.set(id, {
        id,
        copy: target,
        capture,
        generation: 1,
        revision: 0,
        kind: 'experiment',
        at: Date.now(),
        fields: {
          classification: 'matching-failure',
          exit: { kind: 'exit', code: 1 },
          view: 'test',
        },
      });
      const retained = await investigate(context);
      expect(retained.issue).toBe('receipt-recovery');
      expect(retained.payload).toMatchObject({
        active: { copy: target, generation: 1 },
        recovery: 'env reconcile',
        classification: 'matching-failure',
        exit: { kind: 'exit', code: 1 },
        view: 'test',
        retained: true,
        residuals: [{ copy: id, generation: 1, role: 'temporary' }],
      });
      expect(JSON.stringify(retained)).not.toContain(other.copy);
      expect(resources(s)).toContainEqual(
        expect.objectContaining({
          copy: other.copy,
          ownership: 'unconfirmed',
          next: 'env recover',
        }),
      );
      expect(stop).toHaveBeenCalledTimes(3);
      s.state.work.delete(slot);
      s.state.notes.delete(id);
      const pending = randomUUID();
      w.pending = {
        id: pending,
        digest: sha('pending'),
        revision: 1,
        before: sha('old'),
        after: sha('new'),
        kind: 'update',
      };
      const failed = await investigate({ ...context, action: { command: 'db history', target } });
      expect(failed).toMatchObject({
        issue: 'receipt-recovery',
        payload: {
          active: { copy: target, pendingEdit: pending },
          residuals: [],
          recovery: 'db reconcile',
        },
      });
      expect(w.pending.id).toBe(pending);
      expect(stop).toHaveBeenCalledTimes(3);
      expect(s.state.ops.size).toBe(0);
    });
    expect(await inventory(o)).toEqual(original);
  });
});
it('Q6 identifies an interrupted reset by its safety checkpoint and rejects a checkpoint for another mode or capture', async () => {
  await nativeStore(async (o) => {
    const original = await inventory(o);
    await access(o, false, async (s) => {
      const w = modelCapture(s, projects.checkout);
      const id = randomUUID(),
        target = w.copy;
      const cp: Snapshot = {
        schema: 'freezeci.checkpoint/1',
        id,
        library: s.id,
        label: 'before-reset',
        capture: w.capture,
        manifest: w.manifest,
        machine: w.machine,
        profile: w.profile,
        facts: sha('facts'),
        image: sha('image'),
        source: { copy: target, generation: 1, revision: 0, operation: id, checkpoint: null },
        epoch: 1,
        mode: 'full',
        configuration: sha('config'),
        bytes: 64,
        seal: 'a'.repeat(128),
        digest: sha('model'),
        build: null,
        created: Date.now(),
        omissions: [],
      };
      const plan = () =>
        reviewStudy(s, { command: 'env reset', target, source: id, loss: 'discard' }, randomUUID());
      for (const drift of [{ capture: randomUUID() }, { mode: 'database-only' as const }]) {
        s.state.snapshots.set(id, { ...cp, ...drift });
        expect(plan).toThrow(/^profile$/);
      }
      s.state.snapshots.set(id, structuredClone(cp));
      expect(plan().details.destination).toMatchObject({ copy: target, generation: 2 });
      expect(
        reviewStudy(s, { command: 'app prepare', target }, randomUUID()).details.effects,
      ).toContain('no network');
      w.operation = id;
      const check = vi.fn(() => {
        throw new NativeError('denied');
      });
      const result = await investigate({
        s,
        id,
        expires: Date.now() + 300000,
        digest: sha(id),
        signal: AbortSignal.abort(),
        check,
        action: { command: 'env reset', target, source: 'original', loss: 'safety' },
      });
      expect(result).toMatchObject({
        issue: 'receipt-recovery',
        payload: {
          safety: id,
          recovery: 'env reconcile',
          active: { generation: 1, operation: id },
          residuals: [],
        },
      });
      expect(check).toHaveBeenCalledOnce();
      expect(s.state.snapshots.get(id)).toEqual(cp);
      expect(s.state.ops.size).toBe(0);
    });
    expect(await inventory(o)).toEqual(original);
  });
});

it('Q4 separates automation grants, request identities and dispatch permits before asking for a decision', async () => {
  await nativeStore(async (o) => {
    const action = {
      command: 'capture run' as const,
      project: 'checkout' as const,
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      retries: 1,
      shard: 'single',
    };
    const p = await proposeChange(o, action, randomUUID());
    const collision = await proposeChange(o, change, randomUUID());
    const initial = await inventory(o);
    // Insert a signed but unusable test record under the other operation ID.
    // No key proof, descriptor or authorization is created.
    const row = {
      kind: 'grant' as const,
      id: collision.id,
      digest: p.digest,
      command: p.action.command,
      project: p.project,
      principal: p.principal,
      scope: p.scope,
      created: p.created,
      expires: p.expires,
      proof: sha('unused'),
      state: 'revoked' as const,
    };
    await access(o, true, async (s) => transaction(s.db, () => put(s, row)));
    const expected = { ...initial, records: [row] };
    expect(await inventory(o)).toEqual(expected);
    const signal = new AbortController().signal;
    const decide = vi.fn(async () => false);
    const blocked = vi.fn(() => {
      throw Error('unexpected entry');
    });
    const permit = { digest: p.digest, start: blocked, effect: blocked };
    const invoke = (r: Run) => perform(o, p, r, blocked, blocked, permit);
    await expect(invoke({ signal, grant: row.id })).rejects.toMatchObject({ reason: 'conflict' });
    await expect(invoke({ signal, decide })).rejects.toMatchObject({ reason: 'conflict' });
    await expect(run(o, collision, { signal, decide })).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(decide).not.toHaveBeenCalled();
    expect(blocked).not.toHaveBeenCalled();
    expect(await inventory(o)).toEqual(expected);
  });
});

it('Q6 rechecks a still present resource after an interrupted removal and never restarts a stopped service', async () => {
  for (const cut of ['app', 'db', 'volume'] as const) {
    await nativeStore(async (o) => {
      const capture = await publishFixture(o, 'retire-' + cut);
      await inspectModel(async (ctx) => {
        const { w, db, app, vol } = ctx;
        const { running, ids, volumes, removed, stopped } = lifecycle(ctx);
        w.capture = capture;
        w.manifest = await access(o, false, async (s) => s.state.captures.get(capture)!.manifest);
        running.clear();
        app.State.Running = false;
        db.State.Running = false;
        w.phase = 'removing';
        w.deleting = true;
        w.action = 'recover';
        w.detach = cut;
        w.volumeCleared = cut !== 'app';
        if (cut !== 'app') {
          ids.delete(app.Id);
          w.app = '';
        }
        if (cut === 'volume') {
          ids.delete(db.Id);
          w.db = '';
        }
        const prior = await inventory(o);
        const desired = [app.Id, db.Id, vol.Name].slice(['app', 'db', 'volume'].indexOf(cut));
        // A remaining volume needs both a cleared database and a valid ownership seal.
        if (cut === 'volume') {
          for (const patch of [{ sealed: false }, { volumeCleared: false }]) {
            await access(o, true, async (s) => {
              await expect(removeResources(s, { ...w, ...patch })).rejects.toMatchObject({
                issue: 'ownership',
              });
            });
            expect(await inventory(o)).toEqual(prior);
            expect(removed).toEqual([]);
          }
        }
        const result = await access(o, true, async (s) =>
          runRestore(s, w, undefined, new AbortController().signal, performance.now()),
        );
        expect(result).toMatchObject({
          phase: 'removed',
          result: 'complete',
          reason: null,
          ready: false,
          persistent: false,
        });
        expect(removed).toEqual(desired);
        expect(stopped).toEqual([]);
        expect(ids.size + volumes.size).toBe(0);
        const after = await access(o, false, async (s) => {
          await verifyCapture(s, s.state.captures.get(capture)!);
          return s.state.work.get(w.copy);
        });
        expect(after).toMatchObject({
          owner: w.owner,
          operation: w.operation,
          phase: 'removed',
          intent: 'receipt',
          detach: null,
          volumeStamp: '',
          app: '',
          db: '',
        });
      }, true);
    });
  }
});

it('Q4 rejects invalid SDK settings and mismatched command scopes before asking for credentials or approval', async () => {
  await nativeStore(async (o) => {
    const original = await inventory(o);
    for (const invalid of [
      { provider: 'unknown', home: o.home },
      { provider: 'headless', home: 42 },
      { provider: 'headless', home: o.home + '\u0000' },
    ]) {
      const service = openService(invalid as unknown as LocalOptions);
      try {
        expect(await service.initialize()).toMatchObject({
          exit: 2,
          status: 'blocked',
          problem: { reason: 'usage' },
          data: null,
        });
      } finally {
        service.close();
      }
    }
    const p = await proposeChange(o, change, randomUUID());
    const service = openService({ home: o.home, provider: 'headless' });
    const decide = vi.fn(async () => false);
    try {
      for (const scope of ['capture', 'env'] as const) {
        const response = await service.apply(p, { decide }, scope);
        expect(response).toMatchObject({
          command: change.command,
          requestId: p.id,
          status: 'blocked',
          problem: { reason: 'denied' },
        });
      }
      const different = randomUUID();
      const action = {
        command: 'capture run' as const,
        project: 'checkout' as const,
        revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        retries: 1,
        shard: 'single',
      };
      const approved = await proposeChange(o, action, randomUUID());
      expect(
        await service.apply(approved, { requestId: different, decide }, 'capture'),
      ).toMatchObject({
        requestId: approved.id,
        status: 'conflict',
        problem: { reason: 'conflict' },
      });
      expect(decide).not.toHaveBeenCalled();
      const actual = sampleCapture.previewCapture;
      const preview = vi
        .spyOn(sampleCapture, 'previewCapture')
        .mockImplementationOnce(async (options) => ({
          ...(await actual(options)),
          home: join(o.home, 'foreign'),
        }));
      try {
        await expect(proposeChange(o, action, randomUUID())).rejects.toMatchObject({
          reason: 'denied',
        });
      } finally {
        preview.mockRestore();
      }
      // The qualification job is deliberately outside the historic CI capture allowlist.
      await expect(
        proposeChange(o, { ...action, command: 'ci run' }, randomUUID()),
      ).rejects.toMatchObject({ reason: 'origin' });
    } finally {
      service.close();
    }
    expect(await inventory(o)).toEqual(original);
  });
}, 20000);
it('Q4 rejects signed out-of-range cursors and malformed input without changing the selected page', async () => {
  await nativeStore(async (o) => {
    const before = await inventory(o);
    await access(o, false, async (s) => {
      const rows = ['a', 'b'];
      const read = (cursor?: string) =>
        readPage(s, rows, 'samples', { limit: 1, ...(cursor === undefined ? {} : { cursor }) });
      const first = read();
      const raw = Buffer.from(first.next!.split('.')[0]!, 'base64url').toString().split('/');
      raw[4] = '3';
      const bytes = Buffer.from(raw.join('/'));
      const crossed = bytes.toString('base64url') + '.' + signature(s.ring.ledger.private, bytes);
      for (const value of [crossed, 'x'.repeat(513), 123 as unknown as string]) {
        expect(() => read(value)).toThrow(/^cursor$/);
      }
      expect(read(first.next!).items).toEqual(['b']);
    });
    expect(await inventory(o)).toEqual(before);
  });
});
it('Q4 never counts a directory or a replacement file as owned output after the original name disappeared', async () => {
  await exchangeFixture((s) => {
    const dir = s.root + '.exchange';
    mkdirSync(dir, { mode: 0o700 });
    append(s, { type: 'exchange', directory: directory(s.root) });
    const { src, id, target } = staged(s, 'review.freezeci');
    const t = s.state.transfers.get(id)!;
    const held = src + '.held';
    const original = s.state.hash;
    renameSync(src, held);
    const verify = () => {
      expect(externalStage(s.root, s.state, t)).toBe(0);
      expect(() => recovery(s, id, true)).toThrow(/^ownership$/);
      expect(s.state.hash).toBe(original);
      expect(readFileSync(held, 'utf8')).toBe('synthetic');
    };
    mkdirSync(target, { mode: 0o700 });
    verify();
    rmdirSync(target);
    writeFileSync(target, 'replacement', { mode: 0o600, flag: 'wx' });
    verify();
    expect(readFileSync(target, 'utf8')).toBe('replacement');
    renameSync(held, src);
    expect(recovery(s, id, true)).toMatchObject({
      state: 'aborted',
      externalCollisionPreserved: true,
      reclaimed: 9,
    });
    expect(readFileSync(target, 'utf8')).toBe('replacement');
    unlinkSync(target);
  });
});
