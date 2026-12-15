// Hosted offline CLI/SDK parity. The only key is freshly generated for a
// private throwaway vault. It reaches the child through an unlinked fd.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  chmodSync,
  writeFileSync,
  closeSync,
  openSync,
  writeSync,
  fstatSync,
  unlinkSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  lstatSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const { GITHUB_SHA: sha, GITHUB_RUN_ID: id } = process.env;
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    sha &&
    sha === process.env.FREEZECI_APPROVED_SHA &&
    id &&
    /^\d+$/.test(id),
);
assert.equal(process.env.GITHUB_RUN_ATTEMPT, '1');
assert.equal(process.env.GITHUB_REPOSITORY_ID, '1494777878');
assert.equal(
  process.env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main',
);
const root = '/tmp/freezeci-182-' + id;
assert.equal(realpathSync(root), root);
assert.equal(readFileSync(join(root, '.owned'), 'utf8').trim(), sha);
assert.equal(lstatSync(root).uid, process.getuid!());
assert.equal(lstatSync(root).mode & 0o777, 0o700);
// Exercise exactly the public entries of the existing offline paired install.
// Never instrument the installed tree. Its result earns no coverage credit.
const installed = process.argv[2] === '--installed';
const slot = installed ? 3 : 2;
assert(process.argv.length === slot || process.argv.length === slot + 1);
const cwd = process.cwd();
if (installed) {
  const dir = lstatSync(cwd);
  assert(
    dirname(cwd) === join(root, 'tmp') && /^freezeci-paired-[A-Za-z0-9]{6}$/.test(basename(cwd)),
  );
  assert(dir.isDirectory() && dir.uid === process.getuid!() && (dir.mode & 0o777) === 0o700);
  assert.equal(realpathSync(cwd), cwd);
  assert.equal(JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).name, 'paired-consumer');
}
function entry(pkg: 'storage-local' | 'sdk' | 'cli') {
  const file = pkg === 'cli' ? 'commands.js' : 'index.js';
  const built = join(
    import.meta.dirname,
    '..',
    pkg === 'cli' ? 'apps' : 'packages',
    pkg,
    'dist',
    file,
  );
  if (!installed) return built;
  const name = '@freezeci/' + pkg;
  const path = join(cwd, 'node_modules', name, 'dist', file);
  assert.equal(createRequire(join(cwd, 'package.json')).resolve(name), path);
  assert.equal(realpathSync(path), path);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid!());
  assert(readFileSync(built).equals(readFileSync(path)));
  return path;
}
if (process.argv.length === slot) {
  const dir = mkdtempSync(join(root, 'ports-'));
  const owned = lstatSync(dir);
  assert(owned.isDirectory() && owned.uid === process.getuid!() && (owned.mode & 0o777) === 0o700);
  let fd: number | undefined;
  const seed = randomBytes(32);
  try {
    const key = join(dir, 'key');
    fd = openSync(key, 'wx+', 0o600);
    unlinkSync(key);
    const stat = fstatSync(fd);
    assert(
      stat.isFile() &&
        stat.uid === process.getuid!() &&
        stat.nlink === 0 &&
        (stat.mode & 0o777) === 0o600,
    );
    // Explicit offset leaves the inherited descriptor at byte zero.
    assert.equal(writeSync(fd, seed, 0, seed.length, 0), 32);
    seed.fill(0);
    const probe = spawnSync(
      process.execPath,
      [import.meta.filename, ...(installed ? ['--installed'] : []), dir],
      {
        stdio: ['ignore', 'pipe', 'pipe', fd],
        timeout: 45000,
        maxBuffer: 65536,
        encoding: 'utf8',
        env: {
          HOME: dir,
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
          RUNNER_ENVIRONMENT: 'github-hosted',
          GITHUB_RUN_ATTEMPT: '1',
          GITHUB_REPOSITORY_ID: '1494777878',
          GITHUB_SHA: sha,
          GITHUB_RUN_ID: id,
          FREEZECI_APPROVED_SHA: sha,
          GITHUB_WORKFLOW_REF: process.env.GITHUB_WORKFLOW_REF,
        },
      },
    );
    if (probe.status !== 0) {
      const frame = /ci\/m182-ports\.mts:(\d{1,5}):(\d{1,4})/.exec(probe.stderr ?? '');
      if (frame) console.log('ci/m182-ports.mts:' + frame[1] + ':' + frame[2]);
      throw Error('port check');
    }
    assert(!probe.signal && !probe.error && probe.stdout === 'verified\n');
  } finally {
    seed.fill(0);
    if (fd !== undefined) closeSync(fd);
    const current = lstatSync(dir);
    assert(
      current.isDirectory() &&
        current.dev === owned.dev &&
        current.ino === owned.ino &&
        realpathSync(dir) === dir,
    );
    rmSync(dir, { recursive: true, force: true });
    assert(!existsSync(dir));
  }
  console.log(installed ? 'M182 consumer ports verified' : 'M182 ports verified');
} else {
  const dir = process.argv[slot]!;
  assert(dir === process.env.HOME && dir.startsWith(root + '/ports-') && realpathSync(dir) === dir);
  const home = join(dir, 'vault');
  const { withProvider } = await import(entry('storage-local'));
  const { openLocal, unwrap, FreezeError, Envelope, Response } = await import(entry('sdk'));
  const { command } = await import(entry('cli'));
  await withProvider('headless', async () => {
    const sdk = openLocal({ home, provider: 'headless' });
    const cli = async (...args: string[]) => {
      const r = await command([
        ...args,
        '--non-interactive',
        '--provider',
        'headless',
        '--home',
        home,
        '--json',
      ]);
      assert.equal(r.stderr, '');
      const response = Response.parse(JSON.parse(r.stdout));
      assert.equal(r.exit, response.exit);
      return response;
    };
    try {
      assert.equal((await sdk.storage.initialize()).status, 'preview');
      assert(!existsSync(home));
      const refused = await sdk.storage.initialize({ confirm: async () => false });
      assert.equal(refused.problem?.reason, 'denied');
      assert.throws(() => unwrap(refused), FreezeError);
      assert(!existsSync(home));
      const init = await sdk.storage.initialize({
        confirm: async (r) =>
          r.action === 'storage init' &&
          r.target === home &&
          r.digest.length === 64 &&
          r.expires > Date.now(),
      });
      assert.equal(init.status, 'complete');
      const limits = {
        capacity: 10000000000,
        minimumFree: 536870912,
        days: 12,
        warning: 78,
        critical: 94,
      };
      const plan = unwrap(await sdk.operations.plan({ command: 'storage limits', limits }));
      const preview = await cli('storage', 'limits', ...Object.values(limits).map(String));
      assert.equal(preview.status, 'preview');
      const other = Envelope.parse(preview.data);
      assert.deepEqual(other.action, plan.action);
      assert.equal(other.head, plan.head);
      assert.notEqual(other.id, plan.id);
      let prompts = 0;
      const decide = async (v: typeof plan) => {
        prompts++;
        return v.id === plan.id && v.digest === plan.digest;
      };
      for (const group of [sdk.restores, sdk.captures, sdk.exchange, sdk.environments, sdk.study]) {
        const denied = await group.execute(plan, { decide });
        assert.equal(denied.problem?.reason, 'denied');
      }
      assert.equal(prompts, 0);
      const stages: string[] = [];
      const done = await sdk.operations.execute(plan, {
        decide,
        onEvent: (n) => {
          stages.push(n.stage);
        },
      });
      assert.equal(done.status, 'complete');
      assert.deepEqual(stages, ['authorized', 'finished']);
      assert.equal((await sdk.operations.execute(plan, { decide })).problem?.reason, 'replayed');
      assert.equal((await sdk.operations.execute(other, { decide })).problem?.reason, 'conflict');
      assert.equal(prompts, 1);
      const watch = [];
      for await (const part of sdk.operations.watch(plan.id)) {
        assert(!part.error);
        watch.push(part.event);
      }
      assert.deepEqual(
        watch.map((n) => n.stage),
        stages,
      );
      const shown = unwrap(await sdk.operations.show(plan.id));
      assert.deepEqual(shown.events, watch);
      assert.deepEqual(shown.result, done);
      const copy = await cli('operation', 'show', plan.id);
      assert.equal(copy.status, 'ok');
      assert.deepEqual((copy.data as { result: unknown }).result, done);
      const watched = await cli('operation', 'watch', plan.id);
      assert.deepEqual((watched.data as { events: unknown }).events, watch);
      // Resume from the first notice without repeating the decision. A
      // cursor cannot be edited, reused for the list, or swapped across views.
      const cursor = shown.cursors[0];
      const suffix = watch.slice(1);
      const resumed = await cli('operation', 'watch', plan.id, '--cursor', cursor);
      assert(resumed.ok);
      assert.deepEqual(resumed.data.events, suffix);
      const tail = unwrap(await sdk.operations.show(plan.id, {}, cursor));
      assert.deepEqual(tail.events, suffix);
      assert.deepEqual(tail.result, done);
      const empty = unwrap(await sdk.operations.show(plan.id, {}, shown.cursor));
      assert.deepEqual(empty.events, []);
      assert.deepEqual(empty.result, done);
      const invalid = cursor.slice(0, -1) + (cursor.endsWith('0') ? '1' : '0');
      for (const r of [
        await cli('operation', 'show', plan.id, '--cursor', invalid),
        await sdk.operations.show(plan.id, {}, invalid),
        await sdk.operations.list({ cursor }),
        await sdk.investigations.list({ cursor }),
      ]) {
        assert.equal(r.problem?.reason, 'cursor');
        assert.equal(r.exit, 2);
        assert.equal(r.data, null);
      }
      for (const r of [
        await cli('operation', 'recover', plan.id),
        await sdk.operations.recover(plan.id),
      ]) {
        assert.equal(r.problem?.reason, 'already-finished');
        assert.equal(r.exit, 6);
      }
      assert.deepEqual(unwrap(await sdk.operations.show(plan.id)).result, done);
      assert.equal(prompts, 1);
      const policy = unwrap(await sdk.storage.retention());
      assert.equal(policy.days, 12);
      assert.deepEqual((await cli('storage', 'retention')).data, policy);
      for (const group of [
        'operation list',
        'automation list',
        'env list',
        'env resources',
        'checkpoint list',
        'list',
        'storage usage',
        'storage operations',
        'storage check',
        'storage health',
        'trust list',
      ]) {
        const result = await cli(...group.split(' '));
        assert(result.ok && result.command === group);
      }
      // Library initialization alone grants no exchange identity.
      for (const denied of [await cli('exchange', 'identity'), await sdk.exchange.identity()]) {
        assert.equal(denied.problem?.reason, 'missing-key');
        assert.equal(denied.exit, 3);
      }
      assert(!existsSync(home + '.exchange'));
      const held = await cli('operation', 'cancel', plan.id);
      assert.equal(held.status, 'preview');
      const unknown = randomUUID();
      assert.equal((await cli('operation', 'show', unknown)).problem?.reason, 'unavailable');
      assert.equal((await sdk.operations.show(unknown)).problem?.reason, 'unavailable');
      // The signed preview on disk is only an input. An unsafe transport,
      // altered approval digest or crossed wrapper must fail before dispatch.
      // Use a fresh capture preview with the exact project and request ID.
      // The only grant ID supplied is absent. Never execute a capture here.
      const previous = process.cwd();
      try {
        process.chdir(join(import.meta.dirname, '..'));
        const capture = await cli('capture', 'run', 'checkout', '--revision', sha);
        assert.equal(capture.status, 'preview');
        const proposal = Envelope.parse(capture.data);
        assert.equal(proposal.action.command, 'capture run');
        assert.equal(proposal.action.project, 'checkout');
        assert.equal(proposal.id, capture.requestId);
        assert.equal(unwrap(await sdk.automation.list()).total, 0);
        const path = join(dir, 'preview.json');
        const provide = async (digest: string) => {
          return cli(
            'operation',
            'apply',
            '--apply',
            '--plan-file',
            path,
            '--grant',
            unknown,
            '--request-id',
            proposal.id,
            '--approve-plan',
            digest,
            '--profile',
            'checkout',
          );
        };
        const bytes = JSON.stringify(capture);
        writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
        const wrongDigest = (proposal.digest[0] === '0' ? '1' : '0') + proposal.digest.slice(1);
        const rejectInput = async (expected: string, digest = proposal.digest) => {
          const reply = await provide(digest);
          assert(!reply.ok && reply.problem?.reason === expected && reply.data === null);
          assert.deepEqual(unwrap(await sdk.operations.show(plan.id)).result, done);
          assert.equal(unwrap(await sdk.operations.list()).items.length, 1);
        };
        await rejectInput('denied');
        await rejectInput('conflict', wrongDigest);
        for (const changed of [
          { ...capture, requestId: plan.id },
          { ...capture, status: 'complete' },
          { ...capture, command: 'pin' },
        ]) {
          writeFileSync(path, JSON.stringify(changed));
          await rejectInput('conflict');
        }
        writeFileSync(path, JSON.stringify(proposal));
        await rejectInput('denied');
        await rejectInput('conflict', wrongDigest);
        chmodSync(path, 0o640);
        await rejectInput('unsafe-input');
        chmodSync(path, 0o600);
        linkSync(path, path + '.link');
        await rejectInput('unsafe-input');
        unlinkSync(path + '.link');
        writeFileSync(path, ' '.repeat(262145));
        await rejectInput('unsafe-input');
        unlinkSync(path);
      } finally {
        process.chdir(previous);
      }
      // Cross-check the CLI and SDK refusals in this same private home.
      for (const [args, expected] of [
        [['restore', unknown, '--mode', 'invalid'], 'mode'],
        [['inspect', unknown, '--section', 'unknown'], 'usage'],
        [['inspect', unknown, '--section', 'trust', '--metadata-only'], 'usage'],
        [['capture', 'run', 'checkout', '--profile', 'reservation'], 'usage'],
        [['capture', 'run'], 'missing-target'],
        [['cleanup'], 'missing-target'],
        [['storage', 'limits', '3', 'x', '0'], 'usage'],
        [['storage', 'limits', '3', '1'], 'usage'],
        [['checkpoint', 'verify', unknown], 'unavailable'],
        [['env', 'stop', unknown], 'unavailable'],
        [['db', 'schema', unknown], 'unavailable'],
        [['operation', 'watch', unknown], 'unavailable'],
      ] as const) {
        const response = await cli(...args);
        assert(!response.ok && response.data === null && response.problem?.reason === expected);
      }
      assert.deepEqual((await cli('automation', 'revoke', unknown)).data, {
        target: unknown,
        action: 'automation revoke',
      });
      assert.equal(unwrap(await sdk.operations.list()).items.length, 1);
      const cancel = new AbortController();
      cancel.abort();
      assert.equal((await sdk.operations.list({}, { signal: cancel.signal })).exit, 130);
      assert.equal(unwrap(await sdk.operations.list()).items.length, 1);
    } finally {
      sdk.close();
    }
    assert.equal((await sdk.storage.usage()).exit, 130);
  });
  console.log('verified');
}
