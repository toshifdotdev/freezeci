import assert from 'node:assert/strict';
import { readFileSync, realpathSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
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

type Inventory = {
  keys: string[];
  installed: Set<string>;
  licenses: Set<string>;
  notices: Set<string>;
};

export function qualify(expected: string, observe?: (inventory: Inventory) => void) {
  const path = 'pnpm-lock.yaml';
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size <= 150000 && stat.nlink === 1);
  const bytes = readFileSync(path);
  checkLock(bytes, expected);
  assert(
    ![
      '47254cbd463e8f2e37408f54d9d488dc708df8aacfc29f8d68da3069ead71ab8',
      'd378db44144785ec3086c0e28ae3d1d02c4ff38c076ccf2af59ea3b05ff1c71a',
    ].includes(expected),
    'A baseline lock cannot qualify the new graph',
  );
  const lock = parse(bytes.toString('utf8'), { maxAliasCount: 0 });
  assert.equal(lock.lockfileVersion, '9.0');
  assert.equal(lock.settings.autoInstallPeers, false);
  checkUiClosure(lock.packages, lock.snapshots);
  assert.equal(Object.keys(lock.packages).length, 458);
  console.log('M18 phase intake-closure');
  const policy = parse(readFileSync('pnpm-workspace.yaml', 'utf8'));
  assert.deepEqual(policy.onlyBuiltDependencies, ['esbuild']);
  assert(policy.strictPeerDependencies && !policy.autoInstallPeers && policy.saveExact);
  const root = resolve('node_modules/.pnpm') + '/';
  const records: string[] = [];
  const manifests = ['.', 'apps/local-ui', 'apps/local-api', 'tools/schema'];
  for (const dir of manifests) {
    const file = read(join(dir, 'package.json'));
    for (const section of ['dependencies', 'devDependencies'] as const) {
      for (const [name, pin] of Object.entries(file[section] ?? {})) {
        assert.equal(lock.importers[dir][section][name].specifier, pin);
        if (pin === 'workspace:*') continue;
        assert(/^\d+\.\d+\.\d+$/.test(pin));
        const src = realpathSync(join(dir, 'node_modules', name, 'package.json'));
        assert(src.startsWith(root));
        const installed = read(src);
        assert.equal(installed.version, pin);
        assert.equal(installed.name, name);
      }
    }
  }
  assert.equal(read('tools/schema/node_modules/typescript/package.json').version, '5.9.3');
  assert.equal(read('node_modules/typescript/package.json').version, '6.0.3');
  assert.equal(read('apps/local-ui/node_modules/typescript/package.json').version, '6.0.3');
  console.log('M18 phase intake-direct');
  function peer(owner: string, dependency: string) {
    const manifest = realpathSync(join(owner, 'package.json'));
    return realpathSync(createRequire(manifest).resolve(dependency + '/package.json'));
  }
  assert.equal(
    peer('tools/schema/node_modules/openapi-typescript', 'typescript'),
    realpathSync('tools/schema/node_modules/typescript/package.json'),
  );
  const ui = 'apps/local-ui/node_modules/';
  const react = realpathSync(ui + 'react/package.json');
  const dom = realpathSync(ui + 'react-dom/package.json');
  assert.equal(peer(ui + 'react-dom', 'react'), react);
  for (const owner of [
    'next',
    '@heroui/react',
    'react-resizable-panels',
    'react-aria',
    'react-aria-components',
  ]) {
    assert.equal(peer(ui + owner, 'react'), react);
    assert.equal(peer(ui + owner, 'react-dom'), dom);
  }
  console.log('M18 phase intake-runtimes');
  // Resolve public entries, since some peers hide their package.json export.
  const app = createRequire(resolve('apps/local-ui/package.json'));
  const hero = createRequire(realpathSync(app.resolve('@heroui/react/button')));
  for (const name of ['@internationalized/date', 'react-aria', 'react-aria-components']) {
    assert.equal(realpathSync(hero.resolve(name)), realpathSync(app.resolve(name)));
  }
  for (const [name, info] of Object.entries(lock.packages) as [
    string,
    { resolution: { integrity: string } },
  ][]) {
    if (
      !/^[a-zA-Z0-9@._/-]+@\d/.test(name) ||
      !/^sha512-[A-Za-z0-9+/]+=*$/.test(info.resolution.integrity) ||
      Object.keys(info.resolution).some((key) => key !== 'integrity')
    )
      throw new Error('Unreviewed resolution');
    records.push(name + ' ' + info.resolution.integrity);
  }
  // Only inspect real package roots in the platform's virtual store.
  // Peer links are aliases and optional binaries vary between operating systems.
  const installed = new Set<string>();
  const licenses = new Set<string>();
  const notices = new Set<string>();
  function inspect(dir: string) {
    const pkg = read(join(dir, 'package.json'));
    const key = pkg.name + '@' + pkg.version;
    assert(Object.hasOwn(lock.packages, key));
    installed.add(key);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(?:licen[cs]e|notice|copying|ofl)(?:[._-].*)?$/i.test(entry.name))
        continue;
      const file = join(dir, entry.name);
      const meta = lstatSync(file);
      assert(meta.isFile() && meta.size <= 2_000_000);
      if (!meta.size) continue;
      if (/^notice/i.test(entry.name)) notices.add(key);
      else {
        if (key === 'geist@1.9.2' && !/SIL OPEN FONT LICENSE/i.test(readFileSync(file, 'utf8')))
          continue;
        licenses.add(key);
      }
    }
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.'))
      continue;
    const deps = join(root, entry.name, 'node_modules');
    for (const item of readdirSync(deps, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith('.')) continue;
      const base = join(deps, item.name);
      if (item.name.startsWith('@')) {
        for (const child of readdirSync(base, { withFileTypes: true })) {
          if (child.isDirectory()) inspect(join(base, child.name));
        }
      } else inspect(base);
    }
  }
  for (const id of [
    'geist@1.9.2',
    '@heroui/react@3.2.9',
    '@heroui/styles@3.2.9',
    'next@' + read(ui + 'next/package.json').version,
  ]) {
    assert(installed.has(id));
  }
  assert(licenses.has('geist@1.9.2'));
  console.log(
    'M18 installed ' + installed.size + ' licensed ' + licenses.size + ' notices ' + notices.size,
  );
  assert(records.length > 0);
  assert(readdirSync('tools/schema').every((f) => ['node_modules', 'package.json'].includes(f)));
  observe?.({ keys: Object.keys(lock.packages).sort(), installed, licenses, notices });
  return digest(Buffer.from(records.sort().join('\n')));
}
