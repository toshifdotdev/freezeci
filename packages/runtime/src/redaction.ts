import { diagnostic, Diagnostic, type Document } from '@freezeci/contracts/v1';

// Project only known fields. Paths, arbitrary messages, cause chains and
// user-supplied values never belong in the public diagnostic channel.
export function sanitized(error: unknown): Diagnostic {
  try {
    return Diagnostic.parse(diagnostic(error));
  } catch {
    return diagnostic(null);
  }
}
export function summary(document: Document) {
  return { version: document.schema, authenticated: false as const, executable: false as const };
}
