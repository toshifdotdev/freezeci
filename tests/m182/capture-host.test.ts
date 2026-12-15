import type * as ChildProcess from 'node:child_process';
import { execFileSync, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it, expect, vi } from 'vitest';
import { initialize } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { drift } from '../../packages/storage-local/src/catalog.ts';
import { sha } from '../../packages/storage-local/src/keys.ts';
import { issuer } from '../../packages/storage-local/src/capture/reserve.ts';
import { supervise } from '../../packages/storage-local/src/capture/host.ts';
import * as engine from '../../packages/storage-local/src/capture/process.ts';
import * as publishing from '../../packages/storage-local/src/capture/finalize.ts';
import * as archive from '../../packages/storage-local/src/capture/archive.ts';
import * as compose from '../../packages/storage-local/src/capture/compose.ts';
import { reviewTarget } from '../../packages/storage-local/src/capture/profile.ts';
import { model, prepared, project } from './source-fixture.ts';

// Replace the Playwright peer with a real bounded child speaking the local
// protocol. No production browser, Docker endpoint or evidence leaves the job.
const peer = vi.hoisted(() => ({ dir: '', scenario: '', runs: 0 }));
vi.mock('node:child_process', async (load) => {
  const os = await load<typeof ChildProcess>();
  return {
    ...os,
    spawn(file: string, args: string[], options: SpawnOptions) {
      if (file === 'git') return os.spawn(file, args, options);
      if (
        file !== process.execPath ||
        args.join(' ') !==
          'node_modules/@playwright/test/cli.js test --config playwright/live/config.ts' ||
        !peer.dir ||
        options.env?.FZ_SOCKET !== join(peer.dir, 'capture.sock') ||
        ++peer.runs !== 1
      )
        throw Error('unexpected child');
      return os.spawn(
        file,
        ['--experimental-strip-types', resolve('tests/m182/reporter-child.ts'), peer.scenario],
        {
          stdio: 'ignore',
          detached: true,
          cwd: peer.dir,
          env: { FZ_SOCKET: options.env.FZ_SOCKET, FZ_SELECTOR: options.env.FZ_SELECTOR },
          timeout: 15000,
          killSignal: 'SIGKILL',
        },
      );
    },
  };
});
async function enrollment() {
  const e = await reviewTarget({
    project: 'checkout',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    mode: 'local',
    shard: 'single',
    retries: 1,
    omitComparison: true,
  });
  expect(e.policy.capture.retryComparison).toBe(false);
  return e;
}
type Scenario =
  | 'oversize'
  | 'orphan'
  | 'denied'
  | 'passed'
  | 'missing'
  | 'interrupt'
  | 'mismatch'
  | 'collision'
  | 'cleanup'
  | 'disabled'
  | 'blocked';
