import assert from 'node:assert/strict';
import { readFileSync, realpathSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

const digest = (input: Buffer) => createHash('sha256').update(input).digest('hex');

export function checkLock(bytes: Buffer, expected: string) {
  if (bytes.length > 150000) throw new Error('Lock ceiling exceeded');
  if (!/^[0-9a-f]{64}$/.test(expected) || digest(bytes) !== expected)
    throw new Error('Unapproved lock');
}

type Package = {
  name: string;
  version: string;
  private?: boolean;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
  optionalDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const read = (file: string): Package => JSON.parse(readFileSync(file, 'utf8'));

export function checkUiClosure(
  packages: Record<string, unknown>,
  snapshots: Record<string, unknown>,
) {
  const shared = {
    react: '19.3.1',
    'react-dom': '19.3.1',
    '@heroui/react': '3.2.9',
    '@heroui/styles': '3.2.9',
    'react-aria': '3.54.0',
    'react-aria-components': '1.23.0',
    'react-stately': '3.52.0',
    '@internationalized/date': '3.12.4',
    'tailwind-variants': '4.1.0',
  };
  for (const table of [packages, snapshots]) {
    const keys = Object.keys(table);
    if (
      keys.some((k) => /^(@react-spectrum\/|@adobe\/react-spectrum@|@react-types\/color@)/.test(k))
    )
      throw new Error('Unexpected Spectrum dependency');
    for (const [name, version] of Object.entries(shared)) {
      const matches = keys.filter((key) => key.startsWith(name + '@'));
      if (matches.length !== 1 || matches[0]!.split('(')[0] !== name + '@' + version)
        throw new Error('Unexpected shared UI identity for ' + name);
    }
  }
}

type Side = 'core' | 'ui';
// Counts are locked identities, installed identities, recognized licenses, notices.
const plans = {
  core: {
    root: '.',
    size: 107574,
    digest: '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5',
    patterns: ['apps/*', 'packages/*', 'examples/*', 'tools/schema', '!frontend/**'],
    counts: [354, 302, 293, 4],
  },
  ui: {
    root: 'frontend',
    size: 111308,
    digest: 'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d',
    patterns: ['apps/*', 'packages/*'],
    counts: [320, 216, 208, 3],
  },
} as const;
type References = Record<string, { specifier: string; version: string }>;
type Lock = {
  lockfileVersion: string;
  settings: Record<string, boolean>;
  importers: Record<string, Record<string, References>>;
  packages: Record<string, { resolution: { integrity: string } }>;
  snapshots: Record<string, unknown>;
};
function pinnedGraph(side: Side) {
  const plan = plans[side];
  const dir = resolve(plan.root);
  const path = join(dir, 'pnpm-lock.yaml');
  const stat = lstatSync(path);
  assert(
    stat.isFile() && stat.nlink === 1 && stat.size === plan.size && realpathSync(path) === path,
  );
  const bytes = readFileSync(path);
  checkLock(bytes, plan.digest);
  const lock: Lock = parse(bytes.toString('utf8'), { maxAliasCount: 0 });
  assert.equal(lock.lockfileVersion, '9.0');
  assert.deepEqual(lock.settings, { autoInstallPeers: false, excludeLinksFromLockfile: false });
  const keys = Object.keys(lock.packages).sort();
  assert.equal(keys.length, plan.counts[0]);
  // No second peer context for any identity in either approved projection.
  assert.deepEqual(
    Object.keys(lock.snapshots)
      .map((id) => id.split('(')[0])
      .sort(),
    keys,
  );
  if (side === 'ui') checkUiClosure(lock.packages, lock.snapshots);
  else assert(!keys.some((key) => /^(?:react|react-dom)@/.test(key)));
  return { side, dir, lock, keys, store: join(dir, 'node_modules/.pnpm') };
}
type Graph = ReturnType<typeof pinnedGraph>;

// Check the entire registry union, including optional and other-platform packages,
// before either submitting the public advisory query or examining installed files.
export function approvedInventory(expected: string) {
  if (expected !== plans.core.digest) throw new Error('Unapproved lock');
  const graphs = [pinnedGraph('core'), pinnedGraph('ui')];
  const records = new Map<string, string>();
  for (const { lock } of graphs) {
    for (const [id, { resolution }] of Object.entries(lock.packages)) {
      assert.match(id, /^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/);
      assert.deepEqual(Object.keys(resolution), ['integrity']);
      assert.match(resolution.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      if (records.has(id)) assert.equal(records.get(id), resolution.integrity);
      records.set(id, resolution.integrity);
    }
  }
  const keys = [...records.keys()].sort();
  assert.equal(keys.length, 482);
  assert.equal(
    digest(Buffer.from(keys.join('\n'))),
    '1d8c98d27d4ec430fe78d127b740be47f119288b12af980f007eb00f864f26c3',
  );
  const fingerprint = digest(
    Buffer.from(
      keys
        .map((key) => key + ' ' + records.get(key))
        .sort()
        .join('\n'),
    ),
  );
  assert.equal(fingerprint, 'c563cf9daf051a858bbfd2858a9b2a17860eaec7c145e3753a46b2c4c204977f');
  return { graphs, keys, fingerprint };
}

function checkWorkspace({ side, dir, lock, store }: Graph) {
  const patterns = plans[side].patterns;
  const policy = join(dir, 'pnpm-workspace.yaml');
  assert.equal(realpathSync(policy), policy);
  assert.deepEqual(parse(readFileSync(policy, 'utf8'), { maxAliasCount: 0 }), {
    packages: patterns,
    onlyBuiltDependencies: ['esbuild'],
    strictPeerDependencies: true,
    saveExact: true,
    autoInstallPeers: false,
  });
  const members = ['.'];
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) continue;
    if (pattern === 'tools/schema') members.push(pattern);
    else {
      const folder = pattern.slice(0, -2);
      for (const member of readdirSync(join(dir, folder), { withFileTypes: true })) {
        if (member.isFile()) continue;
        assert(member.isDirectory());
        const path = folder + '/' + member.name;
        if (lstatSync(join(dir, path, 'package.json'), { throwIfNoEntry: false }))
          members.push(path);
      }
    }
  }
  assert.deepEqual(members.sort(), Object.keys(lock.importers).sort());
  const owners = new Set(members.filter((path) => path !== '.').map((path) => join(dir, path)));
  assert.equal(realpathSync(store), store);
  // Core contains the nested frontend directory, so a simple checkout prefix
  // would let links cross graphs. Permit only this store and its own importers.
  function localOnly(path: string) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      const target = realpathSync(path);
      assert(target.startsWith(store + sep) || owners.has(target));
    } else if (stat.isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true }))
        if (!entry.isFile()) localOnly(join(path, entry.name));
    } else assert(stat.isFile());
  }
  const names = new Set<string>();
  for (const [key, entry] of Object.entries(lock.importers)) {
    const root = join(dir, key);
    const manifest = join(root, 'package.json');
    assert.equal(realpathSync(manifest), manifest);
    const file = read(manifest);
    assert(file.private === true && !names.has(file.name));
    names.add(file.name);
    const companion = side === 'core' && key === 'apps/cli';
    assert.deepEqual(
      file.peerDependencies,
      companion ? { '@freezeci/local-api': '0.1.0-m1.8.2' } : undefined,
    );
    assert.deepEqual(
      file.peerDependenciesMeta,
      companion ? { '@freezeci/local-api': { optional: true } } : undefined,
    );
    assert.equal(file.optionalDependencies, undefined);
    const modules = join(root, 'node_modules');
    if (lstatSync(modules, { throwIfNoEntry: false })) {
      assert.equal(realpathSync(modules), modules);
      localOnly(modules);
    }
    for (const section of ['dependencies', 'devDependencies'] as const) {
      const pins = file[section] ?? {};
      const refs: References = entry[section] ?? {};
      assert.deepEqual(Object.keys(pins).sort(), Object.keys(refs).sort());
      for (const [name, ref] of Object.entries(refs)) {
        assert.equal(pins[name], ref.specifier);
        const target = realpathSync(join(modules, name));
        if (ref.specifier === 'workspace:*') {
          assert(ref.version.startsWith('link:') && owners.has(target));
          assert.equal(target, resolve(root, ref.version.slice(5)));
        } else {
          assert.match(ref.specifier, /^\d+\.\d+\.\d+$/);
          assert.equal(ref.version.split('(')[0], ref.specifier);
          assert(target.startsWith(store + sep));
          assert(Object.hasOwn(lock.snapshots, name + '@' + ref.version));
        }
        const source = join(target, 'package.json');
        assert.equal(realpathSync(source), source);
        const installed = read(source);
        assert.equal(installed.name, name);
        if (ref.specifier !== 'workspace:*') assert.equal(installed.version, ref.specifier);
      }
    }
  }
  const metadata = join(dir, 'node_modules/.modules.yaml');
  assert.equal(realpathSync(metadata), metadata);
  const { storeDir } = parse(readFileSync(metadata, 'utf8'), { maxAliasCount: 0 });
  assert.equal(typeof storeDir, 'string');
  return storeDir as string;
}

