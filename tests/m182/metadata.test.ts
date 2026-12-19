import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArchiveIndex, Manifest } from '@freezeci/contracts/v1';
import { sample } from '../fixtures/library-sample.ts';
import { initialize } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { metadata } from '../../packages/storage-local/src/developer/metadata.ts';
import { projectHistory } from '../../packages/storage-local/src/developer/project-history.ts';
import { rebuild } from '../../packages/storage-local/src/catalog.ts';
import type { Session } from '../../packages/storage-local/src/ledger.ts';
import type { Capture } from '../../packages/storage-local/src/model.ts';
import { pair, sha, signature } from '../../packages/storage-local/src/keys.ts';
import {
  promote,
  sizeOnDisk,
  store,
  type BlobRef,
} from '../../packages/storage-local/src/objects.ts';
import {
  chunks,
  describe,
  signed,
  signedSummary,
  verifyCapture,
} from '../../packages/storage-local/src/evidence.ts';
import {
  certificate,
  exportMessage,
  scope,
} from '../../packages/storage-local/src/exchange/proof.ts';

// Synthetic adoption in memory only. Exercise the actual witness, signature,
// manifest, and object bindings without granting a fixture a metadata route.
async function synthetic(s: Session, failed: boolean) {
  const fixture = sample('metadata', 16);
  const doc = Manifest.parse(JSON.parse(fixture.input.manifest.toString()));
  const revision = 'a'.repeat(40);
  doc.attempt.origin.checkout = revision;
  doc.attempt.retry = 2;
  if (failed) {
    doc.components.find((item) => item.role === 'image')!.result = {
      state: 'failed',
      reason: 'timeout',
    };
    doc.completeness = 'partial';
  }
  if (doc.build.state !== 'verified') throw Error('expected sample build');
  const signer = pair(),
    worker = pair(),
    exporter = pair();
  const recipient = 'age1' + 'a'.repeat(58);
  const bytes = Buffer.from(JSON.stringify(doc));
  const info = await describe(bytes, false, s.id, signer.id);
  const digest = sha(randomUUID());
  const selected = info.specs.filter((p) => p.role !== 'image');
  const index = ArchiveIndex.parse({
    schema: 'freezeci.archive/1',
    project: doc.attempt.projectId,
    capture: doc.attempt.captureId,
    investigation: doc.attempt.investigationId,
    selection: 'database-only',
    recipient: sha(recipient),
    exporter: exporter.pub,
    signer: signer.pub,
    browser: '1.0.0.1',
    certificate: '0'.repeat(128),
    signature: signature(signer.private, signed(bytes, false)),
    witness: {
      key: worker.pub,
      digest,
      signature: signature(
        worker.private,
        Buffer.from('freezeci.producer/1/' + digest + '/' + info.hash),
      ),
      image: doc.build.image,
      config: doc.build.config,
      attempt: info.attempt,
      worker: 0,
      shard: 'single',
      revision,
    },
    parts: selected.map(({ role, component, size, hash }) => ({ role, component, size, hash })),
  });
  index.certificate = signature(signer.private, certificate(index));
  const grant = randomUUID();
  const parts: BlobRef[] = [];
  for (const spec of selected) {
    const source = spec.role === 'manifest' ? chunks(bytes) : fixture.parts[spec.component]!;
    const ref = await store(s.root, s.ring, spec, source, grant);
    promote(s.root, ref, grant);
    parts.push(ref);
  }
  const c: Capture = {
    id: index.capture,
    investigation: index.investigation,
    project: index.project,
    manifest: info.hash,
    signer: signer.id,
    signature: index.signature,
    attempt: info.attempt,
    policy: doc.policyDigest,
    completeness: doc.completeness,
    fixture: false,
    created: 1800000000000,
    days: 3,
    producer: { ...index.witness, grant },
    imported: {
      index,
      signature: signature(exporter.private, exportMessage(index)),
      receipt: grant,
      first: grant,
    },
    parts,
  };
  s.state.trusted.add(scope(c.project, 'exporter', exporter.id));
  s.state.trusted.add(scope(c.project, 'producer', signer.id));
  s.ring.exchange = { identity: 'unused', recipient, exporter };
  s.state.captures.set(c.id, c);
  return { c, doc };
}

