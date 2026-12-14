// Supervised local operator only. Never imported by the workflow.
// Node 22.23.2, GitHub CLI, Windows. Each invocation requires separate explicit authority.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const repo = 'toshifdotdev/freezeci';
const root = 'repos/' + repo;
const path = '.github/workflows/m1-8-lock.yml';
const name = 'pnpm-lock.yaml';
const digest = '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072';
const size = 147227;
const [mode, revision, run, id] = process.argv.slice(2);
const runs = root + '/actions/runs/' + run;
const artifacts = root + '/actions/artifacts';
const target = artifacts + '/' + id;
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function api(endpoint: string, operation: 'json' | 'raw' | 'remove' | 'missing' = 'json') {
  const remove = operation === 'remove';
  const status = remove || operation === 'missing';
  assert(!remove || (mode === 'delete' && endpoint === target));
  const call = spawnSync(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      '--method',
      remove ? 'DELETE' : 'GET',
      ...(status ? ['--include'] : []),
      ...(operation === 'raw' ? ['--allow-escape-sequences'] : []),
      endpoint,
    ],
    {
      shell: false,
      windowsHide: true,
      timeout: 30000,
      maxBuffer: operation === 'raw' ? size + 1 : 1048576,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  assert(!call.error && !call.signal && call.stdout);
  if (status) {
    const header = call.stdout.toString('ascii', 0, 64);
    if (remove) assert(call.status === 0 && /^HTTP\/[0-9.]+ 204\b/.test(header));
    else assert(call.status === 1 && /^HTTP\/[0-9.]+ 404\b/.test(header));
    return;
  }
  assert.equal(call.status, 0);
  if (operation === 'raw') return call.stdout;
  return JSON.parse(call.stdout.toString('utf8'));
}
function identity() {
  const me = api('user');
  assert(me.id === 222249489 && me.login === 'toshifdotdev');
  const r = api(root);
  assert(
    r.full_name === repo && r.id === 1494777878 && r.owner.id === me.id && r.private === false,
  );
  const commit = api(root + '/commits/' + revision);
  assert(
    commit.sha === revision &&
      commit.parents.length === 1 &&
      commit.parents[0].sha === '780fced37db72300d3d2a1f02367df35a14103bb',
  );
  assert.deepEqual(
    commit.files
      .map((f: { filename: string; status: string }) => f.status + ' ' + f.filename)
      .sort(),
    [
      'added ci/m18-lock-receive.mts',
      'added ci/m18-lock-return.md',
      'added ci/m18-lock-validate.mts',
      'modified .github/workflows/m1-8-lock.yml',
    ],
  );
  const receiver = commit.files.find(
    (f: { filename: string }) => f.filename === 'ci/m18-lock-receive.mts',
  );
  const source = readFileSync(import.meta.filename);
  assert.equal(
    createHash('sha1')
      .update('blob ' + source.length + '\0')
      .update(source)
      .digest('hex'),
    receiver.sha,
  );
  const w = api(runs);
  assert(String(w.id) === run && w.repository.id === r.id && w.head_repository.id === r.id);
  assert(
    w.path === path &&
      w.workflow_id === 453535634 &&
      w.event === 'workflow_dispatch' &&
      w.head_branch === 'main',
  );
  assert(
    w.actor.id === me.id &&
      w.triggering_actor.id === me.id &&
      w.head_sha === revision &&
      w.run_attempt === 1,
  );
  assert.equal(w.status, 'completed');
  return w;
}
function bound() {
  const list = api(runs + '/artifacts?per_page=100');
  assert(
    list.total_count === 1 && list.artifacts.length === 1 && String(list.artifacts[0].id) === id,
  );
  const a = api(target);
  assert(Number.isSafeInteger(a.id) && String(a.id) === id && a.name === name);
  assert(String(a.workflow_run.id) === run && a.workflow_run.repository_id === 1494777878);
  assert(a.workflow_run.head_repository_id === 1494777878 && a.workflow_run.head_sha === revision);
  return a;
}
function empty() {
  // An inaccessible endpoint alone cannot establish deletion.
  api(target, 'missing');
  identity();
  for (const url of [runs + '/artifacts', artifacts]) {
    const list = api(url + '?per_page=100');
    assert(list.total_count === 0 && list.artifacts.length === 0);
  }
  console.log('M18 exact-id=absent run=empty repository=empty');
}
function verify(raw: Buffer) {
  assert(Buffer.isBuffer(raw) && raw.length === size && hash(raw) === digest);
}
function receive() {
  const jobs = api(runs + '/attempts/1/jobs?per_page=100');
  assert(jobs.total_count === 1 && jobs.jobs.length === 1);
  const job = jobs.jobs[0];
  assert(job.name === 'measure' && job.conclusion === 'success' && job.head_sha === revision);
  assert.deepEqual(job.labels, ['ubuntu-24.04']);
  assert(job.steps.every((s: { conclusion: string }) => s.conclusion === 'success'));
  for (const label of [
    'Regenerate and validate the exact lock',
    'Confirm no resolver directory remains',
    'Check the checkout was untouched',
    'Confirm unchanged public main and empty artifact inventory',
    'Check the single-file stage',
    'Return one validated public lock',
    'Bind raw receipt',
    'Remove the single-file stage',
  ]) {
    assert.equal(job.steps.filter((s: { name: string }) => s.name === label).length, 1);
  }
  const list = api(artifacts + '?per_page=100');
  assert(
    list.total_count === 1 && list.artifacts.length === 1 && String(list.artifacts[0].id) === id,
  );
  const a = bound();
  assert(a.expired === false && a.size_in_bytes === size && a.digest === 'sha256:' + digest);
  const lifetime = Date.parse(a.expires_at) - Date.parse(a.created_at);
  assert(lifetime > 0 && lifetime <= 86400000 && Date.parse(a.expires_at) > Date.now());
  const base = 'G:\\FreezeCI';
  assert(
    process.platform === 'win32' &&
      realpathSync.native(base) === base &&
      lstatSync(base).isDirectory(),
  );
  const dir = join(base, '.m18-review-' + run + '-' + id);
  mkdirSync(dir, { recursive: false });
  assert(
    lstatSync(dir).isDirectory() && realpathSync.native(dir) === dir && !readdirSync(dir).length,
  );
  // GitHub's REST route uses /zip even for archive:false. Never unpack, follow metadata
  // URLs, transform line endings or accept a container in place of the approved bytes.
  const raw: Buffer = api(target + '/zip', 'raw');
  verify(raw);
  const out = join(dir, name);
  writeFileSync(out, raw, { flag: 'wx', mode: 0o600 });
  const st = lstatSync(out);
  assert(st.isFile() && st.nlink === 1 && st.size === size && realpathSync.native(out) === out);
  assert.deepEqual(readdirSync(dir), [name]);
  verify(readFileSync(out));
  console.log('M18 quarantined bytes=' + size + ' sha256=' + digest + ' deletion=pending');
}
let stage = 'arguments';
try {
  assert(process.platform === 'win32' && process.version === 'v22.23.2');
  assert(process.argv.length === 6 && mode && ['receive', 'delete', 'absent'].includes(mode));
  assert(revision && /^[a-f0-9]{40}$/.test(revision));
  for (const value of [run, id])
    assert(value && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value)));
  stage = 'identity';
  const w = identity();
  if (mode === 'receive') {
    assert.equal(w.conclusion, 'success');
    stage = 'receipt-or-quarantine';
    receive();
  } else {
    if (mode === 'delete') {
      // A failed run or incorrect digest must not leave a confirmed, owned artifact stranded.
      stage = 'ownership';
      bound();
      stage = 'delete-unconfirmed';
      api(target, 'remove');
      console.log('M18 delete=204');
    }
    stage = 'absence-unconfirmed';
    empty();
  }
} catch {
  console.error('M18 blocked stage=' + stage + ' stop transfers and reconcile by exact ID');
  process.exitCode = 1;
}
