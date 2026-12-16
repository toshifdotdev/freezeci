// Disposable UI intake. No checkout changes, scripts or application imports.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';

const source = resolve(import.meta.dirname, '..');
process.on('uncaughtException', (error) => {
  const location = /m183-project\.mts:(\d{1,4}):\d+/.exec(error.stack ?? '');
  console.log('M183 locks failure', Number(location?.[1] ?? 0));
  process.exit(1);
});
assert.match(process.cwd(), /^\/tmp\/freezeci-182-\d+$/);

const { parse } = createRequire(import.meta.url)(resolve('parser'));
const yaml = (raw: Buffer) => parse(raw.toString(), { maxAliasCount: 0 });
const hash = (raw: Buffer | string) => createHash('sha256').update(raw).digest('hex');

const uiRoot = join(source, 'frontend');
const original = readFileSync(join(uiRoot, 'pnpm-lock.yaml'));
const root = readFileSync(join(source, 'pnpm-lock.yaml'));
assert.equal(hash(original), 'a636b4ffa51dbaaa3901fc5b0c8cfddd2676607a322ffedb262925f040b1183a');
assert.equal(hash(root), '6bfaf2c01df02575fd302462d53256c323c7a1ce4a95fd2e2fd1fffcc6904ae5');
const lock = yaml(original);
const core = yaml(root);
const pinBytes = readFileSync(join(source, 'ci/m183-pins.json'));
assert.equal(hash(pinBytes), '65ca90eef4caf3b85c22fbde48c465a6354b08dd3aceae62b37428a49832822d');
const pins = JSON.parse(pinBytes.toString());
const targets = new Map([
  ['packages/ui', ['lucide-react', 'motion']],
  ['apps/local-ui', ['@tanstack/react-query', 'zustand', 'react-hook-form']],
]);
const tests = ['@testing-library/dom', '@testing-library/react', '@testing-library/user-event'];
const direct = [...targets.values(), tests].flat();
const cwd = mkdtempSync(resolve('candidate-'));
const files = new Map<string, Buffer>();
const config = readFileSync(join(uiRoot, 'pnpm-workspace.yaml'));
assert.deepEqual(yaml(config), {
  packages: ['apps/*', 'packages/*'],
  onlyBuiltDependencies: ['esbuild'],
  strictPeerDependencies: true,
  saveExact: true,
  autoInstallPeers: false,
});
files.set('pnpm-workspace.yaml', config);
for (const path of ['.', 'apps/local-ui', 'packages/contracts', 'packages/ui']) {
  const file = join(path, 'package.json');
  const pkg = JSON.parse(readFileSync(join(uiRoot, file), 'utf8'));
  assert.equal(pkg.private, true);
  for (const field of ['pnpm', 'resolutions', 'overrides', 'optionalDependencies', 'workspaces'])
    assert(!Object.hasOwn(pkg, field));
  delete pkg.scripts;
  for (const key of targets.get(path) ?? []) pkg.dependencies[key] = pins[key].version;
  if (path === 'apps/local-ui')
    for (const key of tests) pkg.devDependencies[key] = pins[key].version;
  for (const group of [pkg.dependencies, pkg.devDependencies])
    for (const pin of Object.values(group ?? {}))
      assert(typeof pin === 'string' && (pin === 'workspace:*' || /^\d+\.\d+\.\d+$/.test(pin)));
  files.set(file, Buffer.from(JSON.stringify(pkg)));
  if (path !== '.') mkdirSync(join(cwd, path), { recursive: true });
}
for (const [file, content] of files) writeFileSync(join(cwd, file), content, { flag: 'wx' });
const path = join(cwd, 'pnpm-lock.yaml');
writeFileSync(path, original, { flag: 'wx' });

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

