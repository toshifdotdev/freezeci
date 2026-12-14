import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { type Confirm, ContractError, fingerprint } from '@freezeci/contracts/v1';
import { challenge, consent } from '@freezeci/trust';
import {
  discoverProject,
  parseConfig,
  migration,
  SetupError,
  suggestion,
  resolvePolicy,
  render,
  type Restrictions,
} from '@freezeci/config';
import { fileName, withRoot, snapshot, hash, discoveryIO, conflict, info } from './workspace.js';
import { apply, recovery, type Target } from './journal.js';
import { diagnose } from './diagnose.js';

export interface Options {
  confirm?: Confirm;
  command: string;
  root?: string;
  config: string;
  profile?: string;
  selector?: string;
  sample: boolean;
  interactive: boolean;
  write: boolean;
  trace: boolean;
  comparison: boolean;
  ci: boolean;
  limits: Restrictions;
  rollback?: string;
}
export type Answer = { exit: number; human: string; data: object };
async function ask(prompt: string, signal: AbortSignal) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new ContractError('unsafe-input');
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const stop = new AbortController();
  rl.once('SIGINT', () => stop.abort());
  rl.once('close', () => stop.abort());
  try {
    return await rl.question(prompt, { signal: AbortSignal.any([signal, stop.signal]) });
  } catch {
    throw new ContractError('cancelled');
  } finally {
    rl.close();
  }
}
async function inspect(o: Options) {
  const io = discoveryIO();
  const selected = o.root ?? (o.command === 'config migrate' ? '.' : undefined);
  const project = await discoverProject(io, selected);
  const { root } = project;
  const file = fileName(o.config);
  const { target, original } = await withRoot(root, async (dir, directory) => ({
    target: { root, directory, file },
    original: await snapshot(dir + '/' + file),
  }));
  const identity = await fingerprint({
    target,
    discovery: [...io.seen.entries()],
    original: original && { id: original.id, digest: original.digest, stamp: original.stamp },
  });
  return { project, target, original, identity };
}
const pathOf = (target: Target) => target.root + '/' + target.file;
const terminal = (o: Options) => o.interactive && process.stdin.isTTY && process.stderr.isTTY;
const inactive = {
  enrollment: 'not-enrolled',
  captureReady: false,
  restoreAuthorized: false,
} as const;

async function prepareDecision(
  target: Target,
  operation: string,
  action: 'apply' | 'rollback',
  inputs: string,
) {
  const issuedMs = Date.now();
  return challenge({
    schema: 'freezeci.change/1',
    operation,
    action,
    inputs,
    principal: hash(String(process.getuid!())),
    workspace: await fingerprint(target),
    issuedMs,
    expiresMs: issuedMs + 300000,
  });
}
async function authorize(
  target: Target,
  operation: string,
  action: 'apply' | 'rollback',
  inputs: string,
  preview: string,
  signal: AbortSignal,
  confirm?: Confirm,
) {
  const review = await prepareDecision(target, operation, action, inputs);
  const answer = confirm
    ? (await confirm({
        action,
        target: pathOf(target),
        operation,
        digest: review.digest,
        expires: review.body.expiresMs,
        summary: preview + '\nPrivate recovery data retained until explicit removal.',
      })) === true
      ? 'yes'
      : 'no'
    : await ask(
        preview +
          '\nReview ' +
          review.digest +
          ' (approval expires in 5 minutes)\nRecovery ID ' +
          operation +
          '\n~/.freezeci-setup/' +
          operation +
          ' retains full configuration copies until you remove them.' +
          '\nType yes to ' +
          action +
          ' only ' +
          pathOf(target) +
          ' and keep private recovery data [no]: ',
        signal,
      );
  if (answer !== 'yes' || signal.aborted) throw new ContractError('cancelled');
  const consume = consent(review, answer, Date.now, signal);
  return async (current: string) => {
    const bound = await challenge({
      ...review.body,
      principal: hash(String(process.getuid!())),
      workspace: await fingerprint(target),
      inputs: current,
    });
    if (bound.digest !== review.digest) throw conflict();
    return Object.assign(() => consume(bound.digest), {
      recheck: () => {
        if (signal.aborted) throw new ContractError('cancelled');
        if (Date.now() >= review.body.expiresMs) throw new ContractError('deadline');
      },
    });
  };
}
async function rollback(o: Options, operation: string, signal: AbortSignal): Promise<Answer> {
  const root = o.root ?? '.';
  const target = await withRoot(root, async (_, directory) => ({
    root,
    directory,
    file: fileName(o.config),
  }));
  const plan = await recovery(target, operation);
  const human =
    'Recovery ' +
    pathOf(target) +
    ' · ' +
    plan.state +
    '\nCurrent SHA-256 ' +
    (plan.from ?? 'absent') +
    '\nRestore ' +
    (plan.to ?? 'absence (remove generated configuration)');
  if (!o.write || plan.state === 'unchanged') return { exit: 0, human, data: plan };
  const verify = await authorize(
    target,
    operation,
    'rollback',
    await fingerprint(plan),
    human,
    signal,
    o.confirm,
  );
  await recovery(target, operation, async (actual) => {
    const confirm = await verify(await fingerprint(actual));
    confirm();
  });
  return {
    exit: 0,
    human: 'Rollback complete. Original configuration state restored.',
    data: { ...plan, state: 'restored' },
  };
}

