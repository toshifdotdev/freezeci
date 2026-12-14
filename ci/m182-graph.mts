// Hosted graph rehearsal. Never run this against an operator checkout.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(
  process.env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main',
);
assert.equal(process.env.GITHUB_RUN_ATTEMPT, '1');
assert.equal(process.env.GITHUB_JOB, 'check');
assert.equal(process.env.GITHUB_SHA, process.env.FREEZECI_APPROVED_SHA);
const base = process.env.GITHUB_WORKSPACE!;
assert.equal(realpathSync(base), base);
assert.equal(
  realpathSync(process.cwd()),
  resolve(process.env.RUNNER_TEMP!, 'm182-' + process.env.GITHUB_RUN_ID, 'tree'),
);
assert(['acquire', 'offline'].includes(process.argv[2]!));
assert.equal(
  process.env.FREEZECI_APPROVED_LOCK,
  'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4',
);
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const lock = 'pnpm-lock.yaml',
  cli = 'apps/cli/package.json',
  ui = 'apps/local-ui/package.json',
  api = 'apps/local-api';
const original = new Map([cli, ui, lock].map((name) => [name, readFileSync(resolve(base, name))]));
assert.equal(
  sha(original.get(lock)!),
  '6fb37c83f7dfd08b01d005a3554f5d79b6af663729341cb0dff67aa57b95b072',
);

assert.equal(realpathSync('apps'), resolve('apps'));
const candidate = original
  .get(lock)!
  .toString('utf8')
  .replace(
    '  apps/local-ui:',
    `  apps/local-api:
    devDependencies:
      '@freezeci/contracts':
        specifier: workspace:*
        version: link:../../packages/contracts
      '@freezeci/local':
        specifier: workspace:*
        version: link:../../packages/local
      '@types/express':
        specifier: 5.0.6
        version: 5.0.6
      express:
        specifier: 5.3.0
        version: 5.3.0

  apps/local-ui:`,
  )
  .replace(
    '      react:\n        specifier: 19.3.1',
    `      openapi-fetch:
        specifier: 0.17.0
        version: 0.17.0
      react:
        specifier: 19.3.1`,
  );
const expected = sha(candidate);
assert.equal(expected, process.env.FREEZECI_APPROVED_LOCK);
assert.equal(Buffer.byteLength(candidate), 147679);

function verify() {
  const stat = lstatSync(lock);
  assert(stat.isFile() && stat.nlink === 1 && stat.size === 147679 && stat.size <= 150000);
  const data = readFileSync(lock);
  console.log('M182 graph bytes', data.length, 'sha256', sha(data));
  assert(data.equals(Buffer.from(candidate)));
}
const pnpm = (...args: string[]) =>
  execFileSync('pnpm', args, { stdio: 'pipe', timeout: 240000, maxBuffer: 4096000 });
const args = [
  'install',
  '--ignore-scripts',
  '--strict-peer-dependencies',
  '--config.auto-install-peers=false',
];
const project = JSON.parse(original.get(ui)!.toString());
project.dependencies['openapi-fetch'] = '0.17.0';
const companion = {
  name: '@freezeci/local-api',
  version: '0.1.0-m1.8.2',
  private: true,
  type: 'module',
  files: ['host.mjs', 'assets.json', 'NOTICES.txt'],
  devDependencies: {
    '@freezeci/contracts': 'workspace:*',
    '@freezeci/local': 'workspace:*',
    '@types/express': '5.0.6',
    express: '5.3.0',
  },
};
if (process.argv[2] === 'acquire') {
  assert(!existsSync(api));
  for (const [name, bytes] of original) assert(readFileSync(name).equals(bytes));
  mkdirSync(api, { mode: 0o700 });
  writeFileSync(
    cli,
    JSON.stringify({
      ...JSON.parse(original.get(cli)!.toString()),
      peerDependencies: { '@freezeci/local-api': companion.version },
      peerDependenciesMeta: { '@freezeci/local-api': { optional: true } },
    }),
  );
  writeFileSync(ui, JSON.stringify(project));
  writeFileSync(api + '/package.json', JSON.stringify(companion), { flag: 'wx' });
  writeFileSync(lock, candidate);
  console.log('M182 graph resolving');
  pnpm(...args, '--no-frozen-lockfile', '--lockfile-only', '--config.prefer-frozen-lockfile=false');
  verify();
  console.log('M182 graph frozen');
  pnpm(...args, '--frozen-lockfile');
  verify();
  console.log('M182 graph installed');
} else {
  verify();
  assert.deepEqual(JSON.parse(readFileSync(api + '/package.json', 'utf8')), companion);
  pnpm('m18:intake');
  for (const [dir, name, version] of [
    [api, 'express', '5.3.0'],
    [api, '@types/express', '5.0.6'],
    ['apps/local-ui', 'openapi-fetch', '0.17.0'],
  ]) {
    const path = realpathSync(dir + '/node_modules/' + name + '/package.json');
    assert(path.startsWith(resolve('node_modules/.pnpm') + '/'));
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(meta.name, name);
    assert.equal(meta.version, version);
    assert.equal(meta.license, 'MIT');
  }
  console.log('M182 graph offline intake');
  for (const [name, bytes] of original) {
    writeFileSync(name, bytes);
    assert(readFileSync(name).equals(bytes));
  }
  assert(lstatSync(api).isDirectory() && realpathSync(api) === resolve(api));
  rmSync(api, { recursive: true });
  assert(!existsSync(api));
  console.log('M182 graph checkout restored');
  pnpm('build');
  console.log('M182 graph built');
  // Progress and tool messages on stdout are never a machine-readable receipt.
  const receipt = resolve('history-report.json');
  assert(!existsSync(receipt));
  pnpm(
    'exec',
    'vitest',
    'run',
    'tests/m18/history.test.ts',
    'tests/m18/workflow.test.ts',
    '--maxWorkers=1',
    '--no-file-parallelism',
    '--reporter=json',
    '--outputFile=' + receipt,
  );
  const meta = lstatSync(receipt);
  assert(meta.isFile() && meta.nlink === 1 && meta.size > 0 && meta.size <= 1048576);
  const report = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(report.testResults.length, 2);
  for (const [file, count] of [
    ['history', 4],
    ['workflow', 2],
  ] as const) {
    const row = report.testResults.find(
      (test: { name: string }) => test.name === resolve('tests/m18/' + file + '.test.ts'),
    );
    assert.equal(row.status, 'passed');
    assert.equal(row.assertionResults.length, count);
    for (const test of row.assertionResults) assert.equal(test.status, 'passed');
  }
  assert.equal(report.numPassedTests, 6);
  assert.equal(report.numTotalTests, 6);
  assert(report.success);
  console.log('M182 graph history 6 passed');
}
