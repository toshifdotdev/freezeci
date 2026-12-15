import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { display, size } from '../../apps/cli/src/display.ts';
import type { Notice } from '@freezeci/contracts/v1';
import { Rejection, failure, success } from '@freezeci/local';
import { command } from '../../apps/cli/src/commands.ts';
import { choose } from '../../apps/cli/src/developer.ts';
import { completion, parse } from '../../apps/cli/src/interface.ts';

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
