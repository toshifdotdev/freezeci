import { custody } from './retention.js';
import { join } from 'node:path';
import { fingerprint } from '@freezeci/contracts/v1';
import { erase, free, stat } from './files.js';
import { sha, rotate } from './keys.js';
import { rewrap, verifyObject } from './objects.js';
import { fail } from './errors.js';
import { backup, append, type Session } from './ledger.js';
import { pending, live, type Claim, type Operation } from './model.js';
import { drift, rebuild, update, snapshotCatalog } from './catalog.js';
import { find, publish, releasable, type Publication } from './evidence.js';
import { effects, receipt, request, type Command, type Review } from './authorization.js';
import { requestScope } from '@freezeci/core';

function clear(s: Session, op: Operation) {
  let reclaimed = 0;
  const c = s.state.captures.get(op.request.target);
  if (!c || !s.state.dead.has(c.id) || s.state.pins.has(c.id) || op.action !== 'remove')
    fail('conflict');
  for (const obj of releasable(s, c)) {
    if (!op.reclaim.includes(obj.file)) continue;
    if (!op.custody || op.custody[obj.file] !== custody(s.root, obj.file)) fail('ownership');
    verifyObject(s.root, s.ring, obj);
    if (op.custody[obj.file] !== custody(s.root, obj.file)) fail('ownership');
    reclaimed += stat(join(s.root, 'objects', obj.file))!.size;
    erase(join(s.root, 'objects', obj.file));
  }
  if (op.reclaim.some((name) => stat(join(s.root, 'objects', name)))) fail('conflict');
  append(s, { type: 'released', nonce: op.nonce });
  return reclaimed;
}
export function ensureBudget(seq: number, pendingCount: number, recovery: boolean) {
  if (seq + pendingCount + (recovery ? 2 : 8) > 20000) fail('quota');
}
export async function execute(
  s: Session,
  plan: Review,
  input: Command,
  authorize: () => Claim,
  parts?: Publication['parts'],
) {
  if (plan.library !== s.id || plan.principal !== s.principal) fail('denied');
  const scope = sha(requestScope(request(plan)));
  const previous = [...s.state.ops.values()].find((o) => o.scope === scope);
  if (previous) {
    if (previous.payload !== plan.details.payload || previous.digest !== plan.digest)
      fail('conflict');
    return receipt(previous);
  }
  if (s.state.seq !== plan.revision) fail('conflict');
  const d = await effects(s, input, plan.nonce);
  if ((await fingerprint(d)) !== (await fingerprint(plan.details))) fail('conflict');
  const claim = authorize();
  const nonce = claim.nonce,
    action = claim.action;
  let reclaimed = 0;
  const old = pending(s.state);
  if (
    action === 'publish' &&
    (!parts || Object.keys(parts).sort().join() !== d.resources.slice(1).sort().join())
  )
    fail('incomplete');
  if ((action === 'reconcile' || action === 'rebuild') && !old.length && d.state === 'ok') {
    return {
      schema: 'freezeci.library-operation/1' as const,
      action,
      operation: nonce,
      request: plan.request,
      selection: d.selection,
      status: 'unchanged' as const,
      fence: s.state.seq,
      executable: false,
    };
  }
  ensureBudget(s.state.seq, old.length, action === 'reconcile');
  append(s, { type: 'claim', claim });
  if (action === 'publish') {
    if (!parts) fail('incomplete');
    const capture = await publish(
      s,
      { manifest: input.manifest!, fixture: input.fixture!, parts },
      nonce,
      claim.selection,
    );
    if (free(s.root) < s.state.limits.minimumFree) fail('reserve');
    append(s, { type: 'commit', nonce, capture });
  } else if (action === 'remove') {
    const c = find(s, d.target);
    for (const b of releasable(s, c)) verifyObject(s.root, s.ring, b);
    append(s, { type: 'tombstone', nonce, id: c.id });
    reclaimed += clear(s, s.state.ops.get(nonce)!);
  } else {
    if (action === 'reconcile') {
      for (const o of old) {
        if (o.status === 'deleting') reclaimed += clear(s, o);
        else append(s, { type: 'abort', nonce: o.nonce });
      }
    }
    if (['rebuild', 'migrate', 'reconcile'].includes(action) && d.state !== 'ok')
      rebuild(s.root, s.state);
    if (action === 'backup') {
      snapshotCatalog(s.root);
      backup(s, nonce);
    }
    if (action === 'rotate-signing') rotate(s.ring, 'signing');
    if (action === 'rotate-encryption') rotate(s.ring, 'encryption');
    if (action === 'revoke' && !s.ring.revoked.includes(d.selection))
      s.ring.revoked.push(d.selection);
    const changed =
      action === 'rotate-signing' || action === 'rotate-encryption' || action === 'revoke';
    const rewrapped = [];
    if (action === 'rewrap') {
      const files = new Set<string>();
      for (const c of live(s.state))
        for (const b of c.parts)
          if (!files.has(b.file) && b.epoch !== s.ring.epoch) {
            files.add(b.file);
            verifyObject(s.root, s.ring, b);
            rewrapped.push(rewrap(s.ring, b));
          }
    }
    append(
      s,
      {
        type: 'finish',
        nonce,
        ...(d.limits ? { limits: d.limits } : {}),
        ...(rewrapped.length ? { rewrapped } : {}),
      },
      changed,
    );
  }
  update(s.root, s.state);
  if (drift(s.root, s.state) !== 'ok') fail('catalog');
  return {
    ...receipt(s.state.ops.get(nonce)!),
    ...(['remove', 'reconcile'].includes(action)
      ? {
          reclaimed,
          estimated: d.cleanup?.reclaimable ?? null,
          verifiedAbsent: true,
          dockerLayersReclaimed: 'unknown',
        }
      : {}),
  };
}
