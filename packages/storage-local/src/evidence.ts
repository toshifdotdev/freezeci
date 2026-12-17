import { original, witness, bind, keyId } from './exchange/proof.js';
import { join } from 'node:path';
import { Id, parseDocument } from '@freezeci/contracts/v1';
import { attemptKey } from '@freezeci/core';
import type { Session } from './ledger.js';
import { authenticated, sha, signature } from './keys.js';
import { fail, problem } from './errors.js';
import { live, type Capture } from './model.js';
import {
  block,
  verifyObject,
  promote,
  store,
  sizeOnDisk,
  type BlobRef,
  type Source,
  type ObjectSpec,
} from './objects.js';
import { stat } from './files.js';

export type Publication = {
  manifest: Uint8Array;
  fixture: boolean;
  parts: Readonly<Record<string, Source>>;
};
export async function describe(
  bytes: Uint8Array,
  fixture: boolean,
  library: string,
  signer: string,
) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 262144 || typeof fixture !== 'boolean')
    fail('unsupported');
  const original = Buffer.from(bytes);
  const doc = await parseDocument(original).catch((e) =>
    fail(e.reason === 'unsupported-schema' ? 'unsupported' : 'corrupt'),
  );
  if (doc.schema !== 'freezeci.capture/1') fail('unsupported');
  const attempt = doc.attempt,
    hash = sha(original);
  const scope = sha(
    JSON.stringify([library, attempt.projectId, doc.policyDigest, signer, fixture]),
  );
  const specs: ObjectSpec[] = [
    { role: 'manifest', component: attempt.captureId, hash, size: original.byteLength, scope },
  ];
  for (const c of doc.components)
    if (c.result.state === 'saved')
      specs.push({
        role: c.role,
        component: c.id,
        hash: c.result.sha256,
        size: c.result.bytes,
        scope,
      });
  return {
    doc,
    original,
    specs,
    hash,
    attempt: sha(attemptKey(attempt)),
    peak: specs.reduce((n, x) => n + sizeOnDisk(x.size), 0),
  };
}
export function signed(bytes: Buffer, fixture: boolean) {
  return Buffer.concat([
    Buffer.from(fixture ? 'freezeci.fixture/1\0' : 'freezeci.capture/1\0'),
    bytes,
  ]);
}
export function find(s: Session, id: string) {
  if (!Id.safeParse(id).success || s.state.dead.has(id)) fail('unavailable');
  const c = s.state.captures.get(id);
  if (!c) fail('unavailable');
  return c;
}
export function verifyCapture(s: Session, c: Capture) {
  return boundCapture(s, c, (part) => {
    verifyObject(s.root, s.ring, part);
  });
}

// Listing attests only to the signed manifest and its bindings to the ledger.
// The caller cannot substitute this projection for full payload verification.
export async function signedSummary(s: Session, c: Capture) {
  const {
    attempt,
    outcome,
    comparisonOf,
    createdAt,
    timing,
    components,
    completeness,
    finalizedAt,
  } = await boundCapture(s, c, () => {});
  return {
    attempt,
    outcome,
    comparisonOf,
    createdAt,
    timing,
    components,
    completeness,
    finalizedAt,
  };
}

