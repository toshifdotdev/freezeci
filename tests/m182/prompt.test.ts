import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Local from '@freezeci/local';
import { openService, Rejection, success, failure } from '@freezeci/local';
import { Envelope, Notice, type Confirm, type Decision, type Change } from '@freezeci/contracts/v1';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { developer } from '../../apps/cli/src/developer.ts';

// Exercise the public command parser, selectors, display and exact decision callbacks.
// The in-memory service port only records decisions. No provider or native executor
// accepts these synthetic envelopes. Signed plans are verified in the storage suite.
const terminal = vi.hoisted(() => ({ open: vi.fn(), line: vi.fn() }));
vi.mock('@freezeci/local', async (load) => ({
  ...(await load<typeof Local>()),
  openService: terminal.open,
}));
vi.mock('node:readline/promises', () => ({ createInterface: terminal.line }));

const first = randomUUID(),
  target = randomUUID();
const revision = 'b'.repeat(40);
const version = '0.1.0-m1.8.2';
afterEach(() => {
  terminal.line.mockReset();
  terminal.open.mockReset();
});
function session() {
  const prompts: string[] = [],
    replies: string[] = [],
    errors: string[] = [],
    out: string[] = [];
  const decisions: boolean[] = [],
    actions: Change[] = [];
  const pages: string[] = [];
  const signals = new EventEmitter();
  const pause = vi.fn(),
    close = vi.fn(),
    lineClose = vi.fn();
  const question = async (prompt: string) => {
    prompts.push(prompt);
    const reply = replies.shift();
    if (reply === undefined) throw Error('unexpected prompt');
    return reply;
  };
  terminal.line.mockImplementation(() =>
    Object.assign(new EventEmitter(), { question, close: lineClose }),
  );
  const tty = { isTTY: true, columns: 120 };
  const processView = Object.create(process, {
    stdin: { value: { ...tty, pause } },
    stderr: { value: { ...tty, write: (s: string) => errors.push(s) } },
    stdout: { value: { ...tty, write: (s: string) => out.push(s) } },
    env: { value: { TERM: 'xterm', NO_COLOR: '1' } },
    once: { value: signals.once.bind(signals) },
    removeListener: { value: signals.removeListener.bind(signals) },
  });
  const state = { lost: '', idle: false, frame: false };
  const page =
    (kind: string) =>
    async ({ limit, cursor }: { limit: number; cursor?: string }) => {
      pages.push(kind + ' ' + limit + ' ' + (cursor ?? '-'));
      if (state.lost === kind && cursor === 'page2')
        return failure('list', randomUUID(), new Rejection('quota'));
      const id = cursor ? target : first;
      const item =
        kind === 'copies'
          ? {
              copy: id,
              generation: cursor ? 7 : 1,
              phase: 'running',
              mode: cursor ? 'full' : 'database-only',
            }
          : kind === 'checkpoints'
            ? { id, label: cursor ? 'second' : 'first', source: { generation: 7 } }
            : {
                id,
                project: cursor ? 'reservation' : 'checkout',
                test: 'synthetic',
                attempt: 1,
                status: 'failed',
              };
      return success('list', randomUUID(), { items: [item], next: cursor ? null : 'page2' });
    };
  const plan = async (action: Change, opt: { requestId: string }) => {
    actions.push(action);
    if (state.idle) {
      signals.emit('SIGINT');
      return failure(action.command, opt.requestId, new Rejection('idle'));
    }
    const created = Date.now();
    return success(
      action.command,
      opt.requestId,
      Envelope.parse({
        schema: 'freezeci.local-plan/1',
        id: opt.requestId,
        action,
        created,
        expires: created + 300000,
        principal: randomUUID(),
        library: randomUUID(),
        project: randomUUID(),
        owner: randomUUID(),
        scope: target,
        machine: '2'.repeat(64),
        home: '3'.repeat(64),
        head: '4'.repeat(64),
        epoch: 1,
        details:
          action.command === 'checkpoint show'
            ? { source: { id: target, label: 'second', source: { generation: 7 } } }
            : ['db edit', 'env reset'].includes(action.command)
              ? { source: { copy: target, generation: 7 } }
              : {},
        digest: '5'.repeat(64),
        signature: '6'.repeat(128),
      }),
      'preview',
    );
  };
  async function apply(p: Envelope, opt: { decide: Decision }) {
    decisions.push(await opt.decide(p));
    return failure(p.action.command, p.id, new Rejection('denied'));
  }
  async function* watch(id: string) {
    if (!state.frame) return;
    for (const sequence of [1, 2]) {
      const terminal = sequence === 2;
      const event = Notice.parse({
        schema: 'freezeci.progress/1',
        operation: id,
        stream: id,
        sequence,
        stage: terminal ? 'finished' : 'authorized',
        elapsedMs: sequence,
        terminal,
        result: terminal ? success('pin', id, {}, 'complete') : null,
      });
      yield { event, cursor: 'cursor-' + sequence };
    }
  }
  const service = {
    close,
    plan,
    apply,
    copies: page('copies'),
    checkpoints: page('checkpoints'),
    investigations: page('investigations'),
    watch,
  };
  terminal.open.mockReturnValue(service);
  async function invoke(args: string[], ...answers: string[]) {
    replies.push(...answers);
    vi.stubGlobal('process', processView);
    try {
      return await developer(args, version);
    } finally {
      vi.unstubAllGlobals();
    }
  }
  function verify() {
    expect(signals.eventNames()).toEqual([]);
    expect(replies).toEqual([]);
    expect(pause.mock.calls.length).toBe(prompts.length);
    expect(lineClose.mock.calls.length).toBe(prompts.length);
    expect(close.mock.calls.length).toBe(vi.mocked(openService).mock.calls.length);
  }
  return { service, invoke, verify, state, prompts, errors, out, decisions, actions, pages };
}

