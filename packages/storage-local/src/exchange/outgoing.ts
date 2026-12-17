import { join } from 'node:path';
import {
  ArchiveIndex,
  canonical,
  archiveLimits as limits,
  type Exchange,
  type SelectedReport,
} from '@freezeci/contracts/v1';
import { find, verifyCapture } from '../evidence.js';
import { authenticated, sha, signature } from '../keys.js';
import { fail } from '../errors.js';
import { append, type Session } from '../ledger.js';
import { room } from '../accounting.js';
import { profile } from '../restore/profiles.js';
import { progress } from '../restore/types.js';
import { update } from '../catalog.js';
import { encode, length } from './frame.js';
import { encrypt, wireSize, identity, inspectWire, type Guard } from './age.js';
import { certificate, bind, scope, exportMessage, verifyIndex } from './proof.js';
import { destination, outbox, partial, record, install, track } from './journal.js';

type Outgoing = Extract<Exchange, { recipient: string }>;
const omitted = [
  'trace',
  'raw logs',
  'working copies',
  'checkpoints',
  'edits',
  'build replacements',
  'credentials',
  'private keys',
  'paths',
  'grants',
  'SQL history',
  'environment',
  'attachments',
];
// A reviewed projection is a point-in-time observation. Only the local journal
// signer can issue a projection for this head, destination and one request.
export function supportMessage(s: Session, report: Omit<SelectedReport, 'proof'>) {
  return Buffer.from(
    'freezeci.support-selection/1\0' +
      canonical([s.id, s.principal, s.state.hash, s.ring.epoch, report]),
  );
}
export function verifySupport(s: Session, a: SelectedReport, id: string) {
  const { proof, ...report } = a;
  if (
    a.request !== id ||
    !Object.values(a.fields).some((v) => v !== null) ||
    !authenticated(s.ring.ledger.pub, supportMessage(s, report), proof)
  )
    fail('denied');
  if (Date.now() < a.checkedAt || Date.now() >= a.checkedAt + 60000) fail('expired');
}
export async function outgoing(s: Session, a: Outgoing, request?: string) {
  if (a.command === 'exchange report' && (a.kind === 'support' || a.kind === 'field')) {
    if (!request) fail('denied');
    verifySupport(s, a, request);
  }
  destination(s, a.file);
  const c = find(s, a.target),
    p = c.producer;
  const op = p ? s.state.ops.get(p.grant) : undefined;
  if (c.imported || c.fixture || !p || op?.status !== 'committed' || !c.browserVersion)
    fail('denied');
  const d = await verifyCapture(s, c);
  await profile(d).catch(() => fail('unsupported'));
  if (
    d.timing.order !== 'proved' ||
    d.recipe.mode === 'absent' ||
    c.parts.some((x) => !['manifest', 'database', 'image'].includes(x.role))
  )
    fail('unsupported');
  const { exporter } = identity(s.ring);
  const details = {
    capture: c.id,
    investigation: c.investigation,
    manifest: c.manifest,
    producer: c.signer,
    exporter: exporter.id,
    recipient: sha(a.recipient),
    destination: '<library>.exchange/' + a.file,
    warning:
      'Private synthetic data. Offline copies cannot be recalled. Delivery and recipient decryption remain unverified.',
  };
  if (a.command === 'exchange report') {
    // Fixed projections only. Raw application logs and arbitrary table names never enter a report.
    const data =
      a.kind === 'support' || a.kind === 'field'
        ? Object.fromEntries(Object.entries(a.fields).filter(([, value]) => value !== null))
        : a.kind === 'table'
          ? { columns: ['role', 'bytes'], rows: c.parts.map((x) => [x.role, x.size]) }
          : a.kind === 'log'
            ? {
                events: [
                  { stage: 'capture', outcome: d.outcome.status },
                  { stage: 'cleanup', outcome: d.timing.cleanup },
                ],
              }
            : {
                capture: c.completeness,
                order: d.timing.order,
                verified: true,
                componentCount: c.parts.length,
              };
    const report = {
      schema: 'freezeci.' + a.kind + '/1',
      data,
      recipient: details.recipient,
      exporter: exporter.pub,
      restorable: false,
    };
    const raw = Buffer.from(
      canonical({
        ...report,
        signature: signature(
          exporter.private,
          Buffer.from('freezeci.report/1\0' + canonical(report)),
        ),
      }),
    );
    if (raw.length > limits.report) fail('archive-limit');
    return {
      preview: {
        ...details,
        included: data,
        excluded: ['all original objects', ...omitted],
        format: report.schema,
        restoration: 'non-restorable',
        plain: raw.length,
        wireBytes: wireSize(raw.length),
      },
      source: async function* () {
        yield raw;
      },
    };
  }
  const parts = (
    a.selection === 'full' ? ['manifest', 'database', 'image'] : ['manifest', 'database']
  ).map((role) => {
    const x = c.parts.find((y) => y.role === role) ?? fail('archive-component');
    return { role, component: x.component, hash: x.hash, size: x.size };
  });
  const { grant, ...attestation } = p;
  if (grant !== op.nonce) fail('producer');
  if (c.signer !== s.ring.signer.id) fail('producer');
  const proof = certificate({
    capture: c.id,
    project: c.project,
    signature: c.signature,
    browser: c.browserVersion,
    witness: { ...attestation, digest: op.digest },
  });
  const value = ArchiveIndex.safeParse({
    certificate: signature(s.ring.signer.private, proof),
    schema: 'freezeci.archive/1',
    capture: c.id,
    investigation: c.investigation,
    selection: a.selection,
    project: c.project,
    recipient: details.recipient,
    exporter: exporter.pub,
    signer: s.ring.public[c.signer],
    signature: c.signature,
    browser: c.browserVersion,
    witness: { ...attestation, digest: op.digest },
    parts,
  });
  if (!value.success) fail('unsupported');
  const index = value.data,
    sig = signature(exporter.private, exportMessage(index));
  verifyIndex(
    new Set([scope(c.project, 'producer', c.signer), scope(c.project, 'exporter', exporter.id)]),
    index,
    sig,
    a.recipient,
  );
  bind(index, c.parts);
  const n = length(index, sig);
  return {
    preview: {
      ...details,
      format: index.schema,
      included: parts,
      excluded: a.selection === 'full' ? omitted : ['application image bytes', ...omitted],
      restoration: a.selection,
      plain: n,
      wireBytes: wireSize(n),
    },
    source: (check: Guard) => encode(s, c, index, sig, check),
  };
}
export async function send(
  s: Session,
  id: string,
  a: Outgoing,
  prepared: Awaited<ReturnType<typeof outgoing>>,
  check: Guard,
) {
  const { preview } = prepared;
  const peak = preview.wireBytes;
  room(s.root, s.state, peak);
  check();
  record(s, {
    direction: 'export',
    id,
    capture: a.target,
    peak,
    out: a.file,
    files: { archive: 'pending' },
  });
  progress.getStore()?.('encrypt');
  const v = await encrypt(partial(s, id), a.recipient, prepared.source(check), peak, check, (fd) =>
    track(s, id, fd, 'archive'),
  );
  record(s, { ...s.state.transfers.get(id)!, published: v.wire });
  check();
  progress.getStore()?.('commit');
  check();
  if (inspectWire(partial(s, id), check).wire !== v.wire) fail('ownership');
  check(true);
  if (
    a.command === 'exchange report' &&
    (a.kind === 'support' || a.kind === 'field') &&
    (a.request !== id || Date.now() < a.checkedAt || Date.now() >= a.checkedAt + 60000)
  )
    fail('expired');
  install(s, id, 'archive');
  const after = inspectWire(join(outbox(s), a.file), check);
  if (after.wire !== v.wire) fail('ownership');
  append(s, { type: 'exchange', closed: id, published: v.wire });
  update(s.root, s.state);
  return {
    published: true,
    receipt: id,
    wire: v.wire,
    wireBytes: v.bytes,
    destination: preview.destination,
    delivery: 'unverified',
    recipientDecryption: 'unverified',
  };
}
