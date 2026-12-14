import { canonical, type BuildRef, type Lineage } from '@freezeci/contracts/v1';
import { seal, unseal, wrapping, authenticated, signature, sha } from '../keys.js';
import { append, type Session } from '../ledger.js';
import { update } from '../catalog.js';
import { room } from '../accounting.js';
import { demand, progress, type Work } from '../restore/types.js';
import { dependents, type Snapshot, type StudyEvent } from './state.js';

export type Rows = Map<string, string[]>;
export type Material = { rows: Rows; build: BuildRef | null; parent: Lineage };
export function commit(s: Session, event: StudyEvent, extra?: () => void) {
  append(s, event, false, extra);
  update(s.root, s.state);
}
export function origin(w: Work, id: string, checkpoint = w.parent?.checkpoint ?? null): Lineage {
  return {
    copy: w.copy,
    generation: w.generation,
    revision: w.revision ?? 0,
    checkpoint,
    operation: id,
  };
}
const context = (s: Session, id: string) => 'freezeci.snapshot-content/1/' + s.id + '/' + id;
const proof = (v: Omit<Snapshot, 'seal'>) => Buffer.from('freezeci.checkpoint/1/' + canonical(v));
export function hashRows(rows: Rows) {
  return sha(JSON.stringify([...rows.values()].map((r) => r.slice().sort().join('\n'))));
}
export function retain(
  s: Session,
  w: Work,
  rows: Rows,
  label: string,
  id: string,
  guard: () => void,
) {
  guard();
  demand(
    hashRows(rows) === w.facts && !w.pending && s.state.work.get(w.copy)?.owner === w.owner,
    'facts',
  );
  const bytes = Buffer.from(JSON.stringify([...rows]));
  demand(bytes.length <= 32768 && s.state.snapshots.size < 512, 'capacity');
  const epoch = s.ring.epoch;
  const cipher = seal(wrapping(s.ring, epoch), bytes, context(s, id));
  room(s.root, s.state, cipher.length);
  const content: Omit<Snapshot, 'seal'> = {
    schema: 'freezeci.checkpoint/1',
    id,
    label,
    source: origin(w, id),
    created: Date.now(),
    library: s.id,
    machine: w.machine,
    mode: w.mode,
    capture: w.capture,
    manifest: w.manifest,
    image: w.image,
    build: w.build ?? null,
    profile: w.profile,
    configuration: w.schemaDigest,
    facts: w.facts,
    epoch,
    bytes: cipher.length,
    digest: sha(cipher),
    omissions: [
      'memory',
      'cache',
      'external-services',
      'witnesses',
      'credentials',
      'uncommitted-transactions',
    ],
  };
  const snapshot = { ...content, seal: signature(s.ring.ledger.private, proof(content)) };
  progress.getStore()?.('snapshot');
  guard();
  commit(s, { type: 'retain', snapshot }, () => {
    s.db.exec(
      'CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY, payload BLOB NOT NULL) STRICT',
    );
    s.db.prepare('INSERT INTO checkpoints VALUES(?,?)').run(id, cipher);
  });
  // Check the committed bytes before authorizing a dependent operation.
  openSnapshot(s, id);
  return snapshot;
}
export function openSnapshot(s: Session, id: string) {
  const snapshot = s.state.snapshots.get(id);
  demand(snapshot, 'state');
  const { seal: stamp, ...content } = snapshot;
  demand(
    content.library === s.id &&
      authenticated(s.ring.ledger.pub, proof(content), stamp) &&
      s.state.captures.get(snapshot.capture)?.manifest === snapshot.manifest &&
      !s.state.dead.has(snapshot.capture),
    'authority',
  );
  const row = s.db
    .prepare('SELECT payload FROM checkpoints WHERE id=? AND length(payload)=?')
    .get(id, content.bytes);
  demand(row?.payload instanceof Uint8Array && sha(row.payload) === content.digest, 'receipt');
  const data = unseal(wrapping(s.ring, content.epoch), Buffer.from(row.payload), context(s, id));
  const rows = new Map<string, string[]>(JSON.parse(data.toString()));
  demand(hashRows(rows) === content.facts, 'facts');
  return { snapshot, rows };
}
// The signed inventory is authoritative. Count unreferenced payloads without
// disclosing untrusted identifiers or implicitly taking ownership of them.
export function auditSnapshots(s: Session) {
  const exists = s.db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='checkpoints'")
    .get();
  const stored = exists
    ? Number(s.db.prepare('SELECT count(*) AS n FROM checkpoints').get()?.n)
    : 0;
  let present = 0,
    invalid = 0;
  for (const id of s.state.snapshots.keys()) {
    if (!exists || !s.db.prepare('SELECT 1 FROM checkpoints WHERE id=?').get(id)) continue;
    present++;
    try {
      openSnapshot(s, id);
    } catch {
      invalid++;
    }
  }
  const missing = s.state.snapshots.size - present,
    unowned = stored - present;
  return {
    stored,
    invalid,
    missing,
    unowned,
    healthy: invalid === 0 && missing === 0 && unowned === 0,
  };
}
export function forget(s: Session, id: string) {
  demand(!dependents(s.state, id).length, 'busy');
  commit(s, { type: 'forget', id }, () => {
    demand(s.db.prepare('DELETE FROM checkpoints WHERE id=?').run(id).changes === 1, 'receipt');
  });
}
