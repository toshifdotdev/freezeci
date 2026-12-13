import { ContractError, type Limits } from '@freezeci/contracts/v1';
export interface Clock {
  nowMs(): number;
}
export function deadline(clock: Clock, limits: Limits, signal: AbortSignal) {
  const start = clock.nowMs();
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isSafeInteger(limits.boundaryMs) ||
    limits.boundaryMs <= 0 ||
    limits.boundaryMs > 30000
  )
    throw new ContractError('invalid-contract');
  const budget = limits.boundaryMs;
  let last = start;
  return () => {
    if (signal.aborted) throw new ContractError('cancelled');
    const now = clock.nowMs();
    if (!Number.isSafeInteger(now) || now < last || now - start >= budget)
      throw new ContractError('deadline');
    last = now;
    return budget - (now - start);
  };
}