async function boundCapture(s: Session, c: Capture, inspectPart: (p: BlobRef) => void) {
  const imported = c.imported?.index;
  if (!c.fixture && !imported) {
    const p = c.producer;
    const op = p ? s.state.ops.get(p.grant) : undefined;
    if (
      !p ||
      !op ||
      op.action !== 'publish' ||
      op.request.target !== c.id ||
      op.request.projectId !== c.project ||
      op.request.policyDigest !== c.policy ||
      op.selection !== sha(p.key) ||
      op.payload !== p.attempt ||
      p.attempt !== c.attempt ||
      !authenticated(
        p.key,
        Buffer.from('freezeci.producer/1/' + op.digest + '/' + c.manifest),
        p.signature,
      )
    )
      fail('untrusted');
  }
  const pub = c.imported
    ? original(s.state.trusted, c.imported, s.ring.exchange?.recipient ?? fail('missing-key'))
    : s.ring.public[c.signer];
  if (!pub) fail('untrusted');
  if (s.ring.revoked.includes(c.signer)) fail('revoked');
  const manifest = c.parts.find((p) => p.role === 'manifest');
  if (!manifest) fail('incomplete');
  const bytes = verifyObject(s.root, s.ring, manifest);
  if (imported) {
    if (
      c.fixture ||
      keyId(pub) !== c.signer ||
      imported.signature !== c.signature ||
      imported.capture !== c.id ||
      imported.project !== c.project ||
      imported.investigation !== c.investigation ||
      imported.witness.attempt !== c.attempt
    )
      fail('producer');
    witness(imported, bytes);
    bind(imported, c.parts);
  }
  if (!authenticated(pub, signed(bytes, c.fixture), c.signature) || sha(bytes) !== c.manifest)
    fail('untrusted');
  const { doc, specs: all, attempt } = await describe(bytes, c.fixture, s.id, c.signer);
  if (imported) bind(imported, all);
  const specs = all.filter((p) => imported?.selection !== 'database-only' || p.role !== 'image');
  if (
    c.project !== doc.attempt.projectId ||
    attempt !== c.attempt ||
    c.investigation !== doc.attempt.investigationId ||
    c.id !== doc.attempt.captureId ||
    c.policy !== doc.policyDigest ||
    specs.length !== c.parts.length
  )
    fail('corrupt');
  if (
    !c.fixture &&
    (!c.producer ||
      doc.attempt.origin.checkout !== c.producer.revision ||
      (doc.attempt.origin.kind === 'github-actions' &&
        doc.attempt.origin.shard !== c.producer.shard) ||
      (doc.build.state === 'verified' &&
        (doc.build.image !== c.producer.image || doc.build.config !== c.producer.config)))
  )
    fail('untrusted');
  for (const expected of specs) {
    const part = c.parts.find((p) => p.component === expected.component);
    if (
      !part ||
      part.size !== expected.size ||
      part.hash !== expected.hash ||
      part.role !== expected.role ||
      part.scope !== expected.scope
    )
      fail('corrupt');
    if (part.role !== 'manifest') inspectPart(part);
  }
  return doc;
}
export async function inspect(s: Session, c: Capture) {
  let status: string;
  try {
    await verifyCapture(s, c);
    status = c.completeness === 'complete' ? 'verified' : 'incomplete';
  } catch (e) {
    status = problem(e).reason;
  }
  return {
    id: c.id,
    project: c.project,
    investigation: c.investigation,
    manifest: c.manifest,
    signer: c.signer,
    availability: c.imported?.index.selection ?? 'original',
    adoption: c.imported?.receipt ?? null,
    origin: c.imported ? 'imported' : c.fixture ? 'generated-fixture' : 'synthetic-application',
    completeness: c.completeness,
    status,
    executable: false,
    pinned: s.state.pins.has(c.id),
    eligibleForReview: !s.state.pins.has(c.id) && Date.now() >= c.created + c.days * 86400000,
    components: c.parts.map((p) => ({
      id: p.component,
      role: p.role,
      size: p.size,
      sha256: p.hash,
      epoch: p.epoch,
    })),
  };
}
export async function* chunks(bytes: Uint8Array) {
  for (let i = 0; i < bytes.length; i += block) yield bytes.subarray(i, i + block);
}
export function deduplicated(s: Session, item: ObjectSpec) {
  return item.role === 'image'
    ? live(s.state)
        .flatMap((c) => c.parts)
        .find(
          (p) =>
            p.role === 'image' &&
            p.scope === item.scope &&
            p.hash === item.hash &&
            p.size === item.size &&
            p.epoch === s.ring.epoch,
        )
    : undefined;
}
export function unique(s: Session, doc: Awaited<ReturnType<typeof describe>>, same?: string) {
  const ids = new Set([
    doc.doc.attempt.investigationId,
    doc.doc.attempt.captureId,
    ...doc.doc.components.map((x) => x.id),
  ]);
  if (ids.size !== doc.doc.components.length + 2) fail('conflict');
  for (const prior of s.state.captures.values()) {
    if (same === prior.id) continue;
    if (prior.componentIds?.some((id) => ids.has(id))) fail('conflict');
    if (
      prior.attempt === doc.attempt ||
      ids.has(prior.investigation) ||
      prior.parts.some((p) => ids.has(p.component))
    )
      fail('conflict');
  }
}
export async function publish(s: Session, publication: Publication, op: string, expected: string) {
  const { doc, hash, original, specs, attempt } = await describe(
    publication.manifest,
    publication.fixture,
    s.id,
    s.ring.signer.id,
  );
  const { captureId: id, investigationId: investigation, projectId: project } = doc.attempt;
  if (
    hash !== expected ||
    Object.keys(publication.parts).sort().join() !==
      specs
        .slice(1)
        .map((x) => x.component)
        .sort()
        .join()
  )
    fail('conflict');
  const used = new Set<string>();
  for (const prior of s.state.captures.values()) {
    if (prior.attempt === attempt) fail('conflict');
    used.add(prior.investigation);
    for (const id of prior.componentIds ?? []) used.add(id);
    for (const part of prior.parts) used.add(part.component);
  }
  if (used.has(investigation) || specs.some((x) => used.has(x.component))) fail('conflict');
  const parts: BlobRef[] = [];
  const signer = s.ring.signer;
  if (s.ring.revoked.includes(signer.id)) fail('revoked');
  for (const item of specs) {
    const source = item.role === 'manifest' ? chunks(original) : publication.parts[item.component];
    if (!source) fail('incomplete');
    const shared = deduplicated(s, item);
    if (shared) {
      verifyObject(s.root, s.ring, shared);
      await checkStream(source, item);
      parts.push({ ...shared, component: item.component });
      continue;
    }
    const part = await store(s.root, s.ring, item, source, op);
    promote(s.root, part, op);
    parts.push(part);
  }
  const capture: Capture = {
    id,
    investigation,
    project,
    policy: doc.policyDigest,
    attempt,
    manifest: hash,
    created: Date.now(),
    days: Math.min(s.state.limits.days, doc.policy.storage.unpinnedDays),
    signer: signer.id,
    fixture: publication.fixture,
    signature: signature(signer.private, signed(original, publication.fixture)),
    parts,
    completeness: doc.completeness,
  };
  await verifyCapture(s, capture);
  return capture;
}
import { createHash } from 'node:crypto';
async function checkStream(source: Source, item: ObjectSpec) {
  const digest = createHash('sha256');
  let count = 0;
  for await (const chunk of source) {
    if (
      !(chunk instanceof Uint8Array) ||
      !chunk.length ||
      chunk.length > block ||
      (count += chunk.length) > item.size
    )
      fail('corrupt');
    digest.update(chunk);
  }
  if (count !== item.size || digest.digest('hex') !== item.hash) fail('corrupt');
}
export function releasable(s: Session, c: Capture) {
  const needed = new Set(
    live(s.state)
      .filter((x) => x.id !== c.id)
      .flatMap((x) => x.parts.map((p) => p.file)),
  );
  return c.parts.filter((p) => !needed.has(p.file) && stat(join(s.root, 'objects', p.file)));
}
