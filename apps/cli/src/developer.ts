import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  isStudy,
  Change,
  Notice,
  Id,
  Hash,
  type SelectedReport,
  type Response,
  type Confirm,
  type Decision,
} from '@freezeci/contracts/v1';
import {
  openService,
  success,
  failure,
  Rejection,
  type Call,
  type LocalOptions,
} from '@freezeci/local';
import { ask, pick, transport, parse, completion, invalid, type Input } from './interface.js';
import { display, review, help } from './display.js';

import { studyRequest } from './study.js';
function exact(v: string | undefined) {
  return !v ? invalid('missing-target') : Id.parse(v);
}
type Row = { id: string; label: string; name: string; generation?: number };
export async function choose(
  rows: Row[],
  key: string | undefined,
  interactive: boolean,
  signal: AbortSignal,
) {
  if (!interactive) exact(key);
  if (key) {
    const matches = rows.filter(
      (r) =>
        r.id === key ||
        (interactive &&
          (r.name === key || (/^[a-f0-9-]{6,35}$/.test(key) && r.id.startsWith(key)))),
    );
    if (matches.length > 1) invalid('ambiguous');
    return matches[0] ?? invalid('unavailable');
  }
  const i = await pick(
    rows.map((r) => r.label + '\n     ' + r.id),
    'Choose an exact target',
    signal,
  );
  return rows[i]!;
}
async function invoke(
  input: Input,
  call: Call & { signal: AbortSignal },
  version: string,
  support?: SelectedReport,
): Promise<Response> {
  const { cmd, args, has, v, number, interactive } = input;
  const id = call.requestId!,
    signal = call.signal;
  const ui = display(input, process.stderr);
  const settings: LocalOptions = {};
  if (has('home')) settings.home = v('home');
  if (has('provider')) settings.provider = v('provider') as NonNullable<LocalOptions['provider']>;
  const api = openService(settings);
  const confirm: Confirm = async (r) => {
    const token = r.action === 'storage init' ? 'initialize' : r.target;
    return (
      (await ask(
        ui.render(
          [
            r.action,
            'Target    ' + r.target,
            r.summary,
            'Review    ' + r.digest,
            'Expires   ' + new Date(r.expires).toISOString(),
          ].join('\n'),
        ) +
          '\nType ' +
          token +
          ' to approve >',
        signal,
      )) === token
    );
  };
  const decide: Decision = async (p) => {
    const action = p.action;
    const t = p.details.source as { generation?: number } | undefined;
    const token =
      isStudy(action.command) && 'target' in action
        ? action.target +
          (t?.generation ? '@' + t.generation : '') +
          (action.command === 'db edit' && action.edit.kind === 'delete'
            ? ' delete'
            : action.command === 'env reset' && action.loss === 'discard'
              ? ' discard'
              : '')
        : 'generation' in action
          ? action.target + '@' + action.generation
          : 'target' in action
            ? action.target
            : 'project' in action
              ? action.project
              : p.id;
    return (
      (await ask(ui.render(review(p) + '\nType ' + token + ' to approve >'), signal)) === token
    );
  };
  const owner = has('apply') ? { ...call, confirm } : call;
  const filters = {
    limit: number('limit', 12),
    ...(has('cursor') ? { cursor: v('cursor') } : {}),
    ...(has('profile') ? { project: v('profile') } : {}),
  };
  const planning = has('apply') ? { signal, requestId: id } : call;
  async function apply(plan: Awaited<ReturnType<typeof api.plan>>) {
    if (!plan.data || !has('apply')) return plan;
    return api.apply(plan.data, { ...call, decide });
  }
  async function target(env = false) {
    const key = args[0];
    if (!env && Id.safeParse(key).success) return { id: key!, generation: 0 };
    if (!interactive) exact(key);
    let cursor: string | null = null;
    const rows: Row[] = [];
    do {
      const filter: { limit: number; cursor?: string } = {
        limit: 50,
        ...(cursor ? { cursor } : {}),
      };
      if (env) {
        const page: Awaited<ReturnType<typeof api.copies>> = await api.copies(filter, { signal });
        if (!page.data) throw new Rejection(page.problem?.reason ?? 'unavailable');
        for (const x of page.data.items)
          rows.push({
            id: x.copy,
            label: x.phase + ' / ' + x.mode + ' / generation ' + x.generation,
            name: x.mode,
            generation: x.generation,
          });
        cursor = page.data.next;
      } else {
        const page: Awaited<ReturnType<typeof api.investigations>> = await api.investigations(
          filter,
          { signal },
        );
        if (!page.data) throw new Rejection(page.problem?.reason ?? 'unavailable');
        for (const x of page.data.items)
          rows.push({
            id: x.id,
            label: x.project + ' / ' + x.test + ' / attempt ' + x.attempt + ' / ' + x.status,
            name: x.project,
          });
        cursor = page.data.next;
      }
    } while (cursor);
    return choose(rows, key, interactive, signal);
  }
  async function route(): Promise<Response> {
    if (cmd === 'checkpoint list') return api.checkpoints(filters, call);
    if (cmd === 'env resources') return api.resources(filters, call);
    if (cmd === 'exchange identity') return api.identity(call);
    if (cmd === 'storage dependencies') return api.dependencies(exact(args[0]), call);
    if (cmd === 'storage retention') return api.retention(call);
    if (cmd === 'storage health') return api.diagnostics(call);
    if (cmd.startsWith('exchange ') || cmd === 'storage sweep' || cmd === 'storage recover') {
      if (support) {
        if (
          cmd !== 'exchange report' ||
          v('kind') !== support.kind ||
          id !== support.request ||
          exact(args[0]) !== support.target
        )
          invalid('denied');
        return apply(await api.plan(Change.parse(support), planning));
      }
      const request =
        cmd === 'exchange init'
          ? { command: cmd }
          : cmd === 'exchange trust' || cmd === 'exchange revoke'
            ? {
                command: cmd,
                project: exact(args[0]),
                role: v('role'),
                fingerprint: v('fingerprint'),
              }
            : cmd === 'exchange adopt'
              ? { command: cmd, file: args[0] }
              : cmd === 'exchange export' || cmd === 'exchange report'
                ? {
                    command: cmd,
                    target: exact(args[0]),
                    file: v('file'),
                    recipient: v('recipient'),
                    ...(cmd === 'exchange report' ? { kind: v('kind') } : { selection: v('mode') }),
                  }
                : { command: cmd, target: exact(args[0]) };
      return apply(await api.plan(Change.parse(request), planning));
    }
    if (isStudy(cmd)) {
      let key: string;
      if (cmd === 'env reconcile') key = exact(args[0]);
      else if (cmd.startsWith('checkpoint ') && cmd !== 'checkpoint create') {
        const rows: Row[] = [];
        let cursor: string | null = null;
        do {
          const page: Awaited<ReturnType<typeof api.checkpoints>> = await api.checkpoints(
            { limit: 50, ...(cursor ? { cursor } : {}) },
            { signal },
          );
          if (!page.data) throw new Rejection(page.problem?.reason ?? 'unavailable');
          for (const v of page.data.items)
            rows.push({
              name: v.label,
              id: v.id,
              label: v.label + ' / generation ' + v.source.generation,
            });
          cursor = page.data.next;
        } while (cursor);
        key = (await choose(rows, args[0], interactive, signal)).id;
      } else key = (await target(true)).id;
      if (cmd === 'env reset' && interactive && has('apply') && !has('loss')) {
        const choice = await pick(
          ['Save a safety checkpoint and reset', 'Discard changes and reset', 'Cancel'],
          'Reset replaces the active working volume',
          signal,
        );
        if (choice === 2) invalid('cancelled');
        const request = studyRequest(input, key);
        return apply(
          await api.plan(
            Change.parse({ ...request, loss: choice === 0 ? 'safety' : 'discard' }),
            planning,
          ),
        );
      }
      return apply(await api.plan(studyRequest(input, key), planning));
    }
    switch (cmd) {
      case 'help':
        return success(cmd, id, help(args.join(' ')));
      case 'version':
        return success(cmd, id, {
          version,
          protocols: ['freezeci.local/1', 'freezeci.progress/1', 'freezeci.local-plan/1'],
        });
      case 'completion':
        return success(cmd, id, completion(args[0]!));
      case 'storage init':
        return api.initialize(owner);
      case 'storage check':
        return api.health(call);
      case 'storage usage':
        return api.usage(call);
      case 'storage operations':
        return api.reservations(call);
      case 'trust list':
        return api.trust(call);
      case 'trust inspect':
        return api.signer(Hash.parse(args[0]), call);
      case 'trust recover':
        return api.recoverKeys(exact(args[0]), owner);
      case 'trust verify-backup':
        return api.backup(exact(args[0]), call);
      case 'operation list':
        return api.activity(filters, call);
      case 'operation show':
        return api.show(exact(args[0]), call, v('cursor'));
      case 'operation watch': {
        const key = exact(args[0]);
        let cursor = v('cursor');
        const events: Notice[] = [];
        for await (const frame of api.watch(key, {
          signal,
          follow: has('follow'),
          ...(cursor ? { cursor } : {}),
        })) {
          if (frame.error) return frame.error;
          events.push(frame.event);
          cursor = frame.cursor;
          if (has('events')) call.onEvent?.({ ...frame.event, cursor });
          else if (!has('json')) process.stderr.write(ui.progress(frame.event) + '\n');
        }
        return success(cmd, id, {
          events,
          cursor: cursor ?? null,
          terminal: events.at(-1)?.terminal ?? false,
        });
      }
      case 'operation recover':
        return apply(await api.recover(exact(args[0]), planning));
      case 'operation cancel':
      case 'automation revoke': {
        const key = exact(args[0]);
        if (!has('apply')) return success(cmd, id, { target: key, action: cmd }, 'preview');
        return cmd === 'operation cancel' ? api.cancel(key, owner) : api.revoke(key, owner);
      }
      case 'automation list':
        return api.grants(filters, call);
      case 'automation enroll':
        return api.enroll(await transport(input, signal), owner);
      case 'operation apply': {
        const plan = await transport(input, signal);
        return api.apply(plan, {
          ...call,
          requestId: has('request-id') ? id : plan.id,
          ...(has('grant') ? { grant: v('grant') } : { decide }),
        });
      }
      case 'env list':
        return api.copies(filters, call);
      case 'list':
        return api.investigations(filters, call);
      case 'inspect': {
        if (
          has('section') &&
          (!['overview', 'timing', 'components', 'trust'].includes(v('section')) ||
            has('metadata-only'))
        )
          invalid();
        const key = (await target()).id;
        const section = has('metadata-only') ? 'metadata' : v('section');
        return !section || section === 'overview'
          ? api.overview(key, call)
          : api.section(key, section, call);
      }
      case 'verify':
        return api.verify((await target()).id, call);
      case 'compare':
        return api.compare(exact(args[0]), exact(args[1]), call);
      case 'pin':
      case 'unpin':
        return apply(await api.plan({ command: cmd, target: (await target()).id }, planning));
      case 'cleanup':
        return apply(await api.plan({ command: cmd, target: exact(v('capture')) }, planning));
      case 'restore': {
        const mode = v('mode') ?? 'full';
        if (!['full', 'database', 'database-only'].includes(mode)) invalid('mode');
        return apply(
          await api.restore(
            (await target()).id,
            mode === 'full' ? 'full' : 'database-only',
            number('idle-minutes', 0),
            planning,
          ),
        );
      }
      case 'capture run':
      case 'ci run': {
        if (args[0] && has('profile')) invalid();
        const samples = ['checkout', 'reservation'] as const;
        const project =
          args[0] ??
          v('profile') ??
          (interactive
            ? samples[await pick([...samples], 'Select a synthetic project', signal)]
            : invalid('missing-target'));
        return apply(
          await api.plan(
            Change.parse({
              command: cmd,
              project,
              revision: v('revision'),
              retries: number('retries', 1),
              shard: v('shard') ?? 'single',
            }),
            planning,
          ),
        );
      }
      case 'storage limits': {
        if (![3, 5].includes(args.length) || args.some((x) => !/^[1-9][0-9]*$/.test(x))) invalid();
        const [capacity, minimumFree, days, warning, critical] = args.map(Number);
        return apply(
          await api.plan(
            Change.parse({
              command: cmd,
              limits: { capacity, minimumFree, days, ...(warning ? { warning, critical } : {}) },
            }),
            planning,
          ),
        );
      }
      default: {
        if (cmd.startsWith('env ')) {
          const { id: key, generation } = await target(true);
          const action = Change.parse({
            command: cmd === 'env watch' ? 'env idle-stop' : cmd,
            target: key,
            generation,
          });
          if (cmd === 'env watch') {
            if (!interactive) invalid('denied');
            for (;;) {
              const result = await api.plan(action, { requestId: id, signal });
              if (result.problem?.reason !== 'idle') return apply(result);
              if (signal.aborted) invalid('cancelled');
              await sleep(2000, undefined, { signal }).catch(() => undefined);
            }
          }
          return apply(await api.plan(action, planning));
        }
        return apply(
          await api.plan(
            Change.parse({ command: cmd, ...(cmd === 'trust revoke' ? { target: args[0] } : {}) }),
            planning,
          ),
        );
      }
    }
  }
  try {
    return await (has('provider') &&
    !['storage init', 'trust recover', 'operation apply', 'automation enroll'].includes(cmd)
      ? api.usingLibrary(route)
      : route());
  } finally {
    api.close();
  }
}