const ui = 'frontend/apps/local-ui/node_modules/';
function checkRuntimes() {
  assert.equal(read('tools/schema/node_modules/typescript/package.json').version, '5.9.3');
  assert.equal(read('node_modules/typescript/package.json').version, '6.0.3');
  assert.equal(read('frontend/node_modules/typescript/package.json').version, '6.0.3');
  assert.equal(read(ui + 'typescript/package.json').version, '6.0.3');
  function peer(owner: string, dependency: string) {
    const manifest = realpathSync(join(owner, 'package.json'));
    return realpathSync(createRequire(manifest).resolve(dependency + '/package.json'));
  }
  assert.equal(
    peer('tools/schema/node_modules/openapi-typescript', 'typescript'),
    realpathSync('tools/schema/node_modules/typescript/package.json'),
  );
  const react = realpathSync(ui + 'react/package.json');
  const dom = realpathSync(ui + 'react-dom/package.json');
  assert.equal(peer(ui + 'react-dom', 'react'), react);
  for (const owner of [
    'next',
    '@heroui/react',
    'react-resizable-panels',
    'react-aria',
    'react-aria-components',
    '@freezeci/ui',
  ]) {
    assert.equal(peer(ui + owner, 'react'), react);
    assert.equal(peer(ui + owner, 'react-dom'), dom);
  }
  for (const name of [
    '@tanstack/react-query',
    'zustand',
    'react-hook-form',
    '@testing-library/react',
  ])
    assert.equal(peer(ui + name, 'react'), react);
  assert.equal(peer(ui + '@testing-library/react', 'react-dom'), dom);
  for (const name of ['lucide-react', 'motion'])
    assert.equal(peer('frontend/packages/ui/node_modules/' + name, 'react'), react);
  // Resolve public entries, since some peers hide their package.json export.
  const app = createRequire(resolve('frontend/apps/local-ui/package.json'));
  const controls = createRequire(resolve('frontend/packages/ui/package.json'));
  const button = realpathSync(app.resolve('@heroui/react/button'));
  const hero = createRequire(button);
  assert.equal(realpathSync(controls.resolve('@heroui/react/button')), button);
  for (const name of ['@internationalized/date', 'react-aria', 'react-aria-components']) {
    const entry = realpathSync(app.resolve(name));
    assert.equal(realpathSync(hero.resolve(name)), entry);
    assert.equal(realpathSync(controls.resolve(name)), entry);
  }
}

