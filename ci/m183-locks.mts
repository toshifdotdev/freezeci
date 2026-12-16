// Hosted lock-only measurements. Never write into the checkout, install a
// candidate or let a measured digest authorize a build or an evidence origin.
import { splitPins } from './m183-pins.mts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { join, resolve, relative } from 'node:path';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

const source = resolve(import.meta.dirname, '..');
process.on('uncaughtException', (error) => {
  const location = /m183-locks\.mts:(\d{1,4}):\d+/.exec(error.stack ?? '');
  console.log('M183 locks failure', Number(location?.[1] ?? 0));
  process.exit(1);
});
assert.match(process.cwd(), /^\/tmp\/freezeci-182-\d+$/);
const tier = process.argv[2];
assert(tier === 'locks' || tier === 'project' || tier === 'cohort' || tier === 'split');
const { parse } = createRequire(import.meta.url)(resolve('parser'));
const yaml = (raw: Buffer) => parse(raw.toString(), { maxAliasCount: 0 });
const hash = (raw: Buffer | string) => createHash('sha256').update(raw).digest('hex');
const original = readFileSync(join(source, 'pnpm-lock.yaml'));
const accepted = 'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4';
assert.equal(original.length, 147679);
assert.equal(hash(original), accepted);
const lock = yaml(original);
const pins = JSON.parse(readFileSync(join(source, 'ci/m183-pins.json'), 'utf8'));
const cohorts = {
  icons: ['lucide-react'],
  query: ['@tanstack/react-query'],
  store: ['zustand'],
  form: ['react-hook-form'],
  motion: ['motion'],
  testing: ['@testing-library/dom', '@testing-library/react', '@testing-library/user-event'],
  mocks: ['msw'],
  mutation: ['@stryker-mutator/core', '@stryker-mutator/vitest-runner'],
  table: ['@tanstack/react-table', '@tanstack/react-virtual'],
  editor: ['@codemirror/state', '@codemirror/view'],
  highlighting: ['shiki'],
  chart: ['recharts', 'react-is'],
  graph: ['@xyflow/react'],
};
assert.deepEqual(Object.values(cohorts).flat().sort(), Object.keys(pins).sort());
const tested = new Set([...cohorts.testing, ...cohorts.mocks, ...cohorts.mutation]);
const ui = 'apps/local-ui';
const controls = 'packages/ui';
const contract = 'packages/contracts';
const manifest = (dir: string) =>
  JSON.parse(readFileSync(join(source, dir, 'package.json'), 'utf8'));
const root = manifest('.');
const app = manifest(ui);
const workspace = readFileSync(join(source, 'pnpm-workspace.yaml'));
const config = yaml(workspace);
assert.equal(config.strictPeerDependencies, true);
assert.equal(config.autoInstallPeers, false);
const publicPin = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
type Input = {
  name: string;
  version: string;
  private: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
  packageManager?: string;
  engines?: Record<string, string>;
};
const policy = (pkg: Input): Input => ({
  name: pkg.name,
  version: pkg.version,
  private: true,
  dependencies: pkg.dependencies,
  devDependencies: pkg.devDependencies,
  peerDependencies: pkg.peerDependencies,
  peerDependenciesMeta: pkg.peerDependenciesMeta,
});

