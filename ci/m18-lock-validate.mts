// Hosted-only verifier. All failures stay private in the resolver scratch directory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative } from 'node:path';

const require = createRequire(import.meta.url);
const YAML = require('./parser/dist/index.js');
const semver = require('./tool/dist/node_modules/semver');
const expected = '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072';
function bytes(path: string, length: number, digest: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    assert(st.isFile() && st.nlink === 1 && st.size === length && st.size <= 150000);
    const data = readFileSync(fd);
    assert(data.length === length && createHash('sha256').update(data).digest('hex') === digest);
    return data;
  } finally {
    closeSync(fd);
  }
}
type Table = Map<string, unknown>;
function table(x: unknown, allowed?: string[]): Table {
  assert(x instanceof Map);
  for (const key of x.keys())
    assert(typeof key === 'string' && (!allowed || allowed.includes(key)));
  return x;
}
function exact(x: unknown, names: string[]) {
  const m = table(x, names);
  assert.equal(m.size, names.length);
  return m;
}
function parse(data: Buffer) {
  const text = data.toString('utf8');
  assert(text.endsWith('\n') && !/[^\x20-\x7e\n]|[#&!%\\\x60"]|<<:|^---|^\.\.\./m.test(text));
  const doc = YAML.parseDocument(text, {
    version: '1.2',
    strict: true,
    uniqueKeys: true,
    prettyErrors: false,
    merge: false,
  });
  assert(!doc.errors.length && !doc.warnings.length);
  let count = 0;
  YAML.visit(doc, (_key: unknown, node: any, path: unknown[]) => {
    assert(
      ++count < 60000 &&
        path.length <= 24 &&
        node &&
        !node.tag &&
        !node.anchor &&
        !YAML.isAlias(node),
    );
    if (YAML.isScalar(node))
      assert(
        ['PLAIN', 'QUOTE_SINGLE'].includes(node.type) &&
          (typeof node.value === 'boolean' ||
            (typeof node.value === 'string' &&
              node.value.length <= 4096 &&
              !node.value.includes('\n'))),
      );
  });
  return table(doc.toJS({ mapAsMap: true, maxAliasCount: 0 }));
}
function pkg(name: string) {
  assert(name.length <= 214 && /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/.test(name));
  assert(!name.startsWith('@freezeci/') && !name.includes('..'));
}
function range(value: unknown) {
  assert(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 512 &&
      /^[0-9a-zA-Z.*^~|=<>+ -]+$/.test(value) &&
      semver.validRange(value) !== null,
  );
}
function list(value: unknown, check: (name: string) => void) {
  assert(Array.isArray(value) && value.length && new Set(value).size === value.length);
  for (const name of value) {
    assert(typeof name === 'string');
    check(name);
  }
}
function integrity(info: Table) {
  const sri = exact(info.get('resolution'), ['integrity']).get('integrity');
  assert(typeof sri === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(sri));
  assert.equal(Buffer.from(sri.slice(7), 'base64').toString('base64'), sri.slice(7));
  return sri;
}
function packagesOf(x: unknown, baseline: Table) {
  const packages = table(x);
  assert(packages.size);
  for (const [id, value] of packages) {
    const cut = id.lastIndexOf('@');
    assert(cut > 0);
    pkg(id.slice(0, cut));
    const version = id.slice(cut + 1);
    assert.equal(semver.valid(version), version);
    const info = table(value, [
      'resolution',
      'engines',
      'hasBin',
      'cpu',
      'os',
      'libc',
      'peerDependencies',
      'peerDependenciesMeta',
      'bundledDependencies',
    ]);
    if (info.has('bundledDependencies')) {
      assert.equal(id, '@tailwindcss/oxide-wasm32-wasi@4.3.5');
      const bundle = info.get('bundledDependencies');
      list(bundle, pkg);
      assert.deepEqual(
        [...(bundle as string[])].sort(),
        [
          '@napi-rs/wasm-runtime',
          '@emnapi/core',
          '@emnapi/runtime',
          '@tybys/wasm-util',
          '@emnapi/wasi-threads',
          'tslib',
        ].sort(),
      );
    }
    const sri = integrity(info);
    if (baseline.has(id)) assert.equal(sri, integrity(table(baseline.get(id))));
    if (info.has('engines'))
      for (const value of table(info.get('engines'), [
        'node',
        'bare',
        'npm',
        'pnpm',
        'yarn',
      ]).values())
        range(value);
    if (info.has('hasBin')) assert.equal(info.get('hasBin'), true);
    for (const field of ['cpu', 'os', 'libc'])
      if (info.has(field)) list(info.get(field), (v) => assert(/^[a-z0-9_]{1,24}$/.test(v)));
    if (info.has('peerDependencies'))
      for (const [name, wanted] of table(info.get('peerDependencies'))) {
        pkg(name);
        if (id === '@typescript-eslint/typescript-estree@8.75.0' && name === '@typescript/native') {
          assert.equal(wanted, 'npm:typescript@>=7.1.0-dev.20261009.1 || >=7.1.0-beta <7.1.0-dev');
          assert(table(info.get('peerDependenciesMeta')).has(name));
        } else range(wanted);
      }
    if (info.has('peerDependenciesMeta'))
      for (const [name, flags] of table(info.get('peerDependenciesMeta'))) {
        pkg(name);
        assert.equal(exact(flags, ['optional']).get('optional'), true);
      }
  }
  return packages;
}

// Keep peer-qualified IDs intact for graph traversal. Only strip context for package lookup.
function baseOf(id: string, packages: Table) {
  let at = 0;
  function read(depth: number): string {
    assert(depth <= 32);
    const start = at;
    while (at < id.length && id[at] !== '(' && id[at] !== ')') at++;
    const key = id.slice(start, at);
    assert(packages.has(key));
    while (id[at] === '(') {
      at++;
      read(depth + 1);
      assert.equal(id[at++], ')');
    }
    return key;
  }
  const key = read(0);
  assert.equal(at, id.length);
  return key;
}
type Manifest = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
function graph(doc: Table, manifests: Record<string, Manifest>, baseline: Table) {
  exact(doc, ['lockfileVersion', 'settings', 'importers', 'packages', 'snapshots']);
  assert.equal(doc.get('lockfileVersion'), '9.0');
  const settings = exact(doc.get('settings'), ['autoInstallPeers', 'excludeLinksFromLockfile']);
  for (const v of settings.values()) assert.equal(v, false);
  const packages = packagesOf(doc.get('packages'), baseline);
  const snapshots = table(doc.get('snapshots'));
  const pending = new Set<string>();
  const used = new Set<string>();
  const dirs = new Map(
    Object.entries(manifests).map(([path, m]) => [m.name, dirname(path)] as const),
  );
  assert.equal(dirs.size, 15);
  const importers = exact(doc.get('importers'), [...dirs.values()]);
  for (const m of Object.values(manifests)) {
    const dir = dirs.get(m.name)!;
    const groups = (['dependencies', 'devDependencies'] as const).filter(
      (k) => m[k] && Object.keys(m[k]).length,
    );
    const entry = exact(importers.get(dir), groups);
    for (const group of groups) {
      const pins = m[group]!;
      const edges = exact(entry.get(group), Object.keys(pins));
      for (const [name, pin] of Object.entries(pins)) {
        const edge = exact(edges.get(name), ['specifier', 'version']);
        assert.equal(edge.get('specifier'), pin);
        const v = edge.get('version');
        assert(typeof v === 'string');
        if (pin === 'workspace:*') {
          assert(name.startsWith('@freezeci/') && dirs.has(name));
          assert.equal(v, 'link:' + relative(dir, dirs.get(name)!));
        } else {
          pkg(name);
          assert.equal(semver.valid(pin), pin);
          assert.equal(v.split('(')[0], pin);
          pending.add(name + '@' + v);
        }
      }
    }
  }
  // A JS Set iterator visits newly added IDs and breaks cycles.
  for (const id of pending) {
    used.add(baseOf(id, packages));
    const snapshot = table(snapshots.get(id), [
      'dependencies',
      'optionalDependencies',
      'transitivePeerDependencies',
      'optional',
    ]);
    if (snapshot.has('optional')) assert.equal(snapshot.get('optional'), true);
    if (snapshot.has('transitivePeerDependencies'))
      list(snapshot.get('transitivePeerDependencies'), pkg);
    for (const field of ['dependencies', 'optionalDependencies']) {
      if (!snapshot.has(field)) continue;
      for (const [name, version] of table(snapshot.get(field))) {
        pkg(name);
        assert(typeof version === 'string');
        const target = name + '@' + version;
        assert(snapshots.has(target));
        pending.add(target);
      }
    }
  }
  assert.equal(pending.size, snapshots.size);
  assert.equal(used.size, packages.size);
}

const candidate = bytes('project/pnpm-lock.yaml', 147227, expected);
const inputs = bytes(
  'inputs.json',
  6399,
  '3edf7f14e2a9a5bca8857c1eefdf1f31e93aae8be8a883b894b19df706e15280',
);
const baseline = parse(
  bytes('baseline.yaml', 97914, 'd378db44144785ec3086c0e28ae3d1d02c4ff38c076ccf2af59ea3b05ff1c71a'),
);
const manifests = JSON.parse(inputs.toString('utf8')).manifests;
const original = table(baseline.get('packages'));
graph(parse(candidate), manifests, original);
// Hosted negative controls. A permissive edit must fail before bytes can leave scratch.
for (const bad of [
  'x: y\nx: z\n',
  'x: &a v\ny: *a\n',
  'x: y # comment\n',
  'x: !tag v\n',
  'x: y\n---\nx: z\n',
])
  assert.throws(() => parse(Buffer.from(bad)));
const altered = parse(candidate);
const first = table(table(altered.get('packages')).values().next().value);
table(first.get('resolution')).set('tarball', 'forbidden');
assert.throws(() => graph(altered, manifests, original));
const stage = process.argv[2]!;
assert(lstatSync(stage).isDirectory() && !readdirSync(stage).length);
writeFileSync(stage + '/pnpm-lock.yaml', candidate, { flag: 'wx', mode: 0o400 });
assert.deepEqual(readdirSync(stage), ['pnpm-lock.yaml']);
bytes(stage + '/pnpm-lock.yaml', 147227, expected);
