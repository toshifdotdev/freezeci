import type * as DashboardModule from '@freezeci/local/dashboard';
import type * as ChildProcess from 'node:child_process';
import type * as Fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterEach, it, expect, vi } from 'vitest';
import { foreground, ui } from '../../apps/cli/src/ui.ts';
import { installed, type Host } from '../../apps/cli/src/companion.ts';
import { openDashboard, openWelcome, type Review } from '@freezeci/local/dashboard';
import { sample } from './fixture.ts';

// Process and terminal doubles are confined to this file. No interactive file
// descriptor, actual service, installed host, native effect or launcher here.
// The installed binary and real foreground PTY run separately in the live gate.
const io = vi.hoisted(() => ({
  group: '100',
  fd2: '/dev/pts/7',
  readline: vi.fn(),
  launcher: { target: '', file: true, uid: 0, mode: 0o755 },
}));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof Fs>();
  return {
    ...real,
    realpathSync: (path: string) => {
      if (path === '/proc/self/fd/2') return io.fd2;
      if (path === '/proc/self/fd/0' || path === '/proc/self/fd/1') return '/dev/pts/7';
      if (path === '/opt/google/chrome/chrome') return io.launcher.target;
      return real.realpathSync(path);
    },
    lstatSync: (path: string) =>
      path === '/opt/google/chrome/chrome'
        ? { isFile: () => io.launcher.file, uid: io.launcher.uid, mode: io.launcher.mode }
        : real.lstatSync(path),
    readFileSync: (path: string, encoding: BufferEncoding) =>
      path === '/proc/self/stat'
        ? '9 (test) S 2 100 2 11 ' + io.group
        : real.readFileSync(path, encoding),
  };
});
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof ChildProcess>()),
  spawn: vi.fn(() => {
    throw Error('No launcher in this fixture');
  }),
}));
vi.mock('node:readline', () => ({ createInterface: io.readline }));
vi.mock('../../apps/cli/src/companion.ts', () => ({ installed: vi.fn() }));
vi.mock('@freezeci/local/dashboard', async (original) => ({
  ...(await original<typeof DashboardModule>()),
  openDashboard: vi.fn(),
  openWelcome: vi.fn(),
}));
const pick = ['--capture', randomUUID(), '--project', 'checkout'];
const setup = () => {
  const signals = new EventEmitter();
  const rl = Object.assign(new EventEmitter(), { close: vi.fn() });
  const lines: string[] = [];
  const tty = { isTTY: true };
  const local = Object.create(process, {
    stdin: { value: tty },
    stdout: { value: tty },
    stderr: { value: { isTTY: true, write: (s: string) => lines.push(s) } },
    on: { value: signals.on.bind(signals) },
    off: { value: signals.off.bind(signals) },
  });
  vi.stubGlobal('process', local);
  io.readline.mockReturnValue(rl);
  const tab = randomUUID();
  const host: Host = {
    origin: 'http://127.0.0.1:41732',
    issue: vi.fn(() => 'synthetic'),
    revoke: vi.fn(),
    ids: vi.fn(() => [tab]),
    all: vi.fn(),
    close: vi.fn(async () => {}),
  };
  const load = vi.fn(async () => host);
  const fixture = sample();
  vi.mocked(installed).mockReturnValue(load);
  vi.mocked(openDashboard).mockResolvedValue(fixture.api);
  const send = (s: string) => rl.emit('line', s);
  const free = () => {
    expect(signals.eventNames()).toEqual([]);
  };
  return { signals, host, tab, load, lines, rl, tty, send, free, fixture };
};
afterEach(() => {
  Object.assign(io.launcher, { target: '', file: true, uid: 0, mode: 0o755 });
  io.group = '100';
  io.fd2 = '/dev/pts/7';
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
it('Q1 and Q3 reject unsafe startup and missing foreground authority before any companion or native access', async () => {
  const { tty, free } = setup();
  const help = await ui(['--help']);
  expect(help.exit).toBe(0);
  expect(help.stdout).toBe('');
  for (const args of [
    ['--project-history'],
    ['--organize'],
    [...pick, '--organize'],
    ['--machine-summary'],
    [...pick, '--machine-summary'],
    ['--home', 'test'],
    ['--root', '../outside'],
    ['--root', '/absolute'],
    ['--root', '.', '--project-history'],
    ['--root', '.', '--home', 'test'],
    [...pick, '--root', '.'],
    ['--capture', randomUUID()],
    ['--project', 'reservation'],
    ['--home'],
    ['--project', 'invalid', '--capture', randomUUID()],
    ['--project', 'checkout', '--capture', 'latest'],
    [...pick, '--open', '--open'],
    [...pick, '--project', 'checkout'],
    [...pick, '--port', '0'],
    [...pick, '--code', 'never-echo'],
    [...pick, '--home', 'never-echo\n'],
    [...pick, '--approve', 'true'],
    [...pick, '--home', '--open'],
    [...pick, '--host', '0.0.0.0'],
  ])
    expect(await ui(args)).toEqual({ ...help, exit: 2 });
  tty.isTTY = false;
  for (const args of [
    [],
    ['--root', '.'],
    pick,
    [...pick, '--open', '--port', '4747', '--home', 'test'],
  ]) {
    expect(await ui(args)).toEqual({
      exit: 2,
      stdout: '',
      stderr: 'Use a trusted foreground terminal for pairing and every decision.',
    });
  }
  tty.isTTY = true;
  expect(foreground()).toBe(true);
  io.fd2 = '/dev/pts/9';
  expect(foreground()).toBe(false);
  io.fd2 = '/dev/pts/7';
  io.group = '101';
  expect(foreground()).toBe(false);
  expect(installed).not.toHaveBeenCalled();
  expect(openDashboard).not.toHaveBeenCalled();
  expect(openWelcome).not.toHaveBeenCalled();
  free();
});
it('opens only setup authority for bare launch or an explicitly selected directory', async () => {
  const { lines, send, free, host, fixture } = setup();
  vi.mocked(openWelcome).mockResolvedValue(fixture.api);
  for (const root of [undefined, '.', 'apps/checkout']) {
    vi.mocked(host.issue).mockClear();
    lines.length = 0;
    const job = ui(root ? ['--root', root] : []);
    try {
      await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
      expect(openWelcome).toHaveBeenLastCalledWith(root, expect.any(Function));
      expect(lines.join('')).toContain(root ? 'static declarations' : 'no workspace selected');
      expect(openDashboard).not.toHaveBeenCalled();
    } finally {
      send('stop');
      expect((await job).exit).toBe(0);
      free();
    }
  }
});
it('Q5 holds one terminal question, clears aborted decisions, distinguishes commands and closes the one synthetic session', async () => {
  const { lines, send, free, tab, rl, host, signals } = setup();
  const job = ui([
    ...pick,
    '--port',
    '4747',
    '--open',
    '--project-history',
    '--machine-summary',
    '--organize',
  ]);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    expect(lines.join('')).toContain('Open the displayed local address manually.');
    expect(spawn).not.toHaveBeenCalled();
    expect(io.readline).toHaveBeenCalledWith(
      expect.objectContaining({ terminal: true, historySize: 0 }),
    );
    const [options, answer, active] = vi.mocked(openDashboard).mock.calls[0]!;
    expect(options).toMatchObject({ history: true, machineSummary: true, organize: true });
    expect(lines.join('')).toContain('No live daemon inspection');
    expect(active()).toBe(true);
    const ctrl = new AbortController();
    const reference = '0123456789ab';
    const ask = (effect: Review['effect']) =>
      answer(
        {
          actor: 'fixture',
          trust: 'fixture',
          scope: 'fixture',
          schema: 'freezeci.web-decision/1',
          native: null,
          instant: Date.now(),
          plan: randomUUID(),
          submission: randomUUID(),
          resources: [pick[1]!],
          recipient: 'selected-local-library',
          owner: {
            home: 'fixture',
            target: pick[1]!,
            project: '31cf5c24-4121-4d8a-9e63-c9a0f314c066',
            principal: randomUUID(),
            library: randomUUID(),
            machine: 'synthetic',
            revision: 'synthetic',
            epoch: 1,
            generation: 1,
          },
          project: 'checkout',
          reference,
          digest: reference + '0'.repeat(52),
          operation: randomUUID(),
          session: tab,
          effect,
          expires: Date.now() + 60000,
          subject:
            effect === 'pin'
              ? null
              : {
                  id: randomUUID(),
                  digest: 'fixture',
                  phase: 'queued',
                  sequence: 0,
                  expires: Date.now() + 60000,
                  disposition: effect === 'cancel' ? null : 'absent',
                },
        },
        ctrl.signal,
      );
    const first = ask('pin');
    expect(await ask('cancel')).toBe(false);
    send('approve 000000000000');
    send('sessions');
    send('memory');
    expect(lines.join('')).toContain('Check the exact decision reference.');
    expect(lines.join('')).toContain('Sessions ' + tab);
    send('deny ' + reference);
    expect(await first).toBe(false);
    send('approve ' + reference);
    expect(lines.at(-1)).toContain('Commands');
    const next = ask('cancel');
    send('approve ' + reference);
    expect(await next).toBe(true);
    const last = ask('reconcile');
    ctrl.abort();
    expect(await last).toBe(false);
    expect(await ask('pin')).toBe(false);
    send('pair');
    expect(host.issue).toHaveBeenCalledTimes(2);
    send('revoke ' + randomUUID());
    send('revoke ' + tab);
    expect(host.revoke).toHaveBeenCalledExactlyOnceWith(tab);
    send('revoke all');
    expect(host.all).toHaveBeenCalledOnce();
    send('stop');
    expect((await job).exit).toBe(0);
    expect(active()).toBe(false);
    expect(rl.close).toHaveBeenCalledOnce();
    expect(host.close).toHaveBeenCalledOnce();
    free();
  } finally {
    signals.emit('SIGTERM');
    await job;
  }
});
it('Q1 fails closed on an unavailable companion and cleans the opened native port on listener failure', async () => {
  const { free, fixture, load, lines } = setup();
  vi.mocked(installed).mockImplementationOnce(() => {
    throw Error('hidden error');
  });
  expect(await ui(pick)).toMatchObject({
    exit: 5,
    stderr: expect.stringContaining('Install the verified matching'),
  });
  expect(openDashboard).not.toHaveBeenCalled();
  free();
  load.mockRejectedValueOnce(new Error('hidden error'));
  const failed = await ui(pick);
  expect(failed).toMatchObject({
    exit: 5,
    stderr: expect.stringContaining('Local service unavailable'),
  });
  expect(failed.stderr).not.toContain('hidden error');
  expect(fixture.tally().closed).toBe(true);
  expect(lines).toEqual([]);
  free();
});
it('Q3 discards oversized terminal input, reports a failed shutdown and releases signal listeners', async () => {
  const { host, free, send, signals } = setup();
  vi.mocked(host.close).mockRejectedValueOnce(new Error('hidden error'));
  const job = ui(pick);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    send('x'.repeat(81));
    expect(await job).toMatchObject({
      exit: 5,
      stderr: 'Shutdown incomplete. Inspect retained operation records before continuing.',
    });
    expect(host.all).toHaveBeenCalledOnce();
    expect(host.close).toHaveBeenCalledOnce();
    free();
  } finally {
    signals.emit('SIGTERM');
    await job;
  }
});

