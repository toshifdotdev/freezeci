import { syncBuiltinESMExports } from 'node:module';
import commands from 'node:child_process';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { current, sentinel } from './m15-controls.ts';
import { docker } from '../../packages/storage-local/dist/capture/process.js';
import { query } from '../../packages/storage-local/dist/capture/postgres.js';
import { inventory } from '../../packages/storage-local/dist/restore/resources.js';
import { code } from '../../packages/storage-local/dist/restore/types.js';
import {
  openLocal,
  unwrap,
  Envelope,
  Response,
  type Study,
  type Stage,
  type Change,
} from '@freezeci/sdk';
const revision = process.env.FREEZECI_APPROVED_SHA!;
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_SHA === revision &&
    process.env.GITHUB_JOB === 'check' &&
    ['m1-7.yml', 'm1-9a.yml'].some(
      (file) =>
        process.env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/' + file + '@refs/heads/main',
    ),
);
const mode = process.argv[2],
  dir = mode ? process.argv[3]! : mkdtempSync(join(tmpdir(), 'fz-study-'));
const home = join(dir, 'vault'),
  planFile = join(dir, 'review'),
  cli = resolve('apps/cli/dist/main.js');
const options = { home, provider: 'secret-service' as const },
  client = openLocal(options);
const limit = 180000;
let stage = 'initialize',
  project = 'checkout';
const escapes = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[A-Za-z]', 'g');
async function tty(args: string[], answers: string[], cwd = process.cwd(), expected = 0) {
  const data = await new Promise<{ out: string; code: number | null }>((ok, fail) => {
    const cmd = [process.execPath, cli, ...args];
    assert(cmd.every((x) => /^[a-zA-Z0-9_./-]+$/.test(x)));
    const env = {
      ...process.env,
      NO_COLOR: '1',
      COLUMNS: '110',
      TERM: 'dumb',
      ...(cwd === process.cwd() ? {} : { HOME: join(dir, 'user') }),
    };
    Reflect.deleteProperty(env, 'CI');
    const child = spawn('script', ['-qefc', 'stty cols 110; ' + cmd.join(' '), '/dev/null'], {
      env,
      cwd,
      timeout: limit,
      killSignal: 'SIGKILL',
    });
    let out = '',
      seen = 0;
    child.stdout.on('data', (b: Buffer) => {
      out += b.toString();
      if (out.length > 500000) {
        child.kill();
        return;
      }
      const current = out.slice(seen).replace(escapes, '');
      if (/to approve >|Enter to cancel >|\[no\]:/.test(current) && answers.length) {
        seen = out.length;
        child.stdin.write(answers.shift() + '\n');
      }
    });
    child.on('error', fail);
    child.on('close', (code) => ok({ out, code }));
  });
  if (data.code !== expected) {
    stage +=
      ' tty ' +
      String(data.code) +
      ' ' +
      (data.out.match(/FZ-[A-Z]+ \/ [a-z-]+/)?.[0] ?? 'unexpected');
    throw Error('terminal');
  }
  assert.equal(answers.length, 0);
  return data.out;
}
const terminal = (args: string[], answers: string[], exit = 0) =>
  tty([...args, '--home', home], answers, process.cwd(), exit);

function screen(name: string, out: string, pattern: RegExp) {
  const lines = out
    .replace(escapes, '')
    .replaceAll('\r', '')
    .split('\n')
    .filter((l) => pattern.test(l))
    .map((line) =>
      line
        .replaceAll(home, '<private-library>')
        .replace(/^(Current|Proposed|before|after)( +)\d+$/, '$1$2<value>')
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
        .replace(/[a-f0-9]{12,}/g, '<digest>')
        .trimEnd(),
    )
    .filter(
      (l) =>
        l.length > 0 &&
        l.length < 148 &&
        !/[{}\\]|purchase-|hold_|password|token|secret|credential|\/tmp\/|\/home\/|::|[a-z0-9_-]{35,}/i.test(
          l,
        ),
    )
    .slice(0, 25);
  assert(lines.length);
  console.log('M17 screen ' + JSON.stringify({ name, lines }));
}
function tick(label: string, start: number, bytes = 0) {
  console.log(
    'M17 measure ' +
      JSON.stringify({ project, label, ms: Math.round(performance.now() - start), bytes }),
  );
}
function ok(v: Response) {
  if (v.problem) {
    stage += ' ' + v.problem.reason;
    throw Error('unexpected');
  }
  return v;
}
type Payload = Record<string, unknown>;
function payload(v: Response) {
  ok(v);
  return (v.data as { payload: Payload }).payload;
}
function rejected(v: Response, reason: string) {
  if (v.problem?.reason !== reason) {
    stage += ' expected ' + reason + ' observed ' + (v.problem?.reason ?? 'success');
    throw Error('reason');
  }
}
async function plan(action: Change) {
  const result = await client.operations.plan(action);
  ok(result);
  return unwrap(result);
}
const execute = (p: Envelope) =>
  client.operations.execute(p, { decide: async (v) => p.digest === v.digest });
