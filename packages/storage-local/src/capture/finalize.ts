import { randomUUID } from 'node:crypto';
import { completeness, Manifest, type Component, type Outcome } from '@freezeci/contracts/v1';
import { free } from '../files.js';
import { append, type Session } from '../ledger.js';
import { type Capture, live } from '../model.js';
import { sha, signature } from '../keys.js';
import { store, promote, sizeOnDisk, type BlobRef } from '../objects.js';
import { chunks, describe, signed, unique, verifyCapture } from '../evidence.js';
import { update, drift } from '../catalog.js';
import { fail } from '../errors.js';
import { attestation, type Producer, type Reservation } from './reserve.js';
import { archive, type Prepared } from './archive.js';
import type { boundary, Services, Metrics } from './boundary.js';
import { elapsed, reason, stamp, reject } from './process.js';
import type { Enrollment } from './profile.js';
import type { Report } from './join.js';

function component(
  role: Component['role'],
  id: string,
  part: BlobRef | undefined,
  why: Component['result'],
) {
  return {
    id,
    role,
    requiredFor: role === 'image' ? 'full' : role === 'database' ? 'both' : 'optional',
    classification: 'synthetic-private',
    redaction: 'synthetic',
    result: part ? { state: 'saved', bytes: part.size, sha256: part.hash } : why,
  } as Component;
}
export async function finalize(
  s: Session,
  e: Enrollment,
  p: Prepared,
  r: Reservation,
  producer: Producer,
  services: Services,
  b: Awaited<ReturnType<typeof boundary>>,
  outcome: Outcome,
  report: Report,
  browser: string,
  comparisonOf: string | null,
  m: Metrics,
) {
  const start = performance.now();
  const { nonce } = r.claim;
  const op = s.state.ops.get(nonce);
  if (
    !op ||
    op.status !== 'claimed' ||
    op.digest !== r.claim.digest ||
    op.selection !== sha(producer.key.pub) ||
    s.ring.signer.id !== producer.signer ||
    s.ring.revoked.includes(producer.signer)
  )
    fail('denied');
  if (Date.now() >= op.expires) fail('expired');
  const { policy } = e;
  let config = r.config ?? '';
  let image: BlobRef | undefined, imageIssue: string | undefined;
  const shared =
    r.reuse ??
    live(s.state)
      .filter((c) => !c.imported && !c.fixture && c.producer?.image === p.image.slice(7))
      .flatMap((c) => c.parts)
      .find((o) => o.role === 'image' && o.scope === r.image.scope && o.epoch === s.ring.epoch);
  if (e.target.omitImage) imageIssue = 'omitted';
  else if (b.identity) {
    try {
      if (shared) {
        const parent = live(s.state).find((c) => c.parts.some((o) => o.file === shared.file));
        if (!parent || parent.fixture || parent.producer?.image !== p.image.slice(7))
          fail('untrusted');
        const trusted = await verifyCapture(s, parent);
        if (
          trusted.build.state !== 'verified' ||
          trusted.build.inputs !== p.inputs ||
          trusted.build.context !== p.bundle
        )
          fail('untrusted');
        config = trusted.build.config;
        image = { ...shared, component: r.image.component };
      } else {
        const t = performance.now();
        const maximum = Math.min(r.image.size, policy.limits.captureBytes - (b.db?.size ?? 0));
        if (maximum <= 0) reject('limit');
        async function* bounded() {
          let bytes = 0;
          for await (const chunk of archive(p, (d) => {
            config = d.slice(7);
          })) {
            if ((bytes += chunk.length) > maximum) reject('limit');
            yield chunk;
          }
        }
        image = await store(s.root, s.ring, { ...r.image, size: maximum }, bounded(), nonce, true);
        m.archive = elapsed(t);
      }
    } catch (error) {
      imageIssue = reason(error);
    }
  } else imageIssue = 'identity';
  if (image && image.size + (b.db?.size ?? 0) > policy.limits.captureBytes) {
    image = undefined;
    imageIssue = 'limit';
  }
  const components = [
    component('database', r.db.component, b.db, {
      state: 'failed',
      reason: b.issue === 'timeout' ? 'timeout' : 'missing',
    }),
    component('image', r.image.component, image, {
      state: 'failed',
      reason: imageIssue === 'omitted' ? 'missing' : imageIssue === 'limit' ? 'limit' : 'unsafe',
    }),
    component(
      'trace',
      randomUUID(),
      undefined,
      policy.capture.trace === 'excluded'
        ? { state: 'excluded', reason: 'policy' }
        : { state: 'failed', reason: report.attachment === 'missing' ? 'missing' : 'unsafe' },
    ),
  ];
  const timing = b.timing;
  const build: Manifest['build'] = image
    ? {
        state: 'verified',
        service: policy.application.service,
        context: p.bundle,
        inputs: p.inputs,
        platform: 'linux-amd64',
        image: p.image.slice(7),
        config,
        layers: p.layers.map((x) => x.slice(7)),
      }
    : { state: 'unavailable', reason: imageIssue === 'omitted' ? 'missing' : 'unsafe' };
  const source = services.source;
  const release = '0.1.0-m1.3';
  const runtime = {
    engine: release,
    cli: '0.1.0-m1.4',
    integration: '1.66.0',
    adapter: release,
    browser: browser.split('.').slice(0, 3).join('.'),
    host: 'linux',
    daemon: p.daemon,
    compose: p.compose,
    server: source.server,
    exportTool: source.exportTool,
    importTool: source.importTool,
    extensions: [],
    encoding: 'UTF8',
    locale: 'C',
    schemaFingerprint: source.fingerprint,
  };
  let recipe: Manifest['recipe'] =
    !image || !b.db || timing.order !== 'proved'
      ? { mode: 'absent', reason: 'unavailable' }
      : {
          mode: 'full',
          schema: 'freezeci.recipe/1',
          network: 'internal',
          outbound: 'denied',
          ports: 'loopback-random',
          smoke: 'readonly',
          services: [
            {
              name: policy.data.service,
              role: 'database',
              image: p.database.slice(7),
              dependsOn: [],
              health: 'ready',
              memoryBytes: 402653184,
              pids: 96,
              cpuMilli: 1000,
            },
            {
              name: policy.application.service,
              role: 'application',
              image: p.image.slice(7),
              dependsOn: [policy.data.service],
              health: 'ready',
              memoryBytes: 201326592,
              pids: 96,
              cpuMilli: 1000,
            },
          ],
        };
  if (e.target.omitImage && b.db && timing.order === 'proved') {
    recipe = {
      mode: 'database-only',
      schema: 'freezeci.recipe/1',
      network: 'internal',
      outbound: 'denied',
      ports: 'loopback-random',
      smoke: 'readonly',
      services: [
        {
          name: policy.data.service,
          role: 'database',
          image: p.database.slice(7),
          dependsOn: [],
          health: 'ready',
          memoryBytes: 402653184,
          pids: 96,
          cpuMilli: 1000,
        },
      ],
    };
  }
  const doc = Manifest.parse({
    schema: 'freezeci.capture/1',
    attempt: r.attempt,
    outcome,
    comparisonOf,
    createdAt: r.created,
    finalizedAt: stamp(),
    timing,
    policy,
    policyDigest: e.policyDigest,
    profileDigest: e.profileDigest,
    build,
    runtime,
    recipe,
    components,
    completeness: completeness({ components, timing }),
    limitations: 'committed-state-only',
  });
  const bytes = Buffer.from(JSON.stringify(doc));
  const info = await describe(bytes, false, s.id, producer.signer);
  unique(s, info);
  const manifest = await store(s.root, s.ring, r.manifest, chunks(bytes), nonce, true);
  const publish = performance.now();
  const parts = [manifest];
  if (b.db) parts.push(b.db);
  if (image) parts.push(image);
  if (free(s.root) < s.state.limits.minimumFree) fail('reserve');
  for (const part of parts) if (part.file !== shared?.file) promote(s.root, part, nonce);
  function signOriginal() {
    try {
      return {
        signature: signature(s.ring.signer.private, signed(bytes, false)),
        producer: attestation(r, p, config, producer, e, info.hash),
      };
    } catch {
      return reject('signing');
    }
  }
  const capture: Capture = {
    browserVersion: browser,
    id: r.attempt.captureId,
    investigation: r.attempt.investigationId,
    project: r.attempt.projectId,
    attempt: info.attempt,
    policy: e.policyDigest,
    manifest: info.hash,
    created: Date.now(),
    days: Math.min(s.state.limits.days, policy.storage.unpinnedDays),
    signer: producer.signer,
    fixture: false,
    ...signOriginal(),
    parts,
    completeness: doc.completeness,
  };
  if (Date.now() >= op.expires) fail('expired');
  await verifyCapture(s, capture);
  if (Date.now() >= op.expires) fail('expired');
  append(s, { type: 'commit', nonce, capture });
  let projected: boolean;
  try {
    update(s.root, s.state);
    projected = drift(s.root, s.state) === 'ok';
  } catch {
    projected = false;
  }
  m.publication = elapsed(publish);
  m.finalize = elapsed(start);
  return {
    id: capture.id,
    investigation: capture.investigation,
    comparisonOf,
    projected,
    snapshotReceipt: !!b.observed,
    versions: { browser, daemon: p.daemon, compose: p.compose, postgres: source.server },
    order: timing.order,
    completeness: doc.completeness,
    componentStatus: components.map((c) => ({
      role: c.role,
      ...(c.result.state === 'saved' ? { state: 'saved', size: c.result.bytes } : { ...c.result }),
    })),
    issue: projected
      ? (b.issue ??
        imageIssue ??
        (timing.order === 'manual'
          ? 'manual'
          : timing.order !== 'proved'
            ? 'boundary'
            : doc.completeness !== 'complete'
              ? 'attachment'
              : null))
      : 'catalog',
    signature: 'verified',
    availability: 'verified-saved-components',
    logical: parts.reduce((n, x) => n + x.size, 0),
    signedBytes: parts.reduce((n, x) => n + x.size, Buffer.byteLength(JSON.stringify(capture))),
    stagedBytes: parts.reduce((n, x) => n + (x.file === shared?.file ? 0 : sizeOnDisk(x.size)), 0),
    reused: image && shared ? shared.size : 0,
    archive: image?.size ?? 0,
    peak: r.claim.peak,
  };
}