type Layout = 'shared' | 'core' | 'ui';
function inputs(layout: Layout, mode: string, names: string[]) {
  const full = mode === 'toolchain' || mode === 'repeat' || (tier === 'cohort' && names.length > 0);
  const result = new Map<string, Input>();
  for (const path of Object.keys(lock.importers)) {
    if (layout === 'ui' && !['.', ui, contract].includes(path)) continue;
    if (layout === 'core' && path === ui) continue;
    const pkg = policy(manifest(path));
    if (layout === 'ui' && path === contract) {
      // Placeholder for a generated browser-only contract, no Node graph.
      result.set(path, { name: pkg.name, version: pkg.version, private: true });
    } else result.set(path, pkg);
  }
  const entry = result.get('.')!;
  entry.packageManager = root.packageManager;
  entry.engines = root.engines;
  if (layout === 'ui') {
    const tools = [
      '@playwright/test',
      'axe-core',
      'vitest',
      'vite',
      'fast-check',
      '@types/node',
      'esbuild',
    ];
    if (full) {
      tools.push('@eslint/js', 'eslint', 'typescript-eslint', 'prettier', 'typescript');
      Object.assign(result.get(contract)!, {
        type: 'module',
        exports: {
          './descriptor': { types: './dist/descriptor.d.ts', default: './dist/descriptor.js' },
          './limit': { types: './dist/limit.d.ts', default: './dist/limit.js' },
          './protocol': { types: './dist/protocol.d.ts' },
        },
      });
      Object.assign(result.get(ui)!, { type: 'module' });
      Object.assign(entry, { name: '@freezeci/frontend', type: 'module' });
    }
    entry.devDependencies = Object.fromEntries(tools.map((k) => [k, root.devDependencies[k]]));
  }
  if (mode !== 'base' && layout !== 'core') {
    const shared: Record<string, string> = {};
    result.set(controls, {
      name: '@freezeci/ui',
      private: true,
      version: '0.0.0',
      dependencies: shared,
    });
    if (layout === 'ui' && full) {
      Object.assign(result.get(controls)!, { type: 'module', exports: { '.': './index.ts' } });
    }
    if (mode !== 'importer') {
      result.get(controls)!.devDependencies = {
        tailwindcss: app.devDependencies.tailwindcss,
        '@types/react': app.devDependencies['@types/react'],
        '@types/react-dom': app.devDependencies['@types/react-dom'],
      };
      const surface = result.get(ui)!;
      surface.dependencies!['@freezeci/ui'] = 'workspace:*';
      for (const key of [
        'react',
        'react-dom',
        '@heroui/react',
        '@heroui/styles',
        '@internationalized/date',
        'react-aria',
        'react-aria-components',
      ])
        shared[key] = app.dependencies[key];
      for (const key of names) {
        const target = tested.has(key)
          ? surface.devDependencies
          : key === 'lucide-react' || key === 'motion'
            ? shared
            : surface.dependencies;
        target![key] = pins[key].version;
      }
    }
  }
  for (const pkg of result.values()) {
    for (const group of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies])
      for (const pin of Object.values(group ?? {}))
        assert(typeof pin === 'string' && (pin === 'workspace:*' || publicPin.test(pin)));
  }
  return result;
}

let denied = false;
let connections = 0;
const proxy = createServer((_req, res) => {
  denied = true;
  res.writeHead(403).end();
});
proxy.on('connect', (req, socket, head) => {
  if (req.url !== 'registry.npmjs.org:443') {
    denied = true;
    socket.destroy();
    return;
  }
  const tunnel = connect('registry.sock', () => {
    connections++;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) tunnel.write(head);
    socket.pipe(tunnel).pipe(socket);
  });
  const stop = () => {
    socket.destroy();
    tunnel.destroy();
  };
  tunnel.on('error', stop).on('close', stop);
  socket.on('error', stop).on('close', stop);
});
proxy.listen(0, '127.0.0.1');
await once(proxy, 'listening');
const address = proxy.address();
assert(address && typeof address === 'object');
const endpoint = 'http://127.0.0.1:' + address.port;

async function resolveOnly(cwd: string, frozen: boolean) {
  const args = [
    resolve('tools/package/bin/pnpm.cjs'),
    'install',
    '--lockfile-only',
    '--ignore-scripts',
    '--strict-peer-dependencies',
    '--config.ignore-pnpmfile=true',
    '--config.block-exotic-subdeps=true',
    '--config.manage-package-manager-versions=false',
    '--config.auto-install-peers=false',
    '--config.registry=https://registry.npmjs.org/',
    frozen ? '--frozen-lockfile' : '--no-frozen-lockfile',
    '--reporter=ndjson',
  ];
  const child = spawn(process.execPath, args, {
    cwd,
    timeout: 90000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      CI: 'true',
      HTTPS_PROXY: endpoint,
      HTTP_PROXY: endpoint,
      npm_config_https_proxy: endpoint,
      npm_config_userconfig: resolve('home/user.ini'),
      npm_config_globalconfig: resolve('home/global.ini'),
      npm_config_ignore_scripts: 'true',
      npm_config_update_notifier: 'false',
      npm_config_store_dir: resolve('store'),
      XDG_CACHE_HOME: resolve('cache'),
    },
  });
  let tail = '';
  child.stderr.resume();
  child.stdout.on('data', (data) => {
    tail = (tail + data.toString()).slice(-1048576);
  });
  const [code, signal] = await once(child, 'close');
  assert(!signal && !denied);
  if (code === 0) return true;
  for (const line of tail.split('\n')) {
    if (!line.includes('ERR_PNPM_PEER_DEP_ISSUES')) continue;
    if (line.length > 1048576 || !line.startsWith('{')) continue;
    const event = JSON.parse(line);
    if (event.code !== 'ERR_PNPM_PEER_DEP_ISSUES' || event.level !== 'error') continue;
    type Issues = { missing?: object; bad?: object };
    let missing = 0;
    let bad = 0;
    for (const group of Object.values<Issues>(event.issuesByProjects)) {
      missing += Object.keys(group.missing ?? {}).length;
      bad += Object.keys(group.bad ?? {}).length;
    }
    assert(missing + bad > 0);
    console.log('M183 locks peer', missing, bad);
    return false;
  }
  const reason = [
    'ERR_PNPM_NO_MATCHING_VERSION',
    'ERR_PNPM_OUTDATED_LOCKFILE',
    'ERR_PNPM_FETCH_404',
    'ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY',
    'ERR_PNPM_TARBALL_INTEGRITY',
  ].findIndex((code) => tail.includes(code));
  console.log('M183 locks resolution', reason);
  throw new Error('Resolution failed');
}

