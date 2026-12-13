import { it, expect, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  openSync,
  closeSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { sample } from './fixtures/library-sample.ts';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function lab(provider = 'headless') {
  const dir = mkdtempSync(join(tmpdir(), 'freeze-restart-'));
  dirs.push(dir);
  const home = join(dir, 'lib');
  const pass = randomBytes(32),
    recovery = randomBytes(32);
  function call(
    verb: string,
    point = '',
    value = '',
    code = 0,
    k: Uint8Array = pass,
    r: Uint8Array = recovery,
  ) {
    const files = [k, r].map((key, i) => {
      const file = join(dir, 'test-' + i);
      writeFileSync(file, key, { mode: 0o600 });
      return openSync(file, 'r');
    });
    try {
      const args = verb.startsWith('cli-')
        ? [
            'apps/cli/dist/main.js',
            ...verb.slice(4).split(' '),
            '--home',
            home,
            '--provider',
            provider,
            '--json',
          ]
        : ['tests/fixtures/library-child.ts', home, provider, verb, point, value];
      const p = spawnSync(process.execPath, args, {
        stdio: ['ignore', 'pipe', 'pipe', ...files],
        encoding: 'utf8',
        timeout: 15000,
      });
      for (const secret of [pass, recovery]) {
        if ((p.stdout + p.stderr).includes(secret.toString('hex')))
          throw Error('redaction failure');
      }
      expect(
        p.status,
        verb +
          ' ' +
          point +
          ' ' +
          (p.stdout?.includes('"reason"') ? JSON.parse(p.stdout).reason : ''),
      ).toBe(code);
      return p.stdout ? JSON.parse(p.stdout) : null;
    } finally {
      for (const fd of files) closeSync(fd);
    }
  }
  call('init');
  return { home, call, pass, recovery };
}
it.each([
  ['publish', 'publish'],
  ['pin', 'remove'],
])(
  'fences independent processes racing %s and %s',
  async (left, right) => {
    const { home, call } = lab();
    const publish = left === 'publish';
    if (!publish) call('publish');
    const file = join(home, '..', 'test-0');
    function start(verb: string) {
      const fd = openSync(file, 'r');
      const args = [
        'tests/fixtures/library-child.ts',
        home,
        'headless',
        verb,
        'rendezvous',
        publish ? 'one' : sample().id,
      ];
      const child = spawn(process.execPath, args, {
        stdio: ['pipe', 'pipe', 'ignore', fd],
        timeout: 15000,
      });
      closeSync(fd);
      const ready = new Promise<void>((resolve, reject) => {
        child.stdout!.once('data', (data: Buffer) => {
          if (data.toString() === 'ready\n') resolve();
          else reject(Error('rendezvous refused'));
        });
        child.once('exit', () => reject(Error('early exit')));
      });
      const done = new Promise<number | null>((resolve) => child.once('close', resolve));
      return { child, ready, done };
    }
    const a = start(left),
      b = start(right);
    try {
      await Promise.all([a.ready, b.ready]);
      a.child.stdin!.end('x');
      b.child.stdin!.end('x');
      const codes = await Promise.all([a.done, b.done]);
      expect([...codes].sort()).toEqual([0, 6]);
      expect(call('check').healthy).toBe(true);
      expect(call('list')).toHaveLength(publish || codes[0] === 0 ? 1 : 0);
    } finally {
      for (const proc of [a, b]) if (proc.child.exitCode === null) proc.child.kill();
    }
  },
  30000,
);
it.each(['reservation', 'write', 'space', 'flush', 'promotion', 'before-commit', 'after-commit'])(
  'recovers exactly once after %s',
  (point) => {
    const { call } = lab();
    const failure = call('publish', point, '', point === 'space' ? 4 : 77);
    if (point === 'space') expect(failure.reason).toBe('reserve');
    const committed = point === 'after-commit';
    const health = call('check');
    expect(health.healthy).toBe(false);
    expect(health.repair).toHaveLength(committed ? 0 : 1);
    if (!committed) {
      expect(health.repair[0].status).toBe('claimed');
      expect(health.accounting.reserved + health.accounting.physical).toBe(
        health.repair[0].reservation,
      );
    }
    expect(call('list')).toHaveLength(committed ? 1 : 0);
    call('reconcile');
    const first = call('check');
    expect(first.accounting.reserved).toBe(0);
    expect(first.repair).toHaveLength(0);
    expect(first.catalog).toBe('ok');
    call('reconcile');
    const second = call('check');
    expect(second.head).toBe(first.head);
    expect(second.accounting.physical).toBe(first.accounting.physical);
    expect(call('list')).toHaveLength(committed ? 1 : 0);
    if (committed) expect(call('verify', '', sample().id).status).toBe('verified');
  },
  30000,
);
it.each(['release', 'released'])(
  'resumes shared reference cleanup after %s',
  (point) => {
    const { call } = lab();
    call('publish');
    call('publish', '', 'second');
    call('remove', point, sample().id, 77);
    expect(call('list')).toHaveLength(1);
    call('reconcile');
    expect(call('check').healthy).toBe(true);
    expect(call('verify', '', sample('second').id).status).toBe('verified');
  },
  30000,
);
it('retains a previously missing object returned after the approved deletion started', () => {
  const { call, home } = lab();
  call('publish');
  const folder = join(home, 'objects');
  const file = join(folder, readdirSync(folder)[0]!);
  const held = join(home, 'temporarily-unavailable');
  renameSync(file, held);
  call('remove', 'release', sample().id, 77);
  renameSync(held, file);
  const before = readFileSync(file);
  call('reconcile');
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(call('check').accounting.residualFiles).toBe(1);
  expect(call('list')).toHaveLength(0);
}, 30000);
it('recovers a failed migration and interrupted catalog replacement without changing evidence', () => {
  const { home, call } = lab();
  call('publish');
  const db = new DatabaseSync(join(home, 'catalog.sqlite'));
  db.exec('PRAGMA user_version=1');
  db.close();
  expect(call('check').catalog).toBe('migration');
  call('migrate', 'migration', '', 77);
  expect(call('check').catalog).toBe('migration');
  call('migrate', 'rebuild', '', 77);
  call('reconcile');
  expect(call('check').catalog).toBe('ok');
  expect(call('verify', '', sample().id).status).toBe('verified');
}, 30000);
it.each(['protected-file', 'headless'])(
  'verifies encrypted %s backup recovery in a new process and fences stale recovery',
  (provider) => {
    const { home, call, pass, recovery } = lab(provider);
    call('publish');
    const b = call('backup').operation;
    expect(call('verify-backup', '', b).matched).toBe(true);
    expect(call('verify-backup', '', b, 3, pass, randomBytes(32)).reason).toBe('locked');
    expect(call('check', '', '', 4, Buffer.alloc(0)).reason).toBe('unavailable');
    expect(call('check', '', '', 4, Buffer.concat([pass, Buffer.from([1])])).reason).toBe(
      'unavailable',
    );
    const other = randomBytes(32);
    expect(call('check', '', '', 3, other).reason).toBe('locked');
    expect(call('restore', '', b, 3, recovery).reason).toBe('denied');
    expect(call('restore', '', b, 0, other).restored).toBe(true);
    expect(call('verify', '', sample().id, 0, other).status).toBe('verified');
    expect(call('check', '', '', 3).reason).toBe('locked');
    call('rotate-signing', '', '', 0, other);
    expect(call('restore', '', b, 4, other).reason).toBe('backup-stale');
    for (const dir of ['recovery', 'objects', '']) {
      for (const name of readdirSync(join(home, dir))) {
        if (['objects', 'recovery', 'staging'].includes(name)) continue;
        const bytes = readFileSync(join(home, dir, name));
        for (const secret of [pass, recovery, other]) expect(bytes.includes(secret)).toBe(false);
      }
    }
    expect(call('cli-storage check', '', '', 0, other).data.healthy).toBe(true);
    expect(call('cli-storage reconcile --apply', '', '', 3, other).ok).toBe(false);
  },
  30000,
);
it('retrieves the disposable Linux Secret Service credential across independent processes', () => {
  const { call } = lab('secret-service');
  call('publish');
  expect(call('check').healthy).toBe(true);
  expect(call('cli-trust list').data.provider).toBe('secret-service');
}, 30000);
