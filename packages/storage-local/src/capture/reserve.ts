import { randomUUID } from 'node:crypto';
import { Attempt, Request, fingerprint } from '@freezeci/contracts/v1';
import { attemptKey, requestScope } from '@freezeci/core';
import { sha, signature, pair } from '../keys.js';
import { append, type Session } from '../ledger.js';
import { pending, live, type Claim } from '../model.js';
import { room } from '../accounting.js';
import { drift, update } from '../catalog.js';
import { ensureBudget } from '../mutations.js';
import { objectName, sizeOnDisk, type ObjectSpec } from '../objects.js';
import { verifyCapture } from '../evidence.js';
import { fail } from '../errors.js';
import type { Key } from './join.js';
import type { Prepared } from './archive.js';
import type { Enrollment } from './profile.js';
import type { Lease } from './compose.js';
import { stamp, requireCheck } from './process.js';

export function allocate(e: Enrollment, k: Key) {
  requireCheck(
    k.project === e.policy.capture.project &&
      k.selector === e.policy.capture.selector &&
      k.retry <= e.target.retries,
    'identity',
  );
  return Attempt.parse({
    schema: 'freezeci.attempt/1',
    projectId: e.profile.projectId,
    executionId: e.executionId,
    investigationId: randomUUID(),
    captureId: randomUUID(),
    origin: e.origin,
    test: k.selector,
    project: k.project,
    browser: 'chromium',
    repeat: k.repeat,
    retry: k.retry,
  });
}
export function issuer() {
  return pair();
}
export type Producer = {
  key: ReturnType<typeof issuer>;
  approval: string;
  expires: number;
  library: string;
  signer: string;
};
export async function reserve(
  s: Session,
  e: Enrollment,
  p: Prepared,
  l: Lease,
  k: Key,
  attempt: Attempt,
  producer: Producer,
) {
  if (
    s.id !== producer.library ||
    s.ring.signer.id !== producer.signer ||
    s.ring.revoked.includes(producer.signer)
  )
    fail('denied');
  if (Date.now() >= producer.expires) fail('expired');
  if (drift(s.root, s.state) !== 'ok') fail('catalog');
  const active = pending(s.state);
  ensureBudget(s.state.seq, active.length, false);
  const attemptHash = sha(attemptKey(attempt));
  if (
    [...s.state.ops.values()].some((o) => o.payload === attemptHash) ||
    [...s.state.captures.values()].some((c) => c.attempt === attemptHash)
  )
    fail('conflict');
  const nonce = randomUUID();
  const scope = sha(
    JSON.stringify([s.id, attempt.projectId, e.policyDigest, s.ring.signer.id, false]),
  );
  const make = (role: string, size: number, component: string = randomUUID()): ObjectSpec => ({
    role,
    size,
    hash: '',
    component,
    scope,
  });
  const db = make('database', Math.min(e.policy.limits.captureBytes, 24000000)),
    image = make('image', Math.min(e.policy.limits.captureBytes, 200000000)),
    manifest = make('manifest', 262144, attempt.captureId);
  if (s.state.transfers.size) fail('incomplete');
  const prior = live(s.state).find(
    (c) =>
      !c.imported &&
      !c.fixture &&
      c.producer?.image === p.image.slice(7) &&
      c.parts.some((b) => b.role === 'image' && b.scope === scope && b.epoch === s.ring.epoch),
  );
  const reuse = prior?.parts.find((b) => b.role === 'image');
  if (prior && reuse) await verifyCapture(s, prior);
  const peak =
    sizeOnDisk(manifest.size) +
    sizeOnDisk(db.size) +
    (reuse ? 0 : sizeOnDisk(Math.min(image.size, e.policy.limits.captureBytes - db.size)));
  room(s.root, s.state, peak);
  const binding = {
    approval: producer.approval,
    key: producer.key.id,
    nonce,
    lease: l,
    worker: k,
    attempt,
    scope,
    epoch: s.ring.epoch,
    policy: e.policyDigest,
    profile: e.profileDigest,
    prepared: p,
    head: s.state.hash,
    peak,
    db,
    image,
    manifest,
    reuse: reuse?.file ?? null,
  };
  const digest = await fingerprint(binding);
  const request = Request.parse({
    schema: 'freezeci.request/1',
    kind: 'capture',
    principal: s.principal,
    projectId: attempt.projectId,
    requestId: nonce,
    target: attempt.captureId,
    generation: s.ring.epoch,
    revision: s.state.seq,
    mode: null,
    inputDigest: digest,
    policyDigest: e.policyDigest,
    machine: sha(s.id),
  });
  const claim: Claim = {
    request,
    action: 'publish',
    nonce,
    digest,
    expires: producer.expires,
    peak,
    scope: sha(requestScope(request)),
    payload: attemptHash,
    selection: sha(producer.key.pub),
    destinations: [db, image, manifest].map((spec) => objectName(nonce, spec)),
    reclaim: [],
  };
  append(s, { type: 'claim', claim });
  update(s.root, s.state);
  return {
    claim,
    db,
    image,
    manifest,
    reuse,
    config: prior?.producer?.config,
    created: stamp(),
    attempt,
    worker: k.worker,
  };
}
export type Reservation = Awaited<ReturnType<typeof reserve>>;
export function attestation(
  r: Reservation,
  p: Prepared,
  config: string,
  key: Producer,
  e: Enrollment,
  manifest: string,
) {
  return {
    key: key.key.pub,
    grant: r.claim.nonce,
    signature: signature(
      key.key.private,
      Buffer.from('freezeci.producer/1/' + r.claim.digest + '/' + manifest),
    ),
    image: p.image.slice(7),
    config,
    attempt: r.claim.payload,
    worker: r.worker,
    shard: e.target.shard,
    revision: e.target.revision,
  };
}