type Table = Record<
  string,
  { resolution: { integrity: string }; cpu?: string[]; os?: string[]; libc?: string[] }
>;
const observed = new Map<string, string>();
function facts(bytes: Buffer) {
  const doc = yaml(bytes);
  assert.equal(doc.lockfileVersion, '9.0');
  assert.deepEqual(doc.settings, lock.settings);
  assert.deepEqual(Object.keys(doc).sort(), [
    'importers',
    'lockfileVersion',
    'packages',
    'settings',
    'snapshots',
  ]);
  const packages: Table = doc.packages;
  const ids = Object.keys(packages).sort();
  const platform: string[] = [];
  for (const key of ids) {
    assert.match(key, /^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/);
    const info = packages[key]!;
    const { resolution, cpu, os, libc } = info;
    assert.deepEqual(Object.keys(resolution), ['integrity']);
    assert.match(resolution.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    if (Object.hasOwn(lock.packages, key))
      assert.deepEqual(resolution, lock.packages[key].resolution);
    if (observed.has(key)) assert.equal(observed.get(key), resolution.integrity);
    observed.set(key, resolution.integrity);
    if (cpu || os || libc) platform.push(JSON.stringify([key, cpu, os, libc]));
  }
  const snapshots = Object.keys(doc.snapshots);
  assert.deepEqual([...new Set(snapshots.map((s) => s.split('(')[0]))].sort(), ids);
  const distinct = new Set(ids.map((key) => key.slice(0, key.lastIndexOf('@'))));
  const runtimes = ['react', 'react-dom'].map((name) => {
    const matches = ids.filter((id) => id.startsWith(name + '@'));
    assert(matches.every((id) => id === name + '@19.3.1'));
    return snapshots.filter((key) => key.startsWith(name + '@')).length;
  });
  return {
    bytes: bytes.length,
    digest: hash(bytes),
    importers: doc.importers,
    ids,
    platform,
    duplicates: [ids.length - distinct.size, snapshots.length - ids.length, ...runtimes],
    packages,
  };
}

type Facts = ReturnType<typeof facts>;
const control = facts(original);
const difference = (a: string[], b: string[]) => a.filter((key) => !b.includes(key)).length;
function report(tag: string, current: Facts, base: Facts) {
  const { bytes, digest, ids, platform, duplicates } = current;
  // Fit and eligibility are independent. No candidate receives authorization.
  const capacity = [135000, 142500, 147000, 150001].filter((n) => bytes >= n).length;
  if (capacity === 4) overLimit++;
  if (digest !== accepted) rejected++;
  console.log('M183 locks size', tag, bytes, 150000 - bytes, bytes - base.bytes, capacity, digest);
  console.log(
    'M183 locks graph',
    tag,
    ids.length,
    difference(ids, base.ids),
    difference(base.ids, ids),
    ...duplicates,
    platform.length,
    difference(platform, base.platform),
    difference(base.platform, platform),
  );
  console.log('M183 locks members', tag, hash(ids.join('\n')), hash(platform.join('\n')));
}

// Reconstruct the exact retained snapshots. A provider supplied only by the
// other workspace disappears from peer suffixes and its optional edges.
function projectedSnapshots(ids: string[], layout: Layout, importers: Facts['importers']) {
  const absent = (
    layout === 'core'
      ? ['jiti@2.7.0']
      : layout === 'ui'
        ? ['yaml@2.9.1', 'supports-color@10.2.2']
        : []
  ).filter((key) => !ids.includes(key));
  const prune = (key: string) => absent.reduce((s, id) => s.replaceAll('(' + id + ')', ''), key);
  type Snapshot = {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    optional?: true;
  };
  const expected = new Map<string, Snapshot>();
  let adjusted = 0;
  for (const key of Object.keys(lock.snapshots)) {
    const id = key.split('(')[0]!;
    if (!ids.includes(id)) continue;
    const record = structuredClone(lock.snapshots[key]);
    for (const group of ['dependencies', 'optionalDependencies']) {
      const edges = record[group];
      if (!edges) continue;
      for (const name of Object.keys(edges)) {
        if (absent.includes(name + '@' + edges[name])) {
          assert.equal(group, 'optionalDependencies');
          assert.equal(lock.packages[id].peerDependenciesMeta[name].optional, true);
          delete edges[name];
        } else edges[name] = prune(edges[name]);
      }
      if (!Object.keys(edges).length) delete record[group];
    }
    const target = prune(key);
    if (target !== key) adjusted++;
    assert(!expected.has(target));
    expected.set(target, record);
  }
  assert.equal(expected.size, ids.length);
  // A previously mandatory identity can be reachable only through optional
  // edges after removing an importer. Derive both sets from the expected graph.
  function reachable(optional: boolean) {
    const seen = new Set<string>();
    for (const group of Object.values<Record<string, Record<string, { version: string }>>>(
      importers,
    )) {
      for (const deps of [group.dependencies, group.devDependencies])
        for (const [name, ref] of Object.entries(deps ?? {}))
          if (!ref.version.startsWith('link:')) seen.add(name + '@' + ref.version);
    }
    for (const key of seen) {
      const record = expected.get(key);
      assert(record);
      for (const edges of [record.dependencies, optional ? record.optionalDependencies : undefined])
        for (const [name, version] of Object.entries(edges ?? {})) seen.add(name + '@' + version);
    }
    return seen;
  }
  assert.equal(reachable(true).size, expected.size);
  const required = reachable(false);
  const optionalOnly: number[] = [];
  for (const [key, value] of expected) {
    if (required.has(key)) assert(!value.optional);
    else if (!value.optional) {
      value.optional = true;
      optionalOnly.push(control.ids.indexOf(key.split('(')[0]!));
    }
  }
  assert(optionalOnly.length <= 12);
  console.log(
    'M183 locks reach',
    layout,
    required.size,
    expected.size - required.size,
    optionalOnly.length,
    ...optionalOnly,
  );
  return { expected, adjusted };
}

let measuredUI: Buffer | undefined;
const plans = new Map<'core' | 'ui', Map<string, Buffer>>();
let failed = 0;
let overLimit = 0;
let rejected = 0;
let retained: { dir: string; raw: Buffer } | undefined;
async function trial(layout: Layout, mode: string, names: string[], base: Facts) {
  const tag = layout + '-' + mode;
  console.log('M183 locks begin', tag);
  const dir = mkdtempSync(resolve('trial-'));
  try {
    const data = inputs(layout, mode, names);
    const files = new Map<string, Buffer>([['pnpm-workspace.yaml', workspace]]);
    for (const [path, pkg] of data) {
      files.set(join(path, 'package.json'), Buffer.from(JSON.stringify(pkg)));
      if (path !== '.') mkdirSync(join(dir, path), { recursive: true });
    }
    for (const [file, content] of files) writeFileSync(join(dir, file), content, { flag: 'wx' });
    const path = join(dir, 'pnpm-lock.yaml');
    const extension = tier === 'cohort' && names.length > 0;
    if (extension) assert(measuredUI && hash(measuredUI) === splitPins.ui.digest);
    writeFileSync(path, extension ? measuredUI! : original, { flag: 'wx' });
    const frozen = layout === 'shared' && mode === 'base';
    if (!(await resolveOnly(dir, frozen))) {
      failed++;
      return null;
    }
    const st = lstatSync(path);
    assert(st.isFile() && st.nlink === 1 && st.size <= 2000000);
    const raw = readFileSync(path);
    if (frozen) assert(raw.equals(original));
    const current = facts(raw);
    if (extension) {
      assert.deepEqual(current.duplicates.slice(2), [1, 1]);
      assert(await resolveOnly(dir, true));
      assert(readFileSync(path).equals(raw));
      // These projections are never admitted to a production or evidence graph.
      const added = current.ids.filter((id) => !control.ids.includes(id));
      console.log('M183 locks new', tag, added.length, hash(added.join('\n')));
    } else if (tier !== 'locks') {
      assert(current.bytes <= 150000);
      const doc = yaml(raw);
      for (const key of current.ids) assert.deepEqual(doc.packages[key], lock.packages[key]);
      const { expected, adjusted } = projectedSnapshots(current.ids, layout, current.importers);
      console.log('M183 locks optional', tag, adjusted);
      assert.equal(Object.keys(doc.snapshots).length, expected.size);
      let missing = 0,
        changed = 0;
      for (const [key, value] of Object.entries(doc.snapshots)) {
        if (!expected.has(key)) missing++;
        else if (!isDeepStrictEqual(value, expected.get(key))) {
          if (changed < 4)
            console.log(
              'M183 locks mismatch',
              tag,
              control.ids.indexOf(key.split('(')[0]!),
              Number(expected.get(key)?.optional === true),
              Number(doc.snapshots[key].optional === true),
            );
          changed++;
        }
      }
      console.log('M183 locks contexts', tag, missing, changed, current.digest);
      assert.equal(missing + changed, 0);
      if (!frozen) {
        assert(await resolveOnly(dir, true));
        assert(readFileSync(path).equals(raw));
      }
    }
    assert.deepEqual(Object.keys(current.importers).sort(), [...data.keys()].sort());
    for (const [key, pkg] of data) {
      const importer = current.importers[key];
      for (const group of ['dependencies', 'devDependencies']) {
        const expected = pkg[group] ?? {};
        assert.deepEqual(Object.keys(importer[group] ?? {}).sort(), Object.keys(expected).sort());
        for (const [name, pin] of Object.entries(expected)) {
          const resolved = importer[group][name];
          assert.equal(resolved.specifier, pin);
          if (pin === 'workspace:*') {
            const owner = [...data].find(([, value]) => value.name === name);
            assert(owner);
            assert.equal(resolved.version, 'link:' + relative(key, owner[0]));
          } else assert.equal(resolved.version.split('(')[0], pin);
        }
      }
    }
    for (const name of names) {
      const { version, integrity } = pins[name];
      assert.equal(current.packages[name + '@' + version]!.resolution.integrity, integrity);
    }
    if (tier === 'cohort' && layout === 'ui' && mode === 'toolchain') {
      assert.equal(current.digest, splitPins.ui.digest);
      measuredUI = raw;
    }
    files.set('pnpm-lock.yaml', raw);
    if (
      tier === 'split' &&
      ((layout === 'core' && mode === 'base') || (layout === 'ui' && mode === 'toolchain'))
    ) {
      assert.equal(current.bytes, splitPins[layout].size);
      assert.equal(current.digest, splitPins[layout].digest);
      plans.set(layout, new Map(files));
    }
    const allowed = [...files.keys()];
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name);
      const sub = relative(dir, file);
      if (entry.isDirectory()) assert(allowed.some((key) => key.startsWith(sub + '/')));
      else {
        assert(entry.isFile() && lstatSync(file).nlink === 1);
        assert(files.has(sub) && readFileSync(file).equals(files.get(sub)!));
        files.delete(sub);
      }
    }
    assert.equal(files.size, 0);
    if (!frozen) assert.notEqual(current.digest, accepted);
    report(tag, current, base);
    if (layout === 'core' && mode === 'base') retained = { dir, raw };
    return current;
  } finally {
    if (retained?.dir !== dir) rmSync(dir, { recursive: true });
  }
}

