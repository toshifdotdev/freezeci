import { join } from 'node:path';
import { fingerprint } from '@freezeci/contracts/v1';
import { erase, free } from './files.js';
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
  const c = s.state.captures.get(op.request.target);
  if (!c || !s.state.dead.has(c.id) || s.state.pins.has(c.id) || op.action !== 'remove')
    fail('conflict');
  for (const obj of releasable(s, c)) {
    verifyObject(s.root, s.ring, obj);
    erase(join(s.root, 'objects', obj.file));
  }
  append(s, { type: 'released', nonce: op.nonce });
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
  const d = await effects(s, input, plan.nonce);
  if (s.state.seq !== plan.revision || (await fingerprint(d)) !== (await fingerprint(plan.details)))
    fail('conflict');
  const claim = authorize();
  const nonce = claim.nonce,
    action = claim.action;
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
  if (s.state.seq + old.length + 8 > 20000 && action !== 'reconcile') fail('quota');
  if (s.state.seq + old.length + 2 > 20000) fail('quota');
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
    clear(s, s.state.ops.get(nonce)!);
  } else {
    if (action === 'reconcile') {
      for (const o of old) {
        if (o.status === 'deleting') clear(s, o);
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
  return receipt(s.state.ops.get(nonce)!);
}
