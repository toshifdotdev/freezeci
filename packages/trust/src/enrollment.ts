import { z } from 'zod';
import { ContractError, Hash, canonical } from '@freezeci/contracts/v1';
import { Reference } from './handles.js';
export const Scope = z
  .strictObject({
    schema: z.literal('freezeci.sample/1'),
    issuedMs: z.int().nonnegative(),
    expiresMs: z.int().positive(),
    principal: Hash,
    project: Hash,
    machine: Hash,
    revision: Hash,
    review: Hash,
    policy: Hash,
    signer: Hash,
    database: Reference,
    application: Reference,
    capabilities: z.tuple([
      z.literal('sample-capture'),
      z.literal('sample-verify'),
      z.literal('sample-restore'),
      z.literal('sample-cleanup'),
    ]),
    executable: z.literal(false),
  })
  .refine(
    (s) =>
      s.database.alias !== s.application.alias && s.database.identity !== s.application.identity,
  );
export type Scope = z.infer<typeof Scope>;
export function compareScope(expected: Scope, offered: Scope, nowMs: number) {
  const left = Scope.safeParse(expected),
    right = Scope.safeParse(offered);
  if (!left.success || !right.success || canonical(left.data) !== canonical(right.data))
    throw new ContractError('conflict');
  if (
    !Number.isSafeInteger(nowMs) ||
    nowMs < offered.issuedMs ||
    nowMs >= offered.expiresMs ||
    offered.expiresMs - offered.issuedMs > 300000
  )
    throw new ContractError('deadline');
  return { status: 'matching-proposal', executable: false } as const;
}
