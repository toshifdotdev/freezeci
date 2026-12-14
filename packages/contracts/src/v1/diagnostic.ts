import { z } from 'zod';
import { ContractError, problems, type Reason } from './errors.js';

export const Diagnostic = z
  .strictObject({
    schema: z.literal('freezeci.problem/1'),
    reason: z.enum(Object.keys(problems) as [Reason, ...Reason[]]),
    code: z.enum(['FZ-CFG', 'FZ-PERM', 'FZ-ENV', 'FZ-INT', 'FZ-STO']),
    exit: z.int(),
    action: z.string().max(160),
  })
  .refine((p) => {
    const [code, exit, action] = problems[p.reason];
    return code === p.code && exit === p.exit && action === p.action;
  });
export type Diagnostic = z.infer<typeof Diagnostic>;
export function diagnostic(error: unknown): Diagnostic {
  const reason =
    error instanceof ContractError && Object.hasOwn(problems, error.reason)
      ? error.reason
      : 'internal';
  const [code, exit, action] = problems[reason];
  return { schema: 'freezeci.problem/1', reason, code, exit, action };
}