async function install(frozen: boolean) {
  const args = [
    resolve('tools/package/bin/pnpm.cjs'),
    'install',
    ...(frozen ? [] : ['--lockfile-only']),
    '--config.verify-store-integrity=true',
    '--config.package-import-method=copy',
    '--config.engine-strict=true',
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

function verified() {
  const st = lstatSync(path);
  assert(st.isFile() && st.nlink === 1 && st.size <= 150000);
  const raw = readFileSync(path);
  console.log('M183 locks candidate', raw.length, hash(raw));
  assert.equal(st.size, 111308);
  assert.equal(hash(raw), 'a21dffb173dc0cc62b050198a3d13650f0b762a24dbf867b798938baca3ee14d');
  for (const [file, expected] of files) assert(readFileSync(join(cwd, file)).equals(expected));
  return raw;
}
try {
  assert(await install(false));
  const current = facts(verified());
  const prior = facts(original);
  assert.equal(current.ids.length, 320);
  assert.deepEqual(current.duplicates, [4, 0, 1, 1]);
  assert.equal(prior.platform.length, 110);
  assert.deepEqual(current.platform, prior.platform);
  for (const id of prior.ids) assert(current.ids.includes(id));
  for (const name of direct) {
    const pin = pins[name];
    assert.equal(current.packages[name + '@' + pin.version]!.resolution.integrity, pin.integrity);
  }
  const inventory = current.ids.map((id) => {
    const info = current.packages[id]!;
    if (Object.hasOwn(core.packages, id))
      assert.deepEqual(info.resolution, core.packages[id].resolution);
    return {
      id,
      integrity: info.resolution.integrity,
      added: !prior.ids.includes(id) && !Object.hasOwn(core.packages, id),
      direct: direct.some((name) => id === name + '@' + pins[name].version),
    };
  });
  const frontend = current.ids.filter((id) => !prior.ids.includes(id));
  assert.equal(frontend.length, 25);
  const additions = inventory.filter((item) => item.added);
  assert.equal(additions.length, 24);
  assert.equal(current.ids.filter((id) => Object.hasOwn(core.packages, id)).length, 192);
  assert.equal(
    hash(additions.map(({ id }) => id).join('\n')),
    '12c001f4b35d19097de31dca16f69048e64ca8c1f67139f1f11e6541cda0297b',
  );
  assert.equal(
    hash(current.ids.join('\n')),
    'ccadaab4eeb27ef7166915e578289d9dd54e79ecbf75871ecf89425405f5b51c',
  );
  assert(!current.ids.some((name) => /^(msw|is-node-process)@/.test(name)));
  assert(await install(true));
  verified();
  assert(!denied && connections > 0);
  const store = join(cwd, 'node_modules/.pnpm');
  const folders = (base: string) =>
    readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
      .map((e) => join(base, e.name));
  const installed = new Map<string, string>();
  const reports: string[] = [];
  const legal: Record<string, string> = Object.create(null);
  let missing = 0,
    notices = 0;
  for (const folder of folders(store)) {
    for (const top of folders(join(folder, 'node_modules'))) {
      for (const dir of top.split('/').at(-1)!.startsWith('@') ? folders(top) : [top]) {
        const manifest = join(dir, 'package.json');
        assert.equal(realpathSync(manifest), manifest);
        const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
        const id = pkg.name + '@' + pkg.version;
        assert(current.ids.includes(id) && !installed.has(id));
        installed.set(id, dir);
        if (!additions.some((item) => item.id === id)) continue;
        assert(typeof pkg.license === 'string');
        legal[id] = pkg.license;
        const license: string[] = [];
        for (const name of readdirSync(dir).sort()) {
          if (!/^(?:licen[cs]e|notice|copying|ofl)(?:[._-].*)?$/i.test(name)) continue;
          const file = join(dir, name);
          const st = lstatSync(file);
          assert(st.isFile() && st.size > 0 && st.size <= 2000000);
          const content = readFileSync(file);
          reports.push(hash(id) + ' ' + hash(name) + ' ' + hash(content));
          if (/^notice/i.test(name)) {
            notices++;
            continue;
          }
          const text = content.toString('utf8').replace(/\s+/g, ' ').toLowerCase();
          const includes = (...terms: string[]) => terms.every((term) => text.includes(term));
          // Require a shipped grant for the declared license. Choose MIT for type-fest.
          const match =
            pkg.license === 'MIT' || pkg.license === '(MIT OR CC0-1.0)'
              ? includes(
                  'copyright',
                  'permission is hereby granted',
                  'free of charge',
                  'copies',
                  'without warranty',
                  'liability',
                )
              : pkg.license === 'ISC'
                ? includes(
                    'copyright',
                    'permission to use',
                    'copy',
                    'distribute',
                    'disclaims all warranties',
                  )
                : pkg.license === 'Apache-2.0'
                  ? includes(
                      'apache license',
                      'version 2.0',
                      'grant of patent license',
                      'limitations',
                      'end of terms and conditions',
                    )
                  : pkg.license === 'BSD-3-Clause' &&
                    includes(
                      'copyright',
                      'redistribution and use',
                      'neither the name',
                      'disclaimed',
                    );
          if (match) license.push(name);
        }
        if (!license.length) {
          missing++;
          console.log('M183 locks rights', hash(id));
        }
      }
    }
  }
  for (const id of frontend) assert(installed.has(id));
  for (const [owner, names] of targets) {
    for (const name of owner === 'apps/local-ui' ? [...names, ...tests] : names) {
      const pkgDir = realpathSync(join(cwd, owner, 'node_modules', name));
      assert.equal(pkgDir, installed.get(name + '@' + pins[name].version));
    }
  }
  for (const dir of installed.values()) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const name of ['react', 'react-dom']) {
      if (!pkg.dependencies?.[name] && !pkg.peerDependencies?.[name]) continue;

      const resolved = createRequire(join(dir, 'package.json')).resolve(name + '/package.json');
      assert.equal(resolved, join(installed.get(name + '@19.3.1')!, 'package.json'));
    }
  }
  for (const name of ['react', 'react-dom']) {
    const locations = ['apps/local-ui', 'packages/ui'].map((owner) =>
      realpathSync(join(cwd, owner, 'node_modules', name)),
    );
    assert(locations.every((place) => place === installed.get(name + '@19.3.1')));
  }
  console.log(
    'M183 locks frozen',
    installed.size,
    additions.length,
    missing,
    notices,
    hash(reports.sort().join('\n')),
  );
  writeFileSync('cohort.json', JSON.stringify(inventory), { flag: 'wx', mode: 0o600 });
  writeFileSync('declarations.json', JSON.stringify(legal), { flag: 'wx', mode: 0o600 });
  writeFileSync('rights-count', String(missing), { flag: 'wx', mode: 0o600 });
} finally {
  proxy.close();
}
