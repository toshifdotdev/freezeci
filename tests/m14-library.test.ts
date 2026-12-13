import { it, expect, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  chmodSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { initialize, library, problem, type Command } from '@freezeci/local';
import { sample } from './fixtures/library-sample.ts';
import {
  fresh,
  validateRing,
  seal,
  unseal,
  authenticated,
  signature,
} from '../packages/storage-local/dist/keys.js';

const homes: string[] = [];
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'freeze-library-'));
  homes.push(dir);
  return join(dir, 'private');
}
afterEach(() => {
  for (const root of homes.splice(0)) rmSync(root, { recursive: true, force: true });
});
const yes = async () => true;
async function setup() {
  const home = folder();
  const options = { home, provider: 'disposable' as const };
  await initialize(options, yes);
  const api = library(options);
  async function change(c: Command) {
    return api.execute(await api.plan(c), yes);
  }
  async function put(seed = 'first') {
    const { input, id, parts } = sample(seed);
    const plan = await api.plan(input);
    expect((await api.execute(plan, yes, parts)).status).toBe('committed');
    return { id, input, plan };
  }
  return { home, api, put, change, options };
}
it('qualifies SQLite and verifies payload accounting, scoped deduplication and exact release', async () => {
  const { api, put, home, change } = await setup();
  console.log('SQLite version', process.versions.sqlite);
  const a = await put(),
    b = await put('second');
  const u = await api.usage();
  expect(u.deduplicationSavings).toBe(131079);
  expect(u.reserved).toBe(0);
  const files = readdirSync(join(home, 'objects'));
  expect(files).toHaveLength(5);
  expect(files.reduce((n, f) => n + statSync(join(home, 'objects', f)).size, 0)).toBe(u.physical);
  expect((await api.compare(a.id, b.id)).samePolicy).toBe(true);
  const originals = files.map((f) => readFileSync(join(home, 'objects', f)));
  for (const file of originals) expect(file.includes('fixture-only-canary')).toBe(false);
  expect(readFileSync(join(home, 'catalog.sqlite')).includes('fixture-only-canary')).toBe(false);
  await change({ action: 'pin', target: a.id });
  expect((await api.usage()).pinned).toBeGreaterThan(131079);
  await expect(api.plan({ action: 'remove', target: a.id })).rejects.toThrow('pinned');
  await change({ action: 'unpin', target: a.id });
  await change({ action: 'remove', target: a.id });
  expect(readdirSync(join(home, 'objects'))).toHaveLength(3);
  expect((await api.verify(b.id)).status).toBe('verified');
  await change({ action: 'remove', target: b.id });
  expect((await api.usage()).physical).toBe(0);
  await change({ action: 'rebuild' });
  expect(await api.list()).toEqual([]);
  await expect(api.plan(a.input)).rejects.toThrow('conflict');
});
it('enforces one signed request, exact owner approval, conflict and stale revision fences', async () => {
  const { api, put } = await setup();
  const { id, plan } = await put();
  expect((await api.execute(plan, yes)).status).toBe('committed');
  expect(await api.list()).toHaveLength(1);
  const p = await api.plan({ action: 'remove', target: id });
  await expect(api.execute(p, async () => false)).rejects.toThrow('denied');
  await expect(api.execute({ ...p, principal: randomUUID() }, yes)).rejects.toThrow('denied');
  await expect(
    api.execute({ ...p, details: { ...p.details, resources: [] } }, yes),
  ).rejects.toThrow('denied');
  const abort = new AbortController();
  abort.abort();
  await expect(api.execute(p, yes, undefined, abort.signal)).rejects.toThrow('denied');
  const pin = await api.plan({ action: 'pin', target: id });
  await api.execute(pin, yes);
  await expect(api.execute(p, yes)).rejects.toThrow();
  expect((await api.inspect(id)).pinned).toBe(true);
  expect(await api.operations()).toHaveLength(2);
});
it('serializes concurrent readers, duplicate publication, conflicting claims and fresh retry', async () => {
  const { api, options } = await setup();
  const copy = library(options);
  const a = sample(),
    b = sample('b');
  const [one, two] = await Promise.all([api.plan(a.input), copy.plan(b.input)]);
  const result = await Promise.allSettled([
    api.execute(one, yes, a.parts),
    copy.execute(two, yes, b.parts),
  ]);
  expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const retry = sample(result[0]!.status === 'fulfilled' ? 'b' : 'one');
  await api.execute(await api.plan(retry.input), yes, retry.parts);
  expect((await api.usage()).deduplicationSavings).toBe(131079);
  const first = (await api.list())[0]!;
  const pin = await api.plan({ action: 'pin', target: first.id }),
    remove = await copy.plan({ action: 'remove', target: first.id });
  const race = await Promise.allSettled([
    api.execute(pin, yes),
    copy.execute(remove, yes),
    api.verify(first.id),
  ]);
  expect(race.slice(0, 2).filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await api.check()).healthy).toBe(true);
});
it('preserves immutable original hashes across independent rotations and rewrapping, respects revocation', async () => {
  const { api, put, home, change } = await setup();
  const { id } = await put();
  const initial = await api.inspect(id);
  const before = readdirSync(join(home, 'objects')).map((f) =>
    readFileSync(join(home, 'objects', f)),
  );
  await change({ action: 'rotate-encryption' });
  await change({ action: 'rewrap' });
  await change({ action: 'rotate-signing' });
  expect((await api.trust()).signers[0]!.status).toBe('retired');
  const check = await api.verify(id);
  expect(check.status).toBe('verified');
  expect(check.manifest).toBe(initial.manifest);
  expect(check.components.every((x) => x.epoch === 2)).toBe(true);
  expect(
    readdirSync(join(home, 'objects')).every((f, i) =>
      readFileSync(join(home, 'objects', f)).equals(before[i]!),
    ),
  ).toBe(true);
  await put('new');
  expect((await api.usage()).deduplicationSavings).toBe(0);
  await change({ action: 'revoke', target: initial.signer });
  expect((await api.verify(id)).status).toBe('revoked');
  expect((await api.check()).healthy).toBe(false);
});
it('quarantines tampered ciphertext, missing bytes and signed witness alteration', async () => {
  const { api, home, put } = await setup();
  const { id } = await put();
  const path = join(home, 'objects', readdirSync(join(home, 'objects'))[0]!);
  const input = readFileSync(path);
  input[0] = input[0]! ^ 1;
  writeFileSync(path, input);
  expect((await api.verify(id)).status).toBe('corrupt');
  rmSync(path);
  expect((await api.verify(id)).status).toBe('unavailable');
  const db = new DatabaseSync(join(home, 'receipts.sqlite'));
  db.exec("UPDATE ledger SET sig='invalid' WHERE seq=2");
  db.close();
  await expect(api.list()).rejects.toThrow('untrusted');
});
it('refuses unsafe paths, wrong key, malformed keyring and signature, and sanitizes errors', async () => {
  const { api, home } = await setup();
  chmodSync(home, 0o755);
  await expect(api.check()).rejects.toThrow('unsafe');
  chmodSync(home, 0o700);
  symlinkSync('/dev/null', join(home, 'objects', 'unrelated'));
  await expect(api.usage()).rejects.toThrow('unsafe');
  const r = fresh(),
    k = randomBytes(32),
    message = Buffer.from('canary');
  const encoded = seal(k, message, 'one');
  expect(() => unseal(k, encoded, 'two')).toThrow('corrupt');
  expect(() => unseal(randomBytes(32), encoded, 'one')).toThrow('corrupt');
  expect(() => unseal(k, encoded.subarray(1), 'one')).toThrow('corrupt');
  expect(authenticated(r.ledger.pub, message, signature(r.signer.private, message))).toBe(false);
  expect(() => validateRing({ ...r, signer: r.ledger })).toThrow('untrusted');
  expect(() => validateRing({ ...r, epoch: Infinity })).toThrow('unsupported');
  expect(() => validateRing({ ...r, wrapping: {} })).toThrow('missing-key');
  expect(() => validateRing({ ...r, signer: { ...r.signer, private: '' } })).toThrow('lost-signer');
  expect(JSON.stringify(problem(new Error('secret-canary')))).not.toContain('secret-canary');
});
it('rejects quota and disk headroom exhaustion before claiming resources', async () => {
  const { api, change } = await setup();
  const { input } = sample();
  await change({ action: 'limits', limits: { capacity: 800, minimumFree: 100, days: 7 } });
  await expect(api.plan(input)).rejects.toThrow('quota');
  await change({
    action: 'limits',
    limits: { capacity: 10000000, minimumFree: Number.MAX_SAFE_INTEGER, days: 7 },
  });
  await expect(api.plan(input)).rejects.toThrow('reserve');
  expect((await api.usage()).reserved).toBe(0);
  expect(await api.list()).toHaveLength(0);
});
it('rejects unauthorized catalog changes and future schemas and reconstructs from verified witnesses', async () => {
  const { api, home, put, change } = await setup();
  const { id } = await put();
  const path = join(home, 'catalog.sqlite');
  const db = new DatabaseSync(path);
  db.exec('UPDATE captures SET pinned=1');
  db.close();
  expect((await api.check()).catalog).toBe('drift');
  await expect(api.verify(id)).rejects.toThrow('catalog');
  await change({ action: 'rebuild' });
  const next = new DatabaseSync(path);
  next.exec('PRAGMA user_version=99');
  next.close();
  await expect(change({ action: 'rebuild' })).rejects.toThrow('unsupported');
  writeFileSync(path, 'damaged catalog');
  expect((await api.check()).catalog).toBe('corrupt');
  await change({ action: 'rebuild' });
  expect((await api.verify(id)).status).toBe('verified');
});
