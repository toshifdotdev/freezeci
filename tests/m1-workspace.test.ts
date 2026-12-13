import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  linkSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { parse } from 'yaml';
import { probeNode, sanitized } from '@freezeci/runtime';
import { acyclic, allowed } from '../scripts/graph.ts';

it('refuses cyclic edges, private modules, deep paths and Node in pure packages', () => {
  expect(() =>
    acyclic(
      new Map([
        ['one', ['two']],
        ['two', ['one']],
      ]),
    ),
  ).toThrow('Dependency cycle');
  expect(() => acyclic(new Map([['one', ['one']]]))).toThrow('Dependency cycle');
  for (const dependency of [
    'node:fs',
    'crypto',
    '@freezeci/engine',
    '@freezeci/contracts/node',
    '@freezeci/contracts/dist/v1',
    '@freezeci/private',
    '@freezeci/checkout',
    'next',
  ]) {
    expect(allowed('core', dependency)).toBe(false);
  }
  expect(allowed('core', '@freezeci/contracts/v1')).toBe(true);
});
it('uses a fixed cancellable diagnostic and never emits arbitrary exception text', async () => {
  const clock = { nowMs: () => Date.now() };
  const cancelled = new AbortController();
  expect(await probeNode(cancelled.signal, clock)).toBe(process.version);
  cancelled.abort();
  await expect(probeNode(cancelled.signal, clock)).rejects.toThrow('cancelled');
  expect(JSON.stringify(sanitized(new Error('secret-canary')))).not.toContain('secret-canary');
});
it('uses a reviewed manual read-only workflow without transfers', () => {
  const text = readFileSync('.github/workflows/m1-1.yml', 'utf8');
  const config = parse(text);
  expect(Object.keys(config.on)).toEqual(['workflow_dispatch']);
  expect(config.on.workflow_dispatch.inputs.approve.default).toBe(false);
  expect(config.permissions).toEqual({ contents: 'read' });
  expect(config.jobs.check['runs-on']).toBe('ubuntu-24.04');
  for (const guard of [
    'inputs.revision == github.sha',
    'inputs.approve',
    "github.ref == 'refs/heads/main'",
    "github.run_attempt == '1'",
    "github.repository_id == '1494777878'",
    'github.actor_id == github.repository_owner_id',
    'github.event.repository.private == false',
  ])
    expect(config.jobs.check.if).toContain(guard);
  expect(text).not.toMatch(/upload-artifact|id-token|secrets\.|aws-actions|docker run|pnpm proof/);
  expect(text).toContain('pnpm test:consumer');
});
it.runIf(process.platform === 'linux')(
  'runs CLI with no home, network settings, daemon or cloud credentials and no side effects',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'm1-'));
    const cli = resolve('apps/cli/dist/main.js');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: dir,
        env: {},
        timeout: 10000,
        encoding: 'utf8',
      });
    try {
      mkdirSync(join(dir, 'nested'));
      copyFileSync('docs/examples/capture.json', join(dir, 'nested', 'example.json'));
      symlinkSync('nested', join(dir, 'alias'));
      symlinkSync('nested/example.json', join(dir, 'linked.json'));
      writeFileSync(join(dir, 'other.json'), '{}');
      linkSync(join(dir, 'other.json'), join(dir, 'hard.json'));
      writeFileSync(join(dir, 'future.json'), '{"schema":"freezeci.capture/2"}');
      writeFileSync(
        join(dir, 'invalid.json'),
        '{"schema":"freezeci.capture/1","secret-canary":42}',
      );
      writeFileSync(join(dir, 'big.json'), Buffer.alloc(262145));
      execFileSync('mkfifo', [join(dir, 'fifo.json')]);
      const before = readdirSync(dir, { recursive: true });
      expect(run('--help').stdout).toContain('schema preview');
      expect(run('--version').stdout.trim()).toBe('0.1.0-m1.4');
      const ok = run('schema', 'preview', 'nested/example.json', '--json');
      expect(ok.status).toBe(0);
      expect(JSON.parse(ok.stdout)).toEqual({
        schema: 'freezeci.cli/1',
        ok: true,
        data: { version: 'freezeci.capture/1', authenticated: false, executable: false },
      });
      for (const [path, reason, exit] of [
        ['../secret-canary.json', 'unsafe-input', 3],
        ['alias/example.json', 'unsafe-input', 3],
        ['linked.json', 'unsafe-input', 3],
        ['fifo.json', 'unsafe-input', 3],
        ['hard.json', 'unsafe-input', 3],
        ['.env', 'unsafe-input', 3],
        ['big.json', 'limit-exceeded', 4],
        ['future.json', 'unsupported-schema', 2],
        ['invalid.json', 'invalid-contract', 2],
        ['missing.json', 'unavailable-input', 4],
      ] as const) {
        const result = run('schema', 'preview', path, '--json');
        expect(result.status).toBe(exit);
        expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, problem: { reason, exit } });
        expect(result.stderr).toBe('');
        expect(result.stdout).not.toContain('secret-canary');
      }
      for (const command of ['restore', 'capture', 'remove', 'm0', 'upload', 'init', '--help']) {
        const result = run(command, '--approve', 'secret-canary');
        expect(result.status).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('unavailable-operation');
        expect(result.stderr).not.toContain('secret-canary');
      }
      expect(readdirSync(dir, { recursive: true })).toEqual(before);
      execFileSync(process.execPath, [resolve('tests/fixtures/m1-ancestor.ts')], {
        cwd: dir,
        env: {},
        timeout: 10000,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
