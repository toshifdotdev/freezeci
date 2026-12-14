import { join } from 'node:path';
import { canonical } from '@freezeci/contracts/v1';
import { fail } from '../errors.js';
import { append, type Session } from '../ledger.js';
import { unique, deduplicated, verifyCapture } from '../evidence.js';
import { room } from '../accounting.js';
import { update } from '../catalog.js';
import { type Capture } from '../model.js';
import { store, verifyObject, sizeOnDisk, objectName, type BlobRef } from '../objects.js';
import { progress } from '../restore/types.js';
import { decrypt, type Guard } from './age.js';
import { outbox, install, record, track } from './journal.js';
import { keyId } from './proof.js';
import { read, discard, type Decoded } from './frame.js';

async function candidates(s: Session, v: Decoded) {
  const { info, index, selected } = v;
  const prior = s.state.captures.get(index.capture);
  if (prior) {
    if (
      s.state.dead.has(prior.id) ||
      prior.manifest !== info.hash ||
      prior.signature !== index.signature ||
      prior.signer !== keyId(index.signer)
    )
      fail('conflict');
    await verifyCapture(s, prior);
    if (prior.imported && canonical(prior.imported.index.witness) !== canonical(index.witness))
      fail('conflict');
  }
  unique(s, info, prior?.id);
  const retained = new Map<string, BlobRef>();
  const missing: Decoded['selected'] = [];
  let peak = 0;
  for (const item of selected) {
    const old = prior?.parts.find((p) => p.component === item.component);
    if (old) {
      retained.set(item.component, old);
      continue;
    }
    const shared = deduplicated(s, item);
    if (shared) {
      verifyObject(s.root, s.ring, shared);
      retained.set(item.component, { ...shared, component: item.component });
    } else {
      missing.push(item);
      peak += sizeOnDisk(item.size);
    }
  }
  const action = !prior
    ? 'adopt'
    : selected.every((x) => prior.parts.some((p) => p.component === x.component))
      ? 'existing'
      : 'supplement';
  if (
    action === 'supplement' &&
    (!prior?.imported ||
      prior.imported.index.selection !== 'database-only' ||
      index.selection !== 'full')
  )
    fail('conflict');
  if (action !== 'existing') room(s.root, s.state, peak);
  return { prior, retained, missing, peak, action };
}
export async function incoming(
  s: Session,
  file: string,
  id: string,
  check: Guard,
  apply: boolean,
  expected?: string,
) {
  if (!s.ring.exchange) fail('missing-key');
  const path = join(outbox(s), file);
  let plan: Awaited<ReturnType<typeof candidates>> | undefined;
  const staged: BlobRef[] = [];
  const { answer: v, file: wire } = await decrypt(
    path,
    s.ring,
    check,
    (stream) =>
      read(s, stream, check, async (value) => {
        const choice = (plan = await candidates(s, value));
        if (!apply || choice.action === 'existing') return discard;
        check();
        const files = Object.fromEntries(choice.missing.map((x) => [objectName(id, x), 'pending']));
        record(s, {
          id,
          direction: 'import',
          peak: choice.peak,
          capture: value.index.capture,
          files,
        });
        progress.getStore()?.('stage-evidence');
        return async (item, source) => {
          if (choice.retained.has(item.component)) return discard(item, source);
          const entry = await store(s.root, s.ring, item, source, id, false, (fd, name) =>
            track(s, id, fd, name),
          );
          staged.push(entry);
        };
      }),
    (file) => {
      if (apply) {
        const approved = JSON.parse(expected ?? '{}');
        if (
          approved.wire !== file.wire ||
          approved.bytes !== file.bytes ||
          approved.inode !== file.inode ||
          approved.device !== file.device
        )
          fail('conflict');
      }
    },
  );
  if (!plan) fail('archive-format');
  const { index, info } = v,
    { prior, action, peak, retained } = plan;
  const receipt =
    action === 'existing'
      ? ((index.selection === 'database-only'
          ? prior?.imported?.first
          : prior?.imported?.receipt) ??
        prior?.producer?.grant ??
        fail('conflict'))
      : id;
  const preview = {
    ...wire,
    action,
    selection: index.selection,
    capture: index.capture,
    investigation: index.investigation,
    project: index.project,
    manifest: info.hash,
    recipient: index.recipient,
    producer: keyId(index.signer),
    exporter: keyId(index.exporter),
    components: index.parts,
    peak,
    receipt,
    authenticated: true,
    executable: false,
    restore: 'Separate approved restore required',
  };
  if (apply && canonical(preview) !== expected) fail('conflict');
  if (!apply || action === 'existing') return preview;
  check();
  const { digest, ...producer } = index.witness;
  if (!digest) fail('producer');
  const c: Capture = {
    id: index.capture,
    project: index.project,
    investigation: index.investigation,
    signer: preview.producer,
    signature: index.signature,
    policy: info.doc.policyDigest,
    attempt: info.attempt,
    manifest: info.hash,
    browserVersion: index.browser,
    fixture: false,
    producer: { ...producer, grant: id },
    created: prior?.created ?? Date.now(),
    days: prior?.days ?? Math.min(s.state.limits.days, info.doc.policy.storage.unpinnedDays),
    componentIds: info.doc.components.map((p) => p.id),
    imported: { index, signature: v.signature, receipt, first: prior?.imported?.first ?? receipt },
    completeness: info.doc.completeness,
    parts: v.selected.map(
      (x) =>
        retained.get(x.component) ??
        staged.find((p) => p.component === x.component) ??
        fail('archive-component'),
    ),
  };
  progress.getStore()?.('commit');
  for (const x of staged) {
    check();
    install(s, id, x.file);
  }
  await verifyCapture(s, c);
  room(s.root, s.state, 0);
  check(true);
  append(s, { type: 'exchange', closed: id, adopt: c });
  update(s.root, s.state);
  return preview;
}
