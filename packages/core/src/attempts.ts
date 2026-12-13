import { Attempt, canonical, ContractError, Outcome } from '@freezeci/contracts/v1';

// Allocation IDs are results of reservation, never part of the reservation key.
export function attemptKey(value: Attempt) {
  const a = Attempt.safeParse(value);
  if (!a.success) throw new ContractError('invalid-contract');
  const { projectId, executionId, origin, test, project, browser, repeat, retry } = a.data;
  const run =
    origin.kind === 'github-actions'
      ? {
          kind: origin.kind,
          repositoryId: origin.repositoryId,
          workflow: origin.workflow,
          runId: origin.runId,
          workflowAttempt: origin.workflowAttempt,
          job: origin.job,
          matrix: origin.matrix,
          shard: origin.shard,
        }
      : { kind: origin.kind, runId: origin.runId };
  return canonical({ projectId, executionId, run, test, project, browser, repeat, retry });
}
export function sameAttempt(existing: Attempt, incoming: Attempt) {
  if (attemptKey(existing) !== attemptKey(incoming)) return false;
  if (canonical(existing.origin) !== canonical(incoming.origin))
    throw new ContractError('conflict');
  return true;
}
export function selection(value: Outcome, passingRetryOfFailure = false) {
  const o = Outcome.safeParse(value);
  if (!o.success) throw new ContractError('invalid-contract');
  const { status, expected } = o.data;
  if (status === 'unknown') return 'unjoined';
  if (status === 'passed') return passingRetryOfFailure ? 'comparison' : 'skip';
  return status === 'skipped' || status === expected ? 'skip' : 'unexpected';
}
