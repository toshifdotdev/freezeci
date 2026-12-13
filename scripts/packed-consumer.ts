import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';

const temp = process.env.RUNNER_TEMP;
if (
  process.env.GITHUB_ACTIONS !== 'true' ||
  process.platform !== 'linux' ||
  !temp ||
  !isAbsolute(temp)
)
  throw new Error('Use a disposable GitHub runner');
const dir = mkdtempSync(join(temp, 'freezeci-consumer-'));
const run = (file: string, args: string[]) =>
  execFileSync(file, args, { cwd: dir, stdio: 'inherit' });
const write = (name: string, content: string) =>
  writeFileSync(join(dir, name), content, { flag: 'wx' });
try {
  const local: Record<string, string> = {};
  for (const pkg of ['contracts', 'core', 'runtime', 'local', 'cli']) {
    const cwd = join(process.cwd(), pkg === 'cli' ? 'apps' : 'packages', pkg);
    execFileSync('pnpm', ['pack', '--pack-destination', dir], { cwd, stdio: 'pipe' });
    const packed = readdirSync(dir).filter(
      (name) => name.startsWith('freezeci-' + pkg + '-') && name.endsWith('.tgz'),
    );
    assert.equal(packed.length, 1);
    local['@freezeci/' + pkg] = 'file:./' + packed[0];
  }
  write(
    'package.json',
    JSON.stringify({
      name: 'disposable',
      private: true,
      type: 'module',
      dependencies: local,
      devDependencies: { '@types/node': '22.20.8', typescript: '6.0.3' },
      pnpm: { overrides: local },
    }),
  );
  write('pnpm-workspace.yaml', 'packages: []\n');
  run('pnpm', ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile']);
  const bin = (name: string) => join(dir, 'node_modules', '.bin', name);
  write(
    'consumer.ts',
    `import {parseDocument} from '@freezeci/contracts/browser';
 import {inspectLegacy} from '@freezeci/contracts/node';
 import {previewPlan} from '@freezeci/local';
 import {discover} from '@freezeci/core';
 import {version} from '@freezeci/cli';
 import {sanitized} from '@freezeci/runtime';
 import assert from 'node:assert/strict';
 assert.equal(typeof inspectLegacy,'function');
 assert.equal(discover('restore').executable,false);
 assert.equal(sanitized(null).reason,'internal');
 assert.equal(version,'0.1.0-m1.1');
 const doc=await parseDocument(new TextEncoder().encode(JSON.stringify({
 schema:'freezeci.outcome/1',status:'failed',expected:'passed',assertion:'unknown'})));
 assert.equal(doc.schema,'freezeci.outcome/1');
 assert.equal(typeof previewPlan,'function');
 assert.throws(()=>import.meta.resolve('@freezeci/contracts/dist/v1/identity.js'));
 assert.throws(()=>import.meta.resolve('@freezeci/engine'));
 `,
  );
  run(bin('tsc'), [
    '--ignoreConfig',
    '--module',
    'nodenext',
    '--target',
    'es2023',
    '--types',
    'node',
    '--strict',
    '--noEmit',
    'consumer.ts',
  ]);
  run(process.execPath, ['consumer.ts']);
  run(bin('freezeci'), ['--version']);
  run(bin('freezeci'), ['--help']);
  assert(!existsSync(join(dir, 'node_modules', '@freezeci', 'cli', 'dist', 'index.js')));
  console.log(
    'Five tarballs installed offline. Public ESM, declarations, CLI bin and export restrictions passed.',
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
  assert(!existsSync(dir));
}
