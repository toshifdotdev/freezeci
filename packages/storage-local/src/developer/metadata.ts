import { join } from 'node:path';
import type { Component } from '@freezeci/contracts/v1';
import { fail, StorageError } from '../errors.js';
import { find, signedSummary } from '../evidence.js';
import { stat } from '../files.js';
import type { Session } from '../ledger.js';
import type { Capture } from '../model.js';
import { sizeOnDisk } from '../objects.js';

const millis = (time: string | null) => (time === null ? null : Date.parse(time));

// The signed size and digest describe the original. A size match alone cannot
// establish payload integrity. Never open the component for a metadata read.
type Presence = 'omitted' | 'missing' | 'present' | 'corrupt';
function presence(s: Session, c: Capture, item: Component): Presence {
  if (item.role === 'image' && c.imported?.index.selection === 'database-only') return 'omitted';
  const part = c.parts.find((p) => p.component === item.id);
  if (!part) fail('corrupt');
  const file = stat(join(s.root, 'objects', part.file));
  if (!file) return 'missing';
  return file.size === sizeOnDisk(part.size) ? 'present' : 'corrupt';
}

function component(s: Session, c: Capture, item: Component) {
  const { id, role, requiredFor, result } = item;
  const base = { id, role, requiredFor };
  if (result.state !== 'saved')
    return { ...base, state: result.state, reason: result.reason, bytes: null, sha256: null };
  return {
    ...base,
    state: presence(s, c, item),
    reason: null,
    bytes: result.bytes,
    sha256: result.sha256,
  };
}

// Internal projection for one authenticated, locked project read. The service
// replaces component IDs with scoped handles before crossing the API boundary.
export async function metadata(s: Session, project: string, capture: string) {
  const c = find(s, capture);
  if (c.id !== capture || c.project !== project || c.fixture) fail('unavailable');
  // An individual signature or transfer binding cannot expire the paired tab.
  // Session authority is checked separately outside this projection.
  const d = await signedSummary(s, c).catch((error: unknown) => {
    if (
      error instanceof StorageError &&
      [
        'untrusted',
        'revoked',
        'producer',
        'exporter',
        'recipient',
        'authentication',
        'archive-component',
        'corrupt',
        'incomplete',
      ].includes(error.reason)
    )
      fail('unavailable');
    throw error;
  });
  if (d.completeness !== c.completeness) fail('corrupt');
  const t = d.timing;
  const selection: 'original' | 'full' | 'database-only' =
    c.imported?.index.selection ?? 'original';
  return {
    timing: {
      detectedAt: Date.parse(t.detectedAt),
      exportStart: millis(t.exportStart),
      snapshotAt: millis(t.snapshotAt),
      exportEnd: millis(t.exportEnd),
      cleanupStart: millis(t.cleanupStart),
      cleanupEnd: millis(t.cleanupEnd),
      before: t.before,
      after: t.after,
      cleanup: t.cleanup,
      writes: t.writes,
      order: t.order,
    },
    origin: d.attempt.origin.kind,
    selection,
    expected: d.outcome.expected,
    assertion: d.outcome.assertion,
    created: Date.parse(d.createdAt),
    finalized: Date.parse(d.finalizedAt),
    retry: d.attempt.retry,
    test: d.attempt.test,
    status: d.outcome.status,
    completeness: d.completeness,
    pinned: s.state.pins.has(c.id),
    reviewAt: c.created + c.days * 86400000,
    manifest: c.manifest,
    signer: c.signer,
    components: d.components.map((item) => component(s, c, item)),
  };
}
