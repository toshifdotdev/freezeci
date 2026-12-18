import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { parse } from 'yaml';
import { verify } from './browser.ts';
import { hostDescriptor } from './spec.ts';
import { snapshot, sha } from '../m18/assets.ts';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.platform, 'linux');
assert.equal(process.arch, 'x64');
assert.equal(process.version, 'v22.23.2');
const descriptor = hostDescriptor(process.env.GITHUB_SHA ?? '');
const { build: identity } = descriptor;
const closure = await verify(descriptor);
const root = resolve('apps/local-api');
const dir = resolve('.m18');
const result = await build({
  entryPoints: [join(root, 'dist/host.js')],
  bundle: true,
  platform: 'node',
  format: 'iife',
  globalName: 'freezeHost',
  target: 'node22',
  metafile: true,
  write: false,
  sourcemap: false,
  // One self-contained factory body. The CLI supplies a builtin-only
  // resolver after authenticating all four files in the installed pair.
  minify: true,
  keepNames: true,
  legalComments: 'inline',
  banner: { js: '"use strict";' },
});
assert.equal(result.warnings.length, 0);
const inventory = Object.values(result.metafile.outputs);
assert.equal(inventory.length, 1);
for (const edge of inventory[0]!.imports)
  assert(edge.kind === 'require-call' && edge.external && isBuiltin(edge.path));
const lock = parse(readFileSync('pnpm-lock.yaml', 'utf8'));
const sources = new Set<string>();
for (const path of Object.keys(result.metafile.inputs)) {
  assert(
    /^apps\/local-api\/dist\/[a-z-]+\.js$/.test(path) ||
      /^packages\/contracts\/dist\/(local-web\/v1\/(codec|index|protected)|v1\/(errors|json))\.js$/.test(
        path,
      ) ||
      path.startsWith('node_modules/.pnpm/'),
  );
  if (!path.startsWith('node_modules/')) continue;
  const pkg = path.match(/^node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  assert(pkg);
  const at = realpathSync(pkg[0]);
  const data = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
  assert.equal(data.name, pkg[1]);
  assert(lock.packages[data.name + '@' + data.version]?.resolution.integrity);
  assert(
    !/^(?:@playwright|next$|react$|vitest$|supertest$|axe-core$|msw$|esbuild$)/.test(data.name),
  );
  sources.add(at);
}
assert(sources.has(realpathSync(join(root, 'node_modules/express'))));
// Preserve the host closure notices and the direct frontend runtime and
// font notices. This is a review inventory, not redistribution clearance.
const hostPackages = sources.size;
const client = resolve('frontend/apps/local-ui');
const uiBytes = readFileSync('frontend/pnpm-lock.yaml');
const frontend = parse(uiBytes.toString(), { maxAliasCount: 0 });
const assets = snapshot('frontend/apps/local-ui/out', identity, undefined, true);
const clientPackage = JSON.parse(readFileSync(join(client, 'package.json'), 'utf8'));
for (const rootDir of [client, resolve('frontend/packages/ui')]) {
  const pkg =
    rootDir === client
      ? clientPackage
      : JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    if (name.startsWith('@freezeci/') || name === 'react-resizable-panels') continue;
    const at = realpathSync(join(rootDir, 'node_modules', name));
    const p = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
    assert.equal(p.name, name);
    assert.equal(p.version, version);
    assert(at.startsWith(resolve('frontend/node_modules/.pnpm') + '/'));
    assert(frontend.packages[name + '@' + version]?.resolution.integrity);
    sources.add(at);
  }
}
const notices: string[] = [
  JSON.stringify({
    schema: 'freezeci.pair/1',
    build: identity,
    closure,
    lock: sha(readFileSync('pnpm-lock.yaml')),
    uiLock: sha(uiBytes),
    contractManifest: sha(readFileSync('frontend/packages/contracts/package.json')),
    assetManifest: assets.digest,
  }),
];
for (const source of [...sources].sort()) {
  const p = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  notices.push(p.name + '@' + p.version + ' ' + JSON.stringify(p.license));
  for (const name of readdirSync(source)
    .sort()
    .filter((n) => /^(licen[cs]e|notice|copying|ofl)([._-]|$)/i.test(n))) {
    const path = join(source, name),
      info = lstatSync(path);
    assert(info.isFile() && info.size < 2000000);
    notices.push(readFileSync(path, 'utf8'));
  }
}
assert(notices.some((x) => /SIL OPEN FONT LICENSE/i.test(x)));
const bytes = result.outputFiles[0]!.contents;
assert(bytes.byteLength < 8388608);