export async function projects(o: Options, signal: AbortSignal): Promise<Answer> {
  if (o.write && !terminal(o) && !o.confirm) throw new SetupError('invalid-options');
  if (o.rollback) return rollback(o, o.rollback, signal);
  let inspection;
  try {
    inspection = await inspect(o);
  } catch (error) {
    if (
      !(error instanceof SetupError) ||
      error.issue !== 'ambiguous-project' ||
      !terminal(o) ||
      o.command !== 'init'
    )
      throw error;
    const root = await ask(
      'Select one project (' + error.candidates.join(', ') + ') or Enter to cancel: ',
      signal,
    );
    if (!root) throw new ContractError('cancelled');
    if (!error.candidates.includes(root)) throw error;
    o = { ...o, root };
    inspection = await inspect(o);
  }
  const { project, target, original, identity } = inspection;
  const command = o.command;
  const parsed = original ? parseConfig(original.text) : null;
  if (command === 'config migrate') {
    if (!original) throw new SetupError('missing-config');
    const next = await migration(original.text);
    return {
      exit: 0,
      data: { ...next, ...inactive, preview: true },
      human:
        'Legacy migration preview only. Review aliases and limits. Per-component M0 limits do not transfer. Trace and CI disabled.\n' +
        next.yaml,
    };
  }
  if (parsed?.kind === 'legacy') throw new SetupError('legacy');
  if (['doctor', 'status', 'prepare'].includes(command)) {
    const tools = [];
    for (const path of ['/usr/bin/docker', '/usr/local/bin/docker'])
      if ((await info(path))?.isFile()) tools.push(path);
    const policy = parsed ? await resolvePolicy(parsed.value, parsed.locations) : null;
    return diagnose(command, project, policy?.policy ?? null, tools.length > 0);
  }
  if (!parsed && command !== 'init' && command !== 'config diff')
    throw new SetupError('missing-config');
  if (command === 'init' && (!project.supported || !project.project || !project.pair))
    throw new SetupError('unsupported-project');
  if (
    parsed &&
    ((o.profile && o.profile !== parsed.value.profile) ||
      (o.selector && o.selector !== parsed.value.capture.selector) ||
      (o.trace && parsed.value.capture.trace !== 'approved') ||
      (o.comparison && !parsed.value.capture.retryComparison) ||
      (o.ci && parsed.value.capture.ci !== 'unexpected-failures'))
  )
    throw new SetupError('conflicting-policy');
  let selector = o.selector;
  if (!parsed && !project.supported) throw new SetupError('unsupported-project');
  if (!parsed && !selector && terminal(o)) {
    selector = await ask(
      'Found ' +
        project.project +
        ' · PostgreSQL 17 candidate and Playwright.\nTest alias (lowercase, e.g. submit-order) or Enter to cancel: ',
      signal,
    );
    if (!selector) throw new ContractError('cancelled');
  }
  if (!parsed && !selector) throw new SetupError('missing-selector', 'capture.selector');
  const input = parsed?.value ?? suggestion(project, selector!, o.profile);
  if (!parsed) {
    if (o.trace) input.capture.trace = 'approved';
    if (o.ci) input.capture.ci = 'unexpected-failures';
    if (o.comparison) input.capture.retryComparison = true;
  }
  const result = await resolvePolicy(
    input,
    parsed?.locations,
    { cli: o.limits },
    parsed ? 'project' : 'proposal',
  );
  const { policy, yaml, digest, fields } = result;
  if (!parsed)
    for (const field of fields) {
      if (field.source === 'proposal')
        field.source = [
          'capture.selector',
          'capture.trace',
          'capture.retryComparison',
          'capture.ci',
          ...(o.profile ? ['profile'] : []),
        ].includes(field.path)
          ? 'selection'
          : 'recommendation';
    }
  if (
    command === 'init' &&
    (policy.project !== project.project ||
      policy.application.service !== project.pair?.application ||
      policy.data.service !== project.pair?.database)
  )
    throw new SetupError('conflicting-policy');
  const current = parsed ? (await resolvePolicy(parsed.value)).policy : null;
  const changed = !current || render(current) !== yaml;
  if (changed && current && original?.text !== render(current))
    throw new SetupError('noncanonical');
  const operation = changed ? (original ? 'replace' : 'create') : 'unchanged';
  const diff = changed
    ? [
        '--- ' + (original ? pathOf(target) : '/dev/null'),
        '+++ ' + pathOf(target),
        ...(original
          ? original.text
              .slice(0, -1)
              .split('\n')
              .map((l) => '-' + l)
          : []),
        ...yaml
          .slice(0, -1)
          .split('\n')
          .map((l) => '+' + l),
      ].join('\n')
    : 'No changes.';
  const summary = pathOf(target) + ' · ' + operation + ' · policy ' + digest;
  const scope =
    'Proposed only: database ' +
    policy.data.service +
    ' and app ' +
    policy.application.service +
    '. Verify the disposable synthetic data, image and test alias independently.\nTrace ' +
    (policy.capture.trace === 'approved' ? 'requested' : 'excluded') +
    ', CI ' +
    policy.capture.ci +
    ', retry comparison ' +
    (policy.capture.retryComparison ? 'requested' : 'off') +
    '. No logs, screenshots, credentials, external services or execution.';
  const human =
    summary +
    '\n' +
    scope +
    (o.sample
      ? '\nSample preview only. A signer, service identities, verified isolation and separate approval are still required.'
      : '') +
    '\n' +
    diff;
  const sample = o.sample
    ? {
        kind: 'provisional-preview',
        scope: 'one isolated synthetic test',
        actions: ['sample-capture', 'sample-verify', 'sample-restore', 'sample-cleanup'],
        missing: ['independent signer', 'service identities', 'verified isolation', 'grant'],
        executable: false,
      }
    : null;
  const data = {
    ...result,
    ...inactive,
    sample,
    operation,
    diff,
    root: project.root,
    file: target.file,
    scope,
  };
  if (!o.write || !changed) {
    const lines = fields.map(
      (f) =>
        f.path +
        ' = ' +
        JSON.stringify(f.value) +
        ' · ' +
        f.source +
        (f.at ? ' ' + f.at.line + ':' + f.at.column : '') +
        f.overrides.map((l) => ' → ' + l).join('') +
        ' · ' +
        f.restriction,
    );
    const display =
      command === 'config validate'
        ? 'Valid configuration. No enrollment or execution.\n' + digest
        : command === 'config explain'
          ? lines.join('\n')
          : command === 'config show'
            ? yaml
            : human;
    return { exit: 0, human: display, data };
  }
  const id = randomUUID();
  const bind = (state: string) =>
    fingerprint({ state, digest, bytes: hash(yaml), diff: hash(diff) });
  const verify = await authorize(
    target,
    id,
    'apply',
    await bind(identity),
    human,
    signal,
    o.confirm,
  );
  const fresh = await inspect(o);
  const confirm = await verify(await bind(fresh.identity));
  await apply(target, id, original, yaml, confirm, confirm.recheck);
  return {
    exit: 0,
    human:
      'Saved ' +
      pathOf(target) +
      '. No enrollment or execution.\nRollback preview: freezeci config rollback ' +
      id +
      ' --root ' +
      target.root +
      ' --config ' +
      target.file,
    data: { ...data, id },
  };
}
