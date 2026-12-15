import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { display, size } from '../../apps/cli/src/display.ts';
import type { Notice } from '@freezeci/contracts/v1';
import { Rejection, failure, success } from '@freezeci/local';
import { command } from '../../apps/cli/src/commands.ts';
import { studyRequest } from '../../apps/cli/src/study.ts';
import { choose } from '../../apps/cli/src/developer.ts';
import { ask, pick, completion, parse } from '../../apps/cli/src/interface.ts';

// A pairing prompt must never become a legacy plan or grant option. Only
// --help and rejected ui arguments reach command(). Nothing opens a vault.
function refused(call: () => unknown, reason = 'usage') {
  let error: unknown;
  try {
    call();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Rejection);
  expect(error).toMatchObject({ reason });
}

it('Q1 routes only the exact UI command and keeps existing completion and read contracts', async () => {
  const help = await command(['ui', '--help']);
  expect(help.exit).toBe(0);
  expect(help.stderr).toContain('freezeci ui --project checkout|reservation --capture UUID');
  for (const bad of [
    '--grant',
    '--apply',
    '--json',
    '--events',
    '--plan-file',
    '--approve-plan',
    '--non-interactive',
  ]) {
    expect(await command(['ui', bad])).toEqual({ ...help, exit: 2 });
  }
  expect(parse(['operation', 'list', '--json']).cmd).toBe('operation list');
  expect(parse(['-V']).cmd).toBe('version');
  expect(parse(['operation', 'show', '-h']).args).toEqual(['operation', 'show']);
  for (const name of ['bash', 'zsh', 'fish', 'powershell']) {
    const script = completion(name);
    expect(script).toContain('freezeci');
    expect(script).toContain('operation');
    expect(script).not.toContain('--pairing-code');
  }
  refused(() => completion('shell'));
  const request = randomUUID();
  const read = parse([
    'operation',
    'watch',
    request,
    '--follow',
    '--cursor',
    '4',
    '--non-interactive',
  ]);
  expect(read.interactive).toBe(false);
  expect(read.args).toEqual([request]);
  expect(read.has('follow')).toBe(true);
  expect(read.number('cursor', 1)).toBe(4);
  expect(read.number('limit', 100)).toBe(100);
  refused(() => parse(['operation', 'show', request, '--cursor', '01']).number('cursor', 0));
});

it('Q1 and Q5 preserve bare CLI denials for crossed flags, control bytes and missing authority', () => {
  for (const args of [
    ['operation', 'list', '--apply'],
    ['operation', 'watch', '--port', '4747'],
    ['list', '--json', '--events'],
    ['list', '--color', '--no-color'],
    ['list', '--home', '--json'],
    ['list', '--json', '--json'],
    ['list', '--provider', 'invalid'],
    ['version', '--home', 'local'],
    ['--grant'],
    ['--code', '0'.repeat(32)],
    ['-x'],
    [''],
    ['x'.repeat(4097)],
    ['x\r'],
    ['list', '--home', 'x\n'],
    ['list', '--home', 'a'.repeat(4097)],
    ['help', 'not-a-command'],
    ['completion'],
    ['operation', 'show', 'a', 'b'],
    ['db', 'edit'],
    ['checkpoint', 'list', 'x'],
    ['operation', 'apply', '--apply', '--help'],
    ['operation', 'apply', '--apply', '--dry-run'],
    ['operation', 'apply', '--plan-stdin', '--plan-file', 'input'],
  ])
    refused(() => parse(args));
  for (const args of [
    ['--apply'],
    ['--grant', 'placeholder'],
    ['--plan-stdin'],
    [
      '--apply',
      '--grant',
      'placeholder',
      '--request-id',
      randomUUID(),
      '--profile',
      'checkout',
      '--plan-file',
      'input',
    ],
  ])
    refused(() => parse(['operation', 'apply', '--non-interactive', ...args]), 'denied');
});

it('Q5 never silently chooses a partial or ambiguous CLI identifier without a terminal', async () => {
  const target = { id: randomUUID(), name: 'selected', label: 'Synthetic' };
  const other = { ...target, id: randomUUID() };
  const signal = new AbortController().signal;
  expect(await choose([target, other], target.id, false, signal)).toBe(target);
  await expect(choose([target], undefined, false, signal)).rejects.toMatchObject({
    reason: 'missing-target',
  });
  await expect(choose([target], other.id, false, signal)).rejects.toMatchObject({
    reason: 'unavailable',
  });
  await expect(choose([target, other], target.name, true, signal)).rejects.toMatchObject({
    reason: 'ambiguous',
  });
  await expect(choose([target], target.id.slice(0, 8), false, signal)).rejects.toMatchObject({
    name: 'ZodError',
  });
});

