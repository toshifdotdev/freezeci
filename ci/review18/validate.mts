import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { capture } from './scenes.mts';
import { roundTrip } from './checks.mts';
import { sha, type Entry } from './packet.mts';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildFor } from '../../scripts/m18/spec.ts';
import { snapshot } from '../../scripts/m18/assets.ts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'linux')
  throw new Error('Use the hosted qualification job');
const source = 'afc9aed7715536b85686c59364095eaf8bc5fc30';
const tree = 'e6e91cf5f61ecb79e523407e4112d81016db2207';
const lock = '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072';
const tools = process.env.GITHUB_SHA ?? '';
const run = process.env.GITHUB_RUN_ID ?? '';
assert.match(tools, /^[0-9a-f]{40}$/);
assert.match(run, /^\d+$/);
assert.equal(process.env.GITHUB_JOB, 'validate');
assert.equal(execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(), source);
assert.equal(execFileSync('git', ['rev-parse', 'HEAD^{tree}']).toString().trim(), tree);
assert.equal(sha(readFileSync('pnpm-lock.yaml')), lock);
assert(!existsSync('apps/local-ui/out'));
const build = buildFor(source);
console.log('review phase export');
if (existsSync('apps/local-ui/out') || existsSync('.m18')) throw new Error('Fresh export required');
const cwd = resolve('apps/local-ui');
const tsconfig = join(cwd, 'tsconfig.json');
const original = readFileSync(tsconfig);
const cache = join(cwd, '.next');
if (existsSync(cache) && readdirSync(cache).some((file) => file !== 'compat.tsbuildinfo'))
  throw new Error('Cached compiler assets denied');
const next = createRequire(join(cwd, 'package.json')).resolve('next/dist/bin/next');
const home = mkdtempSync(join(tmpdir(), 'static-build-'));
try {
  execFileSync(process.execPath, [next, 'build', '--webpack'], {
    cwd,
    stdio: 'inherit',
    env: {
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      HOME: home,
      TMPDIR: home,
      XDG_CACHE_HOME: join(home, 'cache'),
      CI: 'true',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_UNUSED_CANARY: 'FREEZECI_PRIVATE_CANARY',
    },
  });
} finally {
  rmSync(home, { recursive: true, force: true });
}
if (!original.equals(readFileSync(tsconfig))) throw new Error('Next changed project settings');
const result = snapshot('apps/local-ui/out', build);

assert.match(result.manifest.csp, /connect-src 'none'; worker-src 'none'$/);
assert.doesNotMatch(result.manifest.csp, /unsafe-|https?:|blob:|data:|\*/);
const entries: Entry[] = Object.keys(result.manifest.entries).map((name) => {
  const asset = result.read(name)!;
  assert.equal(sha(asset.body), result.manifest.entries[name]!.sha256);
  return { name, body: asset.body };
});
assert.equal(entries[0]?.name, '/');
console.log('review phase scenes');
const view = { read: result.read, policy: result.manifest.csp };
const { frames, detail } = await capture(view);
assert.equal(frames.length, 60);
console.log('review frames ' + frames.length + ' routes ' + entries.length);

// Inventory the generated sidecars separately from served routes. This is NOT
// a distribution clearance or a substitute for the embedded code audit.
const sidecars: Buffer[] = [Buffer.from('Rehearsal only. Distribution is disabled.\n')];
function inspect(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) inspect(path);
    else if (entry.name.endsWith('.LICENSE.txt')) {
      const st = lstatSync(path);
      assert(st.isFile() && st.nlink === 1 && st.size > 0 && st.size <= 1024 * 1024);
      const bytes = readFileSync(path);
      assert.equal(bytes.length, st.size);
      assert(
        sidecars.reduce((total, item) => total + item.length, bytes.length + 1) <= 4 * 1024 * 1024,
      );
      sidecars.push(bytes, Buffer.from('\n'));
    }
  }
}
inspect('apps/local-ui/out/_next/static');
console.log('review sidecars ' + (sidecars.length - 1) / 2);
console.log('review phase packet');
await roundTrip(
  {
    source,
    tools,
    tree,
    lock,
    snapshot: result.digest,
    policy: sha(view.policy),
    run,
    nonce: randomBytes(32).toString('hex'),
    expires: Date.now() + 20 * 60 * 1000,
  },
  [...entries, { name: 'notices', body: Buffer.concat(sidecars) }, ...frames],
  view,
  detail,
);
snapshot('apps/local-ui/out', build, result.digest);
console.log('review validation complete');
