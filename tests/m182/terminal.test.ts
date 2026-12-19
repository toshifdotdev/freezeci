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
    timing: vi.fn(() => [3, 5500, 3000, 1500, 500]),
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
    ['--review-runs'],
    [...pick, '--project-history', '--export-mode', 'full'],
    [
      ...pick,
      '--export-recipient',
      'age1' + 'q'.repeat(58),
      '--export-mode',
      'full',
      '--export-file',
      'handoff.freezeci',
    ],
    [
      ...pick,
      '--project-history',
      '--export-recipient',
      'age1' + 'q'.repeat(58),
      '--export-mode',
      'full',
      '--export-file',
      '../escape.freezeci',
    ],
    [...pick, '--project-history', '--review-runs'],
    [...pick, '--project-history', '--working-copies', '--review-logs'],
    ['--review-checkpoints'],
    ['--review-application'],
    ['--manage-copies'],
    [...pick, '--project-history', '--manage-copies'],
    ['--review-restore'],
    [...pick, '--project-history', '--review-restore'],
    ['--review-database'],
    [...pick, '--project-history', '--working-copies', '--edit-database'],
    ['--review-facts'],
    [...pick, '--project-history', '--review-facts'],
    ['--working-copies'],
    [...pick, '--working-copies'],
    [
      ...pick,
      '--project-history',
      '--export-mode',
      'field',
      '--export-file',
      'row.freezeci',
      '--export-recipient',
      'age1' + 'q'.repeat(58),
    ],
    ['--storage-summary'],
    [...pick, '--storage-summary'],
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
    '--storage-summary',
    '--machine-summary',
    '--working-copies',
    '--review-restore',
    '--manage-copies',
    '--review-application',
    '--review-logs',
    '--review-runs',
    '--export-mode',
    'database-only',
    '--export-recipient',
    'age1' + 'q'.repeat(58),
    '--export-file',
    'handoff.freezeci',
    '--review-checkpoints',
    '--review-facts',
    '--review-database',
    '--edit-database',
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
    expect(options).toMatchObject({
      history: true,
      outgoing: {
        command: 'exchange export',
        target: pick[1],
        selection: 'database-only',
        recipient: 'age1' + 'q'.repeat(58),
        file: 'handoff.freezeci',
      },
      machineSummary: true,
      workingCopies: true,
      reviewFacts: true,
      reviewDatabase: true,
      editDatabase: true,
      reviewRestore: true,
      manageCopies: true,
      organize: true,
    });
    expect(lines.join('')).toContain('No live daemon inspection');
    expect(active()).toBe(true);
    const ctrl = new AbortController();
    const reference = '0123456789ab';
    const ask = (effect: Review['effect']) => answer(question(tab, reference, effect), ctrl.signal);
    const first = ask('pin');
    expect(await ask('cancel')).toBe(false);
    send('approve 000000000000');
    send('sessions');
    send('memory');
    send('timing');
    expect(host.timing).not.toHaveBeenCalled();
    expect(lines.join('')).toContain('Check the exact decision reference.');
    expect(lines.join('')).toContain('Sessions ' + tab);
    send('deny ' + reference);
    expect(await first).toBe(false);
    send('timing');
    expect(host.timing).toHaveBeenCalledOnce();
    expect(lines.at(-1)).toContain('Overview timing v1 host 3 5500 3000 1500 500');
    vi.mocked(host.timing).mockReturnValueOnce([]);
    send('timing off');
    expect(host.timing).toHaveBeenLastCalledWith(false);
    expect(lines.at(-1)).toContain('Overview timing v1 host off');
    send('timing on');
    expect(host.timing).toHaveBeenLastCalledWith(true);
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
function question(tab: string, reference: string, effect: Review['effect']): Review {
  return {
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
      effect !== 'cancel' && effect !== 'reconcile'
        ? null
        : {
            id: randomUUID(),
            digest: 'fixture',
            phase: 'queued',
            sequence: 0,
            expires: Date.now() + 60000,
            disposition: effect === 'cancel' ? null : 'absent',
          },
  };
}