it('Q1 keeps terminal controls out of plain text without splitting a recovery identifier', () => {
  const id = randomUUID();
  const app = display(
    parse([
      'operation',
      'show',
      id,
      '--home',
      './vault',
      '--provider',
      'headless',
      '--no-color',
      '--ascii',
    ]),
  );
  const raw = app.render('safe\u001b[31m\r\t\u202Eπ');
  expect(raw).toBe('safe?[31m???\\u{3c0}');
  const line = 'freezeci operation recover ' + id;
  expect(app.render(line)).toBe(
    'freezeci --provider headless --home ./vault operation recover ' + id,
  );
  expect(display(parse(['list', '--home', 'name with spaces', '--no-color'])).render(line)).toBe(
    line,
  );
  const painted = display(parse(['list', '--color'])).render('first\nsecond');
  expect(painted).toBe('\u001b[1;36mfirst\u001b[0m\nsecond');
  const wide = 'x'.repeat(130);
  expect(app.render(wide)).toBe(wide);
  expect(app.render(wide + ' tail')).toBe(wide + '\ntail');
  for (const n of [-1, Number.NaN, Infinity, '0']) expect(size(n)).toBe('unknown');
  expect([0, 1023, 1024, 1536, 1048576].map(size)).toEqual([
    '0 B',
    '1023 B',
    '1.0 KiB',
    '1.5 KiB',
    '1.0 MiB',
  ]);
});
it('Q8 distinguishes pending, missing and terminal receipts, and only computes contiguous durations', () => {
  const id = randomUUID();
  const app = display(parse(['operation', 'watch', id, '--ascii', '--no-color']));
  const n: Notice = {
    schema: 'freezeci.progress/1',
    operation: id,
    stream: id,
    stage: 'authorized',
    sequence: 1,
    elapsedMs: 10,
    terminal: false,
    result: null,
  };
  const next: Notice = { ...n, stage: 'database', elapsedMs: 35, sequence: 2 };
  expect(app.progress(next, n).replace(/\s+/g, ' ')).toContain(
    'Previous stage Authorized took 25 ms',
  );
  for (const prior of [
    { ...n, stream: randomUUID() },
    { ...n, sequence: 5 },
  ])
    expect(app.progress(next, prior)).not.toContain('Previous stage');
  for (const status of ['pending', 'outcome-unknown', 'complete']) {
    const report = app.result(
      success('operation show', id, { id, status, events: [n], cursor: 'cursor1' }),
    );
    expect(report).toContain('cursor1');
    expect(report).toContain('authorized');
    expect(report.includes('operation recover ' + id)).toBe(status !== 'complete');
    expect(report.replace(/\s+/g, ' ').includes('Never repeat automatically')).toBe(
      status !== 'complete',
    );
  }
  const missing = app.result(failure('operation show', id, new Rejection('unavailable')));
  expect(missing).toContain('unavailable');
  expect(missing).toContain(id);
  expect(missing).not.toContain('COMPLETE');
});

