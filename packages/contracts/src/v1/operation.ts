import { z } from 'zod';
import { Count, Hash, Id, Label, Timestamp } from './identity.js';
import { fingerprint } from './json.js';
import { Limits } from './policy.js';

export const Operation = z.enum(['inspect', 'capture', 'restore', 'edit', 'export', 'remove']);
export type Operation = z.infer<typeof Operation>;
export const riskFor = Object.freeze({
  inspect: 'read',
  capture: 'execution',
  restore: 'execution',
  edit: 'modification',
  export: 'disclosure',
  remove: 'destruction',
} as const);
export const Request = z
  .strictObject({
    schema: z.literal('freezeci.request/1'),
    principal: Id,
    projectId: Id,
    kind: Operation,
    requestId: Id,
    target: Id,
    generation: Count,
    revision: Count,
    mode: z.enum(['full', 'database-only']).nullable(),
    inputDigest: Hash,
    policyDigest: Hash,
    machine: Hash,
  })
  .refine(
    (r) =>
      (r.kind === 'restore') === (r.mode !== null) &&
      new Set([r.principal, r.projectId, r.requestId, r.target]).size === 4,
  );
export type Request = z.infer<typeof Request>;

export const Capability = z.enum([
  'inspect',
  'snapshot',
  'import',
  'isolate',
  'mutate',
  'encrypt',
  'reclaim',
]);
export type Capability = z.infer<typeof Capability>;
export const requirements: Readonly<Record<Operation, readonly Capability[]>> = {
  inspect: ['inspect'],
  capture: ['snapshot'],
  restore: ['import', 'isolate'],
  edit: ['mutate'],
  export: ['encrypt'],
  remove: ['reclaim'],
};
for (const list of Object.values(requirements)) Object.freeze(list);
Object.freeze(requirements);
export const Descriptor = z
  .strictObject({
    schema: z.literal('freezeci.adapter/1'),
    family: z.enum(['runtime', 'database', 'image', 'test', 'store', 'trust']),
    name: Label,
    profile: Label,
    capabilities: z.array(Capability).min(1).max(7),
    dependencies: z.array(Label).max(16),
    limits: Limits,
    isolation: z.literal('disposable-attempt'),
    redaction: Label,
    input: Label,
    output: Label,
    tested: z.array(Label).max(32),
  })
  .refine(
    (d) =>
      !d.dependencies.includes(d.name) &&
      [d.dependencies, d.capabilities, d.tested].every((a) => new Set<string>(a).size === a.length),
  );
export type Descriptor = z.infer<typeof Descriptor>;

export const PlanBody = z
  .strictObject({
    schema: z.literal('freezeci.plan/1'),
    operationId: Id,
    nonce: Id,
    request: Request,
    createdAt: Timestamp,
    expiresAt: Timestamp,
    affected: z.array(Id).length(1),
    peakBytes: Count.nullable(),
    risk: z.enum(['read', 'execution', 'modification', 'disclosure', 'destruction']),
    required: z.array(Capability).max(7),
    blockers: z.array(z.literal('unavailable-operation')).max(1),
    executable: z.literal(false),
  })
  .refine((p) => {
    const r = p.request,
      delta = Date.parse(p.expiresAt) - Date.parse(p.createdAt);
    return (
      delta > 0 &&
      delta <= 300000 &&
      new Set([p.operationId, p.nonce, r.requestId, r.target, r.principal, r.projectId]).size ===
        6 &&
      p.affected[0] === r.target &&
      p.risk === riskFor[r.kind] &&
      p.required.join() === requirements[r.kind].join() &&
      (r.kind === 'inspect'
        ? p.peakBytes === 0 && !p.blockers.length
        : p.peakBytes === null && p.blockers.length === 1)
    );
  });
export const Plan = z.strictObject({
  schema: z.literal('freezeci.envelope/1'),
  body: PlanBody,
  digest: Hash,
});
export type Plan = z.infer<typeof Plan>;
export async function matchesPlan(plan: Plan) {
  return plan.digest === (await fingerprint(plan.body));
}
