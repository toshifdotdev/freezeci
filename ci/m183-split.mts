// Disposable build rehearsal. The checkout remains the only source fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { parse } from 'yaml';
import { prepareClient, buildClient } from './m183-client.mts';
import { bindPair } from './m183-pair.mts';
import { qualify } from '../scripts/m18/intake.ts';
import { splitPins } from './m183-pins.mts';

const env = process.env;
const action = process.argv[2];
assert(['split', 'live', 'rollback', 'client', 'bind'].includes(action!));
assert(
  env.GITHUB_WORKFLOW_REF === 'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main',
);
assert(
  env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    env.GITHUB_RUN_ATTEMPT === '1' &&
    env.FREEZECI_M183_SPLIT === 'true',
);
assert(env.FREEZECI_M182_TIER === 'live' && env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA);
assert.equal(env.FREEZECI_M182_LIVE === 'true', action === 'live');
assert.match(env.GITHUB_RUN_ID!, /^\d+$/);
assert.equal(process.cwd(), env.GITHUB_WORKSPACE);
assert(!env.NODE_PATH && !env.NODE_OPTIONS);
const work = '/tmp/freezeci-182-' + env.GITHUB_RUN_ID;
const plan = join(work, 'plan');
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
const frozen = file('pnpm-lock.yaml');
const original = parse(frozen.toString(), { maxAliasCount: 0 });
type Side = 'core' | 'ui';
const graph = (side: Side, dir: string) => {
  const bytes = file(join(dir, 'pnpm-lock.yaml'));
  assert(bytes.length === splitPins[side].size && bytes.length <= 150000);
  assert.equal(sha(bytes), splitPins[side].digest);
  assert(file(join(dir, 'pnpm-workspace.yaml')).equals(file('pnpm-workspace.yaml')));
  return parse(bytes.toString(), { maxAliasCount: 0 });
};
const stage = (n: number) => console.log('M183 split stage', n);
function run(cwd: string, cmd: string, args: string[], specific?: NodeJS.ProcessEnv) {
  const probes = [
    'install',
    'build',
    'm18:contracts',
    'm182:pack',
    'm182:consumer',
    'prettier',
    'eslint',
    'tsc',
    'verify.js',
    'next/dist/bin/next',
  ];
  const marker = probes.findIndex((p) => args[0]?.includes(p));
  console.log('M183 split stage', 40 + marker);
  try {
    execFileSync(cmd, args, {
      cwd,
      timeout: 180000,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
      env: specific ?? env,
    });
  } catch (error) {
    const failure = error as { stdout?: Buffer; stderr?: Buffer };
    const output = [failure.stdout, failure.stderr].join('\n');
    // Reporter only accepts bounded source coordinates and classified failures.
    for (const line of output
      .split('\n')
      .filter((s) =>
        /error TS\d+|ERR_PNPM_|^Error:|\.m?ts:\d+:|^\[warn\]|^ +\d+:\d+ +error/.test(s),
      )
      .slice(-18))
      console.error(line.slice(0, 500));
    const reason = [
      'Module not found',
      'Type error:',
      'Unexpected client payload',
      'prerendering',
      'Cannot find module',
      'SyntaxError',
      'Failed to compile',
      'ERR_',
      'Cannot find package',
      'AssertionError',
      'Missing application entry',
    ].findIndex((s) => output.includes(s));
    console.log('M183 split reason', reason + 1);
    throw Error('Stage failed', { cause: error });
  }
}
const seedStore = join(work, 'seed-store');
function captureStore() {
  const { storeDir } = parse(file('node_modules/.modules.yaml').toString(), { maxAliasCount: 0 });
  assert(
    storeDir.startsWith(work + '/') &&
      realpathSync(storeDir) === storeDir &&
      basename(storeDir) === 'v10',
  );
  assert(!lstatSync(seedStore, { throwIfNoEntry: false }));
  execFileSync('/usr/bin/cp', ['-R', '--reflink=auto', '--', storeDir, seedStore], {
    timeout: 60000,
  });
}
const install = (dir: string) => {
  assert(!existsSync(join(dir, 'node_modules')));
  // Start from verified offline bytes, never another candidate's store.
  const input = seedStore;
  assert.equal(realpathSync(input), input);
  const temp = join(dirname(dir), 'store-' + basename(dir));
  mkdirSync(temp, { mode: 0o700 });
  assert.equal(realpathSync(temp), temp);
  execFileSync('/usr/bin/cp', ['-R', '--reflink=auto', '--', input, join(temp, 'v10')], {
    timeout: 60000,
  });
  const flags = [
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
  ];
  run(dir, 'pnpm', ['install', ...flags]);
  const metadata = parse(file(join(dir, 'node_modules/.modules.yaml')).toString(), {
    maxAliasCount: 0,
  });
  assert.equal(metadata.storeDir, join(temp, 'v10'));
  // Keep each candidate store out of subsequent steps and their module lookup.
  assert.equal(realpathSync(temp), temp);
  rmSync(temp, { recursive: true });
  assert(!existsSync(temp));
};

