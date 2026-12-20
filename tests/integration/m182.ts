import { request as localRequest } from 'node:http';
import { build, signer } from '../m182/fixture.ts';
import { pairedWorkflow } from '../../ci/paired-workflow.mts';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createConnection } from 'node:net';
import { chromium, expect, type Page } from '@playwright/test';
import { workspaceTimings } from './m183-paint.ts';
import { dropAccepted } from '../browser/m182-drop.ts';
import { Id, Response } from '@freezeci/contracts/v1';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { library, openDispatch } from '@freezeci/storage-local';
import { failure, success } from '@freezeci/local';
import type * as InstalledSdk from '@freezeci/sdk';
import { projects } from '../../packages/storage-local/dist/restore/profiles.js';

const env = process.env;
assert(
  env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA &&
    env.FREEZECI_M182_LIVE === 'true' &&
    env.FREEZECI_M182_TIER === 'live' &&
    env.GITHUB_REPOSITORY_ID === '1494777878' &&
    pairedWorkflow(env.GITHUB_WORKFLOW_REF),
);
const [home, project, target, install, other, active] = process.argv.slice(2);
const activeCopy = other === '--active-copy' ? Id.parse(active) : undefined;
assert.equal(process.argv.length, activeCopy ? 8 : other ? 7 : 6);
assert(
  home &&
    project &&
    target &&
    install &&
    (project === 'checkout' || project === 'reservation') &&
    Id.safeParse(target).success,
);
assert.equal(install, realpathSync(process.cwd()));
const librarySdk = realpathSync(
  createRequire(join(install, 'package.json')).resolve('@freezeci/sdk'),
);
assert(librarySdk.startsWith(install + '/node_modules/@freezeci/sdk/dist/'));
const { openLocal, unwrap }: typeof InstalledSdk = await import(pathToFileURL(librarySdk).href);
const options = { home, provider: 'secret-service' as const };
const id = target;
const profile = project as 'checkout' | 'reservation';
const cli = join(install, 'node_modules/@freezeci/cli/dist/main.js');
const bin = JSON.parse(
  readFileSync(join(install, 'node_modules/@freezeci/cli/package.json'), 'utf8'),
).bin.freezeci;
assert.equal(realpathSync(join(install, 'node_modules/@freezeci/cli', bin)), cli);
const sdk = openLocal(options);
const lib = library(options);
const reads = await openDispatch(
  options,
  { project: profile, capture: id },
  {
    success: (request, data) => success('pin', request, data, 'complete'),
    failure: (request, e) => failure('pin', request, e, true),
  },
);
const fresh = async () => {
  const item = (await lib.list()).find((i) => i.id === id);
  assert(item);
  return item;
};
const initial = await fresh();
const baseline = await lib.list();
const owner = (
  await reads.prepare({ session: crypto.randomUUID(), subject: null, action: 'pin', sequence: 0 })
).challenge.owner;
const installRoot = realpathSync(process.cwd());
assert(!initial.pinned);
const approvedProject = projects[profile].definition.projectId;
const safeEnvironment = {
  LANG: 'C.UTF-8',
  PATH: '/usr/bin:/bin',
  HOME: env.HOME,
  XDG_RUNTIME_DIR: env.XDG_RUNTIME_DIR,
  XDG_DATA_HOME: env.XDG_DATA_HOME,
  DBUS_SESSION_BUS_ADDRESS: env.DBUS_SESSION_BUS_ADDRESS,
};
const stats: number[][] = [];
const boot: number[] = [],
  pairTime: number[] = [],
  accessTime: number[] = [];
