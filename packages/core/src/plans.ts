import {
  ContractError,
  Descriptor,
  PlanBody,
  Request,
  canonical,
  fingerprint,
  requirements,
  riskFor,
  type Plan,
  type Operation,
} from '@freezeci/contracts/v1';
import type { Clock } from './limits.js';

export function discover(operation: Operation) {
  if (!Object.hasOwn(requirements, operation)) throw new ContractError('unavailable-operation');
  return {
    risk: riskFor[operation],
    required: [...requirements[operation]],
    supported: operation === 'inspect',
    executable: false as const,
  };
}
export function compatible(d: Descriptor, profile: string, version: string) {
  const parsed = Descriptor.safeParse(d);
  return parsed.success && parsed.data.profile === profile && parsed.data.tested.includes(version);
}
function validated(value: Request) {
  const parsed = Request.safeParse(value);
  if (!parsed.success) throw new ContractError('invalid-contract');
  return parsed.data;
}
export function requestScope(input: Request) {
  const { principal, projectId, kind, requestId } = validated(input);
  return canonical({ principal, projectId, kind, requestId });
}
export function replay(existing: Request, requested: Request) {
  if (requestScope(existing) !== requestScope(requested)) return 'new';
  if (canonical(existing) !== canonical(requested)) throw new ContractError('conflict');
  return 'same';
}
export async function plan(
  input: Request,
  ids: { operationId: string; nonce: string },
  clock: Clock,
): Promise<Plan> {
  const request = validated(input);
  const capability = discover(request.kind);
  const now = clock.nowMs();
  if (!Number.isSafeInteger(now) || now < 0 || now > 253402300499999)
    throw new ContractError('invalid-contract');
  const checked = PlanBody.safeParse({
    schema: 'freezeci.plan/1',
    request,
    operationId: ids.operationId,
    nonce: ids.nonce,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 300000).toISOString(),
    affected: [request.target],
    peakBytes: capability.supported ? 0 : null,
    risk: capability.risk,
    required: capability.required,
    blockers: capability.supported ? [] : ['unavailable-operation'],
    executable: false,
  });
  if (!checked.success) throw new ContractError('invalid-contract');
  const body = checked.data;
  Object.freeze(body.request);
  Object.freeze(body.affected);
  Object.freeze(body.required);
  Object.freeze(body.blockers);
  Object.freeze(body);
  return Object.freeze({
    schema: 'freezeci.envelope/1' as const,
    body,
    digest: await fingerprint(body),
  });
}
