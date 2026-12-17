// Run in the offline qualification unit. Each order starts without either install.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { parse } from 'yaml';
import { probe, inventory } from './m183-client.mts';
import { bindPair } from './m183-pair.mts';

const env = process.env;
assert(env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_RUN_ATTEMPT === '1');
assert.equal(
  env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main',
);
assert(env.FREEZECI_M182_TIER === 'browser' || env.FREEZECI_M182_TIER === 'live');
assert.equal(env.GITHUB_SHA, env.FREEZECI_APPROVED_SHA);
assert.match(env.GITHUB_RUN_ID!, /^\d+$/);
assert.equal(process.cwd(), env.GITHUB_WORKSPACE);
assert(!env.NODE_PATH && !env.NODE_OPTIONS);
const work = '/tmp/freezeci-182-' + env.GITHUB_RUN_ID;

const revision = env.GITHUB_SHA!;
const file = (path: string) => {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === resolve(path));
  return readFileSync(path);
};
const write = (path: string, bytes: string | Buffer) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(dirname(path)), dirname(path));
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
};
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const root = lstatSync(work);
assert(root.isDirectory() && root.uid === process.getuid!() && (root.mode & 0o777) === 0o700);
assert.equal(file(join(work, '.owned')).toString(), revision);
assert.equal(sha(file('pnpm-lock.yaml')), env.FREEZECI_APPROVED_LOCK);

assert.equal(sha(file('frontend/pnpm-lock.yaml')), env.FREEZECI_UI_LOCK);
assert.equal(realpathSync(work), work);
const trial = join(work, 'nested');
const core = join(trial, 'source');
const ui = join(core, 'frontend');
const paths = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
function run(cwd: string, ...args: string[]) {
  execFileSync('pnpm', args, { cwd, timeout: 180000, stdio: 'inherit' });
}
function install(dir: string, side: 'core' | 'ui') {
  assert(!existsSync(join(dir, 'node_modules')));
  const input = join(work, 'store-' + side, 'v10');
  assert.equal(realpathSync(input), input);
  const temp = join(trial, 'store-' + side);
  mkdirSync(temp, { mode: 0o700 });
  execFileSync('/usr/bin/cp', ['-R', '--reflink=auto', '--', input, join(temp, 'v10')], {
    timeout: 60000,
  });
  run(
    dir,
    'install',
    '--store-dir=' + temp,
    '--offline',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--strict-peer-dependencies',
    '--config.auto-install-peers=false',
    '--config.ignore-pnpmfile=true',
    '--config.manage-package-manager-versions=false',
    '--config.package-import-method=copy',
    '--config.verify-store-integrity=true',
  );
  const metadata = parse(file(join(dir, 'node_modules/.modules.yaml')).toString(), {
    maxAliasCount: 0,
  });
  assert.equal(metadata.storeDir, join(temp, 'v10'));
}

const seal = 'frontend/packages/contracts/dist';
function closure(copy: boolean) {
  const names = readdirSync(seal, { encoding: 'utf8', recursive: true }).sort();
  let count = 0;
  for (const name of names) {
    const source = join(seal, name);
    if (lstatSync(source).isDirectory()) continue;
    const target = join(core, source);
    if (copy) write(target, file(source));
    assert(file(source).equals(file(target)));
    count++;
  }
  assert.equal(count, 12);
  assert.deepEqual(
    readdirSync(join(core, seal), { encoding: 'utf8', recursive: true }).sort(),
    names,
  );
}

function hostile() {
  // Verify the ancestor is reachable while the frontend installation is missing.
  const fromApp = createRequire(join(ui, 'apps/local-ui/missing/probe.cjs'));
  const names = [
    'react',
    'react-dom',
    'next',
    '@freezeci/contracts',
    '@freezeci/ui',
    '@heroui/react',
  ];
  for (const name of names) {
    assert.throws(() => fromApp.resolve(name), { code: 'MODULE_NOT_FOUND' });
    const stub = join(trial, 'node_modules', name);
    write(
      join(stub, 'package.json'),
      '{"type":"module","exports":{".":"./index.js","./*":"./index.js"}}',
    );
    write(join(stub, 'index.js'), "throw Error('Unexpected ancestor resolution')");
    write(join(stub, 'index.d.ts'), 'type Poison = neverResolved;');
    assert.equal(fromApp.resolve(name), join(stub, 'index.js'));
  }
}