it('distinguishes local writes, disclosures and temporary runs before the terminal answers', async () => {
  const { lines, send, tab, host, signals, fixture } = setup();
  const job = ui([...pick, '--project-history', '--working-copies']);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    const [, answer] = vi.mocked(openDashboard).mock.calls[0]!;
    const target = randomUUID();
    const copy = { copy: target, generation: 2, revision: 1 };
    const source = { ...copy, capture: pick[1]! };
    const effectDetails = {
      source,
      network: 'private loopback only',
      effects: ['inspect'],
      recovery: 'Check receipt',
      destination: null,
    };
    const review = async (
      effect: Review['effect'],
      details: Partial<Review>,
      ...required: string[]
    ) => {
      const reference = randomUUID().replaceAll('-', '').slice(0, 12);
      const decision = { ...question(tab, reference, effect), ...details };
      const offset = lines.length;
      const pending = answer(decision, new AbortController().signal);
      const display = lines.slice(offset).join('');
      send('deny ' + reference);
      expect(await pending).toBe(false);
      for (const phrase of [
        effect,
        decision.operation,
        tab,
        decision.digest,
        'Type approve ' + reference,
        ...required,
      ])
        expect(display).toContain(phrase);
    };
    await review(
      'restore-full',
      {
        restore: {
          mode: 'full',
          copy: target,
          generation: 1,
          manifest: 'a'.repeat(64),
          signer: 'b'.repeat(64),
          peakBytes: 1073741824,
          storage: 'dedicated-plaintext-docker-volume',
          network: 'loopback-only-private-namespace',
          services: ['postgres', 'application'],
          resources: {},
          warnings: [],
          effect: 'persist-until-explicit-removal',
          compensation: 'unpublished-resources-only',
          original: 'immutable',
          idleMinutes: 0,
        },
      },
      'persistent plaintext volume',
      'No edits to the original',
      target,
      '1073741824',
    );
    await review(
      'facts',
      {
        facts: {
          ...copy,
          verification: 'verify live copy',
          inspection: 'local check',
          disclosure: 'one row',
          table: 'orders',
          limit: 1,
          fields: ['status'],
        },
      },
      'requesting paired tab',
      'No edits or exports',
      target,
      'orders',
    );
    await review(
      'db query',
      {
        database: {
          ...copy,
          table: 'orders',
          fields: ['status'],
          filter: null,
          order: 'asc',
          offset: 0,
          limit: 1,
          continuation: null,
        },
      },
      'One read, no export',
      'Review projection and filter',
      target,
      'status',
    );
    await review(
      'db reconcile',
      {
        mutation: {
          ...copy,
          action: 'db reconcile',
          source,
          edit: null,
          pending: randomUUID(),
          effects: ['fence'],
          window: 'Recovery only. No DML replay.',
        },
      },
      'Never modify the signed original',
      'never a reusable ticket',
      'No DML replay',
      target,
    );
    await review(
      'rerun',
      {
        run: {
          ...effectDetails,
          historySeal: null,
          request: { command: 'rerun', target, from: 'captured', browser: 'chromium' },
          profile: 'synthetic',
          scope: 'Pinned test',
        },
      },
      'Destination temporary synthetic working copy',
      'Review the source, disclosure and effects',
      'captured',
      target,
    );
    for (const effect of ['finding list', 'finding record'] as const) {
      await review(
        effect,
        {
          run: {
            ...effectDetails,
            historySeal: 'c'.repeat(64),
            profile: 'synthetic',
            request:
              effect === 'finding list'
                ? { command: effect, target }
                : {
                    command: effect,
                    target,
                    experiment: randomUUID(),
                    counterevidence: null,
                    observation: 'matching-failure',
                    hypothesis: 'unresolved',
                    review: 'open',
                  },
            scope: 'Local observation',
          },
        },
        effect === 'finding list' ? 'only this paired tab' : 'local signed history',
        target,
        'c'.repeat(64),
      );
    }
    await review(
      'env remove',
      {
        environment: {
          ...copy,
          action: 'env remove',
          mode: 'full',
          previous: 'stopped',
          dirty: true,
          effect: 'remove',
          network: 'loopback-only-private-namespace',
          original: 'immutable',
          storage: 'dedicated-plaintext-docker-volume',
          diskBytes: 1024,
          peakBytes: 2048,
          services: ['postgres'],
          compensation: 'none',
          manifest: 'a'.repeat(64),
          impact: 'May permanently discard the selected local volume and working changes.',
        },
      },
      'selected local working copy only',
      'generation, resource ownership and loss',
      'permanently discard',
      target,
    );
    const disclosure = { approval: 'One encrypted local archive', restoration: 'database-only' };
    await review(
      'exchange export',
      { disclosure },
      'Delivery and decryption remain unverified',
      'No recall after disclosure',
      'database-only',
    );
    await review(
      'organize',
      { change: { kind: 'delete-view', name: 'Test cases', revision: 'b'.repeat(64) } },
      'encrypted change in local receipts',
      'Test cases',
    );
    for (const action of ['app logs', 'app inspect'] as const)
      await review(
        action,
        {
          application: {
            ...effectDetails,
            action,
            request: { command: action, target },
            build: null,
            disclosure: 'No daemon output',
            impact: 'Read-only inspection',
          },
        },
        action === 'app logs' ? 'one use' : 'selected synthetic project',
        'Review the exact source',
        target,
      );
    for (const action of ['checkpoint verify', 'checkpoint compare'] as const)
      await review(
        action,
        {
          checkpoint: {
            ...effectDetails,
            request:
              action === 'checkpoint compare'
                ? { command: action, target, other: randomUUID() }
                : { command: action, target },
            other: null,
            dependents: [],
            notice: 'Only approved committed rows',
          },
        },
        action === 'checkpoint compare' ? 'Send the selection below once' : 'plaintext database',
        'Original evidence stays read-only',
        target,
      );
    expect(fixture.requests).toEqual([]);
  } finally {
    signals.emit('SIGTERM');
    await job;
  }
});

