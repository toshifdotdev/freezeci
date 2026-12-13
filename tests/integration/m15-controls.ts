import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { type environments, library } from '@freezeci/local';
import { unlock } from '../../packages/storage-local/dist/keys.js';
import { session, type Session } from '../../packages/storage-local/dist/ledger.js';
import { verifyCapture, find } from '../../packages/storage-local/dist/evidence.js';
import { verifyObject } from '../../packages/storage-local/dist/objects.js';
import { query } from '../../packages/storage-local/dist/capture/postgres.js';
import { docker, inspect } from '../../packages/storage-local/dist/capture/process.js';
import { databaseBase } from '../../packages/storage-local/dist/capture/archive.js';
import { inventory, ids } from '../../packages/storage-local/dist/restore/resources.js';
import { projects } from '../../packages/storage-local/dist/restore/profiles.js';
import { code, type Work } from '../../packages/storage-local/dist/restore/types.js';
import {
  qualify,
  capacity,
  verifyHeader,
} from '../../packages/storage-local/dist/restore/eligibility.js';
type Api = ReturnType<typeof environments>;
type Config = { home: string; provider: 'secret-service' };
async function read<T>(o: Config, fn: (s: Session) => Promise<T>) {
  return session(o.home, o.provider, false, fn, (id) => unlock(o.provider, id));
}
export async function current(o: Config, id: string) {
  return read(o, async (s) => structuredClone(s.state.work.get(id)!));
}
const yes = async () => true;
export async function controls(o: Config, api: Api, capture: string, root: string) {
  const full = { action: 'restore', capture, mode: 'full' } as const;
  const original = await ids();
  const plan = async () => {
    const r = await api.preview(full);
    if (r.result !== 'preview') console.log('M15 preview denial', r.reason);
    assert.ok(r.result === 'preview');
    return r.plan;
  };
  const denied = await plan();
  assert.equal((await api.apply(denied, async () => false)).reason, 'approval');
  assert.equal((await api.apply(denied, yes)).reason, 'stale');
  const modified = await plan();
  assert.equal((await api.apply({ ...modified, mode: 'database-only' }, yes)).reason, 'stale');
  const expired = await plan(),
    now = Date.now;
  try {
    Date.now = () => expired.expires + 1;
    assert.equal((await api.apply(expired, yes)).reason, 'expiry');
  } finally {
    Date.now = now;
  }
  const signal = AbortSignal.abort();
  assert.equal((await api.apply(await plan(), yes, signal)).reason, 'cancelled');
  const missing = await api.preview({ ...full, capture: randomUUID() });
  assert.ok(missing.result === 'blocked' && missing.reason === 'unavailable');
  await read(o, async (s) => {
    const c = find(s, capture);
    const doc = await verifyCapture(s, c);
    assert.ok(doc.recipe.mode === 'full' && doc.build.state === 'verified');
    const db = 'sha256:' + doc.recipe.services[0]!.image;
    const check = (next: unknown, match: RegExp) =>
      assert.throws(() => qualify(next as typeof doc, 'database-only', db), match);
    check({ ...doc, build: { ...doc.build, platform: 'unknown' } }, /image/);
    check({ ...doc, build: { ...doc.build, image: '0'.repeat(64) } }, /graph/);
    check({ ...doc, runtime: { ...doc.runtime, importTool: '16.0' } }, /tools/);
    check({ ...doc, runtime: { ...doc.runtime, extensions: ['missing'] } }, /extensions/);
    check({ ...doc, timing: { ...doc.timing, order: 'unproved' } }, /timing/);
    check({ ...doc, recipe: { ...doc.recipe, services: [] } }, /graph/);
    check(
      {
        ...doc,
        policy: { ...doc.policy, application: { ...doc.policy.application, mocks: ['unknown'] } },
      },
      /graph/,
    );
    assert.throws(() => capacity(1, 2, 3), /capacity/);
    const damaged = join(root, 'damaged');
    const part = c.parts.find((x) => x.role === 'database')!;
    const clear: Buffer[] = [];
    verifyObject(s.root, s.ring, part, undefined, (b) => clear.push(Buffer.from(b)));
    const dump = Buffer.concat(clear);
    verifyHeader(dump, projects.checkout);
    assert.throws(() => verifyHeader(dump, projects.reservation), /schema/);
    assert.throws(() => verifyHeader(dump.subarray(1), projects.checkout), /dump/);
    assert.throws(
      () =>
        verifyHeader(Buffer.concat([dump, Buffer.from('CREATE EXTENSION ')]), projects.checkout),
      /extensions/,
    );
    const data = readFileSync(join(o.home, 'objects', part.file));
    data[32] = data[32]! ^ 1;
    writeFileSync(damaged, data, { mode: 0o600 });
    assert.throws(() => verifyObject(s.root, s.ring, part, damaged), /corrupt/);
    unlinkSync(damaged);
    assert.throws(() => verifyObject(s.root, s.ring, part, damaged), /unavailable/);
    await assert.rejects(
      () => verifyCapture(s, { ...c, signature: '0'.repeat(128) }),
      (err) => code(err) === 'untrusted',
    );
    s.ring.revoked.push(c.signer);
    await assert.rejects(
      () => verifyCapture(s, c),
      (err) => code(err) === 'revoked',
    );
  });
  assert.deepEqual(await ids(), original);
  console.log(
    'M15 rejected missing, damaged, wrong authority, changed graph, extensions, platform, capacity, expired, modified, cancelled and replayed plans before allocation',
  );
}
export async function independent(o: Config, a: Work, b: Work) {
  assert.ok(
    a.db !== b.db &&
      a.app !== b.app &&
      a.volume !== b.volume &&
      a.copy !== b.copy &&
      a.owner !== b.owner,
  );
  const api = library(o);
  try {
    await assert.rejects(
      () => api.plan({ action: 'remove', target: a.capture }),
      (err) => code(err) === 'pinned',
    );
  } finally {
    api.close();
  }
  await assert.rejects(
    () => inventory({ ...a, owner: randomUUID() }),
    (err) => code(err) === 'ownership',
  );
  await assert.rejects(
    () => inventory({ ...a, sentinel: 'wrong' }),
    (err) => code(err) === 'ownership',
  );
  await assert.rejects(
    () => inventory({ ...a, sentinel: '' }),
    (err) => code(err) === 'ownership',
  );
  await assert.rejects(
    () => inventory({ ...a, db: '' }),
    (err) => code(err) === 'ownership',
  );
  const marker = 'fz15-' + randomUUID();
  const peerBaseline = await docker(['volume', 'ls', '-q']);
  const peer = await docker([
    'run',
    '--pull',
    'never',
    '--name',
    marker,
    '--network',
    'container:' + a.db,
    '--entrypoint',
    '/bin/sh',
    '--user',
    'postgres',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--memory',
    '64m',
    '--pids-limit',
    '12',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=1m',
    '-d',
    databaseBase,
    '-ec',
    'exec tail -f /dev/null',
  ]);
  try {
    await assert.rejects(
      () => inventory(a),
      (err) => code(err) === 'isolation',
    );
  } finally {
    assert.equal((await inspect('container', peer)).Name, '/' + marker);
    await docker(['rm', '-f', peer]);
    assert.equal(await docker(['volume', 'ls', '-q']), peerBaseline);
  }
  const ns = (db: string) => docker(['exec', db, 'readlink', '/proc/self/ns/net']);
  assert.notEqual(await ns(a.db), await ns(b.db));
  assert.equal(await ns(a.db), await ns(a.app));
  const passwordSql = "select rolpassword from pg_authid where rolname='sample_app'";
  assert.ok((await query(a.db, passwordSql)) !== (await query(b.db, passwordSql)));
  const p = (await read(o, async (s) => verifyCapture(s, find(s, a.capture)))).policy.project;
  const schema = p === 'checkout' ? 'sales' : 'warehouse';
  const value = (db: string) => query(db, 'select id from ' + schema + '.consistency_probe');
  await query(a.db, 'update ' + schema + '.consistency_probe set id=9');
  assert.equal(await value(a.db), '9');
  assert.equal(await value(b.db), '1');
  await query(a.db, 'update ' + schema + '.consistency_probe set id=1');
  const sql =
    'DO $$ BEGIN BEGIN DELETE FROM ' +
    (p === 'checkout' ? 'sales.orders' : 'warehouse.inventory') +
    " WHERE FALSE;RAISE EXCEPTION 'unexpected write';EXCEPTION WHEN insufficient_privilege OR read_only_sql_transaction THEN NULL;END;END $$";
  await query(a.db, sql, 'sample_app');
  assert.equal(await value(a.db), '1');
  console.log(
    'M15 ownership contradictions, peer detection, credential and namespace separation, write denial, pinned original and isolated test mutation passed',
  );
}
export async function sentinel(root: string) {
  const name = 'other-' + randomUUID();
  const owner = randomUUID(),
    label = 'ci.sentinel=' + owner;
  const network = await docker(['network', 'create', '--internal', '--label', label, name]);
  const volume = await docker(['volume', 'create', '--label', label, name]);
  const file = join(root, name);
  writeFileSync(file, owner, { mode: 0o600 });
  const id = await docker([
    'run',
    '--pull',
    'never',
    '-d',
    '--name',
    name,
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--memory',
    '64m',
    '--pids-limit',
    '12',
    '--label',
    label,
    '--network',
    'none',
    '--user',
    'postgres',
    '--mount',
    'type=volume,source=' + volume + ',destination=/var/lib/postgresql/data',
    '--entrypoint',
    '/bin/sh',
    databaseBase,
    '-ec',
    'exec tail -f /dev/null',
  ]);
  await docker(['exec', '-i', id, 'sh', '-ec', 'cat > /var/lib/postgresql/data/control'], owner);
  const server = createServer((socket) => socket.destroy());
  server.listen(3000, '127.0.0.1');
  await once(server, 'listening');
  return async () => {
    assert.ok(server.listening);
    server.close();
    assert.equal(readFileSync(file, 'utf8'), owner);
    assert.equal((await inspect('container', id)).Config.Labels['ci.sentinel'], owner);
    assert.equal((await inspect('network', network)).Labels['ci.sentinel'], owner);
    assert.equal((await inspect('volume', volume)).Labels['ci.sentinel'], owner);
    assert.equal(await docker(['exec', id, 'cat', '/var/lib/postgresql/data/control']), owner);
    await docker(['rm', '-f', id]);
    await docker(['volume', 'rm', volume]);
    await docker(['network', 'rm', network]);
    unlinkSync(file);
    console.log('M15 occupied host port and sentinel container network volume and file preserved');
  };
}