async function order(n: 1 | 2) {
  mkdirSync(trial, { mode: 0o700 });
  const identity = lstatSync(trial);
  try {
    assert.equal(realpathSync(trial), trial);
    assert(identity.isDirectory() && identity.uid === process.getuid!());
    for (const path of paths) {
      if (
        !/^(?:(?:apps|packages|examples|scripts|tools|frontend|playwright|tests|ci)\/|(?:tsconfig(?:\.base|\.test)?\.json|package\.json|pnpm-(?:workspace|lock)\.yaml)$)/.test(
          path,
        )
      )
        continue;
      const target = resolve(core, path);
      assert(target.startsWith(core + '/'));
      write(target, file(resolve(path)));
    }
    for (const dir of [work, trial, core, ui]) assert(!existsSync(join(dir, 'node_modules')));
    console.log('M183 nested stage', n, 1);
    if (n === 2) {
      closure(true);
      hostile();
      install(ui, 'ui');
      assert(!existsSync(join(core, 'node_modules')));
      // Both the isolated strict consumer and the actual UI typecheck precede
      // any producer installation in the reverse order.
      probe(ui);
      run(ui, 'typecheck');
    }
    console.log('M183 nested stage', n, 2);
    install(core, 'core');
    run(core, 'build');
    closure(false);
    if (n === 1) install(ui, 'ui');
    console.log('M183 nested stage', n, 3);
    probe(ui);
    run(ui, 'typecheck');
    run(core, 'm18:intake');
    run(core, 'm18:graph');
    console.log('M183 nested stage', n, 4);
    run(core, 'm18:export');
    inventory(ui);
    run(core, 'm182:pack');
    closure(false);
    for (const path of ['pnpm-lock.yaml', 'frontend/pnpm-lock.yaml'])
      assert(file(path).equals(file(join(core, path))));
    console.log('M183 nested stage', n, 5);
    const pair = await bindPair(core);
    console.log('M183 nested order', n, 12, 378);
    return pair;
  } finally {
    const after = lstatSync(trial);
    assert(
      after.isDirectory() &&
        realpathSync(trial) === trial &&
        after.dev === identity.dev &&
        after.ino === identity.ino,
    );
    rmSync(trial, { recursive: true });
    assert(!existsSync(trial));
  }
}

// Reuse the absolute path for byte comparison but never reuse a module cache.
// Only the two identities and their fixed diagnostic hashes use the bounded fourth descriptor.
function fresh(n: 1 | 2) {
  const child = spawnSync(process.execPath, [import.meta.filename, String(n)], {
    stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
    timeout: 310000,
    maxBuffer: 8192,
  });
  assert(!child.error && !child.signal && child.status === 0);
  const data = child.output[3];
  assert(Buffer.isBuffer(data) && data.length > 0 && data.length <= 8192);
  assert(!existsSync(trial));
  return JSON.parse(data.toString());
}
const action = process.argv[2];
if (action === '1' || action === '2') {
  const result = await order(action === '1' ? 1 : 2);
  writeFileSync(3, JSON.stringify(result));
} else {
  assert.equal(action, undefined);
  inventory(resolve('frontend'));
  const control = await bindPair(process.cwd());
  const first = fresh(1);
  const second = fresh(2);
  // A set bit marks a difference. The first seven bits distinguish the
  // package, host, assets, notices, notice body, CSP and HTML. Each of CSS,
  // JS, WOFF and WOFF2 adds three bits for paths, sizes and raw body hashes.
  const mask = (a: string[], b: string[]) => {
    for (const list of [a, b])
      assert(
        Array.isArray(list) && list.length === 19 && list.every((v) => /^[a-f0-9]{64}$/.test(v)),
      );
    return a.reduce((bits, v, i) => bits | (v === b[i] ? 0 : 1 << i), 0);
  };
  const drift = mask(first.fingerprints, second.fingerprints);
  const comparison = mask(control.fingerprints, first.fingerprints);
  console.log('M183 nested drift', drift, comparison);
  assert.deepEqual(first, second);
  for (const key of ['build', 'closure', 'lock', 'uiLock', 'contractManifest'])
    assert.deepEqual(control.header[key], first.header[key]);
  console.log('M183 nested verified 2 1 0');
}