async function disposed(origin: string) {
  const port = Number(new URL(origin).port);
  const result = await new Promise<string | undefined>((resolve) => {
    const s = createConnection(port, '127.0.0.1');
    s.once('error', (e) => resolve((e as NodeJS.ErrnoException).code));
    s.once('connect', () => {
      s.destroy();
      resolve('listening');
    });
    s.setTimeout(1000, () => s.destroy(Error('timeout')));
  });
  assert.equal(result, 'ECONNREFUSED');
}
type Probe = 'before' | 'after' | 'controlBefore' | 'controlAfter';
type HistoryAccess = boolean | 'decline-restore' | 'recover-restore' | 'edit-draft';
async function terminal(probe?: Probe, selection = id, history: HistoryAccess = false) {
  if (history === 'edit-draft') assert(activeCopy);
  const command = [
    process.execPath,
    cli,
    'ui',
    '--home',
    options.home,
    '--capture',
    Id.parse(selection),
    '--project',
    profile,
    ...(activeCopy
      ? ['--project-history', '--working-copies', '--storage-summary']
      : history
        ? ['--project-history', '--machine-summary', '--organize']
        : []),
    ...(history === 'edit-draft' ? ['--review-database', '--edit-database'] : []),
    ...(history === 'decline-restore' || history === 'recover-restore'
      ? ['--working-copies', '--review-restore']
      : []),
  ];
  assert(command.every((value) => /^[a-zA-Z0-9/@._-]+$/.test(value)));

  const begin = performance.now();
  const proc = spawn('/usr/bin/script', ['-qefc', 'exec ' + command.join(' '), '/dev/null'], {
    stdio: 'pipe',
    env: safeEnvironment,
  });
  let text = '',
    closed = false,
    overflow = false;
  const exit = new Promise<number | null>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', (v) => {
      closed = true;
      resolve(v);
    });
  });
  proc.stdin.on('error', () => {});
  proc.stderr.resume();
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (data: string) => {
    if (overflow) return;
    text += data;
    if (text.length > 32768) {
      overflow = true;
      text = '';
      proc.kill('SIGTERM');
    }
  });
  async function take(expression: RegExp) {
    const deadline = performance.now() + 15000;
    while (!closed && !overflow && performance.now() < deadline) {
      const found = text.match(expression);
      if (found) {
        text = text.slice(found.index! + found[0].length);
        return found;
      }
      await delay(20);
    }
    throw Error('Expected terminal transition missing');
  }
  function write(s: string) {
    assert(!closed && !overflow);
    proc.stdin.write(s + '\n');
  }
  let origin = '';
  try {
    origin = (await take(/Local address (http:\/\/127\.0\.0\.1:[0-9]+)\r?\n/))[1]!;
    const code = (await take(/Pairing code ([a-f0-9]{32}) /))[1]!;
    if (!probe) boot.push(Math.ceil(performance.now() - begin));
    const kids = readFileSync('/proc/' + proc.pid + '/task/' + proc.pid + '/children', 'utf8')
      .trim()
      .split(/\s+/);
    assert.equal(kids.length, 1);
    const pid = Number(kids[0]);
    function identity() {
      assert(Number.isSafeInteger(pid) && pid > 1 && !closed);
      const actual = readFileSync('/proc/' + pid + '/cmdline', 'utf8')
        .split('\0')
        .slice(0, -1);
      assert.deepEqual(actual, command);
    }
    identity();
    // Diagnostic hosts are owned foreground children, never arbitrary PIDs.
    function resident() {
      const owned = () => {
        identity();
        assert.equal(
          readFileSync('/proc/' + proc.pid + '/task/' + proc.pid + '/children', 'utf8').trim(),
          String(pid),
        );
      };
      owned();
      const status = readFileSync('/proc/' + pid + '/status', 'utf8');
      owned();
      const bytes = (name: 'RssAnon' | 'RssFile') => {
        const rows = status.split('\n').filter((line) => line.startsWith(name + ':'));
        assert.equal(rows.length, 1);
        const value = /^Rss(?:Anon|File):\s+(\d{1,9}) kB$/.exec(rows[0]!);
        assert(value);
        return Number(value[1]) * 1024;
      };
      return [bytes('RssAnon'), bytes('RssFile')];
    }
    const samples: number[][] = [];
    async function sample() {
      write('memory');
      const fields = await take(/Memory (\d+) (\d+) (\d+) (\d+)\r?\n/);
      const children = readFileSync('/proc/' + pid + '/task/' + pid + '/children', 'utf8').trim();
      const values = [...fields.slice(1).map(Number), children ? children.split(/\s+/).length : 0];
      if (!probe) stats.push(values);
      else {
        const row = [...values, ...resident()];
        assert(row.every((n) => Number.isSafeInteger(n) && n >= 0 && n < 1e12));
        samples.push(row);
      }
    }
    return {
      origin,
      code,
      write,
      take,
      sample,
      samples,
      async finish(kill = false) {
        if (!closed) {
          if (kill) {
            identity();
            process.kill(pid, 'SIGKILL');
          } else write('stop');
        }
        const timeout = setTimeout(() => {
          if (!closed) proc.kill('SIGTERM');
        }, 12000);
        try {
          assert.equal(await exit, kill ? 137 : 0);
        } finally {
          clearTimeout(timeout);
        }
        assert(!overflow);
        text = '';
        await disposed(origin);
      },
    };
  } catch (e) {
    if (!closed) proc.kill('SIGTERM');
    await exit;
    throw e;
  }
}
type Pty = Awaited<ReturnType<typeof terminal>>;
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
async function decision(
  t: Pty,
  p: Page,
  click: string,
  action: 'pin' | 'cancel' | 'reconcile' | 'organize' | 'restore-database' | 'restore-full',
  answer: 'deny' | 'approve',
  subject?: string,
  expectedRevision?: string,
  destination?: (copy: string) => void,
) {
  if (action === 'restore-database') assert.equal(answer, 'deny');
  if (action === 'restore-full') assert(answer === 'approve' && destination);
  t.write('sessions');
  const session = Id.parse((await t.take(/Sessions ([0-9a-f-]{36})\r?\n/))[1]);
  const revision = (await reads.check()).revision;
  const issued = Date.now();
  await button(p, click).click();
  const panel = p.getByLabel('Terminal decision');
  await expect(panel).toContainText('Reference');

  const match = await t.take(
    /Decision ([a-f0-9]{12}) · (pin|cancel|reconcile|organize|restore-database|restore-full) · (checkout|reservation)[\s\S]*?Type approve ([a-f0-9]{12}) or deny ([a-f0-9]{12})/,
  );
  const operation = match[0].match(/Operation ([0-9a-f-]{36}) /)?.[1];
  assert(operation && Id.safeParse(operation).success);
  const ref = match[1];
  await expect(panel.locator('.ref')).toHaveText(ref!);
  const summary = match[0].replaceAll('\r', '');
  assert(summary.includes('Operation ' + operation + ' · Session ' + session + '\n'));
  assert(summary.includes('Principal ' + owner.principal + ' · Library ' + owner.library + '\n'));
  assert(
    summary.includes(
      'Machine ' +
        owner.machine +
        ' · Trust ' +
        owner.epoch +
        ' · Generation ' +
        owner.generation +
        '\n',
    ),
  );
  assert(summary.includes('Revision ' + revision + '\n'));
  assert(
    summary.includes(
      action === 'restore-database' || action === 'restore-full'
        ? 'Restore the selected signed capture.'
        : action === 'organize'
          ? 'Change private project organization only.'
          : action === 'pin'
            ? 'Retain this synthetic original until explicitly unpinned.'
            : action === 'cancel'
              ? 'Stop only the queued operation ' + subject + ' before it starts.'
              : 'Reconcile ' + subject + ' from the signed record without repeating the effect.',
    ),
  );
  if (action === 'organize') {
    const body = summary.match(/receipts\.\n(\{[\s\S]*?\})\nDigest /)?.[1];
    assert(body);
    const change = dto.Change.parse(JSON.parse(body));
    assert(change.kind === 'add' && change.name === 'Retry triage' && change.attempt === id);
    assert.deepEqual(change, {
      kind: 'add',
      name: 'Retry triage',
      attempt: id,
      revision: expectedRevision,
    });
  }
  const expires = / · Expires ([0-9:.TZ-]+)\n/.exec(summary)?.[1];
  assert(
    expires &&
      Date.parse(expires) > Date.now() &&
      Date.parse(expires) <= Date.now() + 300000 &&
      Date.parse(expires) > issued,
  );
  await expect(panel.locator('time')).toHaveAttribute('datetime', expires);
  assert(
    ref &&
      match[1] === ref &&
      match[4] === ref &&
      match[5] === ref &&
      match[2] === action &&
      match[3] === profile,
  );
  assert(match[0].includes('Capture ' + id + ' · Project ' + approvedProject));
  if (action === 'restore-database' || action === 'restore-full') {
    assert(
      summary.includes('Destination new local working copy with a persistent plaintext volume.'),
    );
    const body = summary.match(/No edits to the original\.\n(\{[\s\S]*?\})\nDigest /)?.[1];
    assert(body);
    const plan = JSON.parse(body);
    assert(Id.safeParse(plan.copy).success && plan.copy !== id);
    assert.equal(plan.generation, 1);
    const full = action === 'restore-full';
    assert.equal(plan.mode, full ? 'full' : 'database-only');
    assert.deepEqual(plan.services, full ? ['postgres', 'application'] : ['postgres']);
    if (full) {
      const original = unwrap(await sdk.investigations.overview(id));
      assert(original.integrity === 'verified' && original.manifest && original.signer);
      assert.equal(unwrap(await sdk.environments.list()).total, 0);
      assert.deepEqual(plan, {
        mode: 'full',
        copy: plan.copy,
        generation: 1,
        manifest: original.manifest,
        signer: original.signer,
        peakBytes: 1073741824,
        storage: 'dedicated-plaintext-docker-volume',
        network: 'loopback-only-private-namespace',
        services: ['postgres', 'application'],
        resources: {
          database: { memoryBytes: 402653184, cpuMilli: 1000, pids: 96 },
          application: { memoryBytes: 201326592, cpuMilli: 1000, pids: 96 },
        },
        warnings: ['trace-unavailable', 'trusted-local-daemon', 'unpublished-cache-may-remain'],
        effect: 'persist-until-explicit-removal',
        compensation: 'unpublished-resources-only-within-two-minutes-after-expiry',
        original: 'immutable',
        idleMinutes: 0,
      });
      destination!(Id.parse(plan.copy));
    }
    assert.equal(plan.network, 'loopback-only-private-namespace');
    assert.equal(plan.storage, 'dedicated-plaintext-docker-volume');
    assert.equal(plan.original, 'immutable');
  } else assert(match[0].includes('Destination selected local library only'));
  const digest = match[0].match(/Digest ([a-f0-9]{64}) · Expires /)?.[1];
  assert(digest && digest.startsWith(ref));
  await expect(panel).toContainText(operation);
  if (subject) {
    assert(match[0].includes(subject));
    await expect(panel).toContainText(subject);
  }
  // A reference mismatch must leave the true terminal question pending.
  const wrong = ref === '000000000000' ? '111111111111' : '000000000000';
  t.write((action === 'restore-database' ? 'deny ' : 'approve ') + wrong);
  await t.take(/Check the exact decision reference/);
  assert(!(await p.getByRole('button', { name: /^Submit approved/ }).count()));
  assert(Date.parse(expires) > Date.now() && (await reads.check()).revision === revision);
  t.write(answer + ' ' + ref);
  if (answer === 'deny') await expect(panel).toContainText('Declined');
  else await p.getByRole('button', { name: /^Submit approved/ }).waitFor();
  return operation;
}
async function parity(operation: string, expected: Wire['Status']['state'], page?: Page) {
  const before = performance.now();
  const local = (await reads.read(operation)).status;
  assert.equal(local.state, expected);
  assert(local.receipt && local.receipt.id === operation);
  if (page) {
    await button(page, 'Refresh activity').click();
    const item = page.locator('li button').filter({ hasText: operation });
    await expect(item).toHaveCount(1);
    const [reply] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === new URL('/local/v1/operations/' + operation, page.url()).href &&
          r.request().method() === 'GET',
      ),
      item.click(),
    ]);
    assert.equal(reply.status(), 200);
    assert.deepEqual(dto.Status.parse(await reply.json()), local);
    const panel = page.getByLabel('Selected operation');
    await expect(panel).toContainText(operation);
    await expect(panel.locator('.receipt-result')).toContainText(
      local.receipt.result + ' · exit ' + local.receipt.exit,
    );
    await expect(panel.locator('code.receipt-id')).toHaveText(local.receipt.id);
    const decision = panel
      .locator('.receipt-fields > div')
      .filter({ has: page.getByText('Terminal decision', { exact: true }) })
      .locator('dd');
    await expect(decision).toHaveText(
      expected === 'denied'
        ? 'Declined'
        : expected === 'expired'
          ? 'Expired'
          : 'Decision unavailable',
    );
    if (local.subject) await expect(panel).toContainText(local.subject);
  }
  const pins = (await lib.operations()).filter(
    (r) => r.action === 'pin' && r.request === operation,
  );
  assert.equal(pins.length, Number(expected === 'complete' && local.action === 'pin'));
  const view = unwrap(await sdk.operations.show(operation));
  const cliResult = Response.parse(
    JSON.parse(
      execFileSync(
        process.execPath,
        [cli, 'operation', 'show', operation, '--home', options.home, '--json'],
        { encoding: 'utf8' },
      ),
    ),
  );
  assert(cliResult.ok);
  // Cursors can carry fresh issue times. Compare the authenticated facts.
  const other = cliResult.data as typeof view;
  assert.deepEqual(other.result, view.result);
  assert.deepEqual(other.events, view.events);
  assert.equal(view.result?.requestId, operation);
  assert.equal(view.result?.exit, local.receipt.exit);
  assert.equal(view.events.length, local.sequence);
  assert.equal(view.events.at(-1)?.terminal, true);
  assert.equal(view.result?.ok, expected === 'complete');
  accessTime.push(Math.ceil(performance.now() - before));
}

