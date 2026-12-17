import { mkdirSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonical, type Exchange } from '@freezeci/contracts/v1';
import { append, type Session } from '../ledger.js';
import { room } from '../accounting.js';
import { fail } from '../errors.js';
import { pending } from '../model.js';
import { sha } from '../keys.js';
import { sync } from '../files.js';
import { drift, update } from '../catalog.js';
import { progress } from '../restore/types.js';
import { scope } from './proof.js';
import { identity, initialize, type Guard } from './age.js';
import { directory, recovery } from './journal.js';
import { outgoing, send } from './outgoing.js';
import { incoming } from './incoming.js';

export function publicIdentity(s: Session) {
  const x = identity(s.ring);
  return {
    producer: s.ring.signer.id,
    exporter: x.exporter.id,
    recipient: x.recipient,
    fingerprint: sha(x.recipient),
    trusted: [...s.state.trusted],
    destination: '<library>.exchange',
  };
}
type Review = { project: string; details: Record<string, unknown> };
export async function inspectChange(
  s: Session,
  a: Exchange,
  id: string,
  guard: Guard,
): Promise<Review> {
  const project = s.id;
  guard();
  if (a.command === 'storage recover')
    return { project, details: recovery(s, a.target, false, guard) };
  if (s.state.seq > 19980) fail('quota');
  if (pending(s.state).length || s.state.transfers.size) fail('incomplete');
  if (drift(s.root, s.state) !== 'ok') fail('catalog');
  switch (a.command) {
    case 'exchange init':
      if (s.ring.exchange || lstatSync(s.root + '.exchange', { throwIfNoEntry: false }))
        fail('destination');
      return {
        project,
        details: {
          keys: 'New X25519 recipient and separate Ed25519 exporter in encrypted library custody',
          destination: '<library>.exchange',
          backup:
            'Refresh the protected backup after enrollment. Losing the recipient key prevents offline recovery.',
        },
      };
    case 'exchange trust':
    case 'exchange revoke': {
      identity(s.ring);
      const binding = scope(a.project, a.role, a.fingerprint);
      if (
        a.command === 'exchange trust' &&
        s.state.trusted.has(
          scope(a.project, a.role === 'producer' ? 'exporter' : 'producer', a.fingerprint),
        )
      )
        fail('denied');
      if (a.command === 'exchange revoke' && !s.state.trusted.has(binding)) fail('untrusted');
      return {
        project: a.project,
        details: {
          binding,
          allowed: a.command === 'exchange trust',
          warning:
            'Verify fingerprints independently. Revocation blocks future verification but cannot recall copies.',
        },
      };
    }
    case 'exchange export':
    case 'exchange report': {
      const { preview } = await outgoing(s, a, id);
      room(s.root, s.state, preview.wireBytes);
      return { project: s.state.captures.get(a.target)!.project, details: preview };
    }
    case 'exchange adopt': {
      const details = await incoming(s, a.file, id, guard, false);
      return { project: details.project, details };
    }
    default:
      fail('unsupported');
  }
}
export async function exchange(
  s: Session,
  a: Exchange,
  id: string,
  expected: Record<string, unknown>,
  guard: Guard,
) {
  const check: Guard = (boundary) => guard(boundary);
  check(true);
  if (a.command === 'exchange adopt') {
    if (s.state.seq > 19980) fail('quota');
    if (pending(s.state).length || s.state.transfers.size || drift(s.root, s.state) !== 'ok')
      fail('incomplete');
    progress.getStore()?.('decryption');
    return incoming(s, a.file, id, check, true, canonical(expected));
  }
  if (a.command === 'exchange export' || a.command === 'exchange report') {
    if (s.state.seq > 19980) fail('quota');
    if (pending(s.state).length || s.state.transfers.size || drift(s.root, s.state) !== 'ok')
      fail('incomplete');

    const prepared = await outgoing(s, a, id);
    if (canonical(expected) !== canonical(prepared.preview)) fail('conflict');
    return send(s, id, a, prepared, check);
  }
  const current = await inspectChange(s, a, id, check);
  if (canonical(expected) !== canonical(current.details)) fail('conflict');
  check(true);
  if (a.command === 'storage recover') return recovery(s, a.target, true, check);
  if (a.command === 'exchange init') {
    const keys = initialize();
    check(true);
    mkdirSync(s.root + '.exchange', { mode: 0o700 });
    sync(dirname(s.root));
    s.ring.exchange = keys;
    append(s, { type: 'exchange', directory: directory(s.root) }, true);
    update(s.root, s.state);
    return publicIdentity(s);
  }
  if (a.command === 'exchange trust' || a.command === 'exchange revoke') {
    const trust = {
      scope: scope(a.project, a.role, a.fingerprint),
      allowed: a.command === 'exchange trust',
    };
    append(s, { type: 'exchange', trust });
    update(s.root, s.state);
    return trust;
  }
  fail('unsupported');
}
