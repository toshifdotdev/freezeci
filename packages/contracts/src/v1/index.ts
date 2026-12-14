import { z } from 'zod';
import { ContractError } from './errors.js';
import { Diagnostic } from './diagnostic.js';
import { Observation, Progress } from './events.js';
import { Attempt, Outcome } from './identity.js';
import { Manifest, Signature, matchesPolicy } from './manifest.js';
import { Descriptor, Plan, PlanBody, Request, matchesPlan } from './operation.js';
import { Policy } from './policy.js';
import { decodeDocument } from './json.js';

export * from './errors.js';
export * from './diagnostic.js';
export * from './events.js';
export * from './developer.js';
export * from './study.js';
export * from './exchange.js';
export * from './identity.js';
export * from './manifest.js';
export * from './operation.js';
export * from './policy.js';
export { canonical, fingerprint, maxDocumentBytes, decodeDocument } from './json.js';

const Document = z.discriminatedUnion('schema', [
  Attempt,
  Outcome,
  Manifest,
  Signature,
  Policy,
  Request,
  Plan,
  PlanBody,
  Descriptor,
  Progress,
  Observation,
  Diagnostic,
]);
export type Document = z.infer<typeof Document>;
export const versions = Object.freeze(Document.options.map((o) => o.shape.schema.value));
export async function parseDocument(bytes: Uint8Array): Promise<Document> {
  const raw = decodeDocument(bytes);
  if (!raw || typeof raw !== 'object' || !('schema' in raw) || typeof raw.schema !== 'string')
    throw new ContractError('invalid-contract');
  if (!versions.some((v) => v === raw.schema)) throw new ContractError('unsupported-schema');
  const parsed = Document.safeParse(raw);
  if (!parsed.success) throw new ContractError('invalid-contract');
  const doc = parsed.data;
  if (
    (doc.schema === 'freezeci.capture/1' && !(await matchesPolicy(doc))) ||
    (doc.schema === 'freezeci.envelope/1' && !(await matchesPlan(doc)))
  )
    throw new ContractError('integrity-mismatch');
  return doc;
}
