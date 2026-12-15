// Runner-local witness for a second workspace journey. The installed consumer,
// its terminal processes and the clean performance run never import this file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const base = resolve(import.meta.dirname, '..');
const root = join(base, '.m18/native');
const records = join(root, 'processes');
const receipt = join(root, 'completed');
const driver = join(base, 'tests/integration/m18.ts');
const cli = join(base, 'apps/cli/dist/main.js');
const flag = '--workspace-native';
type Probe = { file: string; kind: string; line: number };

function identity() {
  const env = process.env;
  assert(env.FREEZECI_M182_TIER === 'live' && env.GITHUB_RUN_ATTEMPT === '1');
  assert(env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA && /^[0-9a-f]{40}$/.test(env.GITHUB_SHA!));
  assert(env.GITHUB_WORKSPACE === base && /^\d+$/.test(env.GITHUB_RUN_ID!));
  return [env.GITHUB_RUN_ID, env.GITHUB_SHA];
}
function check(path: string, directory = false) {
  const st = lstatSync(path);
  assert(realpathSync(path) === path && st.uid === process.getuid!());
  assert(
    directory
      ? st.isDirectory() && (st.mode & 0o777) === 0o700
      : st.isFile() &&
          st.nlink === 1 &&
          (st.mode & 0o777) === 0o600 &&
          st.size > 0 &&
          st.size <= 524288,
  );
}
function write(path: string, value: unknown) {
  writeFileSync(path, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  check(path);
}
function read(path: string) {
  check(path);
  const data = readFileSync(path, 'utf8');
  const record = JSON.parse(data);
  assert.equal(data, JSON.stringify(record) + '\n');
  return record;
}

// Used only by the instrumented workspace modules. A nonzero or interrupted
// exit supplies no receipt. The parent also checks the actual child status.
export function recorder() {
  const run = identity();
  assert.equal(process.env.FREEZECI_M182_LIVE, 'true');
  const file = realpathSync(process.argv[1]!);
  const role = file === driver ? 'driver' : 'inspect';
  if (role === 'driver') assert.deepEqual(process.argv.slice(2), [flag]);
  else {
    assert.equal(file, cli);
    assert.deepEqual(
      process.argv.slice(2).filter((_, i) => i !== 1 && i !== 3),
      ['inspect', '--home', '--json'],
    );
  }
  check(records, true);
  const seen = new Set<number>();
  process.once('exit', (code) => {
    if (code === 0)
      write(join(records, String(process.pid)), {
        run,
        role,
        pid: process.pid,
        parent: process.ppid,
        ids: [...seen],
      });
  });
  return (id: number, value: unknown, mode: number) => {
    if (mode) id += Number(mode === 2 ? value != null : !!value);
    seen.add(id);
    return value;
  };
}

type Family = { parent: number; driver: number; children: number[] };
export function exerciseNative(): Family {
  identity();
  assert.equal(process.env.FREEZECI_M182_LIVE, 'true');
  check(root, true);
  mkdirSync(records, { mode: 0o700 });
  assert.equal(realpathSync(driver), driver);
  const child = spawnSync(process.execPath, [driver, flag], {
    encoding: 'utf8',
    maxBuffer: 1048576,
    timeout: 360000,
  });
  if (child.error || child.signal || child.status !== 0) {
    // This stream is private to the bounded stage reporter.
    process.stderr.write(child.stdout ?? '');
    process.stderr.write(child.stderr ?? '');
    throw Error('native journey incomplete');
  }
  const lines = child.stdout.split('\n');
  const children = lines.flatMap((line) => {
    const match = /^inspect child ([1-9]\d{0,8})$/.exec(line);
    return match ? [Number(match[1])] : [];
  });
  assert.equal(children.length, 2);
  assert.deepEqual(
    lines.filter((line) => /^M18(?:2 app inventory| verified)/.test(line)),
    [
      'M182 app inventory checkout restored',
      'M18 verified checkout',
      'M182 app inventory reservation restored',
      'M18 verified reservation',
    ],
  );
  return { parent: process.pid, driver: child.pid, children };
}

export function nativeHits(files: string[], probes: Probe[], family?: Family) {
  const run = identity();
  const digest = createHash('sha256');
  for (const name of files) {
    const bytes = readFileSync(name);
    digest.update(JSON.stringify([name, bytes.length])).update(bytes);
  }
  const layout = digest.update(JSON.stringify(probes)).digest('hex');
  check(root, true);
  check(records, true);
  const group: Family = family ?? read(receipt).group;
  assert(Array.isArray(group.children) && group.children.length === 2);
  const pids = [group.driver, ...group.children];
  assert.equal(new Set([group.parent, ...pids]).size, 4);
  assert(
    [group.parent, ...pids].every((id) => Number.isSafeInteger(id) && id > 0 && id < 1000000000),
  );
  assert.deepEqual(readdirSync(records).sort(), pids.map(String).sort());
  const union = new Set<number>();
  const hashes: string[] = [];
  for (const pid of pids) {
    const row = read(join(records, String(pid)));
    const leader = pid === group.driver;
    const ids: number[] = row.ids;
    assert(Array.isArray(ids) && ids.length <= probes.length && new Set(ids).size === ids.length);
    assert.deepEqual(row, {
      run,
      role: leader ? 'driver' : 'inspect',
      pid,
      parent: leader ? group.parent : group.driver,
      ids,
    });
    hashes.push(createHash('sha256').update(JSON.stringify(row)).digest('hex'));
    const branches = new Set<string>();
    for (const id of ids) {
      assert(Number.isSafeInteger(id) && id >= 0 && id < probes.length);
      union.add(id);
      if (probes[id]!.kind === 'branch') branches.add(probes[id]!.file);
    }
    const paths = leader
      ? [
          'packages/sdk/src/index.ts',
          'packages/storage-local/src/developer/dispatch.ts',
          'packages/storage-local/src/lab/checkpoints.ts',
          'packages/storage-local/src/lab/generations.ts',
          'packages/storage-local/src/lab/edits.ts',
          'packages/storage-local/src/exchange/proof.ts',
          'packages/storage-local/src/exchange/incoming.ts',
          ...['capture/host', 'restore/execute', 'lab/operations'].map(
            (p) => 'packages/storage-local/src/' + p + '.ts',
          ),
        ]
      : ['apps/cli/src/main.ts', 'apps/cli/src/developer.ts'];
    for (const path of paths) assert(branches.has(path));
  }
  const seal = { run, layout, group, hashes };
  if (family) {
    assert.equal(group.parent, process.pid);
    write(receipt, seal);
  }
  assert.deepEqual(read(receipt), seal);
  return union;
}
