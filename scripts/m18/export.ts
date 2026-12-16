import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { buildFor } from './spec.ts';
import { snapshot } from './assets.ts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'linux')
  throw new Error('Use the hosted qualification job');
const build = buildFor(process.env.GITHUB_SHA ?? '');
if (existsSync('frontend/apps/local-ui/out') || existsSync('.m18'))
  throw new Error('Fresh export required');
const cwd = resolve('frontend/apps/local-ui');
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
      GITHUB_SHA: process.env.GITHUB_SHA,
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_UNUSED_CANARY: 'FREEZECI_PRIVATE_CANARY',
    },
  });
} finally {
  rmSync(home, { recursive: true, force: true });
}
if (!original.equals(readFileSync(tsconfig))) throw new Error('Next changed project settings');
const result = snapshot('frontend/apps/local-ui/out', build);
mkdirSync('.m18', { mode: 0o700 });
writeFileSync('.m18/manifest.json', JSON.stringify(result.manifest), { flag: 'wx', mode: 0o600 });
writeFileSync('.m18/digest', result.digest, { flag: 'wx', mode: 0o600 });
