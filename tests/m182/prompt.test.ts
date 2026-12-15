import type * as Local from '@freezeci/local';
import { openService, Rejection, success, failure } from '@freezeci/local';
import { Envelope, Notice, type Decision, type Change } from '@freezeci/contracts/v1';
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
  return { invoke, verify, state, prompts, errors, out, decisions, actions, pages };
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
