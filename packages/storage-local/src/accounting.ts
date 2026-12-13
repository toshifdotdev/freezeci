import { inventory, free } from './files.js';
import { live, pending, type State } from './model.js';
import { sizeOnDisk } from './objects.js';
import { fail } from './errors.js';
export function usage(root: string, state: State) {
  const items = inventory(root);
  const { capacity, minimumFree } = state.limits;
  const active = live(state),
    ops = pending(state);
  const expected = new Map<string, number>(),
    held = new Set<string>(),
    removing = new Set<string>();
  for (const o of ops)
    if (o.status === 'deleting')
      for (const b of state.captures.get(o.request.target)!.parts)
        removing.add('objects/' + b.file);
  let logical = 0,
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
        payload += p.size;
        expected.set(key, sizeOnDisk(p.size));
        if (items.get(key) !== sizeOnDisk(p.size)) missing++;
      }
      if (state.pins.has(c.id)) held.add(key);
    }
  let reserved = ops.reduce((n, o) => n + (o.status === 'claimed' ? o.peak : 0), 0);
  for (const [key, size] of items) {
    total += size;
    if (expected.has(key)) {
      unique += size;
      if (held.has(key)) pinned += size;
    } else if (removing.has(key)) pendingDeletion += size;
    else if (
      key.startsWith('objects/') &&
      ops.some((o) => o.status === 'claimed' && o.destinations.includes(key.slice(8)))
    ) {
      staged += size;
      reserved -= size;
    } else if (key.startsWith('staging/')) {
      staged += size;
      if (ops.some((o) => o.status === 'claimed' && key.startsWith('staging/' + o.nonce + '-')))
        reserved -= size;
    } else if (key.startsWith('recovery/')) backup += size;
    else if (!['catalog.sqlite', 'receipts.sqlite', 'gate.sqlite'].includes(key))
      quarantined += size;
  }
  reserved = Math.max(0, reserved);
  const diskFree = free(root);
  const physical = unique + quarantined + staged + pendingDeletion;
  const percent = (100 * (physical + reserved)) / capacity;
  return {
    unit: 'bytes',
    logical,
    uniquePayload: payload,
    deduplicationSavings: logical - payload,
    physical,
    totalLibrary: total,
    overhead: total - physical - backup,
    backup,
    pinned,
    staged,
    quarantined,
    pendingDeletion,
    missingOrWrongLength: missing,
    reserved,
    capacity,
    minimumFree,
    diskFree,
    available: Math.max(0, Math.min(diskFree - minimumFree, capacity - physical) - reserved),
    warning: percent >= 95 ? 'critical' : percent >= 80 ? 'warning' : 'normal',
    unattendedDeletion: false,
  };
}
export function room(root: string, state: State, peak: number) {
  const u = usage(root, state);
  if (u.physical + u.reserved + peak > u.capacity) fail('quota');
  if (u.diskFree < u.minimumFree + u.reserved + peak + 4194304) fail('reserve');
}
