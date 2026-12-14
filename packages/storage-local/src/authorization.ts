import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { custody, retention } from './retention.js';
import { free, stat } from './files.js';
import { fingerprint, Request, Id, Hash } from '@freezeci/contracts/v1';
import { discover, requestScope } from '@freezeci/core';
import { challenge, consent } from '@freezeci/trust';
import { z } from 'zod';
import { sha } from './keys.js';
import { fail } from './errors.js';
import { sizeOnDisk, objectName, verifyObject } from './objects.js';
import { find, describe, releasable, unique, deduplicated } from './evidence.js';
import { pending, verbs, type Claim, type Operation, type Limits, type Verb } from './model.js';
import type { Session } from './ledger.js';
import { drift } from './catalog.js';
import { room } from './accounting.js';

export type Command = {
  action: Verb;
  target?: string;
  manifest?: Uint8Array;
  fixture?: boolean;
  limits?: Limits;
  requestId?: string;
};
function operation(action: Verb): 'capture' | 'remove' | 'edit' {
  return action === 'publish' ? 'capture' : action === 'remove' ? 'remove' : 'edit';
}
const Config = z
  .strictObject({
    capacity: z.int().positive(),
    minimumFree: z.int().positive(),
    days: z.int().min(1).max(36500),
    warning: z.int().min(1).max(99).optional(),
    critical: z.int().min(2).max(100).optional(),
  })
  .refine((v) => (v.warning ?? 80) < (v.critical ?? 95));