const manifest = (path: string) => JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
function installed(dir: string, lock: typeof original) {
  const store = join(dir, 'node_modules/.pnpm');
  const inventory = new Map<string, string>();
  for (const [key, entry] of Object.entries<Record<string, Record<string, { version: string }>>>(
    lock.importers,
  )) {
    const local = join(dir, key);
    const input = manifest(local);
    for (const tag of ['dependencies', 'devDependencies']) {
      assert.deepEqual(Object.keys(input[tag] ?? {}).sort(), Object.keys(entry[tag] ?? {}).sort());
      for (const [name, ref] of Object.entries(entry[tag] ?? {})) {
        const dep = realpathSync(join(local, 'node_modules', name));
        assert.equal(manifest(dep).name, name);
        if (ref.version.startsWith('link:')) {
          assert.equal(dep, resolve(local, ref.version.slice(5)));
          assert(dep.startsWith(dir + '/'));
        } else {
          assert(dep.startsWith(store + '/'));
          assert.equal(manifest(dep).version, ref.version.split('(')[0]);
        }
      }
    }
  }
  const dirs = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isDirectory() && !f.name.startsWith('.') && f.name !== 'node_modules')
      .map((f) => join(dir, f.name));
  for (const base of dirs(store)) {
    for (const path of dirs(join(base, 'node_modules')).flatMap((p) =>
      p.includes('/node_modules/@') ? dirs(p) : [p],
    )) {
      const pkg = manifest(path);
      const key = pkg.name + '@' + pkg.version;
      assert(!inventory.has(key) && lock.packages[key]?.resolution.integrity);
      const legal = readdirSync(path)
        .filter((n) => /^(licen[cs]e|notice|copying|ofl)([._-]|$)/i.test(n))
        .sort();
      const signature = ['package.json', ...legal].map((n) => {
        const entry = join(path, n);
        assert.equal(realpathSync(entry), entry);
        const meta = lstatSync(entry);
        assert(meta.isFile() && meta.size < 2000000);
        return [n, sha(readFileSync(entry))];
      });
      inventory.set(key, JSON.stringify(signature));
    }
  }
  function localOnly(path: string) {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      assert(realpathSync(path).startsWith(dir + '/'));
      return;
    }
    if (entry.isDirectory()) {
      for (const child of readdirSync(path, { withFileTypes: true }))
        if (!child.isFile()) localOnly(join(path, child.name));
    } else assert(entry.isFile());
  }
  for (const importer of Object.keys(lock.importers)) {
    const root = join(dir, importer, 'node_modules');
    if (existsSync(root)) localOnly(root);
  }
  return inventory;
}