it('Q5 resolves only a unique interactive prefix and stops before opening a cancelled terminal', async () => {
  const id = '10101000-1111-4111-8111-111111111111';
  const first = { id, name: 'a', label: 'A' };
  const second = { id: id.replace('00-', '01-'), name: 'b', label: 'B' };
  const signal = new AbortController().signal;
  expect(await choose([first, second], id.slice(0, 8), true, signal)).toBe(first);
  for (const key of [id.slice(0, 5), 'A', 'not-present']) {
    await expect(choose([first, second], key, true, signal)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  }
  await expect(choose([first, second], id.slice(0, 6), true, signal)).rejects.toMatchObject({
    reason: 'ambiguous',
  });
  const stop = AbortSignal.abort();
  await expect(pick([], 'No targets', signal)).rejects.toMatchObject({ reason: 'unavailable' });
  await expect(ask('Already cancelled', stop)).rejects.toMatchObject({ reason: 'cancelled' });
  await expect(choose([first], undefined, true, stop)).rejects.toMatchObject({
    reason: 'cancelled',
  });
});

it('Q5 translates only exact study flags and refuses mismatched row edits before planning', () => {
  const id = randomUUID(),
    other = randomUUID();
  const project = (args: string[]) => studyRequest(parse(args), id);
  const edits = (...args: string[]) => project(['db', 'edit', id, '--change', ...args]);
  expect(edits('delete', '--key', '3', '--before', '7', '--confirm', 'delete-one')).toEqual({
    command: 'db edit',
    target: id,
    edit: { kind: 'delete', key: 3, before: 7, confirm: 'delete-one' },
  });
  expect(edits('update', '--before', '0', '--after', '2')).toMatchObject({
    edit: { kind: 'update', before: 0, after: 2 },
  });
  expect(edits('insert', '--key', '99', '--after', '15')).toMatchObject({
    edit: { kind: 'insert', key: 99, value: 15 },
  });
  for (const args of [
    ['update', '--key', '1'],
    ['update', '--confirm', 'delete-one'],
    ['delete', '--after', '3'],
    ['insert', '--before', '0'],
    ['insert', '--confirm', 'delete-one'],
  ])
    refused(() => edits(...args));
  for (const args of [
    ['db', 'rows', id],
    ['db', 'query', id, '--filter', 'amount'],
    ['db', 'query', id, '--equals', '2'],
    ['rerun', id],
    ['env', 'compare', id],
    ['checkpoint', 'create', id],
  ])
    refused(() => project(args));
  const query = project([
    'db',
    'query',
    id,
    '--table',
    'orders',
    '--sort',
    'desc',
    '--cursor',
    'next',
    '--filter',
    'amount_cents',
    '--equals',
    '7',
    '--limit',
    '1',
  ]);
  expect(query).toEqual({
    command: 'db query',
    target: id,
    query: {
      table: 'orders',
      direction: 'desc',
      limit: 1,
      cursor: 'next',
      filter: { field: 'amount_cents', equals: '7' },
    },
  });
  expect(project(['db', 'rows', id, '--table', 'inventory'])).toMatchObject({
    query: { limit: 10, direction: 'asc' },
  });
  expect(project(['env', 'reset', id, '--source', other, '--loss', 'discard'])).toMatchObject({
    source: other,
    loss: 'discard',
  });
  expect(project(['env', 'reset', id])).toMatchObject({ source: 'original', loss: 'safety' });
  expect(project(['checkpoint', 'create', id, '--label', 'sample'])).toMatchObject({
    label: 'sample',
  });
  expect(project(['checkpoint', 'compare', id, '--other', other])).toMatchObject({ other });
  expect(project(['app', 'replace', id, '--build', other])).toMatchObject({ build: other });
  expect(project(['app', 'preview', id])).toMatchObject({ browser: 'chromium' });
  expect(project(['app', 'interact', id, '--browser', 'debug'])).toMatchObject({
    browser: 'debug',
  });
  expect(project(['rerun', id, '--from', 'clean'])).toMatchObject({
    browser: 'chromium',
    from: 'clean',
  });
  expect(project(['rerun', id, '--from', 'captured', '--browser', 'headed'])).toMatchObject({
    browser: 'headed',
    from: 'captured',
  });
  expect(project(['rerun', 'compare', id, '--run', other])).toMatchObject({ run: other });
  const finding = [
    'finding',
    'record',
    id,
    '--experiment',
    other,
    '--observation',
    'attempt',
    '--hypothesis',
    'state',
    '--review',
    'inconclusive',
  ];
  expect(project(finding)).toMatchObject({ experiment: other, counterevidence: null });
  const peer = randomUUID();
  expect(project([...finding, '--counterevidence', peer])).toMatchObject({
    experiment: other,
    counterevidence: peer,
  });
});

// Use a real, disposable Linux terminal, separate from the sealed consumer.
// No success token is supplied for a storage write. Only menu choices and
// explicit refusals are sent. The process receives no user provider or CI state.
it('Q5 requires an exact terminal choice and keeps refused setup out of the filesystem', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-choice-'));
  const cli = resolve('apps/cli/dist/main.js'),
    home = join(root, 'vault');
  const terminal = async (args: string[], answers: string[], exit: number, match: RegExp) => {
    const pieces = [process.execPath, cli, ...args];
    expect(pieces.every((v) => /^[a-zA-Z0-9_./-]+$/.test(v))).toBe(true);
    const child = spawn('/usr/bin/script', ['-qefc', 'exec ' + pieces.join(' '), '/dev/null'], {
      cwd: join(root, 'work'),
      env: {
        HOME: root,
        PATH: '/usr/bin:/bin',
        NO_COLOR: '1',
        TERM: 'dumb',
        COLUMNS: '110',
        LANG: 'C.UTF-8',
      },
      timeout: 8000,
    });
    const replies = answers.slice();
    let transcript = '',
      consumed = 0,
      overrun = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (overrun) return;
      transcript += chunk.toString();
      if (transcript.length > 65536) {
        overrun = true;
        child.kill();
        return;
      }
      if (
        replies.length &&
        /(?:to approve|Enter to cancel) >/.test(
          stripVTControlCharacters(transcript.slice(consumed)),
        )
      ) {
        consumed = transcript.length;
        child.stdin.write(replies.shift() + '\n');
      }
    });
    child.stderr.resume();
    let failedWrite = false;
    child.stdin.on('error', () => {
      failedWrite = true;
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    expect(overrun || failedWrite).toBe(false);
    expect(code).toBe(exit);
    expect(replies).toEqual([]);
    expect(match.test(stripVTControlCharacters(transcript))).toBe(true);
    expect(existsSync(home)).toBe(false);
  };
  try {
    mkdirSync(join(root, 'work'), { mode: 0o700 });
    await terminal([], ['1'], 0, /Explore local investigations/);
    await terminal([], ['help db'], 0, /Explore local investigations/);
    await terminal([], ['help'], 2, /Explore local investigations/);
    await terminal([], ['100'], 2, /Explore local investigations/);
    await terminal([], [''], 130, /Explore local investigations/);
    await terminal(['capture', 'run'], ['q'], 130, /Select a synthetic project/);
    await terminal(
      ['storage', 'init', '--home', home, '--apply'],
      ['decline'],
      3,
      /Type initialize to approve[\s\S]*\/ denied\b/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}, 65000);
