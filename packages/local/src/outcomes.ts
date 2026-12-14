import { constants } from 'node:os';
import { Response, ContractError, type OutcomeCode, diagnostic } from '@freezeci/contracts/v1';
import { SetupError, advice } from '@freezeci/config';
import {
  Rejection,
  StorageError,
  CaptureError,
  type LiveResult,
  problem,
} from '@freezeci/storage-local';

export function success<T>(
  command: string,
  requestId: string,
  data: T,
  status: OutcomeCode = 'ok',
  exit = 0,
): Response<T> {
  const r = {
    schema: 'freezeci.local/1' as const,
    command,
    requestId,
    status,
    exit,
    ok: true,
    data,
    replayed: false,
    problem: null,
  };
  Response.parse(r);
  return r;
}
const groups: [number, string, string[], string, string][] = [
  [
    2,
    'FZ-CFG',
    [
      'usage',
      'unsupported',
      'mode',
      'invalid-contract',
      'profile',
      'ambiguous',
      'cursor',
      'missing-target',
      'invalid-options',
      'expired-cursor',
    ],
    'The selection, options or cursor cannot be used together.',
    'Use freezeci help or refresh the list and select an exact ID.',
  ],
  [
    3,
    'FZ-AUTH',
    [
      'approval',
      'denied',
      'authority',
      'revoked',
      'untrusted',
      'locked',
      'missing-key',
      'lost-signer',
      'unsafe',
      'origin',
      'identity',
      'pinned',
      'unauthorized',
      'exporter',
      'producer',
      'recipient',
      'authentication',
      'protected',
      'destination',
      'unsafe-input',
    ],
    'The approval, trust or ownership requirements were not met.',
    'Review the target and authority. Use freezeci trust list.',
  ],
  [
    4,
    'FZ-STO',
    [
      'unavailable',
      'missing',
      'corrupt',
      'incomplete',
      'quota',
      'capacity',
      'reserve',
      'catalog',
      'backup-stale',
      'history',
      'timing',
      'attachment',
      'age-required',
      'archive-limit',
      'archive-format',
      'archive-truncated',
      'archive-trailing',
      'archive-duplicate',
      'archive-component',
      'archive-digest',
      'archive',
      'limit',
    ],
    'Required evidence, capacity or library state is unavailable.',
    'Run freezeci storage check and inspect the original.',
  ],
  [
    6,
    'FZ-CONFLICT',
    [
      'replayed',
      'conflict',
      'busy',
      'expired',
      'stale',
      'expiry',
      'idle',
      'already-finished',
      'deadline',
      'state',
    ],
    'The request is stale, already recorded or conflicts with current state.',
    'Check freezeci operation list before requesting a fresh preview.',
  ],
  [
    130,
    'FZ-INT',
    ['cancelled', 'aborted'],
    'Cancellation requested.',
    'Check freezeci operation list before trying again.',
  ],
  [
    5,
    'FZ-DB',
    ['import', 'inventory', 'schema', 'facts', 'dump', 'permissions', 'extensions', 'rollback'],
    'Database verification did not complete safely.',
    'Review the pinned database profile and the operation receipt.',
  ],
  [
    5,
    'FZ-RST',
    [
      'receipt-recovery',
      'projection-repair',
      'cleanup',
      'outcome-unknown',
      'receipt',
      'health',
      'ownership',
      'isolation',
      'startup',
      'smoke',
      'collision',
      'image',
      'graph',
      'provenance',
    ],
    'Readiness or safe completion could not be confirmed.',
    'Review freezeci env list and freezeci storage check.',
  ],
  [
    5,
    'FZ-ENV',
    [
      'daemon',
      'tool',
      'tools',
      'platform',
      'timeout',
      'unavailable-operation',
      'child-unknown',
      'environment',
    ],
    'A required local runtime or child outcome is unavailable.',
    'Run freezeci doctor and check the approved local tools.',
  ],
  [
    5,
    'FZ-INT',
    ['internal'],
    'The local operation could not be verified.',
    'Review freezeci operation list and freezeci storage check.',
  ],
];
export function failure(
  command: string,
  requestId: string,
  error: unknown,
  started = false,
  data: unknown = null,
): Response {
  let reason =
    error instanceof Rejection || error instanceof CaptureError || error instanceof StorageError
      ? error.reason
      : error instanceof ContractError
        ? diagnostic(error).reason
        : error instanceof SetupError
          ? error.issue
          : error instanceof Error && error.name === 'ZodError'
            ? 'usage'
            : 'internal';
  if (
    error instanceof Error &&
    'code' in error &&
    ['ENOENT', 'ENOTDIR', 'EACCES'].includes(String(error.code))
  )
    reason = 'unavailable';
  if (['malformed-document', 'limit-exceeded'].includes(reason)) reason = 'usage';
  let [exit, code, , why, next] = groups.find((g) => g[2].includes(reason)) ?? groups.at(-1)!;
  if (error instanceof SetupError) {
    exit = 2;
    code = 'FZ-CFG';
    why = 'Unable to inspect or configure the selected project.';
    next = advice[error.issue];
  } else if (error instanceof StorageError) next = problem(error).action;
  else if (!groups.some((g) => g[2].includes(reason))) reason = 'internal';
  if (reason === 'receipt-recovery') {
    why =
      'Part of the operation may already be committed. Inspect active and inactive generations before recovery.';
    next = 'freezeci env resources';
  }
  if (command === 'rerun' && reason === 'provenance') {
    why = 'Cannot run the selected test with the verified build, seed, checkout and browser.';
    next = 'Restore the reviewed checkout and inspect the operation receipt.';
  }
  if (reason === 'ambiguous') {
    why = 'More than one item matches that name or prefix.';
    next = 'Run freezeci list or freezeci env list and choose an exact ID.';
  }
  if (reason === 'missing-target') {
    why = 'This action needs an explicit target outside a terminal.';
    next = 'Select an exact ID from freezeci list or freezeci env list.';
  }
  if (reason === 'denied' && command === 'operation apply')
    next = 'Check the exact plan, approval digest, unspent grant and protected handle.';
  if (reason === 'unavailable' && command === 'list')
    next = 'Check the selected library. Preview freezeci storage init only for a new library.';
  if (reason === 'unavailable' && command === 'operation recover') {
    why = 'No recoverable request was found in the selected library.';
    next = 'freezeci operation list';
  }
  let status: OutcomeCode =
    exit === 130 ? 'cancelled' : exit === 6 ? 'conflict' : started ? 'failed' : 'blocked';
  if (['receipt-recovery', 'outcome-unknown', 'projection-repair'].includes(reason))
    status = 'degraded';
  if (reason === 'replayed')
    next = 'Read the previous receipt with freezeci operation show ' + requestId;
  if (reason === 'expired-cursor' || reason === 'cursor')
    next = 'Restart pagination without --cursor or inspect the operation receipt.';
  if (started) next = 'Check freezeci operation show ' + requestId + ' before retrying. ' + next;
  return Response.parse({
    schema: 'freezeci.local/1',
    requestId,
    command,
    status,
    exit,
    ok: false,
    data,
    replayed: reason === 'replayed',
    problem: {
      code,
      reason,
      why,
      changed: started ? 'possible' : 'none',
      original: started ? 'check-library' : 'unchanged',
      recovery: started || status === 'degraded',
      retryable: !started && ['busy', 'expired', 'stale', 'expired-cursor'].includes(reason),
      next,
    },
  });
}
export function outcomeOf(command: string, id: string, v: LiveResult): Response {
  if ('payload' in v && 'issue' in v) {
    const observed = v.payload.exit as { kind: string; code?: number; signal?: string } | undefined;
    const exit =
      observed?.kind === 'exit'
        ? observed.code
        : observed?.kind === 'signal'
          ? 128 + (constants.signals[observed.signal as keyof typeof constants.signals] ?? 2)
          : undefined;
    if (v.issue) {
      const r = failure(command, id, new Rejection(v.issue), true, v);
      return { ...r, exit: exit ?? r.exit };
    }
    return success(command, id, v, 'complete', exit ?? 0);
  }
  if ('child' in v) {
    const child = v.child;
    const exit =
      child.kind === 'exit'
        ? child.code
        : child.kind === 'signal'
          ? 128 + (constants.signals[child.signal as keyof typeof constants.signals] ?? 2)
          : 5;
    const data = {
      execution: v.execution,
      project: v.project,
      child,
      issues: v.issues,
      attempts: v.attempts.map(({ id, retry, status, capture, cleanup, disposal, record }) => ({
        id,
        retry,
        status,
        capture,
        cleanup,
        disposal,
        comparisonOf: record?.comparisonOf ?? null,
      })),
      next: v.next,
    };
    if (child.kind === 'unknown')
      return failure(command, id, new Rejection('child-unknown'), true, data);
    const partial =
      v.issues.length ||
      v.attempts.some((x) => x.capture !== 'complete' || x.disposal !== 'verified');
    if (partial)
      return {
        ...failure(command, id, new Rejection('incomplete'), true, data),
        status: 'partial',
        exit,
      };
    return success(command, id, data, 'complete', exit);
  }
  if ('result' in v && v.result !== 'complete') {
    const issue = failure(command, id, new Rejection(v.reason ?? 'internal'), true, v);
    return { ...issue, status: v.result ?? 'degraded' };
  }
  return success(command, id, v, 'complete');
}
