import { randomUUID } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import {
  openLocal,
  unwrap,
  FreezeError,
  Notice,
  Response,
  eventReader,
  Envelope,
} from '@freezeci/sdk';
import { inventoryCommands } from '@freezeci/contracts/v1';
import { choose } from '../../apps/cli/dist/developer.js';
import { completion, parse } from '../../apps/cli/dist/interface.js';
import { display, help, size } from '../../apps/cli/dist/display.js';
import { outcomeOf } from '../../packages/local/dist/outcomes.js';
const child = (args: string[]) =>
  spawnSync(process.execPath, ['apps/cli/dist/main.js', ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, COLUMNS: '38', NO_COLOR: '1', CI: 'true' },
  });
const decision = async () => true;
describe('Local developer contract', () => {
  it('discovers implemented operations without enabling future commands', () => {
    const client = openLocal();
    try {
      expect(client.capabilities().map((x) => x.command)).toEqual(inventoryCommands);
      expect(
        client
          .capabilities()
          .filter((x) => x.automation)
          .map((x) => x.command)
          .sort(),
      ).toEqual(['capture run', 'ci run', 'restore']);
      for (const name of inventoryCommands) expect(help(name)).toContain('freezeci ' + name);
      for (const shell of ['bash', 'zsh', 'fish', 'powershell']) {
        const words = completion(shell);
        expect(words).toContain('--dry-run');
        expect(words).toContain('export');
        expect(words).not.toMatch(/upload |login|private-canary|[a-f0-9]{36}|--yes/);
      }
    } finally {
      client.close();
    }
  });
  it('treats closed stdout as transport failure without retrying or throwing', async () => {
    const child = spawn(process.execPath, ['apps/cli/dist/main.js', 'help', '--events'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = new Promise<number | null>((ok) => child.once('close', ok));
    let errors = '';
    child.stderr.on('data', (chunk) => {
      errors += String(chunk);
    });
    child.stdout.destroy();
    expect(await result).toBe(5);
    expect(errors).not.toContain('EPIPE');
  });
  it('routes storage init independently of project init even with leading global flags', () => {
    for (const args of [
      ['storage', 'init', '--home', '/tmp/example'],
      ['--home', '/tmp/example', 'storage', 'init'],
    ]) {
      const r = child([...args, '--json', '--dry-run']);
      expect(r.status).toBe(0);
      expect(Response.parse(JSON.parse(r.stdout))).toMatchObject({
        command: 'storage init',
        status: 'preview',
        ok: true,
        data: { home: '/tmp/example', initialized: false },
      });
    }
  });
  it('keeps small snapshots distinct from empty storage and distinguishes human progress from wire stages', () => {
    expect(size(0)).toBe('0 B');
    expect(size(23)).toBe('23 B');
    expect(size(1536)).toBe('1.5 KiB');
    expect(size(1048576)).toBe('1.0 MiB');
    const ui = display(parse(['restore', '--ascii', '--no-color']));
    const operation = randomUUID();
    const n = Notice.parse({
      schema: 'freezeci.progress/1',
      operation,
      stream: operation,
      sequence: 1,
      stage: 'original-again',
      terminal: false,
      elapsedMs: 10,
      result: null,
    });
    expect(ui.progress(n)).toContain('Recheck original evidence');
    expect(n.stage).toBe('original-again');
  });
  it('rejects unsafe flags and args before reading any credentials', () => {
    for (const line of [
      'restore --apply --help',
      'operation apply --apply --help --grant other --plan-stdin',
      'trust rotate-signing WRONG --apply',
      'help --json --events',
      'list --limit 1 --limit 2',
      'list --apply',
      'restore --apply --dry-run',
      'env stop --yes',
      'restore --approve-plan aa',
      'storage usage --grant secret',
      'restore --mode',
      'restore --home /x --home /y',
      'restore --color --no-color',
      'restore --apply --non-interactive',
      'operation apply --plan-stdin --apply --json',
      'restore --profile default',
      'db edit',
      'export anything',
      'login',
    ]) {
      expect(() => parse(line.split(' ')), line).toThrow();
    }
  });
  it('keeps help legible, plain, ASCII and narrow on a pipe', () => {
    const r = child(['help', 'init', '--ascii']);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('freezeci init');
    expect(r.stdout).not.toMatch(/[^ -~\n]/u);
    expect(
      r.stdout
        .trim()
        .split('\n')
        .every((x) => x.length <= 38),
    ).toBe(true);
    expect(display(parse(['help', '--color'])).render('hello')).toContain('\x1b');
    expect(display(parse(['help', '--ascii', '--no-color'])).render('α\x1b[32m')).not.toContain(
      '\x1b',
    );
  });
  it('refuses ambiguous references and requires automation to supply an exact ID', async () => {
    const rows = [randomUUID(), randomUUID()].map((id) => ({ id, label: id, name: 'checkout' }));
    const signal = new AbortController().signal;
    await expect(choose(rows, 'checkout', true, signal)).rejects.toThrow('ambiguous');
    await expect(choose(rows, 'checkout', false, signal)).rejects.toThrow();
    await expect(choose(rows, undefined, false, signal)).rejects.toThrow('missing-target');
    await expect(choose(rows, rows[0]!.id.slice(0, 9), true, signal)).resolves.toEqual(rows[0]);
  });
  it('emits exactly one safe JSON response for usage errors and denied automation', () => {
    for (const [args, exit] of [
      [['list', '--unexpected', 'private-canary'], 2],
      [['restore', '--non-interactive', '--apply'], 3],
      [['list', '--events'], 2],
      [['operation', 'apply', '--apply', '--plan-stdin'], 3],
    ] as const) {
      const r = child([...args, '--json']);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(exit);
      expect(r.stdout).not.toContain('private-canary');
      expect(Response.parse(JSON.parse(r.stdout))).toMatchObject({
        ok: false,
        exit,
        problem: { changed: 'none' },
      });
    }
  });
  it('matches SDK errors, keeps cancellation and observer failures independent', async () => {
    const id = randomUUID(),
      client = openLocal();
    try {
      const notices: Notice[] = [];
      const sdk = await client.restores.plan('latest', 'full', 0, {
        requestId: id,
        onEvent: (n) => {
          notices.push(n);
          throw Error('private-canary');
        },
      });
      const cmd = child(['restore', 'latest', '--request-id', id, '--events']);
      expect(cmd.stderr).toBe('');
      expect(cmd.status).toBe(2);
      const frames = cmd.stdout
        .trim()
        .split('\n')
        .map((l) => Notice.parse(JSON.parse(l)));
      expect(frames.at(-1)?.result).toEqual(sdk);
      expect(notices.at(-1)?.result).toEqual(sdk);
      expect(() => unwrap(sdk)).toThrow(FreezeError);
      const accept = eventReader(id);
      expect(accept(notices[0])).toBe(true);
      expect(accept(notices[0])).toBe(false);
      expect(() => accept({ ...notices[0], stage: 'stop' })).toThrow('cursor');
      expect(() => accept({ ...notices[1], sequence: 4 })).toThrow('cursor');
      expect(accept(notices[1])).toBe(true);
      expect(() => accept(frames[0])).toThrow('cursor');
      const bad = await client.storage.initialize({
        requestId: 'private-canary',
        onEvent: (async () => {
          throw Error('private-canary');
        }) as unknown as (n: Notice) => void,
      });
      expect(JSON.stringify(bad)).not.toContain('private-canary');
      const ctrl = new AbortController();
      const stop = await client.storage.initialize({
        signal: ctrl.signal,
        confirm: async () => {
          ctrl.abort();
          return false;
        },
      });
      expect(stop.exit).toBe(130);
      expect(stop.problem?.reason).toBe('cancelled');
    } finally {
      client.close();
    }
    expect((await client.storage.usage()).exit).toBe(130);
  });
  it('preserves test exit and signal precedence during partial evidence failure', () => {
    for (const [child, exit] of [
      [{ kind: 'exit', code: 0 }, 0],
      [{ kind: 'exit', code: 6 }, 6],
      [{ kind: 'signal', signal: 'SIGTERM' }, 143],
      [{ kind: 'unknown' }, 5],
    ] as const) {
      const value = outcomeOf('ci run', randomUUID(), {
        child,
        issues: ['cleanup'],
        attempts: [],
      } as unknown as Parameters<typeof outcomeOf>[2]);
      expect(value.exit).toBe(exit);
      expect(value.ok).toBe(false);
      expect(Response.parse(value).status).toBe(exit === 5 ? 'failed' : 'partial');
    }
  });
  it('checks signed cross-process admin plans, protected scope, stale authorization, cursor and replay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fz16-')),
      home = join(root, 'lib');
    const client = openLocal({ home });
    try {
      expect((await client.storage.initialize()).status).toBe('preview');
      expect(existsSync(home)).toBe(false);
      unwrap(await client.storage.initialize({ confirm: decision }));
      const plan = async () =>
        unwrap(await client.operations.plan({ command: 'storage reconcile' }));
      const run = child([
        'storage',
        'limits',
        '9000000000',
        '536870912',
        '6',
        '--home',
        home,
        '--dry-run',
        '--json',
      ]);
      const p = Envelope.parse(Response.parse(JSON.parse(run.stdout)).data);
      const stale = await plan();
      const turn = vi.fn(decision);
      expect(
        (await client.operations.execute({ ...p, scope: randomUUID() }, { decide: turn })).problem
          ?.reason,
      ).toBe('untrusted');
      expect((await client.operations.execute(p, { grant: randomUUID() })).exit).toBe(3);
      expect((await client.automation.enroll(p, { confirm: turn })).exit).toBe(3);
      expect(
        (await client.operations.execute(p, { decide: turn, requestId: randomUUID() })).exit,
      ).toBe(6);
      expect((await client.restores.execute(p, { decide: turn })).exit).toBe(3);
      expect(turn).not.toHaveBeenCalled();
      const now = vi.spyOn(Date, 'now').mockReturnValue(p.expires + 1);
      try {
        expect((await client.operations.execute(p, { decide: turn })).exit).toBe(6);
      } finally {
        now.mockRestore();
      }
      const ctrl = new AbortController();
      expect(
        (
          await client.operations.execute(p, {
            signal: ctrl.signal,
            decide: async () => {
              ctrl.abort();
              return false;
            },
          })
        ).exit,
      ).toBe(130);
      expect(unwrap(await client.operations.list()).total).toBe(0);
      const result = await client.operations.execute(p, { decide: turn });
      expect(result.problem).toBeNull();
      expect((await client.operations.execute(p, { decide: turn })).replayed).toBe(true);
      expect((await client.operations.execute(stale, { decide: turn })).exit).toBe(6);
      expect(turn).toHaveBeenCalledTimes(1);
      const first = unwrap(await client.operations.show(p.id));
      expect(first.result).toEqual(result);
      expect(first.events.map((x) => x.stage)).toEqual(['authorized', 'finished']);
      const abort = new AbortController();
      const frames = [];
      for await (const frame of client.operations.watch(p.id, { signal: abort.signal })) {
        frames.push(frame);
        abort.abort();
      }
      expect(frames[1]?.error?.exit).toBe(130);
      expect(unwrap(await client.operations.show(p.id, {}, first.cursors[0])).events).toEqual(
        first.events.slice(1),
      );
      expect((await client.operations.show(p.id, {}, first.cursor + 'x')).problem?.reason).toBe(
        'cursor',
      );
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
      try {
        expect((await client.operations.show(p.id, {}, first.cursor)).problem?.reason).toBe(
          'expired-cursor',
        );
      } finally {
        clock.mockRestore();
      }
      expect((await client.operations.recover(p.id)).problem?.reason).toBe('already-finished');
      expect(
        (await client.operations.plan({ command: 'storage reconcile' }, { requestId: p.id })).exit,
      ).toBe(6);
      expect(readFileSync(join(home, 'receipts.sqlite')).length).toBeGreaterThan(0);
    } finally {
      client.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
});