const app = 'apps/local-ui';
const generated = app + '/dist';
const source = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);
function inputs(dir: string, side: Side) {
  const client = side === 'ui';
  const seed = join(plan, side);
  const lock = graph(side, seed);
  for (const item of [
    ...Object.keys(lock.importers).map((p) => join(p, 'package.json')),
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ]) {
    const bytes = file(join(seed, item));
    write(join(dir, item), bytes);
    if (!client) {
      if (item === 'pnpm-lock.yaml') continue;
      assert(file(item).equals(bytes));
    }
  }
  for (const path of source) {
    if (path.endsWith('/package.json') || path === 'package.json') continue;
    const included = client
      ? path.startsWith(app + '/') ||
        ['tsconfig.base.json', 'eslint.config.mjs', '.prettierrc.json', '.prettierignore'].includes(
          path,
        )
      : /^(packages\/|apps\/(?:cli|local-api)\/|tools\/schema\/|examples\/|scripts\/|tests\/(?:browser|integration|m182)\/|ci\/(?:m182-(?:ports|companion)|paired-workflow)\.mts$|tsconfig.base.json$)/.test(
          path,
        );
    if (!included) continue;
    if (path === 'ci/m182-ports.mts') {
      // Installed preview must inspect the approved tracked fixture, while
      // CLI/SDK byte checks still resolve from this independent producer.
      const text = file(path).toString(),
        needle = "process.chdir(join(import.meta.dirname, '..'));";
      assert.equal(text.split(needle).length, 2);
      assert.equal(
        execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        revision,
      );
      write(
        join(dir, path),
        text.split(needle).join('process.chdir(' + JSON.stringify(process.cwd()) + ');'),
      );
    } else write(join(dir, path), file(path));
  }
  if (!client) {
    const config = JSON.parse(file('tsconfig.json').toString());
    assert.equal(config.references.filter((r: { path: string }) => r.path === app).length, 1);
    config.references = config.references.filter((r: { path: string }) => r.path !== app);
    write(join(dir, 'tsconfig.json'), JSON.stringify(config));
    mkdirSync(join(dir, app));
  }
}
function closure(dir: string) {
  const bytes = new Map<string, Buffer>();
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const path = join(dir, name);
    if (!lstatSync(path).isDirectory()) bytes.set(name, file(path));
  }
  assert.equal(bytes.size, 12);
  return bytes;
}

