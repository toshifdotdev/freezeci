import * as age from '../../packages/storage-local/src/exchange/age.ts';
import * as operations from '../../packages/storage-local/src/exchange/operations.ts';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { canonical, type Envelope } from '@freezeci/contracts/v1';
import {
  CaptureError as PackagedCapture,
  StorageError as PackagedError,
} from '@freezeci/storage-local';
import { failure } from '../../packages/local/src/outcomes.ts';
import { initialize } from '../../packages/storage-local/src/index.ts';
import * as samples from '../../packages/storage-local/src/capture/sample.ts';
import * as host from '../../packages/storage-local/src/capture/host.ts';
import { CaptureError } from '../../packages/storage-local/src/capture/process.ts';
import { StorageError } from '../../packages/storage-local/src/errors.ts';
import { sha, signature } from '../../packages/storage-local/src/keys.ts';
import { defaults } from '../../packages/storage-local/src/model.ts';
import { drift } from '../../packages/storage-local/src/catalog.ts';
import { transaction } from '../../packages/storage-local/src/database.ts';
import {
  access,
  perform,
  proposeChange,
  validate,
  type Store,
} from '../../packages/storage-local/src/developer/plans.ts';
import { events } from '../../packages/storage-local/src/developer/views.ts';
import * as records from '../../packages/storage-local/src/developer/records.ts';

async function isolated(fn: (o: Store) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'fz-approval-'));
  try {
    const o = { provider: 'disposable' as const, home: join(root, 'vault') };
    await initialize(o, async (v) => v.home === o.home && v.provider === o.provider);
    await fn(o);
  } finally {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}
const limits = { command: 'storage limits' as const, limits: { ...defaults, days: 12 } };
const inventory = (o: Store) =>
  access(o, false, async (s) => ({
    head: s.state.hash,
    claims: s.state.ops.size,
    limits: s.state.limits,
    captures: s.state.captures.size,
    catalog: drift(s.root, s.state),
  }));
function applyPlan(o: Store, p: Envelope, decide = vi.fn(async () => true)) {
  return perform(
    o,
    p,
    { signal: new AbortController().signal, decide },
    () => {
      throw Error('unexpected native success');
    },
    (error) =>
      failure(
        p.action.command,
        p.id,
        error instanceof CaptureError
          ? new PackagedCapture(error.reason)
          : error instanceof StorageError
            ? new PackagedError(error.reason)
            : error,
        true,
      ),
  );
}

