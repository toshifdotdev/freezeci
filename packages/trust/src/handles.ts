import { z } from 'zod';
import { ContractError, Hash, Label } from '@freezeci/contracts/v1';
export const Reference = z.strictObject({ alias: Label, identity: Hash });
export function handle(alias: string, identity: string) {
  const parsed = Reference.safeParse({ alias, identity });
  if (!parsed.success) throw new ContractError('invalid-contract');
  return Object.freeze(parsed.data);
}
