import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { apply, recovery } from '../../packages/local/dist/journal.js';
import { withRoot, snapshot, discoveryIO } from '../../packages/local/dist/workspace.js';

// Run only in the empty sibling directories prepared by the parent.
// Interruptions are represented by actual intermediate filesystem states.
const base = dirname(process.cwd());
assert(/^m182-setup-[a-zA-Z0-9]{6}$/.test(basename(base)));
assert.equal(process.cwd(), join(base, 'project'));
assert.equal(homedir(), join(base, 'home'));
const target = {
  root: '.',
  file: 'freezeci.yaml',
  directory: await withRoot('.', async (_, id) => id),
};
const path = target.file;
const original = 'version: before\n';
const proposed = 'version: after\n';
const write = (name: string, data: string | Buffer) =>
  writeFileSync(name, data, { mode: 0o600, flag: 'wx' });
write(path, original);
const before = await snapshot(path);
assert(before);
const id = randomUUID();
const slot = join(homedir(), '.freezeci-setup', id);
const intent = join(slot, 'intent');
const staged = join(slot, 'new');
const backup = join(slot, 'original');
let approved = 0,
  rechecked = 0;
const commit = (operation: string, dir = target.directory, current = before) =>
  apply(
    { ...target, directory: dir },
    operation,
    current,
    proposed,
    () => {
      approved++;
    },
    () => {
      rechecked++;
    },
  );
const reason = (reason: string) => ({ reason });
await assert.rejects(recovery(target, '../bad'), reason('unsafe-input'));
await assert.rejects(recovery(target, id), reason('unsafe-input'));
await assert.rejects(recovery({ ...target, directory: '0-0' }, id), reason('conflict'));
await assert.rejects(commit(randomUUID(), '0-0'), reason('conflict'));
await assert.rejects(
  commit(randomUUID(), target.directory, { ...before, digest: '0'.repeat(64) }),
  reason('conflict'),
);
await assert.rejects(
  commit(randomUUID(), target.directory, { ...before, stamp: '0' }),
  reason('conflict'),
);
assert.equal(approved, 3);
assert.equal(rechecked, 0);
assert.deepEqual(await snapshot(path), before);
await commit(id);
assert.equal(rechecked, 1);
const installed = await snapshot(path);
assert.equal(installed?.text, proposed);
await assert.rejects(commit(id), reason('conflict'));
const untouched = async () => {
  throw Error('unexpected recovery authority');
};
const recover = () => recovery(target, id, untouched);
const raw = readFileSync(intent, 'utf8');
const info = JSON.parse(raw);
unlinkSync(intent);
await assert.rejects(recover(), reason('unavailable-input'));
for (const invalid of [
  '{',
  'null',
  ...[
    { root: 'elsewhere' },
    { directory: '0-0' },
    { file: 'other.yaml' },
    { next: null },
    { next: { ...info.next, id: 'unknown' } },
    { next: { ...info.next, digest: 'changed' } },
    { next: { ...info.next, stamp: 'invalid' } },
    { before: { ...info.before, id: 'unknown' } },
  ].map((patch) => JSON.stringify({ ...info, ...patch })),
]) {
  write(intent, invalid);
  await assert.rejects(recover(), reason('conflict'));
  assert.deepEqual(await snapshot(path), installed);
  assert.equal(readFileSync(backup, 'utf8'), original);
  unlinkSync(intent);
}
write(intent, raw);
chmodSync(slot, 0o755);
await assert.rejects(recover(), reason('unsafe-input'));
chmodSync(slot, 0o700);
renameSync(backup, backup + '.saved');
await assert.rejects(recover(), reason('conflict'));
renameSync(backup + '.saved', backup);
renameSync(path, 'moved');
await assert.rejects(recover(), reason('conflict'));
// A crash after the link but before unlinking the staged peer cannot have an installed stamp.
unlinkSync(join(slot, 'installed'));
renameSync('moved', path);
linkSync(path, 'foreign');
await assert.rejects(recover(), reason('conflict'));
write(staged, 'different');
await assert.rejects(recover(), reason('conflict'));
unlinkSync(staged);
unlinkSync('foreign');
linkSync(path, staged);
const pending = await recovery(target, id);
assert.deepEqual(pending, {
  state: 'rollback',
  operation: id,
  from: installed!.digest,
  to: before.digest,
});
let decisions = 0;
const complete = async (plan: object) => {
  assert.deepEqual(plan, pending);
  decisions++;
};
await recovery(target, id, complete);
assert.equal(decisions, 1);
assert.equal(await snapshot(staged), null);
assert.equal((await snapshot(path))?.text, original);
assert.equal((await recovery(target, id, untouched)).state, 'unchanged');
// Interrupted restoration of the original link only.
linkSync(path, backup);
const again = await recovery(target, id);
assert.deepEqual(again, { ...pending, from: before.digest });
await recovery(target, id, async (plan) => {
  assert.deepEqual(plan, again);
  decisions++;
});
assert.equal(decisions, 2);
assert.equal(await snapshot(backup), null);
assert.equal((await snapshot(path))?.id, before.id);
assert.equal((await recovery(target, id, untouched)).state, 'unchanged');

const io = discoveryIO();
assert.equal(await io.read('.', 'package.json'), null);
await assert.rejects(io.read('.', 'private.txt'), reason('unsafe-input'));
await assert.rejects(io.children('../home'), reason('unsafe-input'));
await assert.rejects(io.children('missing'), reason('unsafe-input'));
mkdirSync('app');
mkdirSync('app/.git');
await assert.rejects(io.children('app'), reason('unsafe-input'));
symlinkSync('app', 'alias');
await assert.rejects(io.children('.'), reason('unsafe-input'));
unlinkSync('alias');
for (const [bytes, issue] of [
  [Buffer.alloc(65537), 'too-large'],
  [Buffer.from([0xff]), 'invalid-yaml'],
  [Buffer.from('\ufeffabc'), 'invalid-yaml'],
] as const) {
  write('package.json', bytes);
  await assert.rejects(io.read('.', 'package.json'), { issue });
  unlinkSync('package.json');
}
mkdirSync('invalid name');
await assert.rejects(io.children('.'), { issue: 'invalid-workspace' });
mkdirSync('many');
for (let n = 0; n < 65; n++) write('many/f' + n, '{}');
await assert.rejects(io.children('many'), { issue: 'too-large' });
assert.equal(readFileSync(path, 'utf8'), original);
process.stdout.write('recovered');