it('keeps history search and inspection bound to the project, trust and library revision throughout a read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fz-history-'));
  const o = { home: join(root, 'private'), provider: 'disposable' as const };
  try {
    await initialize(o, async () => true);
    // Construct an isolated catalogue for the same in-memory adoption as the
    // metadata checks below. No fixture is enrolled into the signed ledger.
    const { c, exchange, trusted, path } = await access(o, false, async (s) => {
      const { c } = await synthetic(s, false);
      rebuild(s.root, s.state);
      const db = c.parts.find((p) => p.role === 'database')!;
      return {
        c,
        exchange: s.ring.exchange!,
        trusted: [...s.state.trusted],
        path: join(s.root, 'objects', db.file),
      };
    });
    let drift: 'head' | 'trust' | 'project' | undefined;
    let observed: Session | undefined;
    const scope = (s: Session) => {
      const repeated = observed === s;
      observed = s;
      s.ring.exchange = exchange;
      s.state.captures.set(c.id, c);
      for (const tag of trusted) s.state.trusted.add(tag);
      return {
        project: repeated && drift === 'project' ? randomUUID() : c.project,
        head: repeated && drift === 'head' ? sha('changed') : s.state.hash,
        trust: repeated && drift === 'trust' ? sha('changed trust') : sha('trusted'),
      };
    };
    const history = projectHistory(
      o,
      scope,
      (_, key) => new Set(key.name === 'Selected' ? [c.id] : []),
    );
    const request = {
      valid: () => true,
      session: randomUUID(),
      epoch: sha('launch'),
      terms: {},
      limit: 10,
      cursor: null,
    };
    const collection = { name: 'Selected', revision: sha('collection') };
    try {
      const first = history.search(request);
      await expect(history.search(request)).rejects.toMatchObject({ reason: 'busy' });
      const page = await first;
      expect(page.items).toMatchObject([
        { id: c.id, trust: 'verified', availability: 'database-only', relationship: 'unknown' },
      ]);
      expect(await history.search({ ...request, collection })).toEqual(page);
      expect(
        (await history.search({ ...request, collection: { ...collection, name: 'Empty' } })).items,
      ).toEqual([]);
      expect(await history.inspect(request, c.id)).toMatchObject({
        revision: page.revision,
        record: { selection: 'database-only' },
      });
      for (const changed of ['head', 'trust', 'project'] as const) {
        drift = changed;
        await expect(history.search(request)).rejects.toMatchObject({ reason: 'conflict' });
        await expect(history.inspect(request, c.id)).rejects.toMatchObject({ reason: 'conflict' });
      }
      drift = undefined;
      await expect(
        history.inspect({ ...request, connected: () => false }, c.id),
      ).rejects.toMatchObject({ reason: 'conflict' });
      await expect(history.inspect({ ...request, valid: () => false }, c.id)).rejects.toMatchObject(
        { reason: 'revoked' },
      );
      await expect(history.search({ ...request, cursor: sha('foreign') })).rejects.toMatchObject({
        reason: 'conflict',
      });
      unlinkSync(path);
      expect((await history.search(request)).items).toMatchObject([
        { trust: 'verified', availability: 'unavailable' },
      ]);
      history.revoke(request.session);
      c.signature = '0'.repeat(128);
      expect((await history.search(request)).items).toMatchObject([
        {
          trust: 'unverified',
          availability: 'unavailable',
          test: null,
          branch: null,
          status: 'unknown',
          saved: null,
          retry: null,
          related: null,
        },
      ]);
    } finally {
      history.close();
    }
    await expect(history.inspect(request, c.id)).rejects.toMatchObject({ reason: 'revoked' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([false, true])('projects a signed attempt with image failure %s', async (failed) => {
  const root = mkdtempSync(join(tmpdir(), 'fz-metadata-'));
  const o = { home: join(root, 'private'), provider: 'disposable' as const };
  try {
    await initialize(o, async () => true);
    await access(o, false, async (s) => {
      const { c, doc } = await synthetic(s, failed);
      const read = () => metadata(s, c.project, c.id);
      await verifyCapture(s, c);
      const view = await read();
      expect(view).toMatchObject({
        status: 'failed',
        retry: 2,
        expected: 'passed',
        assertion: 'mismatch',
        origin: 'local',
        selection: 'database-only',
        created: Date.parse(doc.createdAt),
        finalized: Date.parse(doc.finalizedAt),
        timing: { snapshotAt: null, detectedAt: Date.parse(doc.timing.detectedAt) },
        reviewAt: c.created + 3 * 86400000,
        pinned: false,
        completeness: failed ? 'partial' : 'complete',
        components: [
          { role: 'database', state: 'present', reason: null },
          {
            role: 'image',
            state: failed ? 'failed' : 'omitted',
            reason: failed ? 'timeout' : null,
          },
          { role: 'trace', state: 'excluded', reason: 'policy', bytes: null, sha256: null },
        ],
      });
      expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(32768);
      for (const value of [s.root, c.id, c.signature, 'fixture-only-canary', 'db-handle'])
        expect(JSON.stringify(view)).not.toContain(value);

      const db = c.parts.find((p) => p.role === 'database')!;
      const path = join(s.root, 'objects', db.file);
      // An equal-size damaged component remains present. Only verification may
      // answer the integrity question, and it must still fail.
      writeFileSync(path, Buffer.alloc(sizeOnDisk(db.size)));
      expect(await read()).toEqual(view);
      await expect(verifyCapture(s, c)).rejects.toMatchObject({ reason: 'corrupt' });
      truncateSync(path, 1);
      expect((await read()).components[0]?.state).toBe('corrupt');
      unlinkSync(path);
      s.state.pins.add(c.id);
      expect(await read()).toMatchObject({ pinned: true });
      expect((await read()).components[0]?.state).toBe('missing');

      await expect(metadata(s, randomUUID(), c.id)).rejects.toMatchObject({
        reason: 'unavailable',
      });
      c.fixture = true;
      await expect(read()).rejects.toMatchObject({ reason: 'unavailable' });
      c.fixture = false;
      s.state.dead.add(c.id);
      await expect(read()).rejects.toMatchObject({ reason: 'unavailable' });
      s.state.dead.delete(c.id);
      s.ring.revoked.push(c.signer);
      await expect(signedSummary(s, c)).rejects.toMatchObject({ reason: 'revoked' });
      await expect(read()).rejects.toMatchObject({ reason: 'unavailable' });
      s.ring.revoked.pop();
      c.signature = '0'.repeat(128);
      await expect(signedSummary(s, c)).rejects.toMatchObject({ reason: 'producer' });
      await expect(read()).rejects.toMatchObject({ reason: 'unavailable' });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