export async function developer(
  argv: readonly string[],
  version: string,
  support?: SelectedReport,
) {
  let id: string = randomUUID(),
    cmd = 'command';
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let input: Input | undefined,
    result: Response,
    finished = false;
  const events = argv.includes('--events') && !argv.includes('--json');
  let prior: Notice | undefined;
  const observer = (n: Notice) => {
    if (events) {
      if (n.terminal) finished = true;
      process.stdout.write(JSON.stringify(n) + '\n');
    } else if (!argv.includes('--json') && n.stage !== 'planning' && input) {
      if (!n.terminal || prior?.stream === n.stream)
        process.stderr.write(display(input, process.stderr).progress(n, prior) + '\n');
      prior = n;
    }
  };
  try {
    let tokens = argv;
    if (!tokens.length && parse(tokens).interactive) {
      const choices = [
        'help',
        'list',
        'inspect',
        'restore',
        'env list',
        'storage usage',
        'operation list',
        'checkpoint list',
        'env resources',
        'help db',
        'help rerun',
      ];
      tokens =
        choices[
          await pick(choices, 'FreezeCI    Explore local investigations', abort.signal)
        ]!.split(' ');
    }
    input = parse(tokens);
    cmd = input.cmd;
    if (input.has('request-id')) id = Id.parse(input.v('request-id'));
    result = await invoke(
      input,
      { requestId: id, signal: abort.signal, onEvent: observer },
      version,
      support,
    );
  } catch (error) {
    result = failure(cmd, id, error);
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  const ui = display(
    input ??
      parse([
        '--help',
        ...(argv.includes('--ascii') ? ['--ascii'] : []),
        ...(argv.includes('--no-color') ? ['--no-color'] : []),
      ]),
    result.ok ? process.stdout : process.stderr,
  );
  if (events && !finished) {
    observer(
      Notice.parse({
        schema: 'freezeci.progress/1',
        stream: randomUUID(),
        operation: result.requestId,
        sequence: 1,
        elapsedMs: 0,
        stage: 'finished',
        terminal: true,
        result,
      }),
    );
  }
  const message = events
    ? ''
    : argv.includes('--json')
      ? JSON.stringify(result)
      : ui.result(result);
  return {
    wrapper:
      result.command === 'rerun' ||
      (['capture run', 'ci run'].includes(result.command) &&
        !!result.data &&
        typeof result.data === 'object' &&
        'child' in result.data),
    exit: result.exit,
    stdout: result.ok || argv.includes('--json') ? message : '',
    stderr: result.ok || argv.includes('--json') ? '' : message,
  };
}