// Another independent synthetic vault has the same project label but a
// different principal, grant, journal, target and cryptographic identity.
async function principals() {
  if (profile !== 'checkout') return;
  const next = { home: join(options.home, '..', 'peer-vault'), provider: options.provider };
  const guest = openLocal(next);
  const fixture = realpathSync(join(import.meta.dirname, '..', '..'));
  try {
    process.chdir(fixture);
    unwrap(await guest.storage.initialize({ confirm: async (c) => c.action === 'storage init' }));
    const request = {
      project: 'checkout',
      revision: env.GITHUB_SHA!,
      retries: 1,
      shard: 'compat',
    } as const;
    const plan = unwrap(await guest.captures.plan(request));
    assert.deepEqual(plan.action, { command: 'capture run', ...request });
    const run = await guest.operations.execute(plan, {
      decide: async (p) => p.id === plan.id && p.digest === plan.digest,
    });
    assert(run.ok && run.exit === 0);
    const report = run.data as {
      attempts: { capture: string; cleanup: string; disposal: string }[];
      issues: unknown[];
    };
    assert.deepEqual(report.issues, []);
    assert.equal(report.attempts.length, 2);
    assert(
      report.attempts.every(
        (a) => a.capture === 'complete' && a.cleanup === 'succeeded' && a.disposal === 'verified',
      ),
    );
    process.chdir(installRoot);
    const list = unwrap(await guest.investigations.list({ project: profile }));
    const entry = list.items.find((v) => v.status === 'failed');
    assert(entry && entry.id !== id && entry.integrity === 'verified');
    const second = await openDispatch(
      next,
      { project: profile, capture: entry.id },
      {
        success: (request, data) => success('pin', request, data, 'complete'),
        failure: (request, e) => failure('pin', request, e, true),
      },
    );
    const peerPrefs = await second.preferences((await second.check()).revision, () => true);
    assert.equal(peerPrefs.source, 'defaults');
    await second.preferences((await second.check()).revision, () => true, {
      revision: peerPrefs.revision,
      values: { ...peerPrefs.values, theme: 'Carbon' },
    });
    const confirmed = await second.preferences((await second.check()).revision, () => true);
    assert.equal(confirmed.source, 'saved');
    assert.equal(confirmed.values.theme, 'Carbon');
    assert.equal(
      (await reads.preferences((await reads.check()).revision, () => true)).source,
      'defaults',
    );
    const peer = await second.prepare({
      action: 'pin',
      session: crypto.randomUUID(),
      subject: null,
      sequence: 0,
    });
    const own = await reads.prepare({
      action: 'pin',
      session: crypto.randomUUID(),
      subject: null,
      sequence: 0,
    });
    assert.equal(peer.challenge.owner.project, owner.project);
    assert.notEqual(peer.challenge.owner.principal, owner.principal);
    assert.notEqual(peer.challenge.owner.library, owner.library);
    const before = [await reads.list(), await second.list()];
    for (const t of [peer, own]) assert.equal((await t.claim(false, () => {})).state, 'denied');
    for (const [api, foreign] of [
      [reads, peer],
      [second, own],
    ] as const) {
      const operation = foreign.request.operation;
      assert.equal(await api.lookup(foreign.request, foreign.challenge.session), undefined);
      await assert.rejects(api.read(operation), { reason: 'unavailable' });
      for (const action of ['cancel', 'reconcile'] as const)
        await assert.rejects(
          api.prepare({ action, session: crypto.randomUUID(), sequence: 1, subject: operation }),
          { reason: 'unavailable' },
        );
      assert.equal((await api.check()).reason, 'ready');
    }
    assert.deepEqual(
      (await reads.list()).map((v) => v.operation),
      [own.request.operation, ...before[0]!.map((v) => v.operation)],
    );
    assert.deepEqual(
      (await second.list()).map((v) => v.operation),
      [peer.request.operation, ...before[1]!.map((v) => v.operation)],
    );
    assert.deepEqual(unwrap(await guest.investigations.list({ project: profile })), list);
    assert.equal(unwrap(await guest.investigations.verify(entry.id)).status, 'verified');
    assert.deepEqual(await lib.list(), baseline);
    console.log('M182 isolated principals 2 projects 1 foreign reads 0');
  } finally {
    process.chdir(installRoot);
    guest.close();
  }
}
async function cross() {
  if (!other) {
    assert.equal(profile, 'checkout');
    return;
  }
  assert.equal(profile, 'reservation');
  const otherSelection = { project: 'checkout', capture: Id.parse(other) } as const;
  const otherApi = await openDispatch(options, otherSelection, {
    success: (request, data) => success('pin', request, data, 'complete'),
    failure: (request, e) => failure('pin', request, e, true),
  });
  // Rows on both sides of a page boundary interleave within one signed journal.
  const localPrior = await reads.list();
  const foreignPrior = await otherApi.list();
  assert(foreignPrior.length > 0);
  for (let index = 0; index < 52; index++) {
    const api = index === 0 || index === 50 ? otherApi : reads;
    const review = await api.prepare({
      session: crypto.randomUUID(),
      action: 'pin',
      subject: null,
      sequence: 0,
    });
    const answer = await review.claim(false, () => {});
    assert.equal(answer.state, 'denied');
  }
  const page = await reads.list(),
    foreign = await otherApi.list();
  assert.equal(page.length, localPrior.length + 50);
  assert.equal(foreign.length, foreignPrior.length + 2);
  console.log(
    'M182 memory activity',
    localPrior.length,
    foreignPrior.length,
    page.length,
    foreign.length,
  );
  const ids = new Set(page.map((v) => v.operation));
  assert(!foreign.some((v) => ids.has(v.operation)));
  for (const op of [crypto.randomUUID(), foreign[0]!.operation, foreign.at(-1)!.operation]) {
    await assert.rejects(reads.read(op), { reason: 'unavailable' });
    for (const action of ['cancel', 'reconcile'] as const)
      await assert.rejects(
        reads.prepare({ action, session: crypto.randomUUID(), sequence: 0, subject: op }),
        { reason: 'unavailable' },
      );
  }
  assert.deepEqual(await lib.list(), baseline);
}
let instance = await chromium.launch({ headless: true });
let pty: Pty | undefined;
const started = performance.now();
async function exerciseInstalled() {
  const open = async (
    probe?: Probe,
    selection = id,
    history: HistoryAccess = false,
    entry: '/' | '/overview/' = '/',
    observe?: (page: Page) => void,
  ) => {
    pty = await terminal(probe, selection, history);
    const t = pty;
    const context = await instance.newContext({ bypassCSP: false, serviceWorkers: 'block' });
    let opened = false;
    try {
      const foreign: string[] = [];
      await context.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (history === 'edit-draft') {
          const method = route.request().method();
          if (!(
            method === 'GET' ||
            (method === 'DELETE' && u.pathname === '/local/v1/session') ||
            (method === 'POST' &&
              (u.pathname === '/local/v1/session/exchange' ||
                u.pathname === '/local/v1/investigations/search'))
          )) {
            foreign.push('draft-mutation');
            await route.abort();
            return;
          }
        }
        if (u.origin !== t.origin || u.search || u.hash) {
          foreign.push('origin');
          await route.abort();
          return;
        }
        await route.continue();
      });
      const page = await context.newPage();
      observe?.(page);
      page.setDefaultTimeout(12000);
      page.on('pageerror', () => foreign.push('script'));
      page.on('websocket', () => foreign.push('socket'));
      const measure =
        history === true && activeCopy
          ? (await import('./m183-cold.ts')).coldEntry(page, t.origin, entry)
          : undefined;
      const documentResponse = await page.goto(t.origin + entry);
      await expect(page.getByLabel('Pairing code', { exact: true })).toBeEnabled();
      await expect(page.locator('.topline :is(input,button,select,fieldset)')).toHaveCount(0);
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.locator('.paired')).toHaveCSS('color-scheme', 'light');
      const begin = performance.now();
      await page.getByLabel('Pairing code', { exact: true }).fill(t.code);
      await button(page, 'Pair tab').click();
      if (history) {
        await page.getByRole('heading', { name: 'This machine' }).waitFor();
        await page.locator('.host').waitFor();
      } else await page.getByRole('heading', { name: 'Capture activity' }).waitFor();
      if (!probe) pairTime.push(Math.ceil(performance.now() - begin));
      let finishMeasurement: (() => void) | undefined;
      if (measure) {
        assert(documentResponse);
        finishMeasurement = await measure(documentResponse, profile);
      }
      assert(!foreign.length);
      opened = true;
      return {
        t,
        page,
        finishMeasurement,
        close: async (kill = false) => {
          try {
            await t.finish(kill);
            pty = undefined;
          } finally {
            await context.close();
          }
          assert(!foreign.length);
        },
      };
    } finally {
      // Unsuccessful setup leaves the terminal to the outer teardown.
      if (!opened) await context.close();
    }
  };
  if (activeCopy) {
    const before = unwrap(await sdk.environments.list());
    assert.equal(before.total, 1);
    const copy = before.items[0]!;
    assert(
      copy.copy === activeCopy &&
        copy.capture === id &&
        copy.generation === 1 &&
        copy.verified &&
        !copy.modified &&
        copy.phase === 'running',
    );
    const prior = await lib.operations();
    const priorDispatch = await reads.list();
    const host = await open(undefined, id, true);
    try {
      const { inspectActiveCopy } = await import('./m183-active.ts');
      await inspectActiveCopy(host.page, profile, id, activeCopy);
      assert(host.finishMeasurement);
      host.finishMeasurement();
    } finally {
      await host.close();
    }
    // Use a separate unmodified CLI process so the measurements never
    // interfere with the preceding walkthrough or the idle RSS gate.
    await instance.close();
    instance = await chromium.launch({ headless: true });
    const measured = await open(undefined, id, true, '/overview/');
    try {
      const { warmVisits } = await import('./m183-visits.ts');
      await expect(measured.page.locator('.recent .attempt-row').first()).toBeVisible();
      measured.t.write('timing on');
      await measured.t.take(/Overview timing v1 host 0 0 0 0 0\r?\n/);
      await warmVisits(measured.page, profile, async () => {
        measured.t.write('timing');
        const row = await measured.t.take(
          /Overview timing v1 host (\d{1,6}) (\d{1,8}) (\d{1,8}) (\d{1,8}) (\d{1,8})\r?\n/,
        );
        return row.slice(1).map(Number);
      });
      measured.t.write('timing off');
      await measured.t.take(/Overview timing v1 host off\r?\n/);
      await button(measured.page, 'End session').click();
      await expect(measured.page.getByRole('status')).toHaveText('This tab was revoked.');
      assert(measured.finishMeasurement);
      measured.finishMeasurement();
    } finally {
      await measured.close();
    }
    assert.deepEqual(unwrap(await sdk.environments.list()), before);
    assert.deepEqual(await lib.operations(), prior);
    assert.deepEqual(await reads.list(), priorDispatch);
    assert.deepEqual(await lib.list(), baseline);
    const draft = await open(undefined, id, 'edit-draft');
    try {
      const { inspectDraft } = await import('./m183-active.ts');
      await inspectDraft(draft.page, profile);
    } finally {
      await draft.close();
    }
    assert.deepEqual(unwrap(await sdk.environments.list()), before);
    assert.deepEqual(await lib.operations(), prior);
    assert.deepEqual(await reads.list(), priorDispatch);
    assert.deepEqual(await lib.list(), baseline);
    console.log('M183 draft', profile, 'update insert delete discard revoke unchanged');
    return;
  }
  console.log('M182 phase live-scope');
  await principals();
  if (profile === 'reservation') {
    const operations = async () => (await lib.operations()).length;
    const original = await operations();
    const retry = unwrap(await sdk.investigations.list({ project: profile })).items.find(
      (v) => v.status === 'passed',
    );
    assert(retry && retry.id !== id && retry.integrity === 'verified' && retry.comparisonOf === id);
    const controlReads = await openDispatch(
      options,
      { project: profile, capture: Id.parse(retry.id) },
      {
        success: (request, data) => success('pin', request, data, 'complete'),
        failure: (request, e) => failure('pin', request, e, true),
      },
    );
    const measure = async (side: Probe) => {
      // Same vault and profile. The retry never receives an operation.
      const control = side === 'controlBefore' || side === 'controlAfter';
      if (control) assert.deepEqual(await controlReads.list(), []);
      const host = await open(side, control ? retry.id : id);
      try {
        const ready = async () => {
          if (side !== 'after')
            await expect(host.page.getByText(/No records on this page/)).toBeVisible();
          await expect(host.page.locator('li button')).toHaveCount(side === 'after' ? 50 : 0);
        };
        await ready();
        for (let i = 0; i < 3; i++) {
          await delay(1000);
          await host.t.sample();
        }
        await ready();
      } finally {
        await host.close();
      }
      assert.equal(host.t.samples.length, 3);
      assert.equal(await operations(), original);
      assert.deepEqual(await lib.list(), baseline);
      assert(!stats.length && !boot.length && !pairTime.length);
      // RSS, external, resources, used heap, children, anonymous and file RSS.
      for (const [i, row] of host.t.samples.entries()) console.log('M182 memory', side, i, ...row);
    };
    await measure('before');
    await measure('controlBefore');
    await cross();
    await measure('controlAfter');
    await measure('after');
    console.log('M182 memory operations', original, await operations());
  } else await cross();
  console.log('M182 phase live-tty');
  const a = await open();
  for (let i = 0; i < 3; i++) {
    await delay(1000);
    await a.t.sample();
  }
  const denied = await decision(a.t, a.page, 'New pin request', 'pin', 'deny');
  await expect
    .poll(async () =>
      (await reads.list()).some((v) => v.operation === denied && v.state === 'denied'),
    )
    .toBe(true);
  await parity(denied, 'denied', a.page);
  assert.deepEqual(await lib.list(), baseline);
  console.log('M182 phase live-cancel');
  const waiting = await decision(a.t, a.page, 'New pin request', 'pin', 'approve');
  await button(a.page, 'Submit approved pin').click();
  const abort = await decision(a.t, a.page, 'Review cancellation', 'cancel', 'approve', waiting);
  await button(a.page, 'Submit approved cancellation').click();
  await expect(a.page.getByLabel('Selected operation')).toContainText('exit 0');
  await parity(abort, 'complete', a.page);
  await parity(waiting, 'cancelled', a.page);
  assert.deepEqual(await lib.list(), baseline);
  console.log('M182 phase live-kill');
  const stopped = await decision(a.t, a.page, 'New pin request', 'pin', 'approve');
  await button(a.page, 'Submit approved pin').click();
  await expect(a.page.getByLabel('Selected operation')).toContainText('Queued');
  await a.close(true);
  assert((await reads.read(stopped)).status.recoverable);
  const b = await open();
  await b.page.locator('li button').filter({ hasText: stopped }).click();
  const repair = await decision(
    b.t,
    b.page,
    'Review reconciliation',
    'reconcile',
    'approve',
    stopped,
  );
  await button(b.page, 'Submit approved reconciliation').click();
  await expect(b.page.getByLabel('Selected operation')).toContainText('exit 0');
  await parity(repair, 'complete', b.page);
  await parity(stopped, 'abandoned', b.page);
  assert.deepEqual(await lib.list(), baseline);
  console.log('M182 phase live-lost');
  const retained = await decision(b.t, b.page, 'New pin request', 'pin', 'approve');
  // Keep counting until the service and tab close, including any transport
  // attempt after status recovery that a deduplicating ledger would hide.
  let submissions = 0;
  b.page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === b.t.origin + '/local/v1/operations')
      submissions++;
  });
  await dropAccepted(b.page, b.t.origin, retained);
  await expect(b.page.getByLabel('Selected operation')).toContainText('Queued');
  await expect
    .poll(
      async () => {
        try {
          return (await reads.read(retained)).status.state;
        } catch (e) {
          const reason = e && typeof e === 'object' && 'reason' in e ? e.reason : undefined;
          const category = [
            'untrusted',
            'corrupt',
            'conflict',
            'revoked',
            'denied',
            'busy',
            'unavailable',
            'locked',
            'backup-stale',
          ].find((value) => value === reason);
          console.log('M182 phase status-' + (category ?? 'other'));
          throw e;
        }
      },
      {
        timeout: 25000,
        intervals: [2000, 500],
      },
    )
    .toBe('complete');
  await expect(b.page.locator('li button').filter({ hasText: retained })).toContainText(
    'Complete',
    { timeout: 12000 },
  );
  await parity(retained, 'complete', b.page);
  const pins = (await lib.operations()).filter((r) => r.request === retained && r.action === 'pin');
  assert.equal(pins.length, 1);
  assert.equal(pins[0]?.status, 'committed');
  assert.deepEqual(
    await lib.list(),
    baseline.map((item) => (item.id === id ? { ...item, pinned: true } : item)),
  );
  await expect(button(b.page, 'Review cancellation')).toHaveCount(0);
  await assert.rejects(
    reads.prepare({
      action: 'cancel',
      subject: retained,
      sequence: 2,
      session: crypto.randomUUID(),
    }),
    { reason: 'conflict' },
  );
  await b.close();
  assert.equal(submissions, 1);
  const c = await open();
  await expect(c.page.locator('li button').filter({ hasText: retained })).toContainText('Complete');
  await expect(button(c.page, 'New pin request')).toHaveCount(0);
  for (let i = 0; i < 3; i++) {
    await delay(1000);
    await c.t.sample();
  }
  c.t.write('revoke all');
  await c.t.take(/Sessions revoked/);
  await c.page.getByRole('heading', { name: 'Pair this tab' }).waitFor();
  await c.close();
  const unpin = unwrap(await sdk.operations.plan({ command: 'unpin', target: id }));
  assert.deepEqual(unpin.action, { command: 'unpin', target: id });
  assert(
    (
      await sdk.operations.execute(unpin, {
        decide: async (plan) => plan.id === unpin.id && plan.digest === unpin.digest,
      })
    ).ok,
  );
  assert.deepEqual(await lib.list(), baseline);
  await parity(retained, 'complete');
  assert((await reads.list()).some((v) => v.operation === retained && v.state === 'complete'));
  console.log('M182 phase live-cuts');
  execFileSync(
    process.execPath,
    [join(import.meta.dirname, 'm182-cuts.ts'), options.home, profile, id],
    { stdio: 'inherit', timeout: 180000 },
  );
  assert.deepEqual(await lib.list(), baseline);
  const max = (list: number[]) => Math.max(...list);
  const column = (i: number) => stats.map((a) => a[i]!);
  assert.equal(stats.length, 6);
  const idle = column(0)
    .slice(-3)
    .sort((a, b) => a - b)[1]!;
  console.log(
    'M182 live',
    profile,
    max(boot),
    max(pairTime),
    max(accessTime),
    idle,
    max(column(0)),
    max(column(1)),
    max(column(2)),
    max(column(3)),
    max(column(4)),
    Math.ceil(performance.now() - started),
  );
  assert(idle <= 150 * 1048576);
  await presentationJourney();
  // The actor keeps display choices across projects. Authority must not
  // survive a reload, even when the browser has the exact same origin.
  const recordsBefore = await reads.list();
  const density = profile === 'checkout' ? 'Compact' : 'Spacious';
  const hostTheme = profile === 'checkout' ? 'Frost' : 'Carbon';
  let priorOrigin = '';
  for (const write of [true, false]) {
    const host = await open();
    try {
      const { page, t } = host;
      assert.notEqual(t.origin, priorOrigin);
      priorOrigin = t.origin;
      const workspace = page.locator('.workspace');
      await expect(workspace).toHaveAttribute('data-theme', hostTheme);
      await expect(workspace).toHaveAttribute(
        'data-density',
        write ? (profile === 'checkout' ? 'Comfortable' : 'Compact') : density,
      );
      await button(page, 'Overview').click();
      await expect(page.getByLabel('Project status')).toContainText(
        profile === 'checkout' ? 'Checkout' : 'Reservation',
      );
      await page.keyboard.press('Control+k');
      const search = page.getByRole('combobox', { name: 'Search commands' });
      await search.fill('history');
      await search.press('Enter');
      await expect(page.getByRole('heading', { name: 'Capture activity' })).toBeVisible();
      const known = recordsBefore.slice(0, 50).find((item) => item.receipt);
      assert(known);
      await page.locator('li button').filter({ hasText: known.operation }).click();
      await expect(page.getByLabel('Selected operation').locator('code.receipt-id')).toHaveText(
        known.receipt!.id,
      );
      await button(page, 'Appearance').click();
      const editor = page.locator('.appearance');
      await expect(editor).toBeVisible();
      if (write) {
        await editor.getByText(density, { exact: true }).click();
        await expect(workspace).toHaveAttribute('data-density', density);
        await expect(button(page, 'Save appearance')).toBeDisabled();
        await button(page, 'Validate changes').click();
        await button(page, 'Save appearance').click();
        await expect(editor).toContainText('Appearance saved');
        await page.reload();
        await expect(page.getByLabel('Pairing code', { exact: true })).toHaveValue('');
        await expect(workspace).toHaveCount(0);
        await expect(page.locator('body')).not.toContainText(known.operation);
      } else {
        await expect(editor.getByRole('radio', { name: density, exact: true })).toBeChecked();
        await workspaceTimings(page, profile, hostTheme);
        await button(page, 'End session').click();
        await expect(page.getByRole('status')).toHaveText('This tab was revoked.');
      }
    } finally {
      await host.close();
    }
  }
  assert.deepEqual(await reads.list(), recordsBefore);
  assert.deepEqual(await lib.list(), baseline);
  // Keep new project-history work out of the unchanged idle and timing samples.
  // Verify the exact synthetic target and catalog revision before answering.
  const scoped = await openDispatch(
    options,
    { project: profile, capture: id, history: true, organize: true },
    {
      success: () => {
        throw Error('unexpected pin');
      },
      failure: () => {
        throw Error('unexpected failure');
      },
    },
  );
  const prior = await scoped.saved((await reads.check()).revision, () => true);
  assert.deepEqual(prior.collections, []);
  try {
    const host = await open(undefined, id, true);
    try {
      const { page, t } = host;
      assert.equal(page.url(), t.origin + '/overview/');
      await expect(page.locator('.host')).toContainText('rounded down');
      await expect(page.locator('.workspace')).toContainText('running at last receipt');
      await expect(page.locator('.recent .attempt-row').first()).toBeVisible();
      await button(page, 'Investigations').click();
      const targetRow = page.locator('.discovery .attempt-row');
      await expect(targetRow).toHaveCount(1);
      await targetRow.click();
      await button(page, 'Manage collections →').click();
      await page.getByLabel('New collection', { exact: true }).fill('Retry triage');
      // Search uses POST. Allow a normal lease refresh before the two
      // deliberate writes. Never repeat a preview or submit on uncertainty.
      await page.waitForResponse(
        (r) =>
          r.status() === 200 &&
          r.request().method() === 'GET' &&
          new URL(r.url()).pathname === '/local/v1/capabilities',
      );
      const operation = await decision(
        t,
        page,
        'Review new collection',
        'organize',
        'approve',
        undefined,
        prior.revision,
      );
      await button(page, 'Submit approved change').click();
      await expect(page.getByLabel('Selected operation')).toContainText('exit 0');
      await parity(operation, 'complete', page);
      await expect(page.locator('.activity')).not.toContainText('Retry triage');
      await button(page, 'End session').click();
      await expect(page.locator('.workspace')).toHaveCount(0);
    } finally {
      await host.close();
    }
    const current = await scoped.saved((await reads.check()).revision, () => true);
    assert.notEqual(current.revision, prior.revision);
    assert.deepEqual(current.collections, [{ name: 'Retry triage', size: 1 }]);
    const reopened = await open(undefined, id, 'decline-restore');
    let previews = 0;
    let writes = 0;
    try {
      const { page } = reopened;
      page.on('request', (request) => {
        if (request.method() !== 'POST') return;
        const path = new URL(request.url()).pathname;
        if (path === '/local/v1/plans') previews++;
        if (path === '/local/v1/operations' || path.startsWith('/local/v1/operations/')) writes++;
      });
      await button(page, 'Investigations').click();
      await button(page, 'Collections').click();
      await button(page, 'Retry triage · 1').click();
      await expect(button(page, 'Remove collection filter')).toBeVisible();
      await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
      await page.locator('.discovery .attempt-row').click();
      await button(page, 'Open investigation').click();
      await expect(page.locator('.component-list')).toContainText('Signature verified');
      await expect(page.locator('.history-events')).toContainText('Signed manifest');
      // Only the reopened installed session may request this preview. A
      // refusal must persist as a denied receipt without creating a copy.
      const before = unwrap(await sdk.environments.list());
      assert.equal(before.total, 0);
      await button(page, 'Review restore').click();
      await page.getByRole('radio', { name: /Database only/ }).check();
      await page.waitForResponse(
        (r) => r.url() === reopened.t.origin + '/local/v1/capabilities' && r.status() === 200,
      );
      const declined = await decision(
        reopened.t,
        page,
        'Request terminal approval',
        'restore-database',
        'deny',
      );
      await expect(page.getByRole('button', { name: /^Submit approved/ })).toHaveCount(0);
      await expect
        .poll(async () =>
          (await reads.list()).some(
            (v) =>
              v.operation === declined && v.action === 'restore-database' && v.state === 'denied',
          ),
        )
        .toBe(true);
      await parity(declined, 'denied', page);
      assert.deepEqual(unwrap(await sdk.environments.list()), before);
      assert.equal(unwrap(await sdk.study.resources()).total, 0);
      assert.equal(unwrap(await sdk.investigations.verify(id)).status, 'verified');
      await button(page, 'End session').click();
      await expect(page.locator('.workspace')).toHaveCount(0);
    } finally {
      await reopened.close();
    }
    assert.equal(previews, 1);
    assert.equal(writes, 0);
    if (
      env.GITHUB_WORKFLOW_REF ===
      'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main'
    ) {
      await recoverFullRestore();
    }
  } finally {
    scoped.history?.close();
  }
  assert.deepEqual(await lib.list(), baseline);
  console.log('M183 history', profile, 1, 1, 1, 'restore denied');

  async function recoverFullRestore() {
    const original = unwrap(await sdk.investigations.overview(id));
    assert(original.integrity === 'verified' && original.observation === 'mismatch');
    assert.equal(unwrap(await sdk.environments.list()).total, 0);
    let copy = '',
      operation = '',
      plans = 0,
      submissions = 0;
    const count = (page: Page) =>
      page.context().on('request', (request) => {
        if (request.method() !== 'POST') return;
        const path = new URL(request.url()).pathname;
        if (path === '/local/v1/plans') plans++;
        if (path === '/local/v1/operations' || path.startsWith('/local/v1/operations/'))
          submissions++;
      });
    try {
      const session = await open(undefined, id, 'recover-restore', '/', count);
      try {
        const { page, t } = session;
        await button(page, 'Investigations').click();
        await button(page, 'Collections').click();
        await button(page, 'Retry triage · 1').click();
        await expect(page.locator('.discovery .attempt-row')).toHaveCount(1);
        await page.locator('.discovery .attempt-row').click();
        await button(page, 'Open investigation').click();
        await expect(page.locator('.component-list')).toContainText('Signature verified');
        await button(page, 'Review restore').click();
        await page.getByRole('radio', { name: /App \+ database/ }).check();
        await page.waitForResponse(
          (r) => r.url() === t.origin + '/local/v1/capabilities' && r.status() === 200,
        );
        operation = await decision(
          t,
          page,
          'Request terminal approval',
          'restore-full',
          'approve',
          undefined,
          undefined,
          (value) => {
            copy = value;
          },
        );
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) => r.url() === t.origin + '/local/v1/operations' && r.request().method() === 'POST',
          ),
          button(page, 'Submit approved restore').click(),
        ]);
        assert.equal(response.status(), 202);
        const accepted = dto.Status.parse(await response.json());
        assert(
          accepted.operation === operation &&
            accepted.action === 'restore-full' &&
            accepted.state === 'queued' &&
            !accepted.receipt,
        );
        // HTTP 202 means queued. Retain the tab's lease through the revocable
        // window and observe authenticated import before disconnecting.
        await expect
          .poll(
            async () => {
              const row = await reads.read(operation);
              return (
                row.status.action === 'restore-full' &&
                row.status.state === 'started' &&
                row.events.some((event) => event.stage === 'import')
              );
            },
            { timeout: 90000, intervals: [1000, 500, 250] },
          )
          .toBe(true);
        await page.close();
        // A terminal receipt observed before the disconnect cannot prove recovery in flight.
        assert.equal((await reads.read(operation)).status.state, 'started');
        await expect
          .poll(async () => (await reads.read(operation)).status.state, {
            timeout: 120000,
            intervals: [1500],
          })
          .toBe('complete');
      } finally {
        await session.close();
      }
      const next = await open(undefined, id, false, '/', count);
      try {
        await parity(operation, 'complete', next.page);
        const list = unwrap(await sdk.environments.list());
        assert.equal(list.total, 1);
        const first = list.items[0]!;
        assert(
          first.operation === operation &&
            first.action === 'restore' &&
            first.copy === copy &&
            first.capture === id &&
            first.mode === 'full' &&
            first.generation === 1 &&
            first.verified &&
            first.phase === 'running' &&
            !first.modified,
        );
      } finally {
        await next.close();
      }
      assert.equal(plans, 1);
      assert.equal(submissions, 1);
    } finally {
      const list = unwrap(await sdk.environments.list());
      const current = list.items.find((item) => item.copy === copy);
      if (
        current &&
        current.operation === operation &&
        current.action === 'restore' &&
        list.total === 1 &&
        current.capture === id &&
        current.mode === 'full' &&
        current.generation === 1 &&
        current.verified &&
        !current.modified &&
        !current.pendingEdit &&
        current.phase === 'running' &&
        current.result === 'complete' &&
        operation &&
        (await reads.read(operation)).status.state === 'complete'
      ) {
        const action = { command: 'env remove', target: current.copy, generation: 1 } as const;
        const plan = unwrap(await sdk.operations.plan(action));
        assert.deepEqual(plan.action, action);
        const removed = await sdk.operations.execute(plan, {
          decide: async (p) => p.id === plan.id && p.digest === plan.digest,
        });
        assert(removed.ok && removed.requestId === plan.id);
      }
      assert.equal(unwrap(await sdk.environments.list()).total, 0);
      assert.equal(unwrap(await sdk.study.resources()).total, 0);
      assert.deepEqual(unwrap(await sdk.investigations.overview(id)), original);
    }
    console.log('M183 recovery', profile, 'full 1 submit 1 reconnect 1 remaining 0');
  }
}
try {
  await exerciseInstalled();
} finally {
  try {
    if (pty) await pty.finish();
  } finally {
    await instance.close();
    sdk.close();
    lib.close();
  }
}

