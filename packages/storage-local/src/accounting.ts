import { externalStage } from './exchange/journal.js';
import { inventory, free } from './files.js';
import { live, pending, type State } from './model.js';
import { sizeOnDisk } from './objects.js';
import { fail } from './errors.js';
export function usage(
  root: string,
  state: State,
  measured?: (role: string, bytes: number) => void,
) {
  const items = inventory(root);
  const { capacity, minimumFree } = state.limits;
  const active = live(state),
    ops = pending(state);
  const roles = measured ? new Map<string, string>() : undefined;
  const expected = new Map<string, number>(),
    held = new Set<string>(),
    removing = new Set<string>();
  for (const o of ops)
    if (o.status === 'deleting') for (const file of o.reclaim) removing.add('objects/' + file);
  let residualFiles = 0,
    logical = 0,
    payload = 0,
    unique = 0,
    total = 0,
    pinned = 0,
    staged = 0,
    quarantined = 0,
    pendingDeletion = 0,
    missing = 0,
    backup = 0;
  for (const c of active)
    for (const p of c.parts) {
      const key = 'objects/' + p.file;
      logical += p.size;
      if (!expected.has(key)) {
        roles?.set(key, p.role);
        payload += p.size;
        expected.set(key, sizeOnDisk(p.size));
        if (items.get(key) !== sizeOnDisk(p.size)) missing++;
      }
      if (state.pins.has(c.id)) held.add(key);
    }
  let reserved = ops.reduce((n, o) => n + (o.status === 'claimed' ? o.peak : 0), 0);
  const transfers = [...state.transfers.values()];
  const remaining = new Map(transfers.map((t) => [t.id, t.peak]));
  let externalStaging = 0;
  for (const t of transfers)
    if (t.out) {
      const written = externalStage(root, state, t);
      externalStaging += written;
      staged += written;
      remaining.set(t.id, Math.max(0, t.peak - written));
    }
  for (const [key, size] of items) {
    const transfer = transfers.find(
      (t) =>
        !t.out &&
        Object.keys(t.files).some(
          (f) => key === 'objects/' + f || key === 'staging/' + t.id + '-' + f,
        ),
    );
    if (transfer) remaining.set(transfer.id, Math.max(0, remaining.get(transfer.id)! - size));
    total += size;
    if (expected.has(key)) {
      measured?.(roles?.get(key) ?? 'other', size);
      unique += size;
      if (held.has(key)) pinned += size;
    } else if (transfer) {
      staged += size;
      residualFiles++;
    } else if (removing.has(key)) pendingDeletion += size;
    else if (
      key.startsWith('objects/') &&
      ops.some((o) => o.status === 'claimed' && o.destinations.includes(key.slice(8)))
    ) {
      staged += size;
      reserved -= size;
      residualFiles++;
    } else if (key.startsWith('staging/')) {
      staged += size;
      residualFiles++;
      if (ops.some((o) => o.status === 'claimed' && key.startsWith('staging/' + o.nonce + '-')))
        reserved -= size;
    } else if (key.startsWith('recovery/') && /\.(?:sealed|catalog)$/.test(key)) backup += size;
    else if (
      ![
        'presentation.v1',
        'catalog.sqlite',
        'receipts.sqlite',
        'gate.sqlite',
        'receipts.sqlite-journal',
        'gate.sqlite-journal',
        'catalog.sqlite-journal',
      ].includes(key)
    ) {
      quarantined += size;
      residualFiles++;
    }
  }
  reserved = Math.max(0, reserved) + [...remaining.values()].reduce((a, b) => a + b, 0);
  const diskFree = free(root);
  const checkpoints = [...state.snapshots.values()].reduce((n, v) => n + v.bytes, 0);
  const physical = unique + quarantined + staged + pendingDeletion + checkpoints;
  const percent = (100 * (physical + reserved)) / capacity;
  return {
    unit: 'bytes',
    logical,
    transferReservations: transfers.length,
    workingVolumesLastObserved: [...state.work.values()]
      .filter((w) => w.phase !== 'removed')
      .reduce((n, w) => n + w.diskBytes, 0),
    dockerLayers: 'shared and unattributed',
    offlineExports: 'outside library',
    recoveryHeadroom: 4194304,
    checkpoints,
    uniquePayload: payload,
    deduplicationSavings: logical - payload,
    physical,
    totalLibrary: total,
    overhead: total + externalStaging - physical - backup,
    externalStaging,
    backup,
    pinned,
    residualFiles,
    staged,
    quarantined,
    pendingDeletion,
    missingOrWrongLength: missing,
    reserved,
    capacity,
    minimumFree,
    diskFree,
    available: Math.max(
      0,
      Math.min(diskFree - minimumFree - 4194304, capacity - physical) - reserved,
    ),
    warningPercent: state.limits.warning ?? 80,
    criticalPercent: state.limits.critical ?? 95,
    warning:
      percent >= (state.limits.critical ?? 95)
        ? 'critical'
        : percent >= (state.limits.warning ?? 80)
          ? 'warning'
          : 'normal',
    unattendedDeletion: false,
  };
}
export function room(root: string, state: State, peak: number) {
  const u = usage(root, state);
  if (u.physical + u.reserved + peak > u.capacity) fail('quota');
  if (u.diskFree < u.minimumFree + u.reserved + peak + 4194304) fail('reserve');
}