it('shows exactly which queued action or in-progress import an operator would cancel', async () => {
  const { lines, send, tab, host, signals, fixture } = setup();
  const job = ui([...pick, '--project-history', '--working-copies']);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    const [, answer] = vi.mocked(openDashboard).mock.calls[0]!;
    const binding = 'a'.repeat(64);
    type Subject = NonNullable<Review['subject']>;
    const cases: [Partial<Subject>, string][] = [
      [{ exportAction: true, exportBinding: binding }, 'Signed disposition still queued'],
      [{ databaseAction: 'db edit' }, 'Selected database operation · db edit'],
      [{ applicationAction: 'app logs' }, 'Selected application operation · app logs'],
      [{ runAction: 'rerun' }, 'Selected experiment operation · rerun'],
      [
        { checkpointAction: 'checkpoint create' },
        'Selected checkpoint operation · checkpoint create',
      ],
    ];
    const destination = {
      command: 'restore',
      copy: randomUUID(),
      generation: 1,
      mode: 'full' as const,
      plan: binding,
      manifest: binding,
    };
    cases.push([
      { phase: 'started', sequence: 1, restore: destination },
      'The importer owns cleanup',
    ]);
    for (const [patch, message] of cases) {
      const ref = randomUUID().replaceAll('-', '').slice(0, 12);
      const decision = question(tab, ref, 'cancel');
      const subject = { ...decision.subject!, ...patch };
      const offset = lines.length;
      const pending = answer({ ...decision, subject }, new AbortController().signal);
      const display = lines.slice(offset).join('');
      send('deny ' + ref);
      expect(await pending).toBe(false);
      expect(display).toContain(message);
      expect(display).toContain(subject.id);
      if (subject.exportAction) expect(display).toContain(binding);
      if (subject.restore) {
        expect(display).toContain(destination.copy);
        expect(display).not.toContain('before it starts');
      } else expect(display).toContain('Stop only the queued operation');
    }
    expect(fixture.requests).toEqual([]);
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

it('rejects unsafe limit drafts and previews only exact terminal integers for the selected library', async () => {
  const { host, send, signals, free } = setup();
  const review = vi.fn(async () => ({ exit: 0, stderr: '', stdout: 'plan' }));
  const job = ui([...pick, '--project-history', '--storage-summary', '--home', 'selected'], review);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    send('review limits 10000000000 5 7 80 95 --apply');
    send('review limits 9007199254740992 536870912 7 80 95');
    send('review limits 10000000000 536870912 7 95 95');
    send('review limits 10000000000 536870912 7 75 95 --home');
    expect(host.all).not.toHaveBeenCalled();
    send('review limits 10000000000 536870912 7 75 95');
    expect((await job).stdout).toBe('plan');
    expect(review).toHaveBeenCalledExactlyOnceWith([
      'storage',
      'limits',
      '10000000000',
      '536870912',
      '7',
      '75',
      '95',
      '--home',
      'selected',
    ]);
    free();
  } finally {
    signals.emit('SIGTERM');
    await job;
  }
});

it.each(['field', 'support'] as const)(
  'keeps the %s selection and proof out of command arguments',
  async (kind) => {
    const { host, send, fixture, signals, free } = setup();
    const recipient = 'age1' + 'q'.repeat(58);
    const base = {
      command: 'exchange report' as const,
      request: randomUUID(),
      target: pick[1]!,
      recipient,
      file: 'help.freezeci',
      checkedAt: Date.now(),
      proof: 'b'.repeat(128),
    };
    const receipt =
      kind === 'field'
        ? {
            ...base,
            kind,
            fields: { table: 'orders' as const, field: 'status' as const, value: 'pending' },
          }
        : {
            ...base,
            kind,
            fields: {
              health: 'ready' as const,
              operations: null,
              availableMiB: null,
              copiesNeedingAttention: null,
            },
          };
    fixture.api.support = {
      mode: kind,
      preview: vi.fn(),
      take: (code) => (code === 'fa1234567890' ? receipt : undefined),
    };
    const review = vi.fn(async () => ({ exit: 0, stderr: '', stdout: 'ok' }));
    const job = ui(
      [
        ...pick,
        '--home',
        'selected',
        '--project-history',
        ...(kind === 'field' ? ['--working-copies', '--review-database'] : []),
        '--export-mode',
        kind,
        '--export-file',
        receipt.file,
        '--export-recipient',
        recipient,
      ],
      review,
    );
    try {
      await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
      send('review ' + (kind === 'field' ? 'support' : 'field') + ' fa1234567890 --apply');
      send('review ' + kind + ' fa1234567891 --apply');
      expect(host.all).not.toHaveBeenCalled();
      send('review ' + kind + ' fa1234567890 --apply');
      expect((await job).exit).toBe(0);
      expect(review).toHaveBeenCalledExactlyOnceWith(
        [
          'exchange',
          'report',
          pick[1],
          '--home',
          'selected',
          '--kind',
          kind,
          '--request-id',
          receipt.request,
          '--apply',
        ],
        receipt,
      );
      free();
    } finally {
      signals.emit('SIGTERM');
      await job;
    }
  },
);

it('allows a pinned limit review but never hands a pinned or pending capture to cleanup', async () => {
  for (const [reason, limits] of [
    ['pinned', true],
    ['pinned', false],
    ['pending', false],
    ['hold', true],
  ] as const) {
    const { host, send, fixture, signals, free } = setup();
    const state = await fixture.api.check();
    fixture.api.check = async () => ({ ...state, reason });
    const review = vi.fn(async () => ({ exit: 0, stdout: 'reviewed', stderr: '' }));
    const job = ui(
      [...pick, '--home', 'selected', '--project-history', '--storage-summary'],
      review,
    );
    try {
      await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
      send(limits ? 'review limits 10000000000 536870912 7 75 95' : 'review cleanup');
      const result = await job;
      if (limits && reason === 'pinned') {
        expect(result.stdout).toBe('reviewed');
        expect(review).toHaveBeenCalledExactlyOnceWith([
          'storage',
          'limits',
          '10000000000',
          '536870912',
          '7',
          '75',
          '95',
          '--home',
          'selected',
        ]);
      } else {
        expect(result.exit).toBe(5);
        expect(result.stderr).toContain('Check pins and unfinished operations');
        expect(review).not.toHaveBeenCalled();
      }
      expect(host.close).toHaveBeenCalledOnce();
      expect(fixture.requests).toEqual([]);
      free();
    } finally {
      signals.emit('SIGTERM');
      await job;
      vi.unstubAllGlobals();
    }
  }
});

it('hands only the enrolled capture to a fresh terminal review after a clean drain', async () => {
  const { host, send, free, signals } = setup();
  const review = vi.fn<NonNullable<Parameters<typeof ui>[1]>>(async () => {
    expect(host.all).toHaveBeenCalled();
    expect(host.close).toHaveBeenCalledOnce();
    free();
    return { exit: 0, stdout: 'preview', stderr: '' };
  });
  const job = ui([...pick, '--home', 'selected', '--project-history', '--storage-summary'], review);
  try {
    await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
    send('review cleanup another --apply');
    send('review import sample.freezeci');
    expect(host.all).not.toHaveBeenCalled();
    send('review cleanup');
    expect(await job).toMatchObject({ stdout: 'preview' });
    expect(review).toHaveBeenCalledExactlyOnceWith([
      'storage',
      'sweep',
      pick[1],
      '--home',
      'selected',
    ]);
  } finally {
    signals.emit('SIGTERM');
    await job;
  }
});

it('rejects import paths and cancels the handoff on shutdown failure, extra input or interruption', async () => {
  for (const fault of ['close', 'signal', 'buffer', 'none']) {
    const { host, send, free, signals, fixture } = setup();
    vi.mocked(openWelcome).mockResolvedValueOnce(fixture.api);
    if (fault === 'close') vi.mocked(host.close).mockRejectedValueOnce(Error('private'));
    const review = vi.fn<NonNullable<Parameters<typeof ui>[1]>>(async () => ({
      exit: 0,
      stdout: 'reviewed',
      stderr: '',
    }));
    const job = ui([], review);
    try {
      await vi.waitFor(() => expect(host.issue).toHaveBeenCalledOnce());
      send('review cleanup --apply');
      send('review import ../other.freezeci --apply');
      send('review import sample.freezeci --home');
      expect(host.all).not.toHaveBeenCalled();
      send('review import sample.freezeci --apply');
      if (fault === 'signal') signals.emit('SIGTERM');
      if (fault === 'buffer') send('approve');
      const result = await job;
      if (fault === 'none') {
        expect(review).toHaveBeenCalledExactlyOnceWith([
          'exchange',
          'adopt',
          'sample.freezeci',
          '--apply',
        ]);
        expect(result.stdout).toBe('reviewed');
      } else expect(review).not.toHaveBeenCalled();
      if (fault === 'close') expect(result.exit).toBe(5);
      free();
    } finally {
      signals.emit('SIGTERM');
      await job;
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
