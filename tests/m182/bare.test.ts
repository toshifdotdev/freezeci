import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { Rejection } from '@freezeci/local';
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