it('Q3 revokes terminal authority during awaited startup, code issuance, input and idle monitoring', async () => {
  for (const phase of ['opening', 'binding', 'issuing', 'command', 'idle', 'handler'] as const) {
    const { tty, signals, host, load, fixture, free, lines, rl, send } = setup();
    if (phase === 'opening')
      vi.mocked(openDashboard).mockImplementationOnce(async () => {
        signals.emit('SIGHUP');
        return fixture.api;
      });
    if (phase === 'binding')
      load.mockImplementationOnce(async () => {
        tty.isTTY = false;
        return host;
      });
    if (phase === 'issuing')
      vi.mocked(host.issue).mockImplementationOnce(() => {
        tty.isTTY = false;
        return 'discarded-code';
      });
    const job = ui([...pick, '--open']);
    try {
      if (phase === 'command' || phase === 'idle' || phase === 'handler') {
        await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
        if (phase === 'handler') {
          vi.mocked(host.ids).mockImplementationOnce(() => {
            throw Error('private error');
          });
          send('sessions');
        } else {
          tty.isTTY = false;
          if (phase === 'command') send('pair');
        }
        await vi.waitFor(() => expect(host.close).toHaveBeenCalledOnce(), { timeout: 2000 });
      }
      await vi.waitFor(() => expect(signals.eventNames()).toEqual([]), { timeout: 2000 });
      expect(await job).toEqual({
        exit: 0,
        stdout: '',
        stderr: 'Local service closed. Re-pair to inspect retained operation records.',
      });
      expect(lines.join('')).not.toMatch(/discarded-code|private error/);
      if (phase === 'opening' || phase === 'binding') {
        expect(lines).toEqual([]);
        expect(load).toHaveBeenCalledTimes(phase === 'opening' ? 0 : 1);
        expect(fixture.tally().closed).toBe(phase === 'opening');
        expect(host.issue).not.toHaveBeenCalled();
      } else {
        expect(host.issue).toHaveBeenCalledOnce();
        expect(host.all).toHaveBeenCalledOnce();
        expect(rl.close).toHaveBeenCalledOnce();
      }
      expect(host.close).toHaveBeenCalledTimes(phase === 'opening' ? 0 : 1);
      free();
    } finally {
      signals.emit('SIGTERM');
      await job;
      vi.unstubAllGlobals();
    }
  }
});
it('Q1 refuses unsafe browser launchers and passes only the loopback origin to the isolated launcher', async () => {
  const path = '/opt/google/chrome/chrome';
  const trusted = { target: path, file: true, uid: 0, mode: 0o755 };
  const origin = 'http://127.0.0.1:41732';
  for (const test of ['external', 'symlink', 'directory', 'owner', 'group', 'world', 'valid']) {
    const { host, signals, free, lines, send } = setup();
    Object.assign(io.launcher, trusted);
    if (test === 'external') Object.assign(host, { origin: 'http://192.0.2.1:4747' });
    if (test === 'symlink') io.launcher.target = '/untrusted';
    if (test === 'directory') io.launcher.file = false;
    if (test === 'owner') io.launcher.uid = 1000;
    if (test === 'group') io.launcher.mode = 0o775;
    if (test === 'world') io.launcher.mode = 0o757;
    const proc = Object.assign(new EventEmitter(), { unref: vi.fn() });
    if (test === 'valid')
      vi.mocked(spawn).mockReturnValueOnce(proc as unknown as ReturnType<typeof spawn>);
    const job = ui([...pick, '--open']);
    try {
      await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
      if (test === 'valid') {
        expect(spawn).toHaveBeenCalledOnce();
        const [file, args, options] = vi.mocked(spawn).mock.calls[0]! as unknown as [
          string,
          readonly string[],
          ChildProcess.SpawnOptions,
        ];
        expect(file).toBe(path);
        expect(args).toEqual(['--incognito', '--disable-extensions', origin]);
        expect(options).toMatchObject({ shell: false, stdio: 'ignore', detached: true });
        expect(Object.keys(options!.env!).sort()).toEqual([
          'DISPLAY',
          'HOME',
          'PATH',
          'WAYLAND_DISPLAY',
          'XDG_RUNTIME_DIR',
        ]);
        expect(options!.env!.PATH).toBe('/usr/bin:/bin');
        expect(proc.unref).toHaveBeenCalledOnce();
        expect(lines.join('')).not.toContain('manually');
        proc.emit('error', Error('private error'));
      } else expect(spawn).not.toHaveBeenCalled();
      expect(lines.join('')).toContain('Open the displayed local address manually.');
      expect(lines.join('')).not.toContain('private error');
      send('stop');
      expect((await job).exit).toBe(0);
      expect(host.close).toHaveBeenCalledOnce();
      free();
    } finally {
      signals.emit('SIGTERM');
      await job;
      vi.unstubAllGlobals();
    }
  }
});