type Inventory = {
  keys: string[];
  installed: Set<string>;
  licenses: Set<string>;
  notices: Set<string>;
  roots: Map<string, string[]>;
};

function installedPackages(
  { side, store, lock, keys }: Graph,
  union: Inventory,
  signatures: Map<string, string>,
) {
  // Inspect actual platform roots once. Exclude peer aliases and compare all
  // overlapping manifests and top-level legal files before merging counts.
  const installed = new Set<string>();
  const licenses = new Set<string>();
  const notices = new Set<string>();
  function inspect(dir: string) {
    const manifest = join(dir, 'package.json');
    assert.equal(realpathSync(manifest), manifest);
    const pkg = read(manifest);
    const key = pkg.name + '@' + pkg.version;
    assert(Object.hasOwn(lock.packages, key) && !installed.has(key));
    installed.add(key);
    const signature = [digest(readFileSync(manifest))];
    for (const name of readdirSync(dir).sort()) {
      if (!/^(?:licen[cs]e|notice|copying|ofl)(?:[._-].*)?$/i.test(name)) continue;
      const file = join(dir, name);
      const meta = lstatSync(file);
      assert(meta.isFile() && meta.size <= 2_000_000);
      const bytes = readFileSync(file);
      signature.push(name, digest(bytes));
      if (!meta.size) continue;
      if (/^notice/i.test(name)) notices.add(key);
      else {
        if (key === 'geist@1.9.2' && !/SIL OPEN FONT LICENSE/i.test(bytes.toString('utf8')))
          continue;
        licenses.add(key);
      }
    }
    const value = JSON.stringify(signature);
    if (signatures.has(key)) assert.equal(signatures.get(key), value);
    signatures.set(key, value);
    union.roots.set(key, [...(union.roots.get(key) ?? []), dir]);
  }
  const folders = (path: string) =>
    readdirSync(path, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules',
      )
      .map((entry) => entry.name);
  for (const entry of folders(store)) {
    const deps = join(store, entry, 'node_modules');
    for (const item of folders(deps)) {
      const base = join(deps, item);
      if (item.startsWith('@')) {
        for (const child of folders(base)) inspect(join(base, child));
      } else inspect(base);
    }
  }
  const counts = [keys.length, installed.size, licenses.size, notices.size];
  console.log('M183 inventory', side, ...counts);
  if (process.env.RUNNER_ENVIRONMENT === 'github-hosted')
    assert.deepEqual(counts, plans[side].counts);
  for (const id of installed) union.installed.add(id);
  for (const id of licenses) union.licenses.add(id);
  for (const id of notices) union.notices.add(id);
  return installed;
}