try {
  assert(await trial('shared', 'base', [], control));
  const core = await trial('core', 'base', [], control);
  assert(core);
  if (tier !== 'locks') {
    assert.equal(core.bytes, 107574);
    assert.equal(core.digest, '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5');
    const a1 = await trial('ui', 'controls', [], control);
    assert(
      a1 &&
        a1.bytes === 73478 &&
        a1.digest === '93ebb8e139e109a5cfd9773f7bff493cb4d069350fcb5c473b7a90b13aa64f54',
    );
    const tools = await trial('ui', 'toolchain', [], a1);
    const again = await trial('ui', 'repeat', [], a1);
    assert(tools && again && tools.digest === again.digest);
    assert.equal(tools.bytes, splitPins.ui.size);
    assert.equal(tools.digest, splitPins.ui.digest);
    assert.deepEqual(tools.duplicates.slice(2), [1, 1]);
    if (tier === 'cohort') {
      const groups = ['icons', 'query', 'store', 'form', 'motion', 'testing', 'mocks'] as const;
      const all: string[] = [];
      for (const name of groups) {
        const names = cohorts[name];
        all.push(...names);
        await trial('ui', name, names, tools);
        if (name !== 'icons') await trial('ui', 'total-' + name, [...all], tools);
      }
      assert.equal(all.length, 9);
      const final = await trial('ui', 'verify', all, tools);
      assert(final);
      const repeat = await trial('ui', 'confirm', all, tools);
      assert(repeat && final.digest === repeat.digest);
      const inventory = final.ids.map((id) => ({
        id,
        integrity: final.packages[id]!.resolution.integrity,
        added: !control.ids.includes(id),
        direct: all.some((name) => id === name + '@' + pins[name].version),
      }));
      assert(inventory.filter((row) => row.direct).length === 9);
      writeFileSync('cohort.json', JSON.stringify(inventory), { flag: 'wx', mode: 0o600 });
      console.log(
        'M183 locks overlap',
        difference(final.ids, core.ids),
        difference(core.ids, final.ids),
        final.ids.length - difference(final.ids, core.ids),
      );
      assert.equal(hash(measuredUI!), splitPins.ui.digest);
      assert.equal(hash(readFileSync(join(source, 'pnpm-lock.yaml'))), accepted);
    }
    const union = Array.from(new Set([...core.ids, ...tools.ids])).sort();
    assert.deepEqual(union, control.ids);
    console.log(
      'M183 locks union',
      union.length,
      core.ids.length + tools.ids.length - union.length,
    );
  } else
    for (const layout of ['shared', 'ui'] as const) {
      const base = layout === 'shared' ? control : await trial(layout, 'base', [], control);
      assert(base);
      assert(await trial(layout, 'importer', [], base));
      const shared = await trial(layout, 'controls', [], base);
      assert(shared);
      const all: string[] = [];
      for (const [id, names] of Object.entries(cohorts)) {
        const one = await trial(layout, id, names, shared);
        if (one) assert.notEqual(one.digest, shared.digest);
        all.push(...names);
        if (id !== 'icons') await trial(layout, 'all-' + id, all, shared);
      }
    }
  assert(retained);
  const unchanged = () => {
    assert(retained);
    const path = join(retained.dir, 'pnpm-lock.yaml');
    assert(lstatSync(path).isFile() && lstatSync(path).nlink === 1);
    assert(readFileSync(path).equals(retained.raw));
  };
  unchanged();
  assert(await resolveOnly(retained.dir, true));
  unchanged();
  const repeat = await trial('core', 'repeat', [], core);
  assert(repeat && repeat.digest === core.digest);
  // A strictly subtractive projection can resolve entirely from the seed.
  assert(!denied && ((tier !== 'locks' && tier !== 'cohort') || connections > 0));
  console.log('M183 locks summary', failed, connections, Number(core.digest === repeat.digest));
  console.log('M183 locks rejected', rejected, overLimit);
  assert.equal(failed, 0);
  if (tier === 'cohort') assert.equal(overLimit, 0);
  if (tier === 'split') {
    assert.equal(plans.size, 2);
    mkdirSync('plan');
    for (const [side, files] of plans) {
      const dir = resolve('plan', side);
      mkdirSync(dir);
      for (const [name, content] of files) {
        const path = resolve(dir, name);
        assert(path.startsWith(dir + '/'));
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(
          path,
          side === 'core' && name.endsWith('package.json')
            ? readFileSync(join(source, name))
            : content,
          { flag: 'wx', mode: 0o600 },
        );
      }
    }
  }
} finally {
  if (retained) rmSync(retained.dir, { recursive: true });
  proxy.close();
}
