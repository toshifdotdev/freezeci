// Check the real CLI loader against a matched pack, then cross individual bindings.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function file(path: string) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path);
  const data = readFileSync(path);
  assert.equal(data.length, stat.size);
  return data;
}
const write = (path: string, data: Buffer | string) =>
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 });

async function load(source: string, dir: string) {
  const scope = join(dir, 'node_modules/@freezeci');
  const dist = join(scope, 'cli/dist');
  const api = join(scope, 'local-api');
  mkdirSync(dist, { recursive: true, mode: 0o700 });
  mkdirSync(api, { mode: 0o700 });
  write(join(scope, 'cli/package.json'), '{"type":"module"}');
  for (const name of ['anchor.js', 'companion.js'])
    write(join(dist, name), file(join(source, 'apps/cli/dist', name)));
  const pack = join(source, '.m18/freezeci-local-api-0.1.0-m1.8.2.tgz');
  assert(lstatSync(pack).isFile() && lstatSync(pack).nlink === 1 && realpathSync(pack) === pack);
  for (const name of ['NOTICES.txt', 'assets.json', 'host.mjs', 'package.json'])
    write(
      join(api, name),
      execFileSync('tar', ['-xOf', pack, 'package/' + name], {
        timeout: 15000,
        maxBuffer: 48 * 1048576,
      }),
    );
  const { installed } = await import(join(dist, 'companion.js'));
  const { anchor } = await import(join(dist, 'anchor.js'));
  assert.equal(typeof installed(), 'function');
  const header = JSON.parse(file(join(api, 'NOTICES.txt')).toString().split('\n')[0]!);
  return { installed, anchor, api, header };
}

export async function bindPair(source: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  const identity = lstatSync(dir);
  assert(identity.uid === process.getuid!() && (identity.mode & 0o777) === 0o700);
  try {
    const { installed, anchor, api, header } = await load(source, dir);
    const { snapshot, sha } = await import(join(source, 'scripts/m18/assets.ts'));
    const { hostDescriptor } = await import(join(source, 'scripts/m182/spec.ts'));
    const { build } = hostDescriptor(process.env.GITHUB_SHA!);
    const ui = join(source, 'frontend');
    const contracts = join(ui, 'packages/contracts');
    const hash = createHash('sha256');
    const dist = join(contracts, 'dist');
    const names = readdirSync(dist, { recursive: true, encoding: 'utf8' }).sort();
    for (const name of names) {
      const path = join(dist, name);
      if (lstatSync(path).isDirectory()) continue;
      const data = file(path);
      hash.update(name + '\0' + data.length + '\0').update(data);
    }
    const assets = snapshot(join(ui, 'apps/local-ui/out'), build, undefined, true);
    assert.deepEqual(header, {
      schema: 'freezeci.pair/1',
      build,
      closure: hash.digest('hex'),
      lock: sha(file(join(source, 'pnpm-lock.yaml'))),
      uiLock: sha(file(join(ui, 'pnpm-lock.yaml'))),
      contractManifest: sha(file(join(contracts, 'package.json'))),
      assetManifest: assets.digest,
    });
    // All changes below are confined to the disposable installation. Neither
    // the authentic pack nor its loader and compiled anchor can be rewritten.
    const path = join(api, 'NOTICES.txt');
    const original = file(path);
    const rest = original.subarray(original.indexOf(10));
    for (const key of ['lock', 'uiLock', 'assetManifest', 'closure', 'contractManifest']) {
      const alternate = key === 'lock' ? header.uiLock : header.lock;
      assert.notEqual(alternate, header[key]);
      const crossed = JSON.stringify({ ...header, [key]: alternate });
      writeFileSync(path, Buffer.concat([Buffer.from(crossed), rest]));
      assert.equal(file(path).length, original.length);
      assert.throws(() => installed(), { message: 'Companion unavailable' });
      writeFileSync(path, original);
      assert.equal(typeof installed(), 'function');
    }
    console.log('M183 nested pair 1 5');
    // Diagnostic fingerprints stay on the private pipe. Always compare the
    // original anchor and full header, including every content hash.
    const routes = Object.keys(assets.manifest.entries).sort();
    const fingerprints = [
      ...['package.json', 'host.mjs', 'assets.json', 'NOTICES.txt'].map((name) =>
        sha(file(join(api, name))),
      ),
      sha(rest),
      sha(assets.manifest.csp),
      sha(assets.read('/')!.body),
    ];
    for (const kind of ['css', 'js', 'woff', 'woff2']) {
      const paths = routes.filter((route) => assets.manifest.entries[route].kind === kind);
      const sizes = paths.map((route) => assets.manifest.entries[route].size).sort();
      const bodies = paths.map((route) => assets.manifest.entries[route].sha256).sort();
      fingerprints.push(
        sha(JSON.stringify(paths)),
        sha(JSON.stringify(sizes)),
        sha(JSON.stringify(bodies)),
      );
    }
    return { header, anchor, fingerprints };
  } finally {
    const after = lstatSync(dir);
    assert(after.isDirectory() && realpathSync(dir) === dir);
    assert(after.dev === identity.dev && after.ino === identity.ino);
    rmSync(dir, { recursive: true });
    assert(!existsSync(dir));
  }
}
