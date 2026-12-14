import { Id, Outcome, Observation } from '@freezeci/contracts/v1';
import { AttemptSummary, Problem } from '@freezeci/contracts/local-web/v1';

// Internal mappers only. The caller must authorize and resolve the exact
// attempt and component first. Never pass native receipts through to a view.
export function projectAttempt(
  attempt: string,
  component: string,
  outcome: unknown,
  observed: unknown,
): AttemptSummary | null {
  const result = Outcome.safeParse(outcome);
  const availability = Observation.safeParse(observed);
  if (
    !Id.safeParse(attempt).success ||
    !Id.safeParse(component).success ||
    !result.success ||
    !availability.success ||
    availability.data.authority !== 'local' ||
    availability.data.componentId !== component
  )
    return null;
  return AttemptSummary.parse({
    schema: 'freezeci.local-web.attempt/1',
    attempt,
    component,
    authority: availability.data.authority,
    observedAt: availability.data.observedAt,
    status: result.data.status,
    expected: result.data.expected,
    assertion: result.data.assertion,
    availability: availability.data.state,
  });
}

export function projectProblem(
  requestId: string,
  reason: 'invalid' | 'incompatible' | 'unavailable',
) {
  return Problem.parse({
    schema: 'freezeci.local-web.problem/1',
    requestId,
    reason,
    retryable: reason === 'unavailable',
    next:
      reason === 'unavailable'
        ? 'retry-read'
        : reason === 'invalid'
          ? 'stop'
          : 'check-installation',
  });
}
