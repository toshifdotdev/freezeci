import { strict as assert } from 'node:assert';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  existsSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  linkSync,
  symlinkSync,
  unlinkSync,
  lstatSync,
} from 'node:fs';
import { stringify } from 'yaml';

const name = '@freezeci/local-api';
const file = 'freezeci-local-api-0.1.0-m1.8.2.tgz';
const cli = 'node_modules/@freezeci/cli/dist/main.js';
const version = '0.1.0-m1.8.2';
const pin =
  'Install the verified matching @freezeci/local-api ' + version + ' offline beside this CLI.';
const args = ['ui', '--project', 'checkout', '--capture', '11111111-1111-4111-8111-111111111111'];

function refused(dir: string) {
  const program = process.execPath;
  assert(/^\/[a-zA-Z0-9/._-]+$/.test(program));
  const result = spawnSync(
    '/usr/bin/script',
    ['-qefc', 'exec ' + program + ' ' + cli + ' ' + args.join(' '), '/dev/null'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15000,
      input: '',
      env: { PATH: '/usr/bin:/bin', HOME: dir, LANG: 'C.UTF-8' },
    },
  );
  assert.equal(result.status, 5);
  assert(result.stdout.includes(pin));
  assert(!result.stdout.includes('Local address') && !result.stdout.includes('Pairing code'));
  assert(!existsSync(join(dir, 'unexpected-execution')));
}
export function bare(dir: string) {
  const absent = [name, 'react', 'react-dom', 'next', 'express', 'playwright', '@playwright/test'];
  for (const dep of absent) assert(!existsSync(join(dir, 'node_modules', dep)));
  const graph = readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8');
  for (const dep of absent) assert(!graph.includes(dep + '@'));
  const invalid = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(invalid.status, 2);
  assert(invalid.stderr.includes('trusted foreground terminal'));
  refused(dir);
  console.log('M182 consumer bare verified');
}
export function paired(
  out: string,
  dir: string,
  local: Record<string, string>,
  external: Record<string, string>,
) {
  assert(!out.startsWith(dir + '/'));
  const files: Record<string, string> = { ...local, ...external, [name]: 'file:./' + file };
  for (const [pkg, value] of Object.entries(files)) {
    assert(/^file:\.\/[a-zA-Z0-9@._-]+\.tgz$/.test(value));
    const filename = value.slice(7);
    const src = pkg === name ? resolve('.m18', filename) : join(dir, filename);
    copyFileSync(src, join(out, filename));
  }
  const write = (p: string, content: string) =>
    writeFileSync(join(out, p), content, { flag: 'wx', mode: 0o600 });
  // No registry fallback for any of the four locked external tarballs. No
  // override of the optional peer. The CLI must work without it as well.
  write(
    'package.json',
    JSON.stringify({
      private: true,
      name: 'paired-consumer',
      type: 'module',
      dependencies: { ...local, [name]: files[name] },
    }),
  );
  write(
    'pnpm-workspace.yaml',
    stringify({
      packages: [],
      nodeLinker: 'hoisted',
      packageImportMethod: 'copy',
      strictPeerDependencies: true,
      autoInstallPeers: false,
      ignoreScripts: true,
      overrides: { ...local, ...external },
    }),
  );
  const install = (frozen: boolean) =>
    execFileSync(
      'pnpm',
      [
        'install',
        '--offline',
        '--ignore-scripts',
        '--strict-peer-dependencies',
        frozen ? '--frozen-lockfile' : '--no-frozen-lockfile',
      ],
      { cwd: out, stdio: 'pipe', timeout: 60000 },
    );
  install(false);
  install(true);
  const modules = join(out, 'node_modules');
  for (const pkg of [...Object.keys(local), name]) {
    const location = join(modules, pkg);
    assert.equal(realpathSync(location), location);
    assert(lstatSync(location).isDirectory());
  }
  for (const pkg of [
    'express',
    'next',
    'react',
    'react-dom',
    'playwright',
    '@playwright/test',
    'esbuild',
    'vitest',
    'msw',
  ])
    assert(!existsSync(join(modules, pkg)));
  // Invoke the exact installed bin through the trusted Node executable.
  // An ambient package-manager shim can set NODE_PATH and must fail closed.
  const cliHome = join(modules, '@freezeci/cli');
  const declared = JSON.parse(readFileSync(join(cliHome, 'package.json'), 'utf8')).bin.freezeci;
  assert.equal(realpathSync(join(cliHome, declared)), join(out, cli));
  assert(readFileSync(join(out, cli), 'utf8').startsWith('#!/usr/bin/env node'));
  assert.equal(
    spawnSync(process.execPath, [cli, 'ui', '--help'], { cwd: out, timeout: 15000 }).status,
    0,
  );
  const root = join(modules, name);
  assert.deepEqual(readdirSync(root).sort(), [
    'NOTICES.txt',
    'assets.json',
    'host.mjs',
    'package.json',
  ]);
  for (const entry of readdirSync(root)) {
    const actual = join(root, entry);
    assert.equal(lstatSync(actual).nlink, 1);
    assert(
      readFileSync(actual).equals(
        execFileSync('tar', ['-xOf', join(out, file), 'package/' + entry], {
          maxBuffer: 48 * 1048576,
        }),
      ),
    );
  }
  const meta = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(meta.name, name);
  assert.equal(meta.version, version);
  const scope = join(modules, '@freezeci/cli/dist/companion.js');
  const check = join(out, 'verify.mjs');
  write(
    'verify.mjs',
    `import {installed} from './node_modules/@freezeci/cli/dist/companion.js';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const host='./node_modules/@freezeci/local-api/host.mjs';
const original=readFileSync(host);
const load=installed();
assert.equal(typeof load,'function');
try{
 writeFileSync(host,"throw Error('unverified')");
 const port=await load({revoke(){},tick(){},async close(){}},0);
 try{assert.match(port.origin,/^http:\\/\\/127\\.0\\.0\\.1:[0-9]+$/)}finally{await port.close()}
}finally{writeFileSync(host,original)}
`,
  );
  assert(realpathSync(scope).startsWith(out + '/'));
  const trusted = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: out };
  const verify = () =>
    execFileSync(process.execPath, [check], {
      cwd: out,
      env: trusted,
      timeout: 15000,
      stdio: 'pipe',
    });
  verify();
  const rejected = (change: () => void, restore: () => void) => {
    try {
      change();
      refused(out);
    } finally {
      restore();
    }
  };
  const mutate = (entry: string, value: string | Buffer) => {
    const path = join(root, entry),
      backup = readFileSync(path);
    rejected(
      () => writeFileSync(path, value),
      () => writeFileSync(path, backup),
    );
  };
  const entry = join(root, 'host.mjs');
  const spare = join(out, 'saved');
  const extra = join(root, 'extra.js');
  rejected(
    () => writeFileSync(extra, 'unapproved', { flag: 'wx' }),
    () => unlinkSync(extra),
  );
  rejected(
    () => linkSync(entry, spare),
    () => unlinkSync(spare),
  );
  rejected(
    () => {
      renameSync(entry, spare);
      symlinkSync(spare, entry);
    },
    () => {
      unlinkSync(entry);
      renameSync(spare, entry);
    },
  );
  rejected(
    () => {
      renameSync(root, spare);
      symlinkSync(spare, root);
    },
    () => {
      unlinkSync(root);
      renameSync(spare, root);
    },
  );
  const staticPath = join(root, 'assets.json');
  rejected(
    () => renameSync(staticPath, spare),
    () => renameSync(spare, staticPath),
  );
  mutate('package.json', JSON.stringify({ ...meta, version: '0.1.0-m1.8.1' }));
  // Valid factory input. Even a direct launch attempt must refuse the
  // altered bytes before the synthetic sentinel could execute.
  const snapshot = readFileSync(entry);
  try {
    writeFileSync(
      entry,
      "var freezeHost={};require('node:fs').writeFileSync('unexpected-execution','1');",
    );
    refused(out);
    const bad = spawnSync(process.execPath, [check], {
      cwd: out,
      encoding: 'utf8',
      env: trusted,
      timeout: 15000,
    });
    assert.equal(bad.status, 1);
    assert(bad.stderr.includes('Companion unavailable'));
    assert(!existsSync(join(out, 'unexpected-execution')));
  } finally {
    writeFileSync(entry, snapshot);
  }
  for (const field of ['contract', 'origin', 'script', 'asset']) {
    const a = JSON.parse(readFileSync(staticPath, 'utf8'));
    if (field === 'contract') a.build.contract = '0'.repeat(64);
    if (field === 'origin') a.csp += ' https://example.invalid';
    if (field === 'script')
      a.files['/'].data = Buffer.from('<script>1</script>').toString('base64');
    if (field === 'asset') delete a.files['/'];
    mutate('assets.json', JSON.stringify(a));
  }
  for (const env of [{ NODE_PATH: out }, { NODE_OPTIONS: '--no-warnings' }, { DEBUG: 'x' }]) {
    const bad = spawnSync(process.execPath, [check], {
      cwd: out,
      encoding: 'utf8',
      env: { ...trusted, ...env },
      timeout: 15000,
    });
    assert.equal(bad.status, 1);
    assert(bad.stderr.includes('Companion unavailable'));
  }
  verify();
  rmSync(check);
  console.log('M182 consumer pair verified');
  return out;
}
