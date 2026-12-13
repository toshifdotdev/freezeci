import {
  ContractError,
  Manifest,
  Observation,
  Progress,
  matchesPolicy,
} from '@freezeci/contracts/v1';

const edges = {
  test: { started: ['passed', 'failed', 'timedOut', 'interrupted', 'skipped', 'unknown'] },
  capture: {
    reserved: ['staging', 'policy-skip', 'unfinalized'],
    staging: ['complete', 'partial', 'failed', 'unfinalized'],
  },
  restore: {
    planned: ['verifying', 'blocked', 'cancelled'],
    verifying: ['awaiting-approval', 'blocked', 'failed', 'cancelled'],
    'awaiting-approval': ['starting', 'blocked', 'cancelled'],
    starting: ['verified', 'degraded', 'failed', 'cancelled'],
  },
  rerun: { 'not-run': ['unable', 'passed', 'matching-failure', 'different-failure'] },
  cleanup: { pending: ['clean', 'residual'], residual: ['pending'] },
} as const;
type Axis = keyof typeof edges;
type Destination<T> = T extends readonly (infer V)[] ? V : never;
type State<A extends Axis> =
  keyof (typeof edges)[A] | Destination<(typeof edges)[A][keyof (typeof edges)[A]]>;
export function transition<A extends Axis>(axis: A, from: State<A>, to: State<A>) {
  const rules: Record<string, readonly string[]> = edges[axis];
  if (
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    !Object.hasOwn(edges, axis) ||
    !rules ||
    !Object.hasOwn(rules, from) ||
    !rules[from]?.includes(to)
  )
    throw new ContractError('invalid-transition');
  return to;
}
export function advance(previous: Progress | null, next: Progress) {
  const parsed = Progress.safeParse(next);
  if (!parsed.success) throw new ContractError('invalid-contract');
  if (
    !previous
      ? next.sequence !== 1
      : previous.stage !== 'planning' ||
        previous.operationId !== next.operationId ||
        next.sequence !== previous.sequence + 1 ||
        previous.elapsedMs > next.elapsedMs ||
        previous.completed > next.completed ||
        previous.unit !== next.unit ||
        (previous.total !== null && previous.total !== next.total)
  )
    throw new ContractError('invalid-transition');
  return parsed.data;
}
export type Trust = 'unverified' | 'verified' | 'key-unavailable' | 'revoked' | 'invalid';
// Structural prerequisites only. No approved execution or availability inferred
// from a saved component, an optional exclusion, or a previous verification.
export async function eligibility(
  input: Manifest,
  mode: 'full' | 'database-only',
  trust: Trust,
  checks: readonly Observation[],
) {
  const parsed = Manifest.safeParse(input);
  if (!parsed.success || !['full', 'database-only'].includes(mode))
    throw new ContractError('invalid-contract');
  const m = parsed.data;
  if (!(await matchesPolicy(m))) throw new ContractError('integrity-mismatch');
  const byId = new Map<string, Observation>();
  for (const raw of checks) {
    const parsed = Observation.safeParse(raw);
    if (!parsed.success) throw new ContractError('invalid-contract');
    const check = parsed.data;
    const component = m.components.find((x) => x.id === check.componentId);
    if (
      !component ||
      byId.has(check.componentId) ||
      check.observedAt < m.finalizedAt ||
      (component.result.state === 'excluded') !== (check.state === 'excluded') ||
      (component.result.state !== 'saved' && check.state === 'available')
    )
      throw new ContractError('invalid-contract');
    byId.set(check.componentId, check);
  }
  if (trust !== 'verified') return 'trust-blocked';
  if (mode === 'full' && m.timing.order !== 'proved') return 'timing-blocked';
  if (m.recipe.mode === 'absent' || (mode === 'full' && m.recipe.mode !== 'full'))
    return 'recipe-blocked';
  for (const c of m.components) {
    const observed = byId.get(c.id)?.state;
    if (observed === 'corrupt') return 'integrity-blocked';
    if (
      (c.requiredFor === 'both' || (c.requiredFor === 'full' && mode === 'full')) &&
      (c.result.state !== 'saved' || observed !== 'available')
    )
      return 'component-blocked';
  }
  return 'requires-preflight';
}
