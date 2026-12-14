import { createInterface } from 'node:readline/promises';
import { openSync, readSync, fstatSync, constants, closeSync } from 'node:fs';
import { Rejection } from '@freezeci/local';
import { inventoryCommands, Envelope, Response, decodeDocument } from '@freezeci/contracts/v1';

export function invalid(reason = 'usage'): never {
  throw new Rejection(reason);
}
const studyFlags: Record<string, string[]> = {
  'exchange trust': ['role', 'fingerprint'],
  'exchange revoke': ['role', 'fingerprint'],
  'exchange export': ['recipient', 'file', 'mode'],
  'exchange report': ['recipient', 'file', 'kind'],
  'env reset': ['source', 'loss'],
  'env compare': ['other'],
  'checkpoint compare': ['other'],
  'checkpoint create': ['label'],
  'db rows': ['table', 'sort', 'limit', 'cursor'],
  'db query': ['table', 'sort', 'filter', 'equals', 'limit', 'cursor'],
  'db edit': ['change', 'before', 'after', 'key', 'confirm'],
  'app replace': ['build'],
  'app preview': ['browser'],
  'app interact': ['browser'],
  rerun: ['from', 'browser'],
  'rerun compare': ['run'],
  'finding record': ['observation', 'hypothesis', 'experiment', 'counterevidence', 'review'],
};

