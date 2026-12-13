import { ZodError } from 'zod';
import type { Reason } from '@freezeci/contracts';

export const codes = { CFG: 2, PERM: 3, CAP: 4, STO: 4, RST: 5, ENV: 5, DB: 5, INT: 5 } as const;
type Family = keyof typeof codes;

/** Only these curated messages may cross the CLI/report boundary. */
export class FreezeError extends Error {
  constructor(
    readonly family: Family,
    readonly reason: string,
    readonly action: string,
  ) {
    super('FZ-' + family + ' ' + reason);
  }
  get exit() {
    return codes[this.family];
  }
}
export function fail(family: Family, reason: string, action: string): never {
  throw new FreezeError(family, reason, action);
}
export function requireApproval(approved: boolean) {
  if (!approved)
    fail(
      'PERM',
      'Local execution was not approved',
      'Review the dry run, then explicitly pass --approve.',
    );
}
export function diagnostic(error: unknown) {
  if (error instanceof FreezeError) return error;
  if (error instanceof ZodError)
    return new FreezeError(
      'CFG',
      'Invalid option or contract',
      'Check the approved values and schema in the M0 runbook.',
    );
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT')
    return new FreezeError(
      'STO',
      'Local file unavailable',
      'Check the selected home, reference and setup files.',
    );
  if (code === 'EACCES' || code === 'EPERM')
    return new FreezeError(
      'PERM',
      'Local access denied',
      'Check the approved private directory and operator permissions.',
    );
  if (code === 'ENOSPC')
    return new FreezeError(
      'STO',
      'Disk full',
      'Free space on the local evidence disk before retrying.',
    );
  return new FreezeError(
    'INT',
    'Operation could not be completed',
    'Check local permissions, prerequisites and the M0 runbook.',
  );
}
export function reasonFor(error: unknown, fallback: Reason): Reason {
  if (error instanceof FreezeError) {
    if (error.reason === 'Deadline exceeded') return 'timeout';
    if (error.reason === 'Byte limit exceeded') return 'byte-limit';
    if (error.family === 'PERM') return 'unsafe';
  }
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') return 'disk-full';
  return fallback;
}
export const utc = () => new Date().toISOString();