assert(assets.manifest.csp.includes("connect-src 'self'"));
assert(!/unsafe-|data:|blob:|\*/.test(assets.manifest.csp));
const files = Object.fromEntries(
  Object.keys(assets.manifest.entries)
    .sort()
    .map((path) => {
      const item = assets.read(path)!;
      if (path.endsWith('.js')) {
        const file = join(client, 'out', path + '.LICENSE.txt');
        if (existsSync(file)) {
          const meta = lstatSync(file);
          assert(
            meta.isFile() && meta.nlink === 1 && meta.size < 2000000 && realpathSync(file) === file,
          );
          notices.push(path, readFileSync(file, 'utf8'));
        }
      }
      const { size, sha256 } = assets.manifest.entries[path]!;
      assert.equal(item.body.length, size);
      assert.equal(sha(item.body), sha256);
      // Avoid carrying multiple full-size JS and CSS copies through the
      // companion's authenticated JSON load. Keep the original HTTP bytes.
      if (size >= 1024 && (path.endsWith('.js') || path.endsWith('.css'))) {
        const packed = gzipSync(item.body, { level: 9 });
        assert(size <= 8 * 1024 * 1024);
        assert(gunzipSync(packed, { maxOutputLength: size }).equals(item.body));
        if (packed.length < size)
          return [
            path,
            {
              sha: sha256,
              type: item.type,
              uncompressedSize: size,
              data: packed.toString('base64'),
            },
          ];
      }
      return [path, { sha: sha256, type: item.type, data: item.body.toString('base64') }];
    }),
);
const noticeBody = notices.join('\n\n');
assert(Buffer.byteLength(noticeBody) <= 8 * 1048576);
for (const [name, content] of [
  ['assets.json', JSON.stringify({ build: identity, csp: assets.manifest.csp, files })],
  ['host.mjs', bytes],
  ['NOTICES.txt', noticeBody],
] as const)
  writeFileSync(join(root, name), content, { flag: 'wx', mode: 0o600 });
// The executable host is self-contained. Keep workspace dependency rewrites
// out of the authenticated runtime manifest, without changing the source
// package or normalizing a single byte after packing.
const runtime = {
  name: '@freezeci/local-api',
  version: '0.1.0-m1.8.2',
  private: true,
  type: 'module',
  files: ['host.mjs', 'assets.json', 'NOTICES.txt'],
};
assert.deepEqual(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), {
  ...runtime,
  devDependencies: {
    '@freezeci/contracts': 'workspace:*',
    '@freezeci/local': 'workspace:*',
    '@types/express': '5.0.6',
    express: '5.3.0',
  },
});
const staging = mkdtempSync(join(tmpdir(), 'companion-pack-'));
const owned = lstatSync(staging);
assert(owned.isDirectory() && owned.uid === process.getuid!() && (owned.mode & 0o777) === 0o700);
assert.equal(realpathSync(staging), staging);
try {
  const options = { flag: 'wx', mode: 0o600 } as const;
  writeFileSync(join(staging, 'package.json'), JSON.stringify(runtime, null, 2) + '\n', options);
  for (const member of runtime.files)
    writeFileSync(join(staging, member), readFileSync(join(root, member)), options);
  execFileSync('pnpm', ['pack', '--pack-destination', dir], {
    cwd: staging,
    stdio: 'pipe',
    env: { ...process.env, npm_config_ignore_scripts: 'true' },
  });
} finally {
  const after = lstatSync(staging);
  assert(after.isDirectory() && after.dev === owned.dev && after.ino === owned.ino);
  assert.equal(realpathSync(staging), staging);
  rmSync(staging, { recursive: true });
  assert(!existsSync(staging));
}
const tar = join(dir, 'freezeci-local-api-0.1.0-m1.8.2.tgz');
const list = execFileSync('tar', ['-tzf', tar], { encoding: 'utf8' }).trim().split('\n').sort();
assert.deepEqual(list, [
  'package/NOTICES.txt',
  'package/assets.json',
  'package/host.mjs',
  'package/package.json',
]);
const hash = createHash('sha256').update('freezeci.companion/1/linux-x64/node22.23.2\0');
for (const member of list) {
  const name = member.slice(8);
  const data = execFileSync('tar', ['-xOf', tar, member], { maxBuffer: 48 * 1048576 });
  if (name === 'package.json') {
    assert.deepEqual(JSON.parse(data.toString()), runtime);
  } else assert(data.equals(readFileSync(join(root, name))));
  hash.update(name + '\0' + data.length + '\0').update(data);
}
const pin = hash.digest('hex');
const target = resolve('apps/cli/dist/anchor.js');
const input = readFileSync(target, 'utf8');
assert.equal(input.split('M182_UNPACKED').length, 2);
writeFileSync(target, input.replace('M182_UNPACKED', pin));
assert.equal(dirname(target), resolve('apps/cli/dist'));
console.log(
  'M182 pack packages',
  hostPackages,
  'files',
  list.length,
  'host',
  bytes.byteLength,
  'assets',
  Object.keys(files).length,
);