async function presentationJourney() {
  const before = await reads.list();
  let saved: Wire['Preferences'] | undefined;
  let previous = '';
  const sizes: number[] = [];
  const elapsed: number[] = [];
  for (const write of [true, false]) {
    const t = await terminal();
    try {
      const origin = t.origin;
      const url = new URL(origin);
      assert.equal(url.origin, origin);
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.protocol, 'http:');
      assert(url.port);
      assert.notEqual(origin, previous);
      previous = origin;
      async function call(
        name: string,
        limit: number,
        m?: ReturnType<ReturnType<typeof signer>['message']>,
      ) {
        const request = m?.request ?? crypto.randomUUID();
        const path = '/local/v1/' + name;
        if (m) assert.equal(m.path, path);
        return await new Promise<unknown>((resolve, reject) => {
          const req = localRequest(
            origin + path,
            {
              method: m?.method ?? 'GET',
              agent: false,
              headers: {
                Origin: origin,
                'Sec-Fetch-Site': 'same-origin',
                'Sec-Fetch-Dest': 'empty',
                'Sec-Fetch-Mode': 'cors',
                'X-Freezeci-Contract': build.contract,
                'X-Freezeci-Revision': build.revision,
                'X-Freezeci-Request': request,
                ...(m ? { 'X-Freezeci-Proof': m.proof } : {}),
                ...(m?.bearer ? { Authorization: 'Bearer ' + m.bearer } : {}),
                ...(m?.scope ? { 'X-Freezeci-Scope': m.scope } : {}),
                ...(m?.nonce ? { 'X-Freezeci-Nonce': m.nonce } : {}),
                ...(m?.bytes.length
                  ? { 'Content-Type': 'application/json', 'Content-Length': String(m.bytes.length) }
                  : {}),
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              let size = 0;
              res.on('error', reject);
              res.on('data', (b: Buffer) => {
                size += b.length;
                if (size > limit) res.destroy(Error('projection'));
                else chunks.push(b);
              });
              res.on('end', () => {
                try {
                  assert.equal(res.statusCode, 200);
                  assert.equal(res.headers['x-request-id'], request);
                  assert.equal(res.headers['cache-control'], 'no-store');
                  assert.equal(Number(res.headers['content-length']), size);
                  sizes.push(size);
                  resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                } catch (e) {
                  reject(e);
                }
              });
            },
          );
          req.on('error', reject);
          req.setTimeout(4000, () => req.destroy(Error('timeout')));
          req.end(m?.bytes.length ? m.bytes : undefined);
        });
      }
      const v = dto.Version.parse(await call('version', 1024));
      const key = signer(origin, v.challenge);
      const tab = dto.Session.parse(await call('session/exchange', 65536, key.exchange(t.code).m));
      const cap = dto.Capabilities.parse(
        await call('capabilities', 16384, key.message('/local/v1/capabilities', { tab })),
      );
      const scope = cap.target;
      const read = (name: string, max: number) =>
        call(name, max, key.message('/local/v1/' + name, { tab, scope }));
      assert.equal(dto.Projects.parse(await read('projects', 32768)).project, profile);
      const start = performance.now();
      const overview = dto.Overview.parse(await read('overview', 32768));
      elapsed.push(Math.ceil(performance.now() - start));
      assert.equal(overview.scope, scope);
      assert.equal(overview.epoch, cap.epoch);
      assert.equal(overview.disk.status, 'unknown');
      assert.equal(overview.activity.observed, Math.min(before.length, 50));
      assert.equal(overview.activity.more, before.length > 50);
      const prefs = async () => dto.Preferences.parse(await read('preferences', 8192));
      const current = await prefs();
      if (write) {
        assert.equal(current.source, profile === 'checkout' ? 'defaults' : 'saved');
        if (profile === 'reservation') assert.equal(current.values.theme, 'Frost');
        const draft = {
          revision: current.revision,
          values: {
            ...current.values,
            theme: profile === 'checkout' ? 'Frost' : 'Carbon',
            code: profile === 'checkout' ? '125' : '112.5',
          },
        };
        const validate = key.message('/local/v1/preferences/validate', {
          method: 'POST',
          tab,
          scope,
          nonce: cap.nonces[0]!,
          content: JSON.stringify(draft),
        });
        const diff = dto.Diff.parse(await call('preferences/validate', 8192, validate));
        assert.deepEqual(diff.changed, ['theme', 'code']);
        assert.deepEqual(await prefs(), current);
        const commit = key.message('/local/v1/preferences/presentation', {
          method: 'PUT',
          tab,
          scope,
          nonce: cap.nonces[1]!,
          content: JSON.stringify({ ...draft, validation: diff.validation }),
        });
        saved = dto.Preferences.parse(await call('preferences/presentation', 8192, commit));
        assert.deepEqual(saved.values, draft.values);
        assert.notEqual(saved.revision, current.revision);
      } else assert.deepEqual(current, saved);
    } finally {
      await t.finish();
    }
  }
  assert.deepEqual(await reads.list(), before);
  assert.equal(sizes.length, 15);
  console.log(
    'M183 presentation',
    profile,
    ...elapsed,
    sizes[4],
    sizes[13],
    Math.max(sizes[5]!, sizes[6]!, sizes[7]!, sizes[8]!, sizes[14]!),
  );
}
