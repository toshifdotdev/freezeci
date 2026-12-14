export const actions = {
  'age-required':
    'Install the supported Ubuntu age and age-keygen tools. Plaintext export is disabled.',
  recipient:
    'Check the selected age recipient and the intact encrypted header. Keep secret keys private.',
  authentication: 'Check the complete encrypted file and recipient. Authentication failed.',
  'archive-limit': 'Check the supported size, frame, depth and processing limits.',
  'archive-format': 'Use a supported, canonical investigation archive. Reports cannot be adopted.',
  'archive-truncated': 'Obtain the entire file. No partial adoption is allowed.',
  'archive-trailing': 'Reject appended data and obtain the original encrypted file.',
  'archive-duplicate': 'Reject repeated roles and component identifiers.',
  'archive-component': 'Verify required components against the signed original.',
  'archive-digest': 'Obtain unchanged manifest and component bytes from the approved producer.',
  exporter: 'Independently confirm the export key, signature and project scope.',
  producer: 'Check the original producer pin, signature and attempt attestation.',
  destination: 'Select an unused private exchange file in the protected sibling directory.',
  protected: 'Review retained references, working copies and pending operations before cleanup.',
  ownership: 'Verify resource identity, owner and dependencies before recovery.',
  unsafe:
    'Use a private owner-only directory outside the checkout on a supported local Linux filesystem.',
  unavailable:
    'Check the selected home, permissions, disk and credential service. No automatic fallback.',
  locked: 'Unlock the credential store or supply the matching protected input.',
  'missing-key':
    'Restore the matching verified backup. Without any surviving key, encrypted bytes are unrecoverable.',
  'lost-signer':
    'Restore signing custody or explicitly rotate. Preserve historical public verification material.',
  revoked: 'Review the revoked signer. Do not execute this evidence.',
  corrupt: 'Retain the original. Check the authenticated digest and backup before repair.',
  unsupported: 'Use a compatible version. No downgrade or execution is permitted.',
  incomplete: 'Inspect pending reservations and run a reviewed reconciliation.',
  untrusted: 'Check the independently protected signer and witness chain.',
  conflict:
    'Refresh the exact target, generation and plan. Reuse a request only for identical inputs.',
  busy: 'A reader or writer holds the library. Retry after it finishes.',
  denied: 'Obtain fresh owner consent for the exact action, project and target.',
  expired: 'Review a new plan. The previous approval has expired.',
  pinned:
    'Run freezeci storage dependencies CAPTURE. Review pins, retained working copies and checkpoints before removal.',
  quota:
    'Review usage and reservations. Increase the approved local limit or remove eligible items explicitly.',
  reserve:
    'Preserve minimum free disk space. Check the selected filesystem and outstanding operations.',
  catalog: 'Check the protected receipt ledger. Review reconstruction into a fresh catalog.',
  'backup-stale': 'Use an authenticated backup matching this key generation.',
  cancelled: 'No approval. Review the operation state before retrying.',
} as const;
export type Fault = keyof typeof actions;
export class StorageError extends Error {
  readonly reason: Fault;
  constructor(reason: Fault) {
    super(reason);
    this.reason = reason;
  }
}
export function fail(reason: Fault): never {
  throw new StorageError(reason);
}
export function problem(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  const reason =
    error instanceof StorageError && Object.hasOwn(actions, error.reason)
      ? error.reason
      : code === 'ENOSPC'
        ? 'reserve'
        : code === 'ERR_SQLITE_ERROR'
          ? 'catalog'
          : 'unavailable';
  const exit =
    reason === 'cancelled'
      ? 130
      : ['busy', 'conflict', 'pinned', 'expired'].includes(reason)
        ? 6
        : [
              'untrusted',
              'unsafe',
              'denied',
              'locked',
              'revoked',
              'recipient',
              'exporter',
              'producer',
              'ownership',
              'authentication',
            ].includes(reason)
          ? 3
          : reason === 'unsupported'
            ? 2
            : 4;
  return { schema: 'freezeci.storage-error/1', reason, exit, action: actions[reason] };
}
export async function safe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw new StorageError(problem(e).reason);
  }
}