function daemon(scenario: Scenario) {
  const leases = vi.spyOn(compose, 'lease');
  const containers = new Set<string>();
  const networks = new Set<string>();
  const volumes = new Set<string>();
  const submitted: string[] = [],
    deleted: string[] = [],
    started: string[] = [];
  const foreign = sha('other');
  let cleanup = 0,
    unexpected = false;
  function reject(): never {
    unexpected = true;
    throw Error('unexpected daemon access');
  }
  function inventory() {
    const result = leases.mock.results[0];
    if (result?.type !== 'return' || leases.mock.calls.length !== 1) return reject();
    const l = result.value;
    return { l, ...model(l) };
  }
  vi.spyOn(engine, 'inspect').mockImplementation(async (kind, id) => {
    const { l, net, vol, db, app } = inventory();
    if (kind === 'container') {
      if (id === foreign) return { Config: { Labels: {} } };
      for (const [service, item] of [
        [l.app, app],
        [l.db, db],
      ] as const)
        if ((id === item.Id || id === l.project + '-' + service + '-1') && containers.has(item.Id))
          return item;
    }
    if (kind === 'network' && networks.has(id))
      return { ...net, Containers: Object.fromEntries([...containers].map((name) => [name, {}])) };
    if (kind === 'volume' && volumes.has(id)) return vol;
    return reject();
  });
  vi.spyOn(engine, 'docker').mockImplementation(async (args, input) => {
    const { l, db, app, net, vol } = inventory();
    const kind = args[0];
    const names =
      kind === 'container'
        ? containers
        : kind === 'network'
          ? networks
          : kind === 'volume'
            ? volumes
            : null;
    if (names && args[1] === 'ls' && args.includes('label=' + project + '=' + l.project)) {
      if (scenario === 'collision' && kind === 'container') return foreign;
      return Array.from(names).join('\n');
    }
    if (names && args[1] === 'rm') {
      const name = args.at(-1)!;
      if (!names.delete(name)) return reject();
      deleted.push(name);
      return name;
    }
    if (kind === 'compose' && args[2] === l.project && args.includes('up')) {
      const name = args.at(-1)!;
      if (name !== l.db && name !== l.app) return reject();
      started.push(name);
      containers.add(name === l.db ? db.Id : app.Id);
      networks.add(net.Name);
      volumes.add(vol.Name);
      return '';
    }
    if (kind === 'exec' && args[1] === app.Id && args[2] === 'node') {
      submitted.push(app.Id);
      return '<main>sample</main>';
    }
    if (
      kind === 'exec' &&
      args[1] === db.Id &&
      ['pg_dump', 'pg_restore'].includes(args[2]!) &&
      args[3] === '--version'
    )
      return '17.11';
    if (kind === 'exec' && args[2] === db.Id && args.includes('psql')) {
      if (input?.startsWith('show server_version')) return '17.11';
      if (input?.startsWith('select current_database()')) return 'sample|UTF8|C|1';
      if (input?.startsWith('REVOKE ALL ON SCHEMA')) return '';
      if (input?.startsWith('SET search_path')) return 'structure';
      if (input?.startsWith('BEGIN; LOCK TABLE public.lease') && input.includes(l.owner)) {
        cleanup++;
        return scenario === 'cleanup' ? 'f' : 't';
      }
    }
    return reject();
  });
  return () => {
    expect(unexpected).toBe(false);
    expect(containers.size + networks.size + volumes.size).toBe(0);
    if (scenario === 'oversize' || scenario === 'orphan' || scenario === 'collision') {
      expect(leases.mock.calls.length).toBe(scenario === 'collision' ? 1 : 0);
      expect([...started, ...submitted, ...deleted]).toEqual([]);
      expect(cleanup).toBe(0);
      return;
    }
    const { l, db, app, net, vol } = inventory();
    expect(started).toEqual([l.db, l.app]);
    expect(submitted).toEqual([app.Id]);
    expect(cleanup).toBe(scenario === 'missing' ? 0 : 1);
    expect(deleted).toEqual([db.Id, app.Id, net.Name, vol.Name]);
  };
}

async function exercise(e: Awaited<ReturnType<typeof enrollment>>, scenario: Scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'fz9-'));
  try {
    Object.assign(peer, { dir, scenario, runs: 0 });
    const store = { home: join(dir, 'vault'), provider: 'disposable' as const };
    await initialize(store, async (v) => v.home === store.home && v.provider === store.provider);
    vi.spyOn(archive, 'prepare').mockResolvedValue(prepared());
    const finalize = vi
      .spyOn(publishing, 'finalize')
      .mockRejectedValue(Error('unexpected publication'));
    const confirm = daemon(scenario);
    const disabled =
      scenario === 'disabled' ||
      scenario === 'blocked' ||
      scenario === 'orphan' ||
      scenario === 'oversize';
    const result = await access(store, true, async (s) => {
      const context = disabled
        ? undefined
        : {
            s,
            producer: {
              library: scenario === 'denied' ? randomUUID() : s.id,
              signer: s.ring.signer.id,
              key: issuer(),
              approval: sha(e.profileDigest),
              expires: Date.now() + 60000,
            },
          };
      return supervise(
        e,
        dir,
        new AbortController().signal,
        context,
        scenario === 'blocked' ? 'catalog' : undefined,
      );
    });
    expect(finalize.mock.calls.length).toBe(0);
    expect(result.child).toEqual({ kind: 'exit', code: 17 });
    expect(peer.runs).toBe(1);
    expect(existsSync(join(dir, 'capture.sock'))).toBe(false);
    confirm();
    expect(result.physical).toBe(0);
    await access(store, false, async (s) => {
      expect(s.state.captures.size + s.state.transfers.size).toBe(0);
      expect(drift(s.root, s.state)).toBe('ok');
      const ops = [...s.state.ops.values()];
      if (disabled || scenario === 'denied') expect(ops).toHaveLength(0);
      else {
        expect(ops).toHaveLength(1);
        expect(ops[0]!.status).toBe('aborted');
        expect(ops[0]!.action).toBe('publish');
        expect(ops[0]!.request.target).toBe(result.attempts[0]!.id);
      }
    });
    return result;
  } finally {
    peer.dir = '';
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}