it('Q5 binds review text to the exact target, working generation, loss choice and destructive verb across pages', async () => {
  const { invoke, verify, actions, prompts, decisions, pages } = session();
  const reset = ['env', 'reset', target, '--apply'];
  const remove = [
    'db',
    'edit',
    target,
    '--change',
    'delete',
    '--key',
    '3',
    '--before',
    '1',
    '--confirm',
    'delete-one',
    '--apply',
  ];
  const typed = target + '@7';
  for (const [args, choice, expected, approve] of [
    [reset, ['2', typed], typed + ' discard', false],
    [reset, ['2', typed + ' discard'], typed + ' discard', true],
    [reset, ['1', typed], typed, true],
    [remove, [typed], typed + ' delete', false],
    [remove, [typed + ' delete'], typed + ' delete', true],
    [['env', 'stop', 'full', '--apply'], [target + '@6'], typed, false],
    [['env', 'stop', target, '--apply'], [typed], typed, true],
    [['checkpoint', 'show', 'second', '--apply'], [typed], target, false],
    [['checkpoint', 'show', 'second', '--apply'], [target], target, true],
    [['pin', 'reservation', '--apply'], [target], target, true],
    [
      ['capture', 'run', '--revision', revision, '--shard', 'runner', '--apply'],
      ['2', 'reservation'],
      'reservation',
      true,
    ],
  ] as const) {
    const r = await invoke([...args], ...choice);
    expect(r.exit).toBe(3);
    expect(prompts.at(-1)).toContain('Type ' + expected + ' to approve');
    expect(decisions.at(-1)).toBe(approve);
  }
  expect(decisions).toHaveLength(11);
  expect(actions.slice(0, 3)).toEqual(
    ['discard', 'discard', 'safety'].map((loss) => ({
      command: 'env reset',
      target,
      source: 'original',
      loss,
    })),
  );
  expect(actions[3]).toEqual({
    command: 'db edit',
    target,
    edit: { kind: 'delete', key: 3, before: 1, confirm: 'delete-one' },
  });
  expect(actions[5]).toEqual({ command: 'env stop', target, generation: 7 });
  expect(actions[7]).toEqual({ command: 'checkpoint show', target });
  expect(actions[8]).toEqual(actions[7]);
  expect(actions[9]).toEqual({ command: 'pin', target });
  expect(actions[10]).toEqual({
    command: 'capture run',
    project: 'reservation',
    revision,
    retries: 1,
    shard: 'runner',
  });
  expect(pages).toEqual(
    [...Array<string>(7).fill('copies'), 'checkpoints', 'checkpoints', 'investigations'].flatMap(
      (k) => [k + ' 50 -', k + ' 50 page2'],
    ),
  );
  verify();
});
it('Q8 stops on missing target pages, a cancelled reset or a lost idle watch without granting an operation', async () => {
  const { invoke, verify, actions, state, decisions, prompts, pages } = session();
  for (const [source, verb] of [
    ['checkpoints', ['checkpoint', 'show']],
    ['copies', ['env', 'stop']],
    ['investigations', ['pin']],
  ] as const) {
    state.lost = source;
    const answer = await invoke([
      ...verb,
      source === 'investigations' ? 'checkout' : first,
      '--apply',
    ]);
    expect(pages.slice(-2)).toEqual([source + ' 50 -', source + ' 50 page2']);
    expect(answer.exit).toBe(4);
    expect(answer.stderr).toContain('FZ-STO / quota');
  }
  state.lost = '';
  expect(prompts).toEqual([]);
  expect((await invoke(['env', 'reset', target, '--apply'], '3')).exit).toBe(130);
  expect(actions).toEqual([]);
  expect((await invoke(['env', 'watch', target, '--non-interactive'])).exit).toBe(3);
  state.idle = true;
  expect((await invoke(['env', 'watch', target])).exit).toBe(130);
  expect(actions).toEqual([{ command: 'env idle-stop', target, generation: 7 }]);
  expect(decisions).toEqual([]);
  verify();
});
it('Q8 renders the same operation stream once per event and never appends a second terminal result', async () => {
  const { invoke, verify, state, out, errors } = session();
  const args = ['operation', 'watch', target];
  const empty = await invoke([...args, '--json']);
  expect(empty.exit).toBe(0);
  expect(JSON.parse(empty.stdout).data).toEqual({ events: [], cursor: null, terminal: false });
  state.frame = true;
  const history = await invoke([...args, '--json']);
  const { events, cursor, terminal } = JSON.parse(history.stdout).data;
  expect(terminal).toBe(true);
  expect(cursor).toBe('cursor-2');
  expect(events).toHaveLength(2);
  expect((await invoke([...args, '--events'])).exit).toBe(0);
  expect(out.map((line) => Notice.parse(JSON.parse(line)))).toEqual(
    events.map((e: Notice) => ({ ...e, cursor: 'cursor-' + e.sequence })),
  );
  expect(errors).toEqual([]);
  expect((await invoke(args)).exit).toBe(0);
  expect(errors).toHaveLength(2);
  expect(errors[0]).toContain('Authorized');
  expect(errors[1]).toContain('Finished');
  verify();
});
it('Q5 asks for the exact cancellation or revocation target and leaves previews and incomplete requests inert', async () => {
  const { invoke, verify, service, prompts } = session();
  const seen: string[] = [];
  function decision(name: string) {
    return async (id: string, options: { requestId: string; confirm: Confirm }) => {
      const approved = await options.confirm({
        action: name.split(' ')[1]!,
        target: id,
        operation: options.requestId,
        summary: 'synthetic',
        digest: '1'.repeat(64),
        expires: Date.now() + 300000,
      });
      seen.push(name + ' ' + id + ' ' + approved);
      return failure(name, options.requestId, new Rejection('denied'));
    };
  }
  Object.assign(service, {
    cancel: decision('operation cancel'),
    revoke: decision('automation revoke'),
  });
  for (const name of ['operation cancel', 'automation revoke']) {
    const args = [...name.split(' '), target];
    const preview = await invoke([...args, '--json']);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      status: 'preview',
      data: { target, action: name },
    });
    expect(seen).toEqual([]);
    expect((await invoke([...args, '--apply'], first)).exit).toBe(3);
    expect((await invoke([...args, '--apply'], target)).exit).toBe(3);
    expect(seen.splice(0)).toEqual([name + ' ' + target + ' false', name + ' ' + target + ' true']);
  }
  expect(prompts).toHaveLength(4);
  for (const tokens of [
    ['automation', 'enroll', '--apply'],
    ['operation', 'apply', '--plan-file', 'missing'],
  ]) {
    expect((await invoke([...tokens, '--ascii', '--no-color'])).exit).toBe(2);
  }
  expect(prompts).toHaveLength(4);
  verify();
});
it('Q5 keeps enrollment and one-use grants distinct and rejects crossed file approval before calling apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fz-plan-'));
  try {
    const { invoke, verify, service, prompts } = session();
    const path = join(dir, 'plan.json');
    const created = Date.now();
    const plan = Envelope.parse({
      schema: 'freezeci.local-plan/1',
      id: randomUUID(),
      action: {
        command: 'capture run',
        project: 'checkout',
        revision,
        retries: 1,
        shard: 'single',
      },
      created,
      expires: created + 300000,
      principal: randomUUID(),
      library: randomUUID(),
      project: randomUUID(),
      owner: randomUUID(),
      scope: target,
      machine: '2'.repeat(64),
      home: '3'.repeat(64),
      head: '4'.repeat(64),
      epoch: 1,
      details: {},
      digest: '5'.repeat(64),
      signature: '6'.repeat(128),
    });
    writeFileSync(path, JSON.stringify(plan), { mode: 0o600, flag: 'wx' });
    const grant = randomUUID();
    const attempts: string[] = [];
    const enroll = vi.fn(async (p: Envelope, owner: { confirm: Confirm; requestId: string }) => {
      expect(p).toEqual(plan);
      const ok = await owner.confirm({
        operation: owner.requestId,
        expires: p.expires,
        digest: p.digest,
        summary: 'one use',
        action: 'automation enroll',
        target: p.id,
      });
      attempts.push('enroll ' + ok);
      return failure('automation enroll', owner.requestId, new Rejection('denied'));
    });
    const apply = vi.fn(
      async (p: Envelope, opt: { decide?: Decision; grant?: string; requestId: string }) => {
        expect(p).toEqual(plan);
        expect(opt.requestId).toBe(p.id);
        if (opt.decide) {
          expect(opt.grant).toBeUndefined();
          attempts.push('decision ' + (await opt.decide(p)));
        } else {
          expect(opt.grant).toBe(grant);
          attempts.push('grant');
        }
        return failure(p.action.command, p.id, new Rejection('denied'));
      },
    );
    Object.assign(service, { apply, enroll });
    const file = ['--apply', '--plan-file', path];
    expect((await invoke(['automation', 'enroll', ...file], plan.id)).exit).toBe(3);
    const args = ['operation', 'apply', ...file, '--approve-plan'];
    expect((await invoke([...args, '0'.repeat(64)])).exit).toBe(6);
    expect((await invoke([...args, plan.digest, '--profile', 'reservation'])).exit).toBe(6);
    expect(apply.mock.calls.length).toBe(0);
    expect((await invoke([...args, plan.digest], 'checkout')).exit).toBe(3);
    expect(
      (
        await invoke([
          ...args,
          plan.digest,
          '--profile',
          'checkout',
          '--grant',
          grant,
          '--request-id',
          plan.id,
          '--non-interactive',
        ])
      ).exit,
    ).toBe(3);
    expect(attempts).toEqual(['enroll true', 'decision true', 'grant']);
    expect(prompts).toHaveLength(2);
    expect(enroll.mock.calls.length).toBe(1);
    expect(apply.mock.calls.length).toBe(2);
    verify();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
});
