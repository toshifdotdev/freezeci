import { ContractError, fingerprint, Hash, Id } from '@freezeci/contracts/v1';
import { z } from 'zod';
const Consent = z
  .strictObject({
    schema: z.literal('freezeci.change/1'),
    action: z.enum(['apply', 'rollback']),
    operation: Id,
    principal: Hash,
    workspace: Hash,
    inputs: Hash,
    issuedMs: z.int().nonnegative(),
    expiresMs: z.int().positive(),
  })
  .refine((c) => c.expiresMs - c.issuedMs === 300000);
type Consent = z.infer<typeof Consent>;
export async function challenge(input: Consent) {
  const parsed = Consent.safeParse(input);
  if (!parsed.success) throw new ContractError('invalid-contract');
  const body = Object.freeze(parsed.data);
  return Object.freeze({ body, digest: await fingerprint(body) });
}
// Process-local intent only. No serializable authorization or durable grant.
export function consent(
  review: Awaited<ReturnType<typeof challenge>>,
  answer: string,
  clock: () => number,
  signal: AbortSignal,
) {
  let used = false;
  return (current: string) => {
    if (signal.aborted || answer !== 'yes') throw new ContractError('cancelled');
    const now = clock();
    if (!Number.isSafeInteger(now) || now < review.body.issuedMs || now >= review.body.expiresMs)
      throw new ContractError('deadline');
    if (used || current !== review.digest) throw new ContractError('conflict');
    used = true;
  };
}
