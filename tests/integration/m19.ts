import { syncBuiltinESMExports } from 'node:module';
import fs, {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  statSync,
  chmodSync,
  unlinkSync,
  symlinkSync,
  renameSync,
  truncateSync,
} from 'node:fs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  openLocal,
  unwrap,
  Envelope,
  type Response,
  type Change,
  type Exchange,
} from '@freezeci/sdk';
import { access } from '../../packages/storage-local/dist/developer/plans.js';
import { find, verifyCapture } from '../../packages/storage-local/dist/evidence.js';
import { sha } from '../../packages/storage-local/dist/keys.js';
import { current, sentinel } from './m15-controls.ts';
import { verifyReports, mutations, cases } from './m19-faults.ts';
const phase = process.argv[2]!,
  dir = process.argv[3]!,
  side = process.argv[4] ?? phase;
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' && /^\/tmp\/fz19\.[a-zA-Z0-9]+$/.test(dir),
);
const home = join(dir, side === 'produce' ? 'sender/vault' : 'receiver');
const box = home + '.exchange',
  cli = resolve('apps/cli/dist/main.js'),
  planFile = join(dir, 'intent');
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
        .replace(/age1[a-z0-9]{58}/g, '<recipient>')
        .replace(/[0-9a-f]{64}/g, '<digest>')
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
  console.log('M19 screen ' + JSON.stringify({ name, lines }));
}
function tick(label: string, start: number, bytes = 0) {
  console.log(
    'M19 measure ' +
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

function reject(v: Response, why: string) {
  if (v.problem?.reason !== why) {
    stage += ' expected ' + why + ' got ' + (v.problem?.reason ?? 'success');
    throw Error('unexpected result');
  }
}
async function plan(a: Change) {
  stage = a.command;
  const answer = await client.operations.plan(a);
  ok(answer);
  return unwrap(answer);
}
function execute(p: Envelope) {
  return client.operations.execute(p, { decide: async (v) => v.digest === p.digest });
}
async function apply(a: Change) {
  const p = await plan(a);
  return ok(await execute(p)).data as Record<string, unknown>;
}
async function changed(a: Exchange) {
  const p = await plan(a);
  const r = await client.exchange.execute(p, { decide: async (v) => p.digest === v.digest });
  return ok(r).data as Record<string, unknown>;
}
const usage = async () => unwrap(await client.storage.usage());
const init = async () => {
  ok(await client.storage.initialize({ confirm: async (v) => v.action === 'storage init' }));
  reject(
    await client.exchange.plan({ command: 'exchange adopt', file: 'none.freezeci' }),
    'missing-key',
  );
  await changed({ command: 'exchange init' });
  return unwrap(await client.exchange.identity());
};
const adopted = (file: string): Exchange => ({
  command: 'exchange adopt',
  file: file + '.freezeci',
});
async function validate(target: string) {
  return access(options, false, async (s) => {
    const c = find(s, target);
    await verifyCapture(s, c);
    return {
      capture: c.id,
      project: c.project,
      manifest: c.manifest,
      signature: sha(c.signature),
      parts: c.parts.map((p) => [p.role, p.component, p.hash, p.size]),
    };
  });
}
const kill = async (p: Envelope, when: string) => {
  stage = 'interrupt ' + when;
  writeFileSync(planFile, JSON.stringify(p), { mode: 0o600 });
  const child = spawnSync(process.execPath, [process.argv[1]!, when, dir, phase], {
    timeout: limit,
  });
  unlinkSync(planFile);
  assert.equal(child.signal, 'SIGKILL');
};
async function recover(id: string) {
  const p = await client.operations.recover(id);
  ok(p);
  ok(await execute(unwrap(p)));
  const receipt = await changed({ command: 'storage recover', target: id });
  assert.equal(receipt.state, 'settled');
  const u = await usage();
  assert.equal(u.staged + u.reserved + u.residualFiles, 0);
}
const filter =
  /^(Review |Request |Project |Scope |Plan |capture |investigation |producer |exporter |recipient |Recipient |selection |mode |file |format |manifest |destination |plain |wireBytes |warning |restoration |Preview only|authenticated |executable |receipt |action |restore |Peak |Eligible |Estimated |Logical |Retained |Included |Excluded |Permanent |Private |Offline )/;
const prepare = async () => {
  const x = await init();
  writeFileSync(join(dir, 'recipient'), x.recipient, { mode: 0o600, flag: 'wx' });
};
async function produce() {
  const sender = await init();
  const recipient = readFileSync(join(dir, 'recipient'), 'utf8');
  assert.notEqual(sender.recipient, recipient);
  const revision = process.env.FREEZECI_APPROVED_SHA!;
  assert(process.env.GITHUB_SHA === revision);
  const expected = [];
  for (const name of ['checkout', 'reservation'] as const) {
    project = name;
    await apply({ command: 'capture run', project: name, revision, retries: 1, shard: 'portable' });
    const items = unwrap(await client.investigations.list({ project: name })).items;
    const target = items.find((x) => x.status === 'failed')!.id;
    const original = await validate(target);
    const publish = (selection: 'full' | 'database-only', file: string): Exchange => ({
      command: 'exchange export',
      recipient,
      target,
      file,
      selection,
    });
    const send = async (selection: 'full' | 'database-only', file: string, id = target) => {
      const a = { ...publish(selection, file), target: id } as Exchange;
      const start = performance.now();
      const p = await plan(a);
      assert(!existsSync(join(box, file)));
      if (name === 'checkout' && id === target) {
        const out = await terminal(
          ['exchange', 'export', id, '--mode', selection, '--file', file, '--recipient', recipient],
          [],
        );
        screen(selection === 'full' ? 'Full export' : 'Database-only export', out, filter);
      }
      const executing = performance.now();
      const result = ok(
        await client.exchange.execute(p, { decide: async (r) => r.digest === p.digest }),
      ).data as Record<string, unknown>;
      const bytes = statSync(join(box, file));
      assert.equal(bytes.mode & 0o777, 0o600);
      assert.equal(bytes.size, p.details.wireBytes);
      assert.equal(result.wireBytes, bytes.size);
      assert.equal(result.recipientDecryption, 'unverified');
      tick(id === target ? 'export ' + selection : 'export peer', executing, bytes.size);
      console.log(
        'M19 measure ' +
          JSON.stringify({
            project,
            label: 'archive ' + (id === target ? selection : 'peer'),
            plain: p.details.plain,
            bytes: bytes.size,
            journey: Math.round(performance.now() - start),
          }),
      );
      reject(await client.exchange.plan(a), 'destination');
    };
    if (name === 'checkout') {
      const a = publish('database-only', 'interrupted.freezeci');
      reject(await client.exchange.plan({ ...a, file: '../escape.freezeci' } as Exchange), 'usage');
      chmodSync(box, 0o755);
      reject(await client.exchange.plan(a), 'unsafe');
      chmodSync(box, 0o700);
      const p = await plan(a);
      reject(await client.exchange.execute(p, { decide: async () => false }), 'denied');
      await kill(p, 'export-write');
      assert.equal(unwrap(await client.storage.diagnostics()).transfers.length, 1);
      await recover(p.id);
      assert(!existsSync(join(box, 'interrupted.freezeci')));
      for (const attack of ['collision', 'alter', 'cancel']) {
        const q = await plan(a);
        const path = join(box, 'interrupted.freezeci');
        const abort = new AbortController();
        const result = await client.exchange.execute(q, {
          signal: abort.signal,
          decide: async (v) => v.digest === q.digest,
          onEvent: (e) => {
            if (e.stage !== 'commit') return;
            if (attack === 'collision')
              writeFileSync(path, 'unrelated', { flag: 'wx', mode: 0o600 });
            else if (attack === 'alter') {
              const part = join(box, q.id + '.partial');
              const b = readFileSync(part);
              b[b.length - 1] = b[b.length - 1]! ^ 1;
              writeFileSync(part, b);
            } else abort.abort();
          },
        });
        reject(result, attack === 'cancel' ? 'cancelled' : 'ownership');
        const interrupted = await usage();
        assert.equal(interrupted.reserved, 0);
        assert(interrupted.externalStaging > 0);
        await recover(q.id);
        if (attack === 'collision') {
          assert.equal(readFileSync(path, 'utf8'), 'unrelated');
          unlinkSync(path);
        } else assert(!existsSync(path));
      }

      for (const kind of ['diagnostic', 'table', 'log'] as const) {
        const r = await changed({
          command: 'exchange report',
          kind,
          target,
          recipient,
          file: kind + '.freezeci',
        });
        assert(Number(r.wireBytes) < 9000);
      }
    }
    await send('database-only', name + '-db.freezeci');
    await send('full', name + '-full.freezeci');
    const peer = items.find((x) => x.status === 'passed');
    assert(peer);
    await send('full', name + '-peer.freezeci', peer.id);
    const retry = await validate(peer.id);
    if (name === 'checkout') await access(options, false, (s) => mutations(s, target, recipient));
    assert.deepEqual(await validate(target), original);
    expected.push({ name, original, retry, producer: sender.producer, exporter: sender.exporter });
    for (const x of items) await apply({ command: 'cleanup', target: x.id });
    assert.equal((await usage()).physical, 0);
    console.log('M19 verified', name, 'publication export preservation');
  }
  writeFileSync(join(dir, 'expected'), JSON.stringify(expected), { mode: 0o600, flag: 'wx' });
  return expected;
}
type Sample = Awaited<ReturnType<typeof produce>>[number];
async function negatives() {
  const invalid = {
    ...cases,
    diagnostic: 'archive-format',
    table: 'archive-format',
    log: 'archive-format',
  };
  const baseline = await usage();
  for (const [name, why] of Object.entries(invalid)) {
    stage = 'reject ' + name;
    reject(await client.exchange.plan(adopted(name)), why);
    const u = await usage();
    assert.equal(u.physical, baseline.physical);
    assert.equal(u.reserved + u.residualFiles, 0);
  }
  symlinkSync('checkout-db.freezeci', join(box, 'link.freezeci'));
  reject(await client.exchange.plan(adopted('link')), 'unsafe');
  unlinkSync(join(box, 'link.freezeci'));
  const large = join(box, 'big.freezeci');
  writeFileSync(large, '', { mode: 0o600, flag: 'wx' });
  truncateSync(large, 256000001);
  reject(await client.exchange.plan(adopted('big')), 'archive-limit');
  unlinkSync(large);
  reject(await client.exchange.plan(adopted('absent-file')), 'unavailable');
  assert.equal(unwrap(await client.investigations.list()).total, 0);
  console.log('M19 verified rejection matrix', Object.keys(invalid).length);
}
async function interrupted() {
  const a = adopted('checkout-db');
  for (const when of ['import-write', 'commit', 'import-link']) {
    const p = await plan(a);
    await kill(p, when);
    assert.equal(unwrap(await client.investigations.list()).total, 0);
    reject(await client.exchange.plan(a), 'incomplete');
    if (when === 'commit') {
      const file = join(home, 'staging', readdirSync(join(home, 'staging'))[0]!);
      const moved = join(dir, 'unrelated');
      renameSync(file, moved);
      writeFileSync(file, 'unrelated', { mode: 0o600, flag: 'wx' });
      reject(await client.operations.recover(p.id), 'ownership');
      assert.equal(readFileSync(file, 'utf8'), 'unrelated');
      unlinkSync(file);
      renameSync(moved, file);
    }
    await recover(p.id);
    assert.equal((await usage()).physical, 0);
  }
  await apply({
    command: 'storage limits',
    limits: { capacity: 128, minimumFree: 536870912, days: 7 },
  });
  reject(await client.exchange.plan(a), 'quota');
  await apply({
    command: 'storage limits',
    limits: { capacity: 10000000000, minimumFree: Number.MAX_SAFE_INTEGER - 1000000, days: 7 },
  });
  reject(await client.exchange.plan(a), 'reserve');
  await apply({
    command: 'storage limits',
    limits: { capacity: 10000000000, minimumFree: 536870912, days: 7 },
  });
  const p = await plan(a),
    input = join(box, 'checkout-db.freezeci');
  renameSync(input, input + '.hold');
  fs.copyFileSync(input + '.hold', input);
  reject(await execute(p), 'conflict');
  unlinkSync(input);
  renameSync(input + '.hold', input);
  assert.equal((await usage()).physical, 0);
  console.log('M19 verified interruption capacity replacement recovery');
}
async function receiveOne(sample: Sample) {
  const { original, name, retry } = sample;
  const target = original.capture;
  project = name;
  const db = adopted(name + '-db'),
    full = adopted(name + '-full');
  const trust = (role: 'producer' | 'exporter', allow = true): Exchange => ({
    command: allow ? 'exchange trust' : 'exchange revoke',
    project: original.project,
    role,
    fingerprint: sample[role],
  });
  reject(await client.exchange.plan(db), 'exporter');
  await changed(trust('exporter'));
  reject(await client.exchange.plan(db), 'producer');
  await changed(trust('producer'));
  if (name === 'checkout') {
    await access(options, false, (s) => verifyReports(s, sample.exporter));
    await negatives();
    await interrupted();
  }
  const first = performance.now();
  const review = await plan(db);
  assert.equal(review.details.executable, false);
  assert.equal((await usage()).physical, 0);
  if (name === 'checkout') {
    screen(
      'Import preview',
      await terminal(['exchange', 'adopt', 'checkout-db.freezeci'], []),
      filter,
    );
  }
  const requestId = name === 'checkout' ? randomUUID() : review.id;
  if (name === 'checkout') {
    const req = requestId;
    screen(
      'Adoption receipt',
      await terminal(
        ['exchange', 'adopt', 'checkout-db.freezeci', '--request-id', req, '--apply'],
        [req],
      ),
      filter,
    );
  } else await kill(review, 'finished');
  const previous = unwrap(await client.operations.show(requestId));
  assert(previous.result?.ok);
  const receipt = previous.result.data as Record<string, unknown>;
  assert.equal(receipt.action, 'adopt');
  if (name === 'reservation') reject(await execute(review), 'replayed');
  tick('database adoption', first, Number(review.details.bytes));
  const subset = await validate(target);
  const view = unwrap(await client.investigations.overview(target));
  assert.equal(view.availability, 'database-only');
  assert.equal(view.components.find((x) => x.role === 'image')?.state, 'unavailable');
  assert((await terminal(['inspect', target], [])).includes('excluded-by-selection'));
  assert.deepEqual(subset, { ...original, parts: original.parts.filter((x) => x[0] !== 'image') });
  const duplicate = await changed(db);
  assert.equal(duplicate.action, 'existing');
  assert.equal(receipt.receipt, duplicate.receipt);
  if (name === 'checkout') {
    reject(await client.exchange.plan(adopted('collision')), 'conflict');
    reject(await client.exchange.plan(adopted('conflict')), 'conflict');
    screen(
      'Conflict',
      await terminal(['exchange', 'adopt', 'conflict.freezeci'], [], 6),
      /FZ-CONFLICT|^Next |^Reason |^The request/,
    );
  }
  reject(
    await client.operations.plan({ command: 'restore', mode: 'full', target, idleMinutes: 0 }),
    'mode',
  );
  const stale = await plan({ command: 'cleanup', target });
  const restore = async (mode: 'database-only' | 'full') => {
    const p = await plan({ command: 'restore', mode, target, idleMinutes: 0 });
    const start = performance.now();
    ok(await execute(p));
    tick('restore ' + mode, start);
    return p.scope;
  };
  const dbCopy = await restore('database-only');
  const remove = async (id: string) => apply({ command: 'env remove', target: id, generation: 1 });
  reject(await execute(stale), 'conflict');
  reject(await client.operations.plan({ command: 'cleanup', target }), 'pinned');
  await remove(dbCopy);
  await changed(trust('exporter', false));
  reject(await client.exchange.plan(full), 'exporter');
  reject(await client.investigations.overview(target), 'exporter');
  await changed(trust('exporter'));
  const before = await usage();
  const started = performance.now();
  const supplement = await changed(full);
  assert.equal(supplement.action, 'supplement');
  assert.equal(
    unwrap(await client.investigations.overview(target)).components.find((x) => x.role === 'image')
      ?.state,
    'saved',
  );
  tick('full supplement', started, Number(supplement.bytes));
  assert.deepEqual(await validate(target), original);
  const after = await usage();
  assert(after.physical > before.physical);
  assert.equal((await changed(full)).receipt, supplement.receipt);
  assert.equal((await changed(db)).receipt, receipt.receipt);
  assert.equal((await usage()).physical, after.physical);
  const clear = await plan({ command: 'cleanup', target });
  const peerTime = performance.now();
  const incoming = await plan(adopted(name + '-peer'));
  let competing: Promise<Response> | undefined;
  const adoptedPeer = await client.operations.execute(incoming, {
    decide: async (v) => v.digest === incoming.digest,
    onEvent: (v) => {
      if (v.stage === 'stage-evidence') competing = execute(clear);
    },
  });
  ok(adoptedPeer);
  tick('full peer adoption', peerTime, Number(incoming.details.bytes));
  assert(competing);
  const raced = [adoptedPeer, await competing];
  const winners = raced.filter((x) => x.ok);
  assert.equal(winners.length, 1);
  const failed = raced.find((x) => !x.ok)!;
  assert(['conflict', 'busy', 'incomplete'].includes(failed.problem!.reason));
  assert(raced[0]!.ok);
  assert.deepEqual(await validate(retry.capture), retry);
  const shared = await usage();
  assert(shared.deduplicationSavings > 0);
  assert.equal(shared.uniquePayload + shared.deduplicationSavings, shared.logical);
  const info = unwrap(await client.storage.dependencies(target));
  assert(info.objects.some((x) => x.role === 'image' && x.other.includes(retry.capture)));
  console.log(
    'M19 measure ' +
      JSON.stringify({
        project,
        label: 'shared storage',
        logical: shared.logical,
        physical: shared.physical,
        saved: shared.deduplicationSavings,
        selected: info.reclaimable,
      }),
  );
  const a = await restore('full');
  const unmodified = await current(options, a);
  const beforeEdit = name === 'checkout' ? 2400 : 8;
  await apply({
    command: 'db edit',
    target: a,
    edit: { kind: 'update', before: beforeEdit, after: beforeEdit + 1 },
  });
  assert.notEqual((await current(options, a)).facts, unmodified.facts);
  const cp = await apply({ command: 'checkpoint create', target: a, label: 'reviewed' });
  const id = String((cp.payload as Record<string, unknown>).id);
  await apply({ command: 'env stop', target: a, generation: 1 });
  const blocked = unwrap(await client.storage.dependencies(target));
  assert(
    blocked.protected.includes('working-copy') &&
      blocked.protected.includes('checkpoint') &&
      blocked.protected.includes('modified-or-pending'),
  );
  reject(await client.operations.plan({ command: 'cleanup', target }), 'pinned');
  assert.deepEqual(await validate(target), original);
  await remove(a);
  reject(await client.operations.plan({ command: 'cleanup', target }), 'pinned');
  await apply({ command: 'checkpoint remove', target: id });
  reject(await client.exchange.plan({ command: 'storage sweep', target }), 'protected');
  const old = await plan({ command: 'cleanup', target });
  await apply({ command: 'pin', target });
  reject(await execute(old), 'conflict');
  if (name === 'checkout') {
    screen(
      'Deletion refused',
      await terminal(['cleanup', '--capture', target], [], 3),
      /FZ-AUTH|^Next |^The approval|^Explicitly/,
    );
    screen(
      'Storage diagnostics',
      await terminal(['storage', 'usage'], []),
      /^(Capacity |Library |Working |Reserved |Available |Quarantined |Checkpoints |Next |Logical |Evidence |Deduplication )/,
    );
  }
  await apply({ command: 'unpin', target });
  const clean = await plan({ command: 'cleanup', target });
  if (name === 'checkout') {
    screen('Cleanup review', await terminal(['cleanup', '--capture', target], []), filter);
    screen(
      'Verified reclamation',
      await terminal(['cleanup', '--capture', target, '--apply'], [target]),
      /^(cleanup |action |status |reclaimed |verifiedAbsent |estimated |dockerLayersReclaimed |operation )/,
    );
  } else {
    const clock = Date.now;
    try {
      const future = clock() + 8 * 86400000;
      Date.now = () => future;
      const review = unwrap(await client.storage.dependencies(target));
      assert(review.eligible && review.expired);
      assert.equal((await usage()).physical, shared.physical);
      const result = await changed({ command: 'storage sweep', target });
      assert.equal(result.reclaimed, info.reclaimable);
    } finally {
      Date.now = clock;
    }
    reject(await execute(clean), 'conflict');
  }
  assert.equal(shared.physical - (await usage()).physical, info.reclaimable);
  assert.deepEqual(await validate(retry.capture), retry);
  const removal = await plan({ command: 'cleanup', target: retry.capture });
  await kill(removal, 'delete');
  const pending = await usage();
  assert(pending.pendingDeletion > 0);
  await apply({ command: 'storage reconcile' });
  await apply({ command: 'storage reconcile' });
  const empty = await usage();
  assert.equal(empty.physical + empty.reserved + empty.residualFiles + empty.logical, 0);
  assert(unwrap(await client.storage.check()).healthy);
  console.log(
    'M19 measure ' +
      JSON.stringify({
        project,
        label: 'verified reclaimed',
        bytes: shared.physical,
        pending: pending.pendingDeletion,
        remaining: empty.physical,
      }),
  );
  console.log(
    'M19 verified',
    name,
    'identity signatures deduplication separate restore retention and deletion',
  );
}
async function child() {
  const p = Envelope.parse(JSON.parse(readFileSync(planFile, 'utf8')));
  fs.writeSync = new Proxy(fs.writeSync, {
    apply(fn, self, args) {
      const r = Reflect.apply(fn, self, args);
      const path = fs.readlinkSync('/proc/self/fd/' + args[0]);
      if (
        (phase === 'export-write' && path.endsWith('.partial')) ||
        (phase === 'import-write' && path.startsWith(join(home, 'staging') + '/'))
      )
        process.kill(process.pid, 'SIGKILL');
      return r;
    },
  });
  fs.linkSync = new Proxy(fs.linkSync, {
    apply(fn, self, args) {
      const r = Reflect.apply(fn, self, args);
      if (phase === 'import-link' && String(args[1]).startsWith(join(home, 'objects') + '/'))
        process.kill(process.pid, 'SIGKILL');
      return r;
    },
  });
  fs.unlinkSync = new Proxy(fs.unlinkSync, {
    apply(fn, self, args) {
      const r = Reflect.apply(fn, self, args);
      if (phase === 'delete' && String(args[0]).startsWith(join(home, 'objects') + '/'))
        process.kill(process.pid, 'SIGKILL');
      return r;
    },
  });
  syncBuiltinESMExports();
  await client.operations.execute(p, {
    decide: async (x) => x.digest === p.digest,
    onEvent: (event) => {
      if (event.stage === phase) process.kill(process.pid, 'SIGKILL');
    },
  });
  throw Error('injection missing');
}
async function receive() {
  assert(!existsSync(join(dir, 'sender')));
  const samples = JSON.parse(readFileSync(join(dir, 'expected'), 'utf8')) as Sample[];
  assert.equal(samples.length, 2);
  const release = await sentinel(dir);
  try {
    for (const sample of samples) await receiveOne(sample);
  } finally {
    await release();
  }
  assert.equal(unwrap(await client.investigations.list()).total, 0);
  for (const file of readdirSync(box)) {
    assert(/^[a-z-]+\.freezeci$/.test(file));
    unlinkSync(join(box, file));
  }
  assert.equal(readdirSync(box).length, 0);
  console.log('M19 verified receiver cleanup and sentinel');
}
try {
  if (phase === 'prepare') await prepare();
  else if (phase === 'produce') await produce();
  else if (phase === 'receive') await receive();
  else await child();
} catch (e) {
  const at = e instanceof Error ? e.stack?.match(/m19(?:-faults)?\.ts:\d+/)?.[0] : undefined;
  const reason =
    e && typeof e === 'object' && 'reason' in e && /^[a-z-]{1,30}$/.test(String(e.reason))
      ? e.reason
      : 'check';
  console.log('M19 rejected', stage, at, reason);
  process.exitCode = 1;
} finally {
  client.close();
}