it('Q8 keeps child exit separate from missing, oversized, skipped and unjoined reporter input', async () => {
  const e = await enrollment();
  const oversize = await exercise(e, 'oversize');
  expect(oversize.attempts).toEqual([]);
  expect(oversize.observations).toEqual([]);
  expect(oversize.issues).toEqual(['framework']);
  const alone = await exercise(e, 'orphan');
  expect(alone.attempts).toEqual([]);
  expect(alone.observations).toEqual([
    { retry: 0, status: 'skipped', capture: 'skipped' },
    { retry: 1, status: 'failed', capture: 'unjoined' },
  ]);
  expect(alone.issues).toEqual(['reporter']);
});

it('Q8 preserves observed outcomes across capture refusal, disabled storage and an unconfirmed source cleanup', async () => {
  const e = await enrollment();
  for (const [scenario, status, capture, issues] of [
    ['disabled', 'failed', 'disabled', []],
    ['blocked', 'passed', 'catalog', ['catalog']],
    ['denied', 'failed', 'denied', ['denied']],
    ['passed', 'passed', 'skipped', []],
    ['interrupt', 'interrupted', 'unjoined', []],
    ['cleanup', 'passed', 'skipped', ['cleanup']],
  ] as const) {
    const result = await exercise(e, scenario);
    expect(result.issues, scenario).toEqual(issues);
    expect(result.next).toBe(
      issues.length ? 'review-incomplete-attempts' : 'inspect-original-and-retry-separately',
    );
    expect(result.attempts).toMatchObject([
      {
        retry: 0,
        worker: 1,
        status,
        expected: 'passed',
        capture,
        cleanup: scenario === 'cleanup' ? 'failed' : 'succeeded',
        disposal: 'verified',
        record: null,
      },
    ]);
  }
});
it('Q6 aborts reserved captures on lease collision, lost callbacks, competing reports and stale operation handles', async () => {
  const e = await enrollment();
  for (const [scenario, disposal, issues] of [
    ['collision', 'unconfirmed', ['ownership', 'cleanup', 'reporter']],
    ['missing', 'verified', ['reporter']],
    ['mismatch', 'verified', ['identity', 'boundary', 'conflict']],
  ] as const) {
    const result = await exercise(e, scenario);
    expect(result.issues, scenario).toEqual(issues);
    const conflict = scenario === 'mismatch';
    expect(result.attempts).toMatchObject([
      {
        capture: conflict ? 'conflict' : 'reporter',
        status: conflict ? 'failed' : 'unknown',
        expected: conflict ? 'passed' : 'unknown',
        cleanup: conflict ? 'succeeded' : 'unknown',
        disposal,
        record: null,
      },
    ]);
    expect(result.next).toBe('review-incomplete-attempts');
  }
});

it('Q8 releases a cancelled capture before creating a socket, browser peer or database lease', async () => {
  const e = await enrollment(),
    dir = mkdtempSync(join(tmpdir(), 'fz9-'));
  try {
    Object.assign(peer, { dir, scenario: 'cancel', runs: 0 });
    const prepare = vi.spyOn(archive, 'prepare').mockResolvedValue(prepared());
    const lease = vi.spyOn(compose, 'lease');
    await expect(supervise(e, dir, AbortSignal.abort())).rejects.toMatchObject({
      reason: 'aborted',
    });
    expect(prepare.mock.calls.length).toBe(1);
    expect(lease.mock.calls.length).toBe(0);
    expect(peer.runs).toBe(0);
    expect(existsSync(join(dir, 'capture.sock'))).toBe(false);
  } finally {
    peer.dir = '';
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
});