export async function effects(s: Session, input: Command, nonce: string) {
  const { action } = input;
  if (!verbs.includes(action)) fail('unsupported');
  if (s.state.transfers.size && !['reconcile', 'rebuild'].includes(action)) fail('incomplete');
  const isPublish = action === 'publish',
    hasCapture = ['remove', 'pin', 'unpin'].includes(action);
  const wantsTarget = hasCapture || action === 'revoke';
  if (
    wantsTarget !== !!input.target ||
    isPublish !== !!input.manifest ||
    (action === 'limits') !== !!input.limits ||
    (!isPublish && input.fixture !== undefined)
  )
    fail('denied');
  if (isPublish && input.fixture !== true) fail('denied');
  const current = drift(s.root, s.state);
  const administrative = ['rebuild', 'migrate', 'reconcile'].includes(action);
  if (current === 'migration' && action !== 'migrate') fail('catalog');
  if (current === 'unsupported') fail('unsupported');
  if (!administrative && current !== 'ok') fail('catalog');
  if (!administrative && pending(s.state).length) fail('incomplete');
  if (action === 'migrate' && current !== 'migration') fail('conflict');
  if (action === 'limits' && !Config.safeParse(input.limits).success) fail('unsupported');
  if (action === 'backup' || (administrative && current !== 'ok')) {
    const catalogSize = stat(join(s.root, 'catalog.sqlite'))?.size ?? 0;
    if (
      free(s.root) <
      s.state.limits.minimumFree + 4194304 + catalogSize * (action === 'backup' ? 1 : 2)
    )
      fail('reserve');
  }
  const c = hasCapture ? find(s, input.target!) : undefined;
  if (
    action === 'remove' &&
    ([...s.state.work.values()].some((w) => w.capture === c!.id && w.phase !== 'removed') ||
      [...s.state.snapshots.values()].some((v) => v.capture === c!.id))
  )
    fail('pinned');
  if (action === 'remove' && s.state.pins.has(c!.id)) fail('pinned');
  if (
    action === 'revoke' &&
    (!Hash.safeParse(input.target).success || !s.ring.public[input.target!])
  )
    fail('untrusted');
  const destinations: string[] = [];
  const doc = isPublish
    ? await describe(input.manifest!, input.fixture!, s.id, s.ring.signer.id)
    : null;
  if (doc) {
    if (s.ring.revoked.includes(s.ring.signer.id)) fail('revoked');
    if (s.state.captures.has(doc.doc.attempt.captureId)) fail('conflict');
    unique(s, doc);
    doc.peak = 0;
    for (const spec of doc.specs) {
      const shared = deduplicated(s, spec);
      if (shared) verifyObject(s.root, s.ring, shared);
      else {
        destinations.push(objectName(nonce, spec));
        doc.peak += sizeOnDisk(spec.size);
      }
    }
    room(s.root, s.state, doc.peak);
  }
  const target = doc?.doc.attempt.captureId ?? c?.id ?? s.id;
  const selection = doc?.hash ?? input.target ?? s.id;
  const payload = await fingerprint({
    action,
    selection,
    fixture: input.fixture ?? null,
    limits: input.limits ?? null,
  });
  const cleanup = c && action === 'remove' ? retention(s, c) : null;
  if (cleanup?.protected.some((reason) => reason !== 'missing-or-wrong-length')) fail('incomplete');
  const reclaim = c && cleanup ? releasable(s, c).map((p) => p.file) : [];
  const owned = Object.fromEntries(reclaim.map((file) => [file, custody(s.root, file)]));
  const { risk, required } = discover(operation(action));
  return {
    action,
    target,
    selection,
    payload,
    destinations,
    risk,
    capabilities: required,
    project: doc?.doc.attempt.projectId ?? c?.project ?? s.id,
    policy: doc?.doc.policyDigest ?? c?.policy ?? sha(s.id),
    head: s.state.hash,
    peak: doc?.peak ?? 0,
    state: current,
    fixture: input.fixture ?? null,
    limits: input.limits ?? null,
    resources: c
      ? c.parts.map((p) => p.file)
      : doc
        ? doc.specs.map((p) => p.component)
        : pending(s.state).map((o) => o.nonce),
    reclaim,
    custody: owned,
    cleanup,
    reference: c?.manifest ?? null,
    signer: s.ring.signer.id,
    epoch: s.ring.epoch,
  };
}
export async function propose(
  s: Session,
  input: Command,
  seed?: { nonce: string; issued: number },
) {
  const nonce = seed?.nonce ?? randomUUID();
  const details = await effects(s, input, nonce);
  const issuedMs = seed?.issued ?? Date.now();
  const data = {
    schema: 'freezeci.library-plan/1' as const,
    revision: s.state.seq,
    request: input.requestId ?? randomUUID(),
    principal: s.principal,
    library: s.id,
    nonce,
    issuedMs,
    expiresMs: issuedMs + 300000,
    details,
  };
  if (!Id.safeParse(data.request).success) fail('denied');
  return { ...data, digest: await fingerprint(data) };
}
export type Review = Awaited<ReturnType<typeof propose>>;
export function request(plan: Review) {
  const d = plan.details;
  // Administrative actions share the conservative modification scope. Exact
  // verbs and affected resources remain bound in the library plan digest.
  const input = Request.safeParse({
    schema: 'freezeci.request/1',
    principal: plan.principal,
    projectId: d.project,
    kind: operation(d.action),
    requestId: plan.request,
    target: d.target === d.project ? plan.nonce : d.target,
    generation: d.epoch,
    revision: plan.revision,
    mode: null,
    inputDigest: plan.digest,
    policyDigest: d.policy,
    machine: sha(plan.library),
  });
  if (!input.success) fail('denied');
  return input.data;
}
export async function claimFor(
  plan: Review,
  confirm: (review: Review) => Promise<boolean>,
  signal: AbortSignal,
) {
  const { digest, ...body } = plan;
  if ((await fingerprint(body)) !== digest) fail('denied');
  const c = await challenge({
    schema: 'freezeci.change/1',
    action: 'apply',
    operation: plan.nonce,
    principal: sha(plan.principal),
    workspace: sha(plan.library),
    inputs: digest,
    issuedMs: plan.issuedMs,
    expiresMs: plan.expiresMs,
  });
  const answer = await confirm(structuredClone(plan));
  if (answer !== true || signal.aborted) fail('denied');
  const check = consent(c, 'yes', Date.now, signal);
  return () => {
    if (signal.aborted) fail('denied');
    try {
      check(c.digest);
    } catch {
      fail('expired');
    }
    const req = request(plan);
    const claim: Claim = {
      request: req,
      action: plan.details.action,
      nonce: plan.nonce,
      digest,
      expires: plan.expiresMs,
      peak: plan.details.peak,
      scope: sha(requestScope(req)),
      payload: plan.details.payload,
      selection: plan.details.selection,
      destinations: plan.details.destinations,
      reclaim: plan.details.reclaim,
      custody: plan.details.custody,
    };
    return claim;
  };
}
export function receipt(op: Operation) {
  return {
    schema: 'freezeci.library-operation/1' as const,
    action: op.action,
    operation: op.nonce,
    request: op.request.requestId,
    selection: op.selection,
    status: op.status,
    reservation: op.peak,
    fence: op.fence,
    executable: false,
  };
}