const valued = [
  ...Object.values(studyFlags).flat(),
  'home',
  'provider',
  'request-id',
  'cursor',
  'profile',
  'revision',
  'mode',
  'limit',
  'idle-minutes',
  'approve-plan',
  'grant',
  'plan-file',
  'capture',
  'shard',
  'retries',
  'section',
];
const universal = [
  'help',
  'json',
  'events',
  'offline',
  'non-interactive',
  'no-color',
  'color',
  'ascii',
  'verbose',
  'request-id',
];
const names = [
  ...universal,
  ...valued,
  'apply',
  'dry-run',
  'plan-stdin',
  'follow',
  'metadata-only',
];
const pages = [
  'env resources',
  'checkpoint list',
  'list',
  'env list',
  'automation list',
  'operation list',
];
export function parse(argv: readonly string[]) {
  const flags = new Map<string, string>(),
    parts: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (!word || word.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(word)) invalid();
    if (!word.startsWith('-')) {
      parts.push(word);
      continue;
    }
    const key =
      word === '-h'
        ? 'help'
        : word === '-V'
          ? 'version'
          : word.startsWith('--')
            ? word.slice(2)
            : invalid();
    if (key === 'version') {
      parts.push('version');
      continue;
    }
    if (flags.has(key) || !names.includes(key)) invalid();
    const value = valued.includes(key) ? argv[++i] : 'true';
    if (!value || value.startsWith('-') || value.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(value))
      invalid();
    flags.set(key, value);
  }
  const has = (k: string) => flags.has(k),
    v = (k: string) => flags.get(k)!;
  for (const [x, y] of [
    ['json', 'events'],
    ['apply', 'dry-run'],
    ['apply', 'help'],
    ['color', 'no-color'],
    ['plan-file', 'plan-stdin'],
  ] as const)
    if (has(x) && has(y)) invalid();
  const interactive = !!(
    process.stdin.isTTY &&
    process.stderr.isTTY &&
    !process.env.CI &&
    !has('json') &&
    !has('events') &&
    !has('non-interactive')
  );
  let cmd =
    inventoryCommands.find((c) => c === parts.slice(0, 2).join(' ')) ??
    inventoryCommands.find((c) => c === parts[0]);
  if ((!parts.length || has('help')) && !has('apply')) cmd = 'help';
  if (!cmd) invalid();
  const args =
    cmd === 'help'
      ? parts.filter((_, i) => i || parts[0] !== 'help')
      : parts.slice(cmd.split(' ').length);
  const read = [
    'exchange identity',
    'storage retention',
    'storage dependencies',
    'storage health',
    'env resources',
    'checkpoint list',
    'help',
    'version',
    'completion',
    'list',
    'inspect',
    'verify',
    'compare',
    'env list',
    'operation list',
    'operation show',
    'operation watch',
    'storage check',
    'storage usage',
    'storage operations',
    'trust list',
    'trust inspect',
    'trust verify-backup',
    'automation list',
  ].includes(cmd);
  const allow = [...universal, ...(studyFlags[cmd] ?? [])];
  if (cmd === 'db edit' && !has('change')) invalid();
  if (['checkpoint list', 'env resources'].includes(cmd) && args.length) invalid();
  if (!['help', 'version', 'completion'].includes(cmd)) allow.push('home', 'provider');
  if (!read) allow.push('apply', 'dry-run');
  if (pages.includes(cmd)) allow.push('limit', 'cursor');
  if (cmd === 'operation watch') allow.push('cursor', 'follow');
  if (cmd === 'operation show') allow.push('cursor');
  if (cmd === 'list') allow.push('profile');
  if (cmd === 'inspect') allow.push('section', 'metadata-only');
  if (cmd === 'restore') allow.push('mode', 'idle-minutes');
  if (cmd === 'cleanup') allow.push('capture');
  if (cmd === 'ci run' || cmd === 'capture run')
    allow.push('revision', 'profile', 'retries', 'shard');
  if (cmd === 'operation apply')
    allow.push('approve-plan', 'grant', 'profile', 'plan-stdin', 'plan-file');
  if (cmd === 'automation enroll') allow.push('plan-file');
  if ([...flags.keys()].some((k) => !allow.includes(k))) invalid();
  const max =
    cmd === 'storage limits'
      ? 5
      : cmd === 'compare' || cmd === 'help'
        ? 2
        : [
              'exchange init',
              'exchange identity',
              'storage health',
              'storage retention',
              'version',
              'list',
              'env list',
              'storage usage',
              'storage check',
              'storage init',
              'storage operations',
              'storage reconcile',
              'storage migrate',
              'storage rebuild',
              'trust list',
              'trust backup',
              'trust rotate-encryption',
              'trust rotate-signing',
              'trust rewrap',
              'automation list',
              'automation enroll',
              'operation apply',
              'operation list',
              'cleanup',
            ].includes(cmd)
          ? 0
          : 1;
  if (
    args.length > max ||
    (cmd === 'help' &&
      args.length &&
      !inventoryCommands.some((c) => c === args.join(' ') || c.startsWith(args.join(' ') + ' ')))
  )
    invalid();
  if (has('apply') && !interactive && !has('grant')) invalid('denied');
  if (has('provider') && !['protected-file', 'headless', 'secret-service'].includes(v('provider')))
    invalid();
  if (has('grant') && (!has('request-id') || !has('profile') || !has('non-interactive')))
    invalid('denied');
  if (has('plan-stdin') && (!has('grant') || process.stdin.isTTY)) invalid('denied');
  if (
    (cmd === 'operation apply' || cmd === 'automation enroll') &&
    (!has('apply') || !(has('plan-file') || has('plan-stdin')))
  )
    invalid();
  if (cmd === 'operation apply' && !has('approve-plan')) invalid('denied');
  if (cmd === 'completion' && !args.length) invalid();
  return {
    cmd,
    args,
    v,
    has,
    interactive,
    number: (k: string, fallback: number) =>
      !has(k) ? fallback : !/^(0|[1-9][0-9]{0,9})$/.test(v(k)) ? invalid() : Number(v(k)),
  };
}
export type Input = ReturnType<typeof parse>;
export async function ask(question: string, signal: AbortSignal) {
  if (signal.aborted) invalid('cancelled');
  const line = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const abort = new AbortController();
  line.once('SIGINT', () => abort.abort());
  line.once('close', () => abort.abort());
  try {
    return await line.question(question + ' ', {
      signal: AbortSignal.any([signal, abort.signal, AbortSignal.timeout(300000)]),
    });
  } catch {
    invalid('cancelled');
  } finally {
    line.close();
    process.stdin.pause();
  }
}
export async function pick(choices: string[], title: string, signal: AbortSignal) {
  if (!choices.length) invalid('unavailable');
  const reply = await ask(
    [
      '',
      title,
      ...choices.map((v, i) => '  ' + (i + 1) + '  ' + v),
      'Select a number or unique prefix. Press q or Enter to cancel >',
    ].join('\n'),
    signal,
  );
  if (!reply || reply === 'q') invalid('cancelled');
  const matches = choices.flatMap((choice, i) =>
    choice.split('\n')[0]!.toLowerCase().startsWith(reply.toLowerCase()) ? [i] : [],
  );
  if (!/^\d+$/.test(reply) && matches.length === 1) return matches[0]!;
  if (!/^[1-9][0-9]*$/.test(reply) || Number(reply) > choices.length) invalid();
  return Number(reply) - 1;
}
export async function transport(input: Input, signal: AbortSignal) {
  const size = 262144;
  let bytes: Buffer;
  if (input.has('plan-file')) {
    const fd = openSync(
      input.v('plan-file'),
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.mode & 0o077 ||
        stat.uid !== process.getuid?.() ||
        stat.size > size
      )
        invalid('unsafe-input');
      bytes = Buffer.alloc(stat.size);
      if (readSync(fd, bytes) !== stat.size || fstatSync(fd).size !== stat.size)
        invalid('unsafe-input');
    } finally {
      closeSync(fd);
    }
  } else {
    const chunks: Buffer[] = [];
    let length = 0;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    const stop = () => process.stdin.destroy();
    deadline.addEventListener('abort', stop, { once: true });
    try {
      for await (const chunk of process.stdin) {
        length += chunk.length;
        if (length > size) invalid();
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks);
    } catch {
      invalid(signal.aborted ? 'cancelled' : 'unsafe-input');
    } finally {
      deadline.removeEventListener('abort', stop);
    }
  }
  const doc = decodeDocument(bytes);
  const r = Response.safeParse(doc);
  const p = Envelope.parse(r.success ? r.data.data : doc);
  if (
    r.success &&
    (r.data.requestId !== p.id ||
      r.data.status !== 'preview' ||
      !r.data.ok ||
      r.data.command !== p.action.command)
  )
    invalid('conflict');
  if (input.has('approve-plan') && input.v('approve-plan') !== p.digest) invalid('conflict');
  const profile = 'project' in p.action ? p.action.project : p.details.identity;
  if (input.has('profile') && input.v('profile') !== profile) invalid('conflict');
  return p;
}
export function completion(shell: string) {
  const words = [
    ...new Set([
      ...inventoryCommands.flatMap((c) => c.split(' ')),
      ...names.map((n) => '--' + n),
      '--root',
      '--config',
    ]),
  ];
  const list = words.join(' ');
  switch (shell) {
    case 'bash':
      return "complete -W '" + list + "' freezeci";
    case 'zsh':
      return '#compdef freezeci\n_arguments "*:command:(' + list + ')"';
    case 'fish':
      return "complete -c freezeci -f -a '" + list + "'";
    case 'powershell':
      return (
        "Register-ArgumentCompleter -Native -CommandName freezeci -ScriptBlock { param($wordToComplete) '" +
        list +
        "'.Split(' ') | Where-Object { $_.StartsWith($wordToComplete) } }"
      );
    default:
      invalid();
  }
}