async function run(action: Study) {
  const begin = performance.now();
  stage = action.command;
  const p = await plan(action);
  let step: Stage = 'authorized';
  let failure = '';
  const originalSpawn = commands.spawn;
  commands.spawn = new Proxy(originalSpawn, {
    apply(target, self, args) {
      const child: ReturnType<typeof commands.spawn> = Reflect.apply(target, self, args);
      const site = [
        ...(new Error().stack?.matchAll(
          /\/(resources|database|application|eligibility|generations|browser|operations|edits|explorer|archive|profile|execute|postgres|process)\.js:(\d+):/g,
        ) ?? []),
      ]
        .map((m) => m[1] + '-' + m[2])
        .slice(-3)
        .join('/');
      child.once('close', (code) => {
        if (code !== 0 && site) failure = site;
      });
      return child;
    },
  });
  syncBuiltinESMExports();
  let reply: Response;
  try {
    reply = await client.study.execute(p, {
      decide: async (v) => p.digest === v.digest,
      onEvent: (n) => {
        if (!n.terminal) step = n.stage;
      },
    });
  } finally {
    commands.spawn = originalSpawn;
    syncBuiltinESMExports();
  }
  if (reply.problem)
    stage += ' ' + step + ' ' + failure + ' ' + Math.round(performance.now() - begin) + 'ms';
  const result = payload(reply);
  tick(action.command, begin, Number(result.bytes ?? result.diskBytes ?? 0));
  return result;
}
async function lifecycle(
  target: string,
  generation: number,
  command: 'env remove' | 'env stop' | 'env resume' | 'env inspect',
) {
  stage = command;
  const start = performance.now();
  ok(await execute(await plan({ command, target, generation })));
  tick(command, start);
}
function killed(p: Envelope, at: Stage) {
  writeFileSync(planFile, JSON.stringify(p), { mode: 0o600 });
  const r = spawnSync(process.execPath, [process.argv[1]!, at, dir], {
    timeout: limit,
    stdio: 'ignore',
  });
  assert(!r.error && r.signal === 'SIGKILL');
}
async function recovered(id: string, command: string) {
  const next = unwrap(await client.operations.recover(id));
  assert.equal(next.action.command, command);
  const result = payload(await execute(next));
  assert.equal(unwrap(await client.operations.show(id)).result, null);
  return result;
}
async function measureStorage(label: string, expected: number) {
  const entries = unwrap(await client.study.resources());
  assert.equal(entries.total, expected);
  const usage = unwrap(await client.storage.usage());
  const volumes = entries.items.reduce((n, v) => n + (v.bytes ?? 0), 0);
  const { physical, logical, totalLibrary, checkpoints, reserved } = usage;
  console.log(
    'M17 measure ' +
      JSON.stringify({
        project,
        label,
        volumes,
        copies: expected,
        physical,
        logical,
        totalLibrary,
        checkpoints,
        reserved,
      }),
  );
}
async function journey(name: 'checkout' | 'reservation') {
  project = name;
  stage = 'capture ' + name;
  ok(
    await execute(
      await plan({ command: 'capture run', project: name, revision, retries: 1, shard: 'study' }),
    ),
  );
  const items = unwrap(await client.investigations.list({ project: name })).items;
  const target = items.find((x) => x.status === 'failed')!.id;
  const original = unwrap(await client.investigations.overview(target));
  assert.equal(original.integrity, 'verified');
  assert.equal(original.observation, 'mismatch');
  const first = async () => {
    const start = performance.now();
    const p = await plan({ command: 'restore', target, mode: 'full', idleMinutes: 0 });
    let decisions = 0;
    rejected(
      await client.study.execute(p, {
        decide: async () => {
          decisions++;
          return false;
        },
      }),
      'denied',
    );
    assert.equal(decisions, 0);
    ok(await execute(p));
    tick('original', start);
    return p.scope;
  };
  stage = 'two copies';
  const a = await first(),
    b = await first(),
    sales = name === 'checkout';
  const work = (id = a) => current(options, id);
  const baseline = await work(),
    peer = await work(b);
  assert.notEqual(a, b);
  for (const k of ['volume', 'db', 'app', 'owner', 'sentinel'] as const)
    assert.notEqual(baseline[k], peer[k]);
  const before = sales ? 2400 : 8;
  const browse = {
    command: 'db rows' as const,
    target: a,
    query: {
      table: sales ? ('orders' as const) : ('inventory' as const),
      direction: 'asc' as const,
      limit: 1,
    },
  };
  const update = {
    command: 'db edit' as const,
    target: a,
    edit: { kind: 'update' as const, before, after: before + 2 },
  };
  await run({ command: 'db schema', target: a });
  const data = await run(browse);
  assert(!JSON.stringify(data).includes('purchase-'));
  assert.equal(data.total, 1);
  const pair = await Promise.all([plan(update), plan(update)]);
  stage = 'competing edits';
  const editStart = performance.now();
  const editor = await Promise.all(pair.map(execute));
  tick('competing edits', editStart);
  if (!editor.some((x) => x.ok))
    stage += ' ' + editor.map((x) => x.problem?.reason ?? 'none').join(' ');
  assert.equal(editor.filter((x) => x.ok).length, 1);
  rejected(
    editor.find((x) => !x.ok)!,
    'conflict',
  );
  assert.equal((await work()).revision, 1);
  assert(!(await work()).verified);
  assert.equal(peer.facts, (await work(b)).facts);
  stage = 'independent data';
  const changed = (await work()).facts;
  assert.notEqual(baseline.facts, changed);
  await lifecycle(a, 1, 'env stop');
  assert.equal((await work()).phase, 'stopped');
  await lifecycle(a, 1, 'env resume');
  assert.equal((await work()).facts, changed);
  assert.equal((await work(b)).phase, 'running');
  const diff = await run({ command: 'env compare', target: a, other: b });
  assert(JSON.stringify(diff.tables).includes(String(before + 2)));
  const compare = await run({ command: 'env compare', target: a, other: 'original' });
  assert.deepEqual(diff.tables, compare.tables);
  const added = {
    command: 'db edit' as const,
    target: a,
    edit: { kind: 'insert' as const, key: 3, value: 40 },
  };
  await run(added);
  const cursor = (await run(browse)).next;
  assert.equal(typeof cursor, 'string');
  const second = await run({ ...browse, query: { ...browse.query, cursor: String(cursor) } });
  assert.equal(second.next, null);
  const filter = { field: sales ? 'amount_cents' : 'available', equals: '40' };
  assert.equal(
    (await run({ ...browse, command: 'db query', query: { ...browse.query, filter } })).total,
    1,
  );
  const checkpoint = await run({ command: 'checkpoint create', target: a, label: 'before-delete' });
  const cp = String(checkpoint.id);
  assert.equal((await run({ command: 'checkpoint verify', target: cp })).verified, true);
  assert(unwrap(await client.storage.usage()).checkpoints >= Number(checkpoint.bytes));
  stage = 'reader process budget';
  const census = async () => {
    const states = (await docker(['top', baseline.db, '-eo', 'pid,stat'])).split('\n').slice(1);
    return {
      processes: states.length,
      zombies: states.filter((x) => /^\s*\d+\s+Z/.test(x)).length,
    };
  };
  const beforeBurst = await census();
  for (let i = 0; i < 48; i++)
    assert.equal(await query(baseline.db, 'SELECT 1', 'sample_reader'), '1');
  const afterBurst = await census();
  console.log(
    'M17 verified',
    name,
    'reader process count',
    beforeBurst.processes,
    afterBurst.processes,
    'zombies',
    beforeBurst.zombies,
    afterBurst.zombies,
  );
  assert(afterBurst.processes > 0 && afterBurst.processes < 48 && afterBurst.zombies <= 1);
  const duplicate = await run({ command: 'env duplicate', target: a });
  const branch = await run({ command: 'checkpoint branch', target: cp });
  const d = String(duplicate.copy),
    e = String(branch.copy);
  const snap = (await work(e)).facts;
  assert.equal((await work(d)).image, baseline.image);
  assert.equal((await work(e)).image, baseline.image);
  await measureStorage('four copies', 4);
  assert.equal(snap, (await work(d)).facts);
  assert.notEqual((await work(d)).volume, (await work(e)).volume);
  rejected(await execute(await plan({ command: 'checkpoint remove', target: cp })), 'busy');
  await run({
    command: 'db edit',
    target: a,
    edit: { kind: 'delete', key: 3, before: 40, confirm: 'delete-one' },
  });
  rejected(
    await execute(await plan({ ...browse, query: { ...browse.query, cursor: String(cursor) } })),
    'conflict',
  );
  assert.equal((await work()).facts, changed);
  assert.equal((await work(e)).facts, snap);
  const old = await plan(update);
  const earlierGeneration = await work();
  const refused = await plan({
    command: 'env reset',
    target: a,
    source: 'original',
    loss: 'discard',
  });
  rejected(await client.study.execute(refused, { decide: async () => false }), 'denied');
  assert.equal((await work()).owner, earlierGeneration.owner);
  assert.equal((await work()).facts, changed);
  const reset = await run({ command: 'env reset', target: a, source: 'original', loss: 'safety' });
  assert.equal(reset.generation, 2);
  assert.equal((await work()).facts, baseline.facts);
  const safety = String(reset.safety);
  rejected(await execute(old), 'conflict');
  const related = await run({ command: 'checkpoint compare', target: cp, other: safety });
  assert.equal(related.alignment, 'stable-keys');
  assert(JSON.stringify(related.tables).includes('40'));
  await lifecycle(e, 1, 'env remove');
  await lifecycle(d, 1, 'env remove');
  await lifecycle(b, 1, 'env remove');
  await run({ command: 'checkpoint remove', target: safety });
  stage = 'reset from checkpoint';
  const swapped = await run({ command: 'env reset', target: a, source: cp, loss: 'discard' });
  assert.equal(swapped.generation, 3);
  assert.equal((await work()).facts, snap);
  assert.equal((await work()).parent?.checkpoint, cp);
  assert.equal(unwrap(await client.study.resources()).total, 1);
  console.log('M17 verified', name, 'independent edits checkpoint branch reset compare pagination');
  stage = 'application inspection';
  assert.equal((await run({ command: 'app inspect', target: a })).isolated, true);
  assert.equal((await run({ command: 'app files', target: a })).access, 'digest-only');
  assert.equal((await run({ command: 'app logs', target: a })).daemon, 'disabled');
  assert.equal((await run({ command: 'trace status', target: a })).status, 'excluded');
  rejected(
    await client.study.plan({ command: 'app preview', target: a, browser: 'headed' }),
    'unsupported',
  );
  assert.equal(
    (await run({ command: 'app preview', target: a, browser: 'chromium' })).content,
    'ready',
  );
  if (sales)
    assert.equal(
      (await run({ command: 'app interact', target: a, browser: 'chromium' })).classification,
      'passed',
    );
  const replay = { command: 'rerun' as const, target: a, browser: 'chromium' as const };
  if (sales) {
    stage = 'shadow module';
    const shadow = resolve('playwright/live/fixture.js');
    writeFileSync(shadow, '// controlled resolver check', { flag: 'wx', mode: 0o600 });
    try {
      const failed = await execute(await plan({ ...replay, from: 'clean' }));
      rejected(failed, 'profile');
      assert.equal((failed.data as { payload: Payload }).payload.classification, 'unable-to-run');
      assert.equal(unwrap(await client.study.resources()).total, 1);
    } finally {
      rmSync(shadow);
    }
  }
  const exact = await run({ ...replay, from: 'captured' });
  stage = 'captured classification ' + String(exact.classification);
  assert.equal(exact.classification, sales ? 'matching-failure' : 'different-failure');
  assert.deepEqual(exact.exit, { kind: 'exit', code: 1 });
  const clean = await run({ ...replay, from: 'clean' });
  stage = 'clean classification ' + String(clean.classification);
  assert.equal(clean.classification, 'matching-failure');
  assert.equal((await work()).facts, snap);
  assert.equal(unwrap(await client.study.resources()).total, 1);
  const replacement = await run({ command: 'app prepare', target: a });
  assert.notEqual(replacement.original, replacement.image);
  const built = await run({ command: 'app replace', target: a, build: String(replacement.id) });
  assert.equal(built.generation, 4);
  assert.equal((await work()).facts, snap);
  assert.equal((await work()).image, replacement.image);
  const later = await run({ ...replay, from: 'clean' });
  assert.equal(later.classification, 'passed');
  assert.deepEqual(later.exit, { kind: 'exit', code: 0 });
  assert.equal((await work()).facts, snap);
  const review = await run({ command: 'rerun compare', target: a, run: String(clean.owner) });
  assert.equal(review.original, target);
  await run({
    command: 'finding record',
    target: a,
    experiment: String(later.owner),
    counterevidence: String(clean.owner),
    hypothesis: 'retry-variant',
    observation: 'different-outcome',
    review: 'inconclusive',
  });
  assert.equal((await run({ command: 'finding list', target: a })).findings instanceof Array, true);
  console.log('M17 verified', name, 'browser files clean captured replacement rerun finding');
  let generation = 4;
  if (sales) {
    stage = 'terminal';
    const show = (args: string[]) => terminal(args, []);
    screen(
      'Environment resources',
      await show(['env', 'resources']),
      /^(env resources|[0-9]+ records|active |Next )/,
    );
    screen(
      'Checkpoint list',
      await show(['checkpoint', 'list']),
      /^(checkpoint list|[0-9]+ records|before-delete| {2}[a-f0-9-]{36})/,
    );
    screen(
      'Checkpoint review',
      await show(['checkpoint', 'create', a, '--label', 'control']),
      /^(Review |Request |Scope |Save a consistent|Plaintext |Stop keeps|Preview only)/,
    );
    screen(
      'Edit review',
      await show(['db', 'edit', a, '--change', 'update', '--before', '2402', '--after', '2403']),
      /^(Review |Request |Authorize |Plaintext |Stop keeps|Preview only|before |after |Field |Current |Proposed |Expected )/,
    );
    screen(
      'Reset review',
      await show(['env', 'reset', a]),
      /^(Review |Request |Save a safety|Plaintext |Stop keeps|Preview only)/,
    );
    screen(
      'Browser review',
      await show(['app', 'preview', a]),
      /^(Review |Request |Read readiness|Plaintext |Stop keeps|Preview only)/,
    );
    screen(
      'Rerun review',
      await show(['rerun', a, '--from', 'clean']),
      /^(Review |Request |Run the pinned|Plaintext |Stop keeps|Preview only)/,
    );
    stage = 'terminal rerun';
    const cliRerun = await terminal(['rerun', a, '--from', 'clean', '--apply'], [a + '@4']);
    assert(/Result +passed/.test(cliRerun));
    screen(
      'Rerun result',
      cliRerun,
      /^(rerun |Target |Result |Starting state |Child exit |Evidence |Next )/,
    );
    const recorded = await terminal(
      ['checkpoint', 'create', a, '--label', 'control', '--apply'],
      [a + '@4'],
    );
    screen(
      'Checkpoint saved',
      recorded,
      /^(checkpoint create |Target |Checkpoint |Label |Database |Signature |Next )/,
    );
    const control = unwrap(await client.study.checkpoints()).items.find(
      (x) => x.label === 'control',
    )!;
    await run({ command: 'checkpoint remove', target: control.id });
    const edited = await terminal(
      ['db', 'edit', a, '--change', 'update', '--before', '2402', '--after', '2403', '--apply'],
      [a + '@4'],
    );
    screen(
      'Committed edit',
      edited,
      /^(db edit |Target |Transaction |Rows affected |Revision |Verification |Next |-> )/,
    );
    const read = await terminal(['db', 'rows', a, '--table', 'orders', '--apply'], [a + '@4']);
    assert(read.includes('[masked]') && !read.includes('purchase-'));
    screen('Masked browsing', read, /^(db rows |Target |Table |Rows |-> )/);
    const preview = await client.study.plan({
      command: 'checkpoint create',
      target: a,
      label: 'pending',
    });
    const reviewCli = spawnSync(
      process.execPath,
      [cli, 'checkpoint', 'create', a, '--label', 'pending', '--home', home, '--json'],
      { encoding: 'utf8' },
    );
    const via = Response.parse(JSON.parse(reviewCli.stdout));
    assert.deepEqual(Envelope.parse(via.data).action, unwrap(preview).action);
    rejected(
      await client.automation.enroll(unwrap(preview), { confirm: async () => true }),
      'denied',
    );
    const removeCp = await plan({ command: 'checkpoint remove', target: cp });
    rejected(await execute(removeCp), 'busy');
    stage = 'cleanup after completed rerun';
    const finished = await plan({ ...replay, from: 'clean' });
    killed(finished, 'retire');
    assert.equal(unwrap(await client.study.resources()).total, 2);
    await recovered(finished.id, 'env reconcile');
    const saved = await run({ command: 'rerun compare', target: a, run: finished.id });
    assert.deepEqual((saved.observed as Payload).exit, { kind: 'exit', code: 0 });
    assert.equal((saved.observed as Payload).classification, 'passed');
    assert.equal(unwrap(await client.study.resources()).total, 1);
    stage = 'second client cancellation';
    const withdrawal = await plan({ command: 'checkpoint create', target: a, label: 'cancelled' });
    writeFileSync(planFile, JSON.stringify(withdrawal), { mode: 0o600 });
    let cancelled = false;
    const denied = await client.study.execute(withdrawal, {
      decide: async () => true,
      onEvent: (n) => {
        if (n.stage !== 'snapshot') return;
        const child = spawnSync(process.execPath, [process.argv[1]!, 'cancel', dir], {
          timeout: 20000,
          stdio: 'ignore',
        });
        cancelled = child.status === 0;
      },
    });
    assert(cancelled);
    rejected(denied, 'cancelled');
    assert(!unwrap(await client.study.checkpoints()).items.some((x) => x.id === withdrawal.id));
    stage = 'permission revoked on stream';
    const interrupted = await plan({ command: 'checkpoint create', target: a, label: 'withdrawn' });
    const abort = new AbortController();
    const revoked = await client.operations.execute(interrupted, {
      decide: async () => true,
      signal: abort.signal,
      onEvent: (n) => {
        if (n.stage === 'snapshot') abort.abort();
      },
    });
    rejected(revoked, 'cancelled');
    assert(!unwrap(await client.study.checkpoints()).items.some((x) => x.id === interrupted.id));
    const ticket = { ...update, edit: { ...update.edit, before: 2403, after: 2404 } };
    stage = 'lost commit';
    const pending = await plan(ticket);
    killed(pending, 'witness');
    assert.equal((await work()).pending?.id, pending.id);
    rejected(await client.operations.plan(ticket), 'busy');
    rejected(await client.operations.plan({ command: 'env stop', target: a, generation }), 'busy');
    const altered = await work();
    await query(altered.db, 'ALTER TABLE fz_control.edits RENAME COLUMN status TO drift');
    const drift = await plan({ command: 'db reconcile', target: a });
    rejected(await execute(drift), 'receipt-recovery');
    assert.equal((await work()).pending?.id, pending.id);
    await query(altered.db, 'ALTER TABLE fz_control.edits RENAME COLUMN drift TO status');
    const recovery = await recovered(pending.id, 'db reconcile');
    assert.equal(recovery.outcome, 'committed');
    rejected(await execute(pending), 'replayed');
    const recoveredFacts = (await work()).facts;
    stage = 'killed before DML';
    const priorTicket = await plan({
      ...update,
      edit: { ...update.edit, before: 2404, after: 2405 },
    });
    killed(priorTicket, 'editing');
    assert.equal((await recovered(priorTicket.id, 'db reconcile')).outcome, 'rolled-back');
    assert.equal((await work()).facts, recoveredFacts);
    stage = 'SQL rollback';
    const sql = await plan({ ...update, edit: { ...update.edit, before: 2404, after: 2405 } });
    const aborted = injectFailure(sql);
    rejected(Response.parse(aborted), 'rollback');
    assert.equal((await work()).facts, recoveredFacts);
    assert.equal((await work()).edits!.at(-1)?.outcome, 'rolled-back');
    assert.equal(
      await query((await work()).db, "SELECT count(*) FROM pg_roles WHERE rolname='fz_editor'"),
      '0',
    );
    stage = 'checkpoint data corruption';
    const db = new DatabaseSync(join(home, 'receipts.sqlite'));
    const bytes = db.prepare('SELECT payload FROM checkpoints WHERE id=?').get(cp)!.payload;
    const tamper = db.prepare('UPDATE checkpoints SET payload=? WHERE id=?');
    assert(bytes instanceof Uint8Array);
    try {
      db.prepare('DELETE FROM checkpoints WHERE id=?').run(cp);
      try {
        const absent = await client.storage.check();
        rejected(absent, 'incomplete');
        const missing = absent.data;
        assert(missing);
        assert.equal(missing.healthy, false);
        assert.equal(missing.checkpointHealth.missing, 1);
        rejected(
          await execute(await plan({ command: 'checkpoint verify', target: cp })),
          'receipt',
        );
      } finally {
        db.prepare('INSERT INTO checkpoints VALUES(?,?)').run(cp, bytes);
      }
      tamper.run(Buffer.alloc(bytes.length), cp);
      const invalid = await client.storage.check();
      rejected(invalid, 'incomplete');
      const corrupt = invalid.data;
      assert(corrupt);
      assert.equal(corrupt.healthy, false);
      assert.equal(corrupt.checkpointHealth.invalid, 1);
      rejected(await execute(await plan({ command: 'checkpoint verify', target: cp })), 'receipt');
    } finally {
      tamper.run(bytes, cp);
      db.close();
    }
    const resetPlan = {
      command: 'env reset' as const,
      target: a,
      source: 'original',
      loss: 'safety' as const,
    };
    stage = 'failed safety checkpoint';
    const lost = await plan(resetPlan);
    killed(lost, 'snapshot');
    assert.equal((await work()).generation, 4);
    assert.equal((await work()).facts, recoveredFacts);
    assert(!unwrap(await client.study.checkpoints()).items.some((x) => x.id === lost.id));
    stage = 'cancelled reset after allocation';
    const cancel = await plan({ ...resetPlan, loss: 'discard' });
    const controller = new AbortController();
    rejected(
      await client.operations.execute(cancel, {
        signal: controller.signal,
        decide: async () => true,
        onEvent: (n) => {
          if (n.stage === 'import') controller.abort();
        },
      }),
      'cancelled',
    );
    assert.equal(unwrap(await client.study.resources()).total, 1);
    assert.equal((await work()).facts, recoveredFacts);
    const staleEdit = await plan(ticket);
    for (const boundary of ['switch', 'retire'] as const) {
      stage = 'crash ' + boundary;
      const broken = await plan({ ...resetPlan, loss: 'discard' });
      killed(broken, boundary);
      const live = await work();
      const switched = boundary === 'retire';
      assert.equal(live.generation, switched ? 5 : 4);
      assert.equal(live.facts, switched ? baseline.facts : recoveredFacts);
      const resources = unwrap(await client.study.resources());
      assert.equal(resources.total, 2);
      assert(resources.items.some((x) => x.role === (switched ? 'retired' : 'candidate')));
      rejected(await client.operations.plan(ticket), 'busy');
      await recovered(broken.id, 'env reconcile');
      assert.equal(unwrap(await client.study.resources()).total, 1);
      assert.equal((await work()).owner, live.owner);
    }
    generation = 5;
    rejected(await execute(staleEdit), 'conflict');
    rejected(
      await client.operations.plan({ command: 'env remove', target: a, generation: 4 }),
      'stale',
    );
    stage = 'ownership';
    const live = await work();
    await assert.rejects(
      inventory({ ...live, sentinel: 'invalid' }),
      (err) => code(err) === 'ownership',
    );
    assert.equal((await work()).owner, live.owner);
    const shutdown = await plan({ command: 'env stop', target: a, generation });
    const reader = await plan(browse);
    ok(await execute(shutdown));
    rejected(await execute(reader), 'conflict');
    const stopped = await terminal(['env', 'resume', a, '--apply'], [a + '@5']);
    screen(
      'Resume generation',
      stopped,
      /^(env resume |Working copy |Mode |Ready |Checks |Next |-> )/,
    );
    console.log(
      'M17 verified faults rollback lost-ack interruption stream revocation stale approval switch recovery',
    );
  }
  const creating = await plan({ command: 'checkpoint create', target: a, label: 'too-late' });
  await lifecycle(a, generation, 'env remove');
  rejected(await execute(creating), 'conflict');
  await run({ command: 'checkpoint remove', target: cp });
  assert.equal(unwrap(await client.study.resources()).total, 0);
  assert.equal(unwrap(await client.study.checkpoints()).total, 0);
  assert.equal(unwrap(await client.storage.usage()).checkpoints, 0);
  assert.equal(unwrap(await client.investigations.verify(target)).status, 'verified');
  assert.equal(unwrap(await client.storage.check()).healthy, true);
  await measureStorage('removed', 0);
  console.log('M17 verified', name, 'cleanup original and storage accounting');
}
function injectFailure(p: Envelope) {
  writeFileSync(planFile, JSON.stringify(p), { mode: 0o600 });
  const r = spawnSync(process.execPath, [process.argv[1]!, 'fault', dir], {
    timeout: limit,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  return JSON.parse(r.stdout);
}
async function main() {
  ok(
    await client.storage.initialize({
      confirm: async (review) => review.action === 'storage init',
    }),
  );
  const release = await sentinel(dir);
  try {
    await journey('checkout');
    await journey('reservation');
  } finally {
    await release();
  }
}
try {
  if (mode) {
    const plan = Envelope.parse(JSON.parse(readFileSync(planFile, 'utf8')));
    if (mode === 'cancel') {
      ok(await client.operations.cancel(plan.id, { confirm: async () => true }));
    } else {
      let injected = false;
      if (mode === 'fault') {
        commands.spawn = new Proxy(commands.spawn, {
          apply(target, self, args) {
            const child: ReturnType<typeof commands.spawn> = Reflect.apply(target, self, args);
            if (args[0] === 'docker' && args[1]?.includes('psql') && child.stdin) {
              child.stdin.end = new Proxy(child.stdin.end, {
                apply(end, stream, argv) {
                  if (
                    typeof argv[0] === 'string' &&
                    argv[0].includes('WITH changed AS') &&
                    argv[0].includes('RESET ROLE;')
                  ) {
                    injected = true;
                    argv[0] = argv[0].replace('RESET ROLE;', 'SELECT 1/0;RESET ROLE;');
                  }
                  return Reflect.apply(end, stream, argv);
                },
              });
            }
            return child;
          },
        });
        syncBuiltinESMExports();
      }
      const result = await client.study.execute(plan, {
        decide: async (candidate) => candidate.digest === plan.digest,
        onEvent: (event) => {
          if (mode === event.stage) process.kill(process.pid, 'SIGKILL');
        },
      });
      assert(mode === 'fault' && injected);
      process.stdout.write(JSON.stringify(result));
    }
  } else await main();
} catch (error) {
  const where = error instanceof Error ? error.stack?.match(/m17\.ts:\d+/)?.[0] : 'unknown';
  console.log('M17 rejected', stage, where);
  process.exitCode = 1;
} finally {
  client.close();
  if (!mode) rmSync(dir, { recursive: true, force: true });
}
