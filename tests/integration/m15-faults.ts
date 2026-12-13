import { strict as assert } from 'node:assert';
import processes, { spawn } from 'node:child_process';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { environments, type Experiment } from '@freezeci/local';
import { ids, volumes } from '../../packages/storage-local/dist/restore/resources.js';
import { RestoreFault } from '../../packages/storage-local/dist/restore/types.js';
type Api = ReturnType<typeof environments>;
const yes = async () => true;
const path = fileURLToPath(import.meta.url);
async function approve(api: Api, input: Experiment) {
  const r = await api.preview(input);
  assert.ok(r.result === 'preview');
  return r.plan;
}
async function interrupt<T>(kind: string, operation: (signal: AbortSignal) => Promise<T>) {
  const clock = Date.now;
  const launch = processes.spawn;
  const controller = new AbortController();
  let hits = 0;
  try {
    processes.spawn = new Proxy(launch, {
      apply(fn, receiver, args) {
        const cmd = args[1] as string[];
        if (args[0] !== 'docker' || !Array.isArray(cmd)) return Reflect.apply(fn, receiver, args);
        const c = cmd.slice(2);
        if (kind === 'startup' && c[0] === 'create' && c.includes('DB_SERVICE=localhost')) {
          hits++;
          throw new RestoreFault('startup');
        }
        if (
          kind === 'health' &&
          c[0] === 'exec' &&
          c.at(-1)?.includes("fetch('http://127.0.0.1:3000/ready")
        ) {
          hits++;
          throw new RestoreFault('health');
        }
        const child: ReturnType<typeof spawn> = Reflect.apply(fn, receiver, args);
        if (kind === 'kill' && c[0] === 'rm')
          child.once('close', (status) => {
            if (status === 0) process.kill(process.pid, 'SIGKILL');
          });
        if (kind === 'expiry' && c[0] === 'exec' && c.includes('initdb')) {
          hits++;
          Date.now = () => clock() + 300001;
        }
        if (
          kind === 'cancel-late' &&
          !hits &&
          c[0] === 'exec' &&
          c.at(-1)?.includes("fetch('http://127.0.0.1:3000/ready")
        ) {
          hits++;
          controller.abort();
        }
        if (kind === 'cancel' && c[0] === 'exec' && c.includes('initdb')) {
          hits++;
          controller.abort();
        }
        if (kind === 'import' && c.includes('psql') && c.includes('sample_import') && child.stdin) {
          const sink = child.stdin;
          sink.end = new Proxy(sink.end, {
            apply(end, stream, parts) {
              const text = String(parts[0]);
              const point = text.indexOf('\n\\.\n');
              if (point > 0) {
                hits++;
                parts[0] = text.slice(0, point + 4) + 'select 1/0;\n';
              }
              return Reflect.apply(end, stream, parts);
            },
          });
        }
        return child;
      },
    });
    syncBuiltinESMExports();
    const result = await operation(controller.signal);
    assert.equal(hits, 1);
    return result;
  } finally {
    Date.now = clock;
    processes.spawn = launch;
    syncBuiltinESMExports();
  }
}
if (process.argv[1] === path) {
  const api = environments({ home: process.argv[2]!, provider: 'secret-service' });
  const p = await approve(api, { action: 'remove', copy: process.argv[3]!, generation: 1 });
  await interrupt('kill', (signal) => api.apply(p, yes, signal));
}
export async function faults(api: Api, home: string, capture: string) {
  const full = { action: 'restore', capture, mode: 'full' } as const;
  const containers = await ids(),
    before = await volumes();
  for (const [name, stage] of [
    ['cancel', 'isolation-before'],
    ['import', 'import'],
    ['expiry', 'isolation-before'],
    ['cancel-late', 'original-again'],
    ['startup', 'application'],
    ['health', 'application'],
  ] as const) {
    const plan = await approve(api, full);
    const r = await interrupt(name, (signal) => api.apply(plan, yes, signal));
    console.log('M15 negative', name, r.result, r.reason, 'phase' in r ? r.phase : 'blocked');
    assert.ok(
      'checks' in r &&
        !r.ready &&
        r.phase === 'removed' &&
        r.reason === (name.startsWith('cancel') ? 'cancelled' : name) &&
        r.result === (name.startsWith('cancel') ? 'cancelled' : 'failed'),
    );
    assert.equal(r.checks.at(-1)?.name, stage);
    assert.deepEqual(await ids(), containers);
    assert.deepEqual(await volumes(), before);
  }
  const lost = await approve(api, full);
  const scratch = new DatabaseSync(':memory:');
  const prototype: StatementSync = Object.getPrototypeOf(scratch.prepare('select 1'));
  scratch.close();
  const writer = prototype.run;
  let missed = 0;
  try {
    prototype.run = new Proxy(writer, {
      apply(fn, self, args) {
        if (
          typeof args[1] === 'string' &&
          args[1].startsWith('{"type":"work"') &&
          JSON.parse(args[1]).value.intent === 'receipt'
        ) {
          missed++;
          throw Error('simulated interrupted commit');
        }
        return Reflect.apply(fn, self, args);
      },
    });
    const r = await api.apply(lost, yes);
    assert.ok(
      missed === 1 && r.result === 'degraded' && r.reason === 'receipt-recovery' && !r.ready,
    );
  } finally {
    prototype.run = writer;
  }
  const pendingReceipt = await api.status();
  assert.ok(
    pendingReceipt.result === 'status' &&
      pendingReceipt.copies.some(
        (item) => item.copy === lost.copy && item.result === null && !item.ready,
      ),
  );
  const repair = await api.apply(
    await approve(api, { action: 'recover', copy: lost.copy, generation: 1 }),
    yes,
  );
  assert.ok('phase' in repair && repair.phase === 'removed' && repair.result === 'complete');
  assert.deepEqual(await ids(), containers);
  assert.deepEqual(await volumes(), before);
  console.log(
    'M15 interrupted receipt commit degraded, pending history recovered, inventory restored',
  );
  const p = await approve(api, full),
    q = await approve(api, full);
  const results = await Promise.all([api.apply(p, yes), api.apply(q, yes)]);
  const winner = results.find((r) => 'copy' in r && r.ready);
  assert.ok(
    winner && 'copy' in winner && results.some((r) => r.reason === 'stale' || r.reason === 'busy'),
  );
  assert.equal((await api.apply(p, yes)).reason, 'stale');
  const target = { copy: winner.copy, generation: winner.generation };
  const wrong = await api.preview({ ...target, generation: 2, action: 'remove' });
  assert.ok(wrong.result === 'blocked' && wrong.reason === 'stale');
  const child = spawn(process.execPath, [path, home, winner.copy], { stdio: 'ignore' });
  const [exit, signal] = await once(child, 'close');
  assert.equal(exit, null);
  assert.equal(signal, 'SIGKILL');
  console.log('M15 live command killed after acknowledged Docker detach');
  const pending = await api.status();
  assert.ok(
    pending.result === 'status' &&
      pending.copies.some(
        (c) => c.copy === winner.copy && !c.ready && c.phase === 'removing' && c.result === null,
      ),
  );
  const request = { ...target, action: 'recover' } as const;
  const fixed = await api.apply(await approve(api, request), yes);
  assert.ok('phase' in fixed && fixed.phase === 'removed' && fixed.result === 'complete');
  const repeat = await api.preview(request);
  assert.ok(repeat.result === 'blocked' && repeat.reason === 'stale');
  assert.deepEqual(await ids(), containers);
  assert.deepEqual(await volumes(), before);
  console.log(
    'M15 concurrent plans fenced, command SIGKILL after Docker removal, exact recovery and repeat refusal passed',
  );
}
