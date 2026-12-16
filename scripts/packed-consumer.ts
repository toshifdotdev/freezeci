import { pairedWorkflow } from '../ci/paired-workflow.mts';
import { bare, paired } from './m182/consumer.ts';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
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
const pairedRun = process.argv[2] === '--m182-pair' || process.argv[2] === '--m182-live';
let companion: string | undefined;
const run = (file: string, args: string[]) =>
  execFileSync(file, args, { cwd: dir, stdio: 'inherit' });
const write = (name: string, content: string) =>
  writeFileSync(join(dir, name), content, { flag: 'wx' });
try {
  assert(!process.env.NODE_PATH);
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
    'sdk',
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
    assert.deepEqual(
      shipped.peerDependencies,
      pkg === 'cli' ? { '@freezeci/local-api': '0.1.0-m1.8.2' } : undefined,
    );
    assert.deepEqual(
      shipped.peerDependenciesMeta,
      pkg === 'cli' ? { '@freezeci/local-api': { optional: true } } : undefined,
    );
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
  write(
    'pnpm-workspace.yaml',
    stringify({
      packages: [],
      autoInstallPeers: false,
      strictPeerDependencies: true,
      ignoreScripts: true,
      overrides: { ...local, ...external },
    }),
  );
  console.log('M18 phase consumer-install');
  run('pnpm', ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile']);
  for (const key of Object.keys(local)) {
    const root = realpathSync(join(dir, 'node_modules', key));
    assert(root.startsWith(realpathSync(dir) + '/'));
  }
  const installedContracts = realpathSync(
    join(dir, 'node_modules', '@freezeci', 'contracts', 'package.json'),
  );
  assert(installedContracts.startsWith(realpathSync(dir) + '/'));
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
    'independent.mts',
    `
import { FreezeError, openLocal, unwrap } from '@freezeci/sdk';
const client = openLocal();
try {
 const commands = client.capabilities().map(item => item.command);
 if (!commands.includes('db edit')||!commands.includes('checkpoint branch')||!commands.includes('restore')) throw new Error('Missing restore capability');
 const controller = new AbortController();
 controller.abort();
 const requestId = '11111111-1111-4111-8111-111111111111';
 if(!commands.includes('exchange adopt')||!commands.includes('storage dependencies'))throw new Error('Exchange missing');
 const adoption=await client.exchange.plan({command:'exchange adopt',file:'offline.freezeci'},{signal:controller.signal});
 if(adoption.ok||adoption.exit!==130)throw new Error('Expected exchange cancellation');
 const study = await client.study.plan({command:'db schema',target:requestId},{signal:controller.signal});
 if(study.ok || study.exit!==130 || study.problem?.reason!=='cancelled') throw new Error('Expected study to respect cancellation');
 const result = await client.restores.plan(requestId, 'database-only', 0, {
   requestId, signal: controller.signal
 });
 if (result.ok || !result.problem || result.requestId !== requestId)
   throw new Error('Expected a failed response for the cancelled request');
 const { code, reason } = result.problem;
 if (code!=='FZ-INT'||reason!=='cancelled'||result.exit!==130)throw new Error('Unexpected cancellation');
 try {
   unwrap(result);
   throw new Error('Expected unwrap to throw');
 } catch (error) {
   if (!(error instanceof FreezeError) || error.requestId !== requestId ||
       error.exit !== result.exit || error.issue.code !== code) throw error;
 }
} finally { client.close(); }`,
  );
  write(
    'consumer.ts',
    `import {parseDocument} from '@freezeci/contracts/browser';
 import {inspectLegacy} from '@freezeci/contracts/node';
 import {openLocal,unwrap} from '@freezeci/sdk';
 const client=openLocal();assert(client.capabilities().some(item=>item.command==='restore'));
 const invalid=await client.restores.plan('latest');assert.equal(invalid.exit,2);
 assert.throws(()=>unwrap(invalid));client.close();
 assert.throws(()=>import.meta.resolve('@freezeci/sdk/dist/index.js'));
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
  console.log('M18 phase consumer-types');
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
    'independent.mts',
  ]);
  write(
    'browser.ts',
    `import {parseDocument} from '@freezeci/contracts/browser';
 import {discover} from '@freezeci/core';
 import {negotiate, type Version} from '@freezeci/contracts/local-web/v1';
 // @ts-expect-error -- native approval types do not belong to the web contract.
 import type {Envelope} from '@freezeci/contracts/local-web/v1';
 const compatible = (version:Version, data:Uint8Array) => negotiate(version.build, data);
 void compatible;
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
  console.log('M18 phase consumer-runtime');
  run(process.execPath, ['consumer.ts']);
  run(process.execPath, ['independent.mts']);
  run(process.execPath, [
    '--input-type=module',
    '--eval',
    `import assert from 'node:assert/strict';
    import * as web from '@freezeci/contracts/local-web/v1';
    assert.equal(web.versionLimit,1024);
    assert.deepEqual(Object.keys(web).sort(),['AttemptSummary','Build','Problem','Version','negotiate','versionLimit']);
    const build={revision:'1'.repeat(40),contract:'2'.repeat(64),major:1,minimumMinor:0,maximumMinor:0};
    const value={schema:'freezeci.local-web.version/1',build,challenge:'3'.repeat(64)};
    const payload=new TextEncoder().encode(JSON.stringify(value));
    assert.deepEqual(web.negotiate(build,payload),value);
    assert.equal(web.negotiate({...build,contract:'4'.repeat(64)},payload),null);
    assert.throws(()=>import.meta.resolve('@freezeci/contracts/dist/local-web/v1/index.js'));
    assert.throws(()=>import.meta.resolve('@freezeci/local-ui'));
    for(const name of ['@freezeci/ui','@freezeci/contracts/descriptor','@freezeci/contracts/limit','@freezeci/contracts/protocol'])
      assert.throws(()=>import.meta.resolve(name));
    assert.throws(()=>import.meta.resolve('next'));
    assert.throws(()=>import.meta.resolve('@freezeci/local-api'));
    assert.throws(()=>import.meta.resolve('@freezeci/local/dist/dashboard.js'));`,
  ]);
  run(bin('freezeci'), ['--version']);
  run(bin('freezeci'), ['help', 'db', 'edit']);
  run(bin('freezeci'), ['--help']);
  assert(!existsSync(join(dir, 'node_modules', '@freezeci', 'cli', 'dist', 'index.js')));
  if (pairedRun) {
    assert(pairedWorkflow(process.env.GITHUB_WORKFLOW_REF));
    assert.equal(process.env.GITHUB_SHA, process.env.FREEZECI_APPROVED_SHA);
    assert.equal(process.env.GITHUB_RUN_ATTEMPT, '1');
    bare(dir);
    companion = mkdtempSync(join(temp, 'freezeci-paired-'));
    paired(companion, dir, local, external);
    if (process.argv[2] === '--m182-pair') {
      execFileSync(process.execPath, [resolve('ci/m182-ports.mts'), '--installed'], {
        cwd: companion,
        stdio: 'inherit',
        timeout: 60000,
      });
    }
    if (process.argv[2] === '--m182-live') {
      assert.equal(process.env.FREEZECI_M182_LIVE, 'true');
      const target = join(companion, 'live.ts');
      copyFileSync('tests/integration/m18.ts', target);
      execFileSync(process.execPath, [target], { stdio: 'inherit' });
    }
  }
  if (process.argv[2] === '--m18-live') {
    const target = join(dir, 'live.ts');
    copyFileSync('tests/integration/m18.ts', target);
    // Module resolution comes from the disposable install. The prepared
    // working directory is only the enrolled Git fixture and its test tools.
    execFileSync(process.execPath, [target], { stdio: 'inherit' });
  }
  console.log(
    'Nine tarballs installed offline. Public ESM, declarations, CLI bin and export restrictions passed.',
  );
} finally {
  if (companion) {
    rmSync(companion, { recursive: true, force: true });
    assert(!existsSync(companion));
  }
  rmSync(dir, { recursive: true, force: true });
  assert(!existsSync(dir));
}