export function qualify(expected: string, observe?: (inventory: Inventory) => void) {
  const { graphs, keys, fingerprint } = approvedInventory(expected);
  console.log('M18 phase intake-closure');
  const stores = graphs.map(checkWorkspace);
  if (process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
    assert.equal(new Set(stores.map((path) => realpathSync(path))).size, 2);
  }
  assert(readdirSync('tools/schema').every((f) => ['node_modules', 'package.json'].includes(f)));
  console.log('M18 phase intake-direct');
  checkRuntimes();
  console.log('M18 phase intake-runtimes');
  const union: Inventory = {
    keys,
    installed: new Set(),
    licenses: new Set(),
    notices: new Set(),
    roots: new Map(),
  };
  const signatures = new Map<string, string>();
  const individual = graphs.map((graph) => installedPackages(graph, union, signatures));
  for (const [index, graph] of graphs.entries()) {
    for (const key of graph.keys) {
      if (union.installed.has(key)) assert(individual[index]!.has(key));
    }
  }
  const { installed, licenses, notices } = union;
  for (const id of [
    'geist@1.9.2',
    '@heroui/react@3.2.9',
    '@heroui/styles@3.2.9',
    'next@' + read(ui + 'next/package.json').version,
  ])
    assert(installed.has(id));
  assert(licenses.has('geist@1.9.2'));
  console.log(
    'M18 installed ' + installed.size + ' licensed ' + licenses.size + ' notices ' + notices.size,
  );
  if (process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
    assert.deepEqual([installed.size, licenses.size, notices.size], [378, 366, 4]);
    const gaps = keys.flatMap((key, index) =>
      installed.has(key) && !licenses.has(key) ? [index] : [],
    );
    assert.deepEqual(gaps, [25, 47, 61, 116, 127, 145, 225, 226, 310, 361, 386, 388]);
  }
  observe?.(union);
  return fingerprint;
}
