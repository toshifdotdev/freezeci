// Keep the shared JSON decoder independent of the diagnostic schema compiler.
// Messages crossing a process boundary are chosen locally. Never reflect input.
export const problems = {
  'malformed-document': [
    'FZ-CFG',
    2,
    'Check the bounded UTF-8 JSON document and remove duplicate fields.',
  ],
  'unsupported-schema': [
    'FZ-CFG',
    2,
    'Use a supported version or inspect only the original fingerprint.',
  ],
  'invalid-contract': [
    'FZ-CFG',
    2,
    'Review required fields, identity, timing and contract invariants.',
  ],
  'invalid-transition': [
    'FZ-INT',
    5,
    'Read the current state before attempting another transition.',
  ],
  'unavailable-operation': [
    'FZ-CFG',
    2,
    'This version supports inspection and inert planning only.',
  ],
  'untrusted-signature': [
    'FZ-PERM',
    3,
    'Check the independent producer public key and original bytes.',
  ],
  'unsafe-input': [
    'FZ-PERM',
    3,
    'Choose a regular unlinked local input within the reviewed directory.',
  ],
  'unavailable-input': ['FZ-STO', 4, 'Check access to the selected local file.'],
  'integrity-mismatch': ['FZ-STO', 4, 'Recheck the original digests and signed policy.'],
  'limit-exceeded': ['FZ-STO', 4, 'Reduce the input to the documented limits.'],
  'process-failed': ['FZ-ENV', 5, 'Check the approved utility and runtime requirements.'],
  cancelled: ['FZ-ENV', 130, 'Check for incomplete work before retrying.'],
  deadline: ['FZ-ENV', 5, 'Review the time budget and whether the operation completed.'],
  conflict: ['FZ-INT', 6, 'Refresh the current plan, revision and request identity.'],
  internal: ['FZ-INT', 5, 'Stop and inspect sanitized diagnostic information.'],
} as const;
export type Reason = keyof typeof problems;
export class ContractError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}
