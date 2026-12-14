import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  cpSync,
  writeFileSync,
  readFileSync,
  rmSync,
  openSync,
  closeSync,
  mkdirSync,
} from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  openLocal,
  unwrap,
  Notice,
  Response,
  Envelope,
  eventReader,
  type LocalClient,
} from '@freezeci/sdk';
const revision = process.env.FREEZECI_APPROVED_SHA!;
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_SHA === revision &&
    process.env.GITHUB_JOB === 'check' &&
    ['m1-6.yml', 'm1-7.yml', 'm1-9a.yml'].some(
      (name) =>
        process.env.GITHUB_WORKFLOW_REF ===
        'toshifdotdev/freezeci/.github/workflows/' + name + '@refs/heads/main',
    ),
);
const escapes = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[A-Za-z]', 'g');
const cli = resolve('apps/cli/dist/main.js');
const mode = process.argv[2];
const dir = mode ? process.argv[3]! : mkdtempSync(join(tmpdir(), 'fz16-live-'));
const home = join(dir, 'evidence'),
  planFile = join(dir, 'plan.json');
let stage = 'start';
const limit = 240000;
const fixed = async () => true;
function check(v: Response) {
  if (!v.ok) {
    stage += ' ' + v.status + ' ' + v.problem?.reason;
    throw Error('rejected');
  }
  return v;
}
function cliRun(args: string[], input = '', key?: string) {
  const fd = key ? openSync(join(dir, key), 'r') : undefined;
  try {
    return spawnSync(process.execPath, [cli, ...args, '--home', home], {
      input,
      encoding: 'utf8',
      timeout: limit,
      maxBuffer: 512000,
      stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'ignore', fd ?? 'ignore'],
    });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function json(args: string[], expected = 0) {
  const r = cliRun([...args, '--json']);
  assert.equal(r.status, expected);
  const output = Response.parse(JSON.parse(r.stdout));
  assert.equal(output.exit, expected);
  return output;
}
// Human review samples come only from the trusted synthetic journey. Never forward a complete process log.
function screen(name: string, output: string, select: RegExp) {
  const clean = output
    .replace(escapes, '')
    .replaceAll('\r', '')
    .replaceAll(home, '<private-library>');
  const lines = clean
    .split('\n')
    .filter((l) => select.test(l) && l.length < 150)
    .map((l) =>
      l
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
        .replace(/\b[a-f0-9]{12,}\b/g, '<digest>')
        .trimEnd(),
    )
    .filter(
      (l) =>
        l.length &&
        !/[{}\\]|secret|password|private-canary|token|credential|\/tmp\/|\/home\/|::|[0-9a-zA-Z_-]{35,}/i.test(
          l,
        ),
    )
    .slice(0, 24);
  if (name === 'Environments') {
    assert(lines.some((l) => l.startsWith('Stopped ') && l.includes('Data retained')));
    assert(lines.some((l) => l.startsWith('Removed ') && l.includes('permanently deleted')));
    assert(!lines.some((l) => /^Ready +false/.test(l)));
  }
  if (name === 'Failure') assert(lines.some((l) => l.includes('operation list')));
  if (name === 'Investigation detail') assert(lines.some((l) => /^database +saved +[1-9]/.test(l)));
  if (name === 'Restore progress')
    assert(lines.some((l) => l.includes('Recheck original evidence')));
  assert(lines.length);
  console.log('M16 screen ' + JSON.stringify({ name, lines }));
}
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
function spawnWorker(operation: 'grant' | 'interrupt' | 'cancel', plan: Envelope) {
  writeFileSync(planFile, JSON.stringify(plan), { mode: 0o600 });
  const fd = operation === 'grant' ? openSync(join(dir, 'handle'), 'r') : undefined;
  try {
    const r = spawnSync(process.execPath, [process.argv[1]!, operation, dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', fd ?? 'ignore'],
      timeout: limit,
    });
    if (operation === 'interrupt') {
      assert.equal(r.signal, 'SIGKILL');
      return '';
    }
    assert.equal(r.status, 0);
    const result = JSON.parse(r.stdout);
    assert.match(result.id, /^[a-f0-9-]{36}$/);
    return result.id as string;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function automate(
  plan: Envelope,
  grant: string,
  key: string,
  events = false,
  extra: string[] = [],
) {
  const r = cliRun(
    [
      'operation',
      'apply',
      '--apply',
      '--non-interactive',
      '--request-id',
      plan.id,
      '--profile',
      'checkout',
      '--approve-plan',
      plan.digest,
      '--grant',
      grant,
      '--plan-stdin',
      events ? '--events' : '--json',
      ...extra,
    ],
    JSON.stringify(plan),
    key,
  );
  const rows = r.stdout.trim().split('\n');
  if (events) {
    const accept = eventReader(plan.id);
    const frames = rows.map((row) => Notice.parse(JSON.parse(row)));
    assert(frames.every((f) => accept(f)));
    assert(frames.at(-1)?.terminal);
    assert.equal(frames.filter((n) => n.terminal).length, 1);
    return frames.at(-1)!.result!;
  }
  assert.equal(rows.length, 1);
  const response = Response.parse(JSON.parse(r.stdout));
  assert.equal(r.status, response.exit);
  return response;
}
async function grants(client: LocalClient, capture: string) {
  stage = 'grant rejection';
  const first = unwrap(await client.restores.plan(capture, 'database-only'));
  const revoked = spawnWorker('grant', first);
  const db = new DatabaseSync(join(home, 'receipts.sqlite'));
  const query = db.prepare('SELECT data,proof FROM activity WHERE id=?');
  const set = db.prepare('UPDATE activity SET data=?,proof=? WHERE id=?');
  const before = query.get(revoked)!;
  unwrap(await client.automation.revoke(revoked, { confirm: fixed }));
  const after = query.get(revoked)!;
  assert.equal(automate(first, revoked, 'handle').problem?.reason, 'revoked');
  try {
    set.run(before.data!, before.proof!, revoked);
    assert.equal((await client.automation.list()).problem?.reason, 'untrusted');
  } finally {
    set.run(after.data!, after.proof!, revoked);
    db.close();
  }
  stage = 'cross-process grant';
  const response = json(['restore', capture, '--mode', 'database', '--dry-run']);
  const plan = Envelope.parse(response.data);
  const id = spawnWorker('grant', plan);
  assert.equal(automate(plan, id, 'other').problem?.reason, 'denied');
  assert.equal(automate(plan, id, 'handle', false, ['--help']).exit, 2);
  assert.equal(
    automate({ ...plan, owner: randomUUID() }, id, 'handle').problem?.reason,
    'untrusted',
  );
  assert.equal(unwrap(await client.environments.list()).total, 0);
  assert.equal(
    unwrap(await client.automation.list()).items.find((x) => x.id === id)?.status,
    'active',
  );
  stage = 'grant restore';
  const result = check(automate(plan, id, 'handle', true));
  assert.equal(result.requestId, plan.id);
  assert.equal(automate(plan, id, 'handle').problem?.reason, 'replayed');
  assert.equal(
    unwrap(await client.automation.list()).items.find((x) => x.id === id)?.status,
    'spent',
  );
  const receipt = unwrap(await client.operations.show(plan.id));
  assert.deepEqual(receipt.result, result);
  const watch = cliRun([
    'operation',
    'watch',
    plan.id,
    '--events',
    '--cursor',
    receipt.cursors[0]!,
  ]);
  const frames = watch.stdout
    .trim()
    .split('\n')
    .map((x) => Notice.parse(JSON.parse(x)));
  assert.deepEqual(
    frames.map((n) => n.sequence),
    receipt.events.slice(1).map((n) => n.sequence),
  );
  const dbOnly = unwrap(await client.environments.list()).items[0]!;
  assert.equal(dbOnly.mode, 'database-only');
  assert.equal(dbOnly.checks.filter((c) => c.status === 'skipped').length, 2);
  const view = cliRun(['restore', capture, '--mode', 'database']);
  screen(
    'Database only',
    view.stdout,
    /^(Review |Mode |Authentication |Services |Peak disk |Network |Effect |Plaintext |Stop keeps|Preview only)/,
  );
  await remove(client, dbOnly.copy, dbOnly.generation);
  console.log(
    'M16 grants revoked rollback wrong-handle modified-plan cross-process event-resume replay verified',
  );
}
async function remove(client: LocalClient, target: string, generation: number) {
  const p = unwrap(await client.environments.plan({ command: 'env remove', target, generation }));
  check(await client.environments.execute(p, { decide: fixed }));
}
async function main(client: LocalClient) {
  mkdirSync(join(dir, 'user'), { mode: 0o700 });
  for (const key of ['handle', 'other'])
    writeFileSync(join(dir, key), randomBytes(32), { mode: 0o600, flag: 'wx' });
  stage = 'discover';
  const discovery = await tty([], ['1']);
  screen(
    'Discovery',
    discovery,
    /^FreezeCI |^ {2}[1-7] {2}|^Select a number|^Start |^Investigate |^Restore |^Changes default/,
  );
  stage = 'init';
  const project = join(dir, 'workspace');
  cpSync('tests/config/checkout', project, { recursive: true });
  const setup = await tty(['init', '--selector', 'buy', '--apply'], ['yes'], project);
  assert(readFileSync(join(project, 'freezeci.yaml'), 'utf8').length);
  screen(
    'Project setup',
    setup,
    /^(Saved |Rollback preview|Recovery ID|Preview |Review |[+-] (project|version|profile)|Project |Create |Apply )/,
  );
  stage = 'storage init';
  await terminal(['storage', 'init', '--apply'], ['initialize']);
  stage = 'checkout capture';
  const out = await terminal(
    ['capture', 'run', '--revision', revision, '--apply'],
    ['1', 'checkout'],
  );
  assert(out.includes('COMPLETE'));
  const all = unwrap(await client.investigations.list());
  assert.equal(all.total, 2);
  const fail = all.items.find((x) => x.status === 'failed')!;
  assert(fail);
  const capture = fail.id;
  const report = unwrap(await client.investigations.overview(capture));
  assert.equal(report.integrity, 'verified');
  assert(report.retries.some((t) => t.outcome === 'passed'));
  assert.deepEqual(json(['inspect', capture]).data, report);
  const page = unwrap(await client.investigations.list({ limit: 1 }));
  assert(page.next);
  assert.equal(
    unwrap(await client.investigations.list({ limit: 1, cursor: page.next })).items.length,
    1,
  );
  assert.equal(
    (await client.investigations.list({ limit: 1, cursor: page.next, project: 'reservation' }))
      .problem?.reason,
    'cursor',
  );
  stage = 'overview';
  screen(
    'Investigations',
    cliRun(['list']).stdout,
    /^(list |[0-9]+ records|Project |checkout | {2}[a-f0-9-]{36}|Next )/,
  );
  screen(
    'Investigation detail',
    cliRun(['inspect', capture]).stdout,
    /^(inspect |checkout |Investigation |Capture |Observed |Cause |Related |Captured |Evidence |Integrity |Restore |database |image |trace |Next )/,
  );
  stage = 'picker';
  await terminal(['restore', 'checkout', '--apply'], [], 2);
  await terminal(['restore', '--apply'], [''], 130);
  assert.equal(unwrap(await client.environments.list()).total, 0);
  const full = await terminal(
    ['restore', '--apply'],
    [String(all.items.indexOf(fail) + 1), capture],
  );
  assert(full.includes('Plaintext PostgreSQL') && full.includes('COMPLETE'));
  screen(
    'Full restore',
    full,
    /^(Review |Request |Project |Scope |Mode |Authentication |Services |Peak disk |Network |Effect |Plaintext |Stop keeps|Ready |Checks |Working copy |Operation |Capture |Investigation )/,
  );
  screen('Restore progress', full, /^-> /);
  const env = unwrap(await client.environments.list()).items[0]!;
  assert(env.phase === 'running' && env.mode === 'full');
  stage = 'lifecycle';
  const history = [];
  for (const command of ['inspect', 'stop', 'resume', 'remove']) {
    const result = await terminal(
      ['env', command, env.copy, '--apply'],
      [env.copy + '@' + env.generation],
    );
    assert(result.includes('COMPLETE'));
    history.push(result);
  }
  screen(
    'Environments',
    history.join('\n'),
    /^(env (stop|inspect|resume|remove) |Working copy |Mode +full \/ |Ready |Stopped |Removed |Checks |Original encrypted)/,
  );
  assert.equal(unwrap(await client.environments.list()).total, 0);
  console.log(
    'M16 checkout terminal init capture list overview picker restore inspect stop resume remove verified',
  );
  await grants(client, capture);
  stage = 'interrupted restore';
  const interrupted = unwrap(await client.restores.plan(capture, 'database-only'));
  spawnWorker('interrupt', interrupted);
  const pending = unwrap(await client.operations.show(interrupted.id));
  assert.equal(pending.events.at(-1)?.stage, 'import');
  assert.equal(pending.result, null);
  const replay = await client.operations.execute(interrupted, { decide: fixed });
  assert(replay.replayed);
  const bad = cliRun(['operation', 'recover', randomUUID()]);
  assert.equal(bad.status, 4);
  screen(
    'Failure',
    bad.stderr,
    /^(operation |FZ-|No recoverable |The |Required |Changes |Recovery |Request |Next )/,
  );
  const repair = cliRun(['operation', 'recover', interrupted.id]);
  assert.equal(repair.status, 0);
  screen(
    'Recovery',
    repair.stdout,
    /^(Review |Request |Scope |Environment |Authentication |Network |Effect |Recovery |Plaintext |Stop keeps|Preview only)/,
  );
  const p = unwrap(await client.operations.recover(interrupted.id));
  assert.equal(p.action.command, 'env recover');
  check(await client.operations.execute(p, { decide: fixed }));
  assert.equal(unwrap(await client.environments.list()).total, 0);
  assert.equal(unwrap(await client.investigations.verify(capture)).status, 'verified');
  console.log('M16 interrupted import recovery original reverified');
  stage = 'execution cancellation';
  const cancel = unwrap(await client.restores.plan(capture, 'database-only'));
  const abort = new AbortController();
  const cancelled = await client.operations.execute(cancel, {
    decide: fixed,
    signal: abort.signal,
    onEvent: (n) => {
      if (n.stage === 'import') abort.abort();
    },
  });
  assert.equal(cancelled.exit, 130);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(unwrap(await client.environments.list()).total, 0);
  assert.equal(unwrap(await client.operations.show(cancel.id)).result?.status, 'cancelled');
  console.log('M16 interrupted execution cancellation and disposal verified');
  stage = 'cross-process cancellation';
  const remote = unwrap(await client.restores.plan(capture, 'database-only'));
  let cancelledId = '';
  const stopped = await client.operations.execute(remote, {
    decide: fixed,
    onEvent: (n) => {
      if (n.stage === 'authorized') cancelledId = spawnWorker('cancel', remote);
    },
  });
  assert.equal(cancelledId, remote.id);
  assert.equal(stopped.exit, 130);
  const retained = unwrap(await client.operations.show(remote.id));
  assert.equal(retained.result?.status, 'cancelled');
  assert.equal(unwrap(await client.environments.list()).total, 0);
  assert.equal(unwrap(await client.investigations.verify(capture)).status, 'verified');
  console.log('M16 interrupted second-process cancellation and original verified');
  stage = 'reservation CI';
  const ci = unwrap(
    await client.captures.plan({
      project: 'reservation',
      revision,
      ci: true,
      shard: 'reservation',
    }),
  );
  check(await client.captures.execute(ci, { decide: fixed }));
  const other = unwrap(await client.investigations.list({ project: 'reservation' }));
  assert.equal(other.total, 2);
  const problem = other.items.find((x) => x.status === 'failed')!;
  const run = unwrap(await client.restores.plan(problem.id));
  check(await client.restores.execute(run, { decide: fixed }));
  const active = unwrap(await client.environments.list()).items[0]!;
  assert(active.verified && active.mode === 'full');
  await remove(client, active.copy, active.generation);
  assert.equal(unwrap(await client.environments.list()).total, 0);
  assert(unwrap(await client.storage.check()).healthy);
  const usage = unwrap(await client.storage.usage());
  const { diskFree, available, ...usageFields } = usage;
  assert(diskFree > 0 && available > 0);
  assert.deepEqual(
    { ...(json(['storage', 'usage']).data as object), diskFree, available },
    { ...usageFields, diskFree, available },
  );
  screen(
    'Storage',
    cliRun(['storage', 'usage']).stdout,
    /^(storage |Capacity |Library |Reserved |Available |Quarantined |Working volumes |Next )/,
  );
  console.log('M16 reservation CI SDK full restore removal verified');
}
const client = openLocal({ home });
try {
  if (mode) {
    const plan = Envelope.parse(JSON.parse(readFileSync(planFile, 'utf8')));
    if (mode === 'grant') {
      const grant = unwrap(
        await client.automation.enroll(plan, {
          confirm: async (review) =>
            review.action === 'automation enroll' && review.target === plan.id,
        }),
      );
      process.stdout.write(JSON.stringify({ id: grant.id }));
    } else if (mode === 'cancel') {
      const changed = unwrap(
        await client.operations.cancel(plan.id, {
          confirm: async (review) => review.target === plan.id && review.action === 'cancel',
        }),
      );
      process.stdout.write(JSON.stringify({ id: changed.id }));
    } else if (mode === 'interrupt')
      await client.operations.execute(plan, {
        decide: fixed,
        onEvent: (n) => {
          if (n.stage === 'import') process.kill(process.pid, 'SIGKILL');
        },
      });
  } else await main(client);
} catch (e) {
  const at = e instanceof Error ? e.stack?.match(/m16\.ts:\d+/)?.[0] : 'unknown';
  console.log('M16 rejected', stage, at);
  process.exitCode = 1;
} finally {
  client.close();
  if (!mode) rmSync(dir, { recursive: true, force: true });
}
