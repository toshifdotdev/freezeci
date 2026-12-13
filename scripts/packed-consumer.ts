import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { join, isAbsolute, dirname, resolve } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { stringify } from 'yaml';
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
  // A frozen workspace install populates the content store but can omit
  // registry metadata. Repack exactly the four lock-resolved external inputs.
  const external: Record<string, string> = {};
  const types = realpathSync('node_modules/@types/node/package.json');
  const undici = createRequire(types).resolve('undici-types/package.json');
  for (const [name, path, version] of [
    ['@types/node', types, '22.20.8'],
    ['undici-types', undici, '6.21.0'],
    ['yaml', realpathSync('node_modules/yaml/package.json'), '2.9.1'],
    ['zod', realpathSync('node_modules/zod/package.json'), '4.6.7'],
  ] as const) {
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(meta.name, name);
    assert.equal(meta.version, version);
    const filename = name.replace('/', '-') + '.tgz';
    // pnpm can share an inode for identical declarations with different names.
    // Every consumer entry needs its own payload even when tar sees a hard link.
    run('tar', [
      '-czf',
      filename,
      '--hard-dereference',
      '--exclude=./node_modules',
      '--transform=s,^\\.,package,',
      '-C',
      dirname(path),
      '.',
    ]);
    external[name] = 'file:./' + filename;
  }
  for (const pkg of [
    'contracts',
    'config',
    'trust',
    'storage-local',
    'core',
    'runtime',
    'local',
    'cli',
  ]) {
    const cwd = join(process.cwd(), pkg === 'cli' ? 'apps' : 'packages', pkg);
    execFileSync('pnpm', ['pack', '--pack-destination', dir], { cwd, stdio: 'pipe' });
    const packed = readdirSync(dir).filter(
      (name) => name.startsWith('freezeci-' + pkg + '-') && name.endsWith('.tgz'),
    );
    assert.equal(packed.length, 1);
    const inventory = execFileSync('tar', ['-tzf', packed[0]!], { cwd: dir, encoding: 'utf8' })
      .trim()
      .split('\n');
    const expected = ['package/package.json'];
    for (const file of readdirSync(join(cwd, 'src'), { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || (pkg === 'cli' && file === 'index.ts')) continue;
      const base = 'package/dist/' + file.slice(0, -3);
      expected.push(base + '.js');
      if (pkg !== 'cli' || file !== 'main.ts') expected.push(base + '.d.ts');
    }
    assert.deepEqual(inventory.sort(), expected.sort());
    const shipped = JSON.parse(
      execFileSync('tar', ['-xOf', packed[0]!, 'package/package.json'], {
        cwd: dir,
        encoding: 'utf8',
      }),
    );
    assert.equal(shipped.name, '@freezeci/' + pkg);
    assert.equal(shipped.private, true);
    assert.equal(shipped.version, '0.1.0-m1.4');
    for (const [name, version] of Object.entries(shipped.dependencies))
      assert.equal(version, name === 'yaml' ? '2.9.1' : name === 'zod' ? '4.6.7' : '0.1.0-m1.4');
    local['@freezeci/' + pkg] = 'file:./' + packed[0];
  }
  write(
    'package.json',
    JSON.stringify({
      name: 'disposable',
      private: true,
      type: 'module',
      dependencies: local,
      devDependencies: { '@types/node': external['@types/node'] },
    }),
  );
  write('pnpm-workspace.yaml', stringify({ packages: [], overrides: { ...local, ...external } }));
  run('pnpm', ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile']);
  const installedContracts = realpathSync(
    join(dir, 'node_modules', '@freezeci', 'contracts', 'package.json'),
  );
  const installedZod = dirname(createRequire(installedContracts).resolve('zod/package.json'));
  for (const path of [
    'v4/core/standard-schema.d.cts',
    'v4/locales/ar.d.cts',
    'v4/locales/ar.d.ts',
  ]) {
    assert(
      readFileSync(join(installedZod, path)).equals(
        readFileSync(join('node_modules', 'zod', path)),
      ),
    );
  }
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
 assert.equal(version,'0.1.0-m1.4');
 const doc=await parseDocument(new TextEncoder().encode(JSON.stringify({
 schema:'freezeci.outcome/1',status:'failed',expected:'passed',assertion:'unknown'})));
 assert.equal(doc.schema,'freezeci.outcome/1');
 assert.equal(typeof previewPlan,'function');
 assert.throws(()=>import.meta.resolve('@freezeci/contracts/dist/v1/identity.js'));
 assert.throws(()=>import.meta.resolve('@freezeci/engine'));
 `,
  );
  run(resolve('node_modules/.bin/tsc'), [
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
  write(
    'browser.ts',
    `import {parseDocument} from '@freezeci/contracts/browser';
 import {discover} from '@freezeci/core';
 // @ts-expect-error -- the Node-only conditional export must stay unreachable.
 import type {inspectLegacy} from '@freezeci/contracts/node';
 void parseDocument;
 void discover;`,
  );
  write(
    'tsconfig.browser.json',
    JSON.stringify({
      compilerOptions: {
        module: 'esnext',
        moduleResolution: 'bundler',
        target: 'es2023',
        lib: ['ES2023', 'DOM'],
        types: [],
        strict: true,
        noEmit: true,
      },
      files: ['browser.ts'],
    }),
  );
  run(resolve('node_modules/.bin/tsc'), ['--project', 'tsconfig.browser.json']);
  run(process.execPath, ['consumer.ts']);
  run(bin('freezeci'), ['--version']);
  run(bin('freezeci'), ['--help']);
  assert(!existsSync(join(dir, 'node_modules', '@freezeci', 'cli', 'dist', 'index.js')));
  console.log(
    'Eight tarballs installed offline. Public ESM, declarations, CLI bin and export restrictions passed.',
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
  assert(!existsSync(dir));
}
