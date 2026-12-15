// Exercise the actual loader against a private copy of the authenticated pack.
// Never patch the paired installation, the host payload or its expected digest.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export async function exerciseCompanion(anchor: Buffer) {
  const env = process.env;
  assert(env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_RUN_ATTEMPT === '1');
  assert(
    env.GITHUB_WORKFLOW_REF ===
      'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main',
  );
  assert(env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA!));
  assert(/^\d+$/.test(env.GITHUB_RUN_ID!));
  const root = '/tmp/freezeci-182-' + env.GITHUB_RUN_ID;
  assert.equal(realpathSync(root), root);
  assert.equal(readFileSync(join(root, '.owned'), 'utf8'), env.GITHUB_SHA);
  assert.equal(tmpdir(), join(root, 'tmp'));
  assert.equal(realpathSync(tmpdir()), tmpdir());
  const dir = mkdtempSync(join(tmpdir(), 'loader-'));
  const identity = lstatSync(dir);
  assert(
    identity.isDirectory() &&
      identity.uid === process.getuid!() &&
      (identity.mode & 0o777) === 0o700,
  );
  const scope = join(dir, 'node_modules', '@freezeci');
  const cli = join(scope, 'cli');
  const dist = join(cli, 'dist');
  const api = join(scope, 'local-api');
  const pack = resolve('.m18/freezeci-local-api-0.1.0-m1.8.2.tgz');
  const write = (name: string, bytes: Buffer | string) =>
    writeFileSync(name, bytes, { flag: 'wx', mode: 0o600 });
  try {
    mkdirSync(dist, { recursive: true, mode: 0o700 });
    mkdirSync(api, { mode: 0o700 });
    write(join(cli, 'package.json'), JSON.stringify({ type: 'module' }));
    write(join(dist, 'anchor.js'), anchor);
    write(join(dist, 'companion.js'), readFileSync('apps/cli/dist/companion.js'));
    assert.equal(realpathSync(pack), pack);
    assert(lstatSync(pack).isFile() && lstatSync(pack).nlink === 1);
    for (const name of ['NOTICES.txt', 'assets.json', 'host.mjs', 'package.json']) {
      write(
        join(api, name),
        execFileSync('tar', ['-xOf', pack, 'package/' + name], {
          timeout: 15000,
          maxBuffer: 48 * 1048576,
        }),
      );
    }
    const { installed } = await import(join(dist, 'companion.js'));
    const accept = () => assert.equal(typeof installed(), 'function');
    const reject = () => assert.throws(() => installed(), { message: 'Companion unavailable' });
    accept();
    const notice = join(api, 'NOTICES.txt');
    const original = readFileSync(notice);
    const extra = join(api, 'unexpected');
    write(extra, 'extra');
    reject();
    unlinkSync(extra);
    chmodSync(api, 0o770);
    reject();
    chmodSync(api, 0o700);
    chmodSync(notice, 0o660);
    reject();
    chmodSync(notice, 0o600);
    const alias = join(dir, 'alias');
    linkSync(notice, alias);
    reject();
    unlinkSync(alias);
    writeFileSync(notice, '');
    reject();
    const changed = Buffer.from(original);
    changed[0] = changed[0]! ^ 1;
    writeFileSync(notice, changed);
    reject();
    writeFileSync(notice, original);
    accept();
  } finally {
    const after = lstatSync(dir);
    assert(
      after.isDirectory() &&
        realpathSync(dir) === dir &&
        after.dev === identity.dev &&
        after.ino === identity.ino,
    );
    rmSync(dir, { recursive: true, force: true });
    assert(!existsSync(dir));
  }
}
if (process.argv[1] === import.meta.filename) {
  await exerciseCompanion(readFileSync('apps/cli/dist/anchor.js'));
  console.log('M182 companion accepted 2 rejected 6');
}