it('Q4 checks each capture authority field at the producer decision and records refusal before supervision', async () => {
  await isolated(async (o) => {
    const before = await inventory(o);
    const p = await proposeChange(
      o,
      {
        command: 'capture run',
        project: 'checkout',
        revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        retries: 1,
        shard: 'single',
      },
      randomUUID(),
    );
    const supervisor = vi
      .spyOn(host, 'supervise')
      .mockRejectedValue(Error('unexpected supervisor'));
    const capture = samples.captureSelected;
    const decisions: boolean[] = [];
    // Deliver the actual producer review, then vary one field at a time.
    // This harness always refuses to continue into application execution.
    vi.spyOn(samples, 'captureSelected').mockImplementation((input, approve, signal, id, issued) =>
      capture(
        input,
        async (review) => {
          decisions.push(await approve(review));
          for (const patch of [
            { enabled: false },
            { principal: randomUUID() },
            { library: randomUUID() },
            { head: sha('different') },
            { epoch: 0 },
            { signer: sha('another') },
            { profile: sha('profile') },
            { policy: sha('policy') },
            { execution: randomUUID() },
          ])
            decisions.push(await approve({ ...review, ...patch }));
          const clock = vi.spyOn(Date, 'now').mockReturnValue(review.expires);
          try {
            decisions.push(await approve(review));
          } finally {
            clock.mockRestore();
          }
          decisions.push(await approve(review));
          return false;
        },
        signal,
        id,
        issued,
      ),
    );
    const r = await applyPlan(o, p);
    expect(decisions).toEqual([true, ...Array<boolean>(10).fill(false), true]);
    expect(supervisor.mock.calls.length).toBe(0);
    expect(r).toMatchObject({
      requestId: p.id,
      ok: false,
      exit: 3,
      problem: { reason: 'approval' },
    });
    const receipt = await events(o, p.id);
    expect(receipt.events.map((x) => x.stage)).toEqual(['authorized', 'capture', 'finished']);
    expect(receipt.result).toEqual(r);
    const again = vi.fn(async () => true);
    await expect(applyPlan(o, p, again)).rejects.toMatchObject({ reason: 'replayed' });
    expect(again.mock.calls.length + supervisor.mock.calls.length).toBe(0);
    expect(await inventory(o)).toEqual(before);
  });
});
it('Q4 refuses authenticated but inconsistent projected details or project after independent planning', async () => {
  await isolated(async (o) => {
    const before = await inventory(o);
    const p = await proposeChange(o, limits, randomUUID());
    const variations = await access(o, false, async (s) => {
      const { signature: seal, digest, ...body } = p;
      expect(seal.length).toBe(128);
      expect(digest).toBe(sha(canonical(body)));
      return [
        { ...body, project: randomUUID() },
        { ...body, details: { ...body.details, digest: sha('crossed') } },
      ].map((value) => {
        const hash = sha(canonical(value));
        const next = {
          ...value,
          digest: hash,
          signature: signature(s.ring.ledger.private, Buffer.from('freezeci.local-plan/1/' + hash)),
        };
        validate(s, next);
        return next;
      });
    });
    for (const candidate of variations) {
      const decide = vi.fn(async () => true);
      await expect(applyPlan(o, candidate, decide)).rejects.toMatchObject({ reason: 'conflict' });
      expect(decide.mock.calls.length).toBe(1);
      await expect(events(o, p.id)).rejects.toMatchObject({ reason: 'unavailable' });
      expect(await inventory(o)).toEqual(before);
    }
  });
});
it('Q8 observes cancellation written between start and notification and refuses replay with a crossed journal identity', async () => {
  await isolated(async (o) => {
    const before = await inventory(o);
    const p = await proposeChange(o, limits, randomUUID());
    const begin = records.start;
    const start = vi.spyOn(records, 'start').mockImplementationOnce((s, plan, grant, permit) => {
      begin(s, plan, grant, permit);
      records.mark(s, plan.id, 'cancel', plan.digest, () => {});
    });
    const r = await applyPlan(o, p);
    expect(start.mock.calls.length).toBe(1);
    expect(r).toMatchObject({
      requestId: p.id,
      ok: false,
      status: 'cancelled',
      exit: 130,
      problem: { reason: 'cancelled' },
    });
    const receipt = await events(o, p.id);
    expect(receipt.result).toEqual(r);
    expect(receipt.events.map((x) => x.stage)).toEqual(['authorized', 'finished']);
    const row = await access(o, false, async (s) => records.get(s, p.id));
    if (row?.kind !== 'operation' || !row.cancel) throw Error('cancel missing');
    const write = (v: records.Activity) =>
      access(o, true, async (s) => transaction(s.db, () => records.put(s, v)));
    const decide = vi.fn(async () => true);
    for (const patch of [{ command: 'pin' }, { digest: sha('unrelated') }] as const) {
      await write({ ...row, ...patch });
      try {
        await expect(applyPlan(o, p, decide)).rejects.toMatchObject({ reason: 'conflict' });
      } finally {
        await write(row);
      }
      expect(await events(o, p.id)).toMatchObject({ result: r, events: receipt.events });
    }
    await expect(applyPlan(o, p, decide)).rejects.toMatchObject({ reason: 'replayed' });
    expect(decide.mock.calls.length).toBe(0);
    expect(await inventory(o)).toEqual(before);
  });
});
it('Q8 requires a fresh operation identity before exchange setup and again at the write boundary', async () => {
  await isolated(async (o) => {
    const base = await inventory(o);
    const blocked = vi.spyOn(age, 'initialize').mockImplementation(() => {
      throw Error('unexpected key setup');
    });
    const action = { command: 'exchange init' } as const;
    const abort = new AbortController();
    abort.abort();
    await expect(proposeChange(o, action, randomUUID(), abort.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    for (const boundary of [false, true]) {
      for (const fault of [
        'missing',
        'crossed',
        'cancel',
        ...(boundary ? ['signal', 'deadline'] : []),
      ]) {
        const p = await proposeChange(o, action, randomUUID());
        const controller = new AbortController();
        const save = records.start,
          read = records.get,
          real = operations.exchange;
        let initial: Parameters<typeof read>[0] | undefined;
        const start = vi.spyOn(records, 'start').mockImplementation((s, ...rest) => {
          save(s, ...rest);
          initial = s;
        });
        let inExchange = false;
        let triggered = 0,
          reads = 0;
        // Simulate a changed view in the *second* session only. The signed
        // record in the owner session must retain the observed refusal.
        const observe = vi.spyOn(records, 'get').mockImplementation((s, id) => {
          const row = read(s, id);
          if (
            !initial ||
            s === initial ||
            id !== p.id ||
            row?.kind !== 'operation' ||
            boundary !== inExchange
          )
            return row;
          reads++;
          if (triggered) return row;
          if (fault === 'signal' && reads === 1) return row;
          triggered++;
          if (fault === 'missing') return undefined;
          if (fault === 'crossed') return { ...row, digest: sha('changed') };
          if (fault === 'cancel') return { ...row, cancel: true };
          if (fault === 'signal') controller.abort();
          return row;
        });
        const clock = Date.now;
        const execute = vi.spyOn(operations, 'exchange').mockImplementation(async (...args) => {
          inExchange = true;
          const time =
            fault === 'deadline' ? vi.spyOn(Date, 'now').mockReturnValue(p.expires) : null;
          if (time) triggered++;
          try {
            return await real(...args);
          } finally {
            time?.mockRestore();
            inExchange = false;
          }
        });
        const result = await perform(
          o,
          p,
          { signal: controller.signal, decide: async (v) => v.digest === p.digest },
          () => {
            throw Error('unexpected success');
          },
          (err) =>
            failure(
              p.action.command,
              p.id,
              err instanceof StorageError ? new PackagedError(err.reason) : err,
              true,
            ),
        );
        expect(Date.now).toBe(clock);
        expect(triggered, fault).toBe(1);
        expect(reads).toBe(fault === 'signal' ? 2 : fault === 'deadline' ? 0 : 1);
        expect(start.mock.calls.length).toBe(1);
        expect(execute.mock.calls.length).toBe(Number(boundary));
        expect(blocked.mock.calls.length).toBe(0);
        expect(result).toMatchObject({
          ok: false,
          requestId: p.id,
          problem: { reason: fault === 'deadline' ? 'expired' : 'cancelled' },
        });
        start.mockRestore();
        execute.mockRestore();
        observe.mockRestore();
        const page = await events(o, p.id);
        expect(page.result).toEqual(result);
        expect(page.events.map((v) => v.stage)).toEqual(['authorized', 'finished']);
        await expect(applyPlan(o, p)).rejects.toMatchObject({ reason: 'replayed' });
        expect(await inventory(o)).toEqual(base);
        expect(existsSync(o.home + '.exchange')).toBe(false);
      }
    }
  });
});