const active = join(work, 'trial', 'core');
const driver = 'scripts/packed-consumer.ts';
function liveAdapter() {
  // Resolve the installed pair outside the fixture. The live child checks
  // HEAD and provenance in the original checkout, never a projected graph.
  const source = file(driver).toString();
  const needle =
    "copyFileSync('tests/integration/m18.ts', target);\n      execFileSync(process.execPath, [target], { stdio: 'inherit' });";
  assert.equal(source.split(needle).length, 2);
  return source.replace(
    needle,
    needle.replace("stdio: 'inherit'", "cwd: process.env.GITHUB_WORKSPACE!, stdio: 'inherit'"),
  );
}
function liveSeal() {
  assert.equal(realpathSync(active), active);
  graph('core', active);
  assert.equal(file(join(active, driver)).toString(), liveAdapter());
  assert(file(join(active, 'tests/integration/m18.ts')).equals(file('tests/integration/m18.ts')));
  const packages = [
    'apps/cli',
    ...['contracts', 'config', 'trust', 'storage-local', 'core', 'runtime', 'local', 'sdk'].map(
      (n) => 'packages/' + n,
    ),
  ];
  const payloads = packages.flatMap((p) => {
    const dist = join(active, p, 'dist');
    const files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
      .sort()
      .filter((n) => !lstatSync(join(dist, n)).isDirectory());
    assert(files.length > 0);
    return [p + '/package.json', ...files.map((n) => join(p, 'dist', n))];
  });
  assert(payloads.includes('apps/cli/dist/companion.js'));
  return [
    ...payloads,
    'apps/local-api/NOTICES.txt',
    '.m18/freezeci-local-api-0.1.0-m1.8.2.tgz',
    driver,
    ...source.filter((p) => p.startsWith('scripts/m182/')),
  ]
    .map((p) => JSON.stringify([p, sha(file(join(active, p)))]))
    .join('\n');
}
const remove = (path: string) => {
  assert(
    dirname(path) === work &&
      ['plan', 'trial', 'rollback', 'seed-store'].includes(path.slice(work.length + 1)),
  );
  const meta = lstatSync(path);
  assert(meta.isDirectory() && meta.uid === process.getuid!() && realpathSync(path) === path);
  rmSync(path, { recursive: true });
  assert(!existsSync(path));
};
// Diagnostic comparison only. Each raw export has already been authenticated.
function delivery(core: string, ui: string) {
  const id = file(join(ui, app, '.next/BUILD_ID'))
    .toString()
    .trim();
  assert.equal(id, revision);
  const { files } = JSON.parse(file(join(core, 'apps/local-api/assets.json')).toString());
  const html = sha(Buffer.from(files['/'].data, 'base64'));
  delete files['/'];
  return {
    id,
    extra: sha(Buffer.from(JSON.stringify(files))),
    html,
    assets: new Map(
      Object.keys(files).map((path) => [path, sha(Buffer.from(files[path].data, 'base64'))]),
    ),
  };
}
function exercise() {
  const reference = installed(process.cwd(), original);
  assert.equal(reference.size, 354);
  const licensed = new Set<string>(),
    notices = new Set<string>();
  qualify(env.FREEZECI_APPROVED_LOCK!, (inventory) => {
    for (const key of inventory.licenses) licensed.add(key);
    for (const key of inventory.notices) notices.add(key);
  });
  captureStore();
  const generatedControl = closure(generated);
  let sealed = generatedControl;
  let previous: ReturnType<typeof delivery> | undefined;
  for (const n of [1, 2]) {
    // Hold the absolute path and build ID fixed. The first workspace,
    // including all build state, must be gone before the second install.
    const dir = join(work, 'trial');
    assert(!lstatSync(dir, { throwIfNoEntry: false }));
    mkdirSync(dir, { mode: 0o700 });
    for (let parent = dir; ; parent = dirname(parent)) {
      for (const file of ['node_modules', 'pnpm-workspace.yaml', '.npmrc'])
        assert(!existsSync(join(parent, file)));
      if (dirname(parent) === parent) break;
    }
    const core = join(dir, 'core'),
      ui = join(dir, 'ui');
    const inventory = new Map<string, string>();
    const order: Side[] = n === 1 ? ['core', 'ui'] : ['ui', 'core'];
    const parked = join(dir, 'parked');
    for (const side of order) {
      stage(n * 10 + (side === 'core' ? 1 : 2));
      const path = join(dir, side);
      const other = side === 'core' ? ui : core;
      if (existsSync(other)) renameSync(other, parked);
      assert(!existsSync(other));
      inputs(path, side);
      if (side === 'ui') {
        for (const [name, bytes] of sealed)
          write(join(path, 'packages/contracts/dist', name), bytes);
        prepareClient(path, revision);
      }
      install(path);
      const graphInput = graph(side, path);
      const packages = installed(path, graphInput);
      for (const [key, bytes] of packages) {
        assert.equal(reference.get(key), bytes);
        inventory.set(key, bytes);
      }
      for (const key of reference.keys())
        if (Object.hasOwn(graphInput.packages, key)) assert(packages.has(key));
      console.log(
        'M183 split inventory',
        n,
        Number(side === 'ui'),
        Object.keys(graphInput.packages).length,
        packages.size,
        [...packages.keys()].filter((key) => licensed.has(key)).length,
        [...packages.keys()].filter((key) => notices.has(key)).length,
      );
      stage(n * 10 + (side === 'core' ? 3 : 4));
      if (side === 'core') {
        run(core, 'pnpm', ['build']);
        run(core, 'pnpm', ['m18:contracts']);
        sealed = closure(join(core, generated));
        assert.deepEqual(sealed, generatedControl);
      } else {
        execFileSync(process.execPath, [import.meta.filename, 'client'], { stdio: 'inherit' });
        assert.deepEqual(closure(join(ui, 'packages/contracts/dist')), sealed);
      }
      graph(side, path);
      if (existsSync(parked)) renameSync(parked, other);
    }
    assert.deepEqual(inventory, reference);
    stage(n * 10 + 5);
    execFileSync(process.execPath, [import.meta.filename, 'bind'], { stdio: 'inherit' });
    const header = JSON.parse(
      file(join(core, 'apps/local-api/NOTICES.txt')).toString().split('\n')[0]!,
    );
    for (const key of ['closure', 'contractManifest', 'assetManifest']) {
      assert.match(header[key], /^[a-f0-9]{64}$/);
      console.log('M183 split digest', n, key, header[key]);
    }
    const current = delivery(core, ui);
    if (previous) {
      const changed = [0, 0, 0],
        added = [0, 0, 0];
      for (const [path, digest] of current.assets) {
        const i = path.endsWith('.js') ? 0 : path.endsWith('.css') ? 1 : 2;
        if (!previous.assets.has(path)) added[i]++;
        if (![...previous.assets.values()].includes(digest)) changed[i]++;
      }
      console.log(
        'M183 split changes',
        previous.assets.size,
        current.assets.size,
        ...added,
        ...changed,
      );
      console.log(
        'M183 split delivery',
        Number(current.id === previous.id),
        Number(current.extra === previous.extra),
        Number(current.html === previous.html),
      );
      assert.equal(current.extra, previous.extra);
      assert.equal(current.html, previous.html);
    }
    previous = current;
    graph('core', core);
    graph('ui', ui);
    if (n === 1) {
      run(core, 'pnpm', ['m182:consumer']);
      remove(dir);
    } else {
      const path = join(core, driver);
      assert(file(path).equals(file(driver)));
      writeFileSync(path, liveAdapter());
      write(join(work, 'seal'), liveSeal());
    }
    console.log('M183 split order', n, sealed.size, inventory.size);
  }
  console.log('M183 split ready 2 1');
}
if (action === 'split') exercise();
else if (action === 'bind' || action === 'client') {
  // New process per order, including all transitive module resolution.
  const ui = join(work, 'trial', 'ui');
  graph('ui', ui);
  if (action === 'client') {
    assert(!existsSync(active));
    buildClient(ui, run);
  } else {
    graph('core', active);
    await bindPair(active, ui, run);
  }
} else if (action === 'live') {
  const seal = file(join(work, 'seal')).toString();
  assert.equal(seal, liveSeal());
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), revision);
  execFileSync(process.execPath, [driver, '--m182-live'], { cwd: active, stdio: 'inherit' });
  assert.equal(seal, liveSeal());
  console.log('M183 split installed 1 1');
} else {
  assert.equal(file(join(work, 'seal')).toString(), liveSeal());
  remove(join(work, 'trial'));
  remove(plan);
  const dest = join(work, 'rollback');
  mkdirSync(dest, { mode: 0o700 });
  for (const path of [
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    ...Object.keys(original.importers).map((p) => join(p, 'package.json')),
  ])
    write(join(dest, path), file(path));
  install(dest);
  assert(file(join(dest, 'pnpm-lock.yaml')).equals(frozen));
  const fresh = installed(dest, original);
  assert.deepEqual(fresh, installed(process.cwd(), original));
  const cwd = process.cwd();
  const baseline = qualify(env.FREEZECI_APPROVED_LOCK!);
  try {
    process.chdir(dest);
    assert.equal(qualify(env.FREEZECI_APPROVED_LOCK!), baseline);
  } finally {
    process.chdir(cwd);
  }
  remove(dest);
  remove(seedStore);
  console.log('M183 split restored', Object.keys(original.packages).length, fresh.size);
}
assert(file('pnpm-lock.yaml').equals(frozen));
