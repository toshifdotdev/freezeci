import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { Manifest, fingerprint, matchesPolicy } from '@freezeci/contracts/v1';
import { initialize } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { drift, update } from '../../packages/storage-local/src/catalog.ts';
import * as evidence from '../../packages/storage-local/src/evidence.ts';
import { chunks } from '../../packages/storage-local/src/evidence.ts';
import { sha } from '../../packages/storage-local/src/keys.ts';
import { append } from '../../packages/storage-local/src/ledger.ts';
import * as objects from '../../packages/storage-local/src/objects.ts';
import * as files from '../../packages/storage-local/src/files.ts';
import { reviewTarget, type Enrollment } from '../../packages/storage-local/src/capture/profile.ts';
import { lease } from '../../packages/storage-local/src/capture/compose.ts';
import { metrics, type Services } from '../../packages/storage-local/src/capture/boundary.ts';
import { stamp } from '../../packages/storage-local/src/capture/process.ts';
import { join as reconcile, type Report } from '../../packages/storage-local/src/capture/join.ts';
import { issuer, allocate, reserve } from '../../packages/storage-local/src/capture/reserve.ts';
import { finalize } from '../../packages/storage-local/src/capture/finalize.ts';
import * as images from '../../packages/storage-local/src/capture/archive.ts';
import { prepared } from './source-fixture.ts';

// Real claim, authenticated staging and manifest parsing. The stream and
// source identity stand in for the external services. No original may be
// promoted, signed or registered from these modeled inputs.
async function enrollment() {
  return reviewTarget({
    project: 'checkout',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    mode: 'local',
    shard: 'single',
    retries: 1,
    omitComparison: true,
  });
}
type Fault =
  | 'authorization'
  | 'database-only'
  | 'missing'
  | 'timeout'
  | 'overflow'
  | 'no-room'
  | 'foreign'
  | 'full'
  | 'manual';
const data = Buffer.from('snapshot');
const layer = Buffer.from('layer');
async function stage(base: Enrollment, fault: Fault) {
  const dir = mkdtempSync(join(tmpdir(), 'fz-stage-'));
  try {
    const store = { home: join(dir, 'vault'), provider: 'disposable' as const };
    await initialize(store, async (v) => v.home === store.home && v.provider === store.provider);
    const e = structuredClone(base);
    if (fault === 'database-only') e.target.omitImage = true;
    if (fault === 'manual') e.policy.capture.boundary = 'manual';
    e.policy.capture.trace = fault === 'timeout' || fault === 'missing' ? 'approved' : 'excluded';
    if (fault === 'no-room' || fault === 'overflow')
      e.policy.limits.captureBytes = data.length + (fault === 'overflow' ? layer.length - 1 : 0);
    e.policyDigest = await fingerprint({ policy: e.policy, profileDigest: e.profileDigest });
    const l = lease(e);
    const p = {
      ...prepared(),
      daemon: '28.1',
      compose: '2.2',
      config: 'sha256:' + sha('config'),
      layers: ['sha256:' + sha(layer)],
    };
    const key = {
      testId: randomUUID(),
      repeat: 0,
      worker: 1,
      retry: 0,
      project: e.policy.capture.project,
      selector: e.policy.capture.selector,
    };
    const report: Report = {
      kind: 'report',
      key,
      status: 'failed',
      expected: 'passed',
      check: 'main-text',
      attachment: fault === 'missing' ? 'missing' : 'invalid',
    };
    const outcome = reconcile(
      {
        kind: 'before',
        key,
        status: 'failed',
        expected: 'passed',
        handle: randomUUID(),
        remaining: 12000,
        manual: fault === 'manual',
      },
      report,
    );
    const version = '17.11';
    const services: Services = {
      db: sha(l.db),
      app: sha(l.app),
      source: {
        container: sha(l.db),
        owner: l.owner,
        run: l.run,
        schema: 'checkout',
        reset: '',
        witness: '',
        empty: '',
        server: version,
        exportTool: version,
        importTool: version,
        fingerprint: sha('schema'),
      },
    };
    const doc = await access(store, true, async (s) => {
      const producer = {
        library: s.id,
        signer: s.ring.signer.id,
        key: issuer(),
        approval: sha(e.profileDigest),
        expires: Date.now() + 60000,
      };
      const attempt = allocate(e, key);
      const r = await reserve(s, e, p, l, key, attempt, producer);
      const nonce = r.claim.nonce;
      const op = s.state.ops.get(nonce)!;
      expect(op.status).toBe('claimed');
      const missing = fault === 'missing' || fault === 'timeout' || fault === 'authorization';
      const start = stamp();
      const db = missing
        ? undefined
        : await objects.store(s.root, s.ring, r.db, chunks(data), nonce, true);
      const end = stamp();
      const timing: Manifest['timing'] = {
        clock: 'utc',
        detectedAt: start,
        exportStart: missing ? null : start,
        exportEnd: missing ? null : end,
        snapshotAt: null,
        cleanupStart: end,
        cleanupEnd: end,
        before: missing ? null : true,
        after: false,
        cleanup: 'succeeded',
        writes: 'unknown',
        order: missing ? 'unproved' : fault === 'manual' ? 'manual' : 'proved',
      };
      const boundary: Parameters<typeof finalize>[6] = {
        timing,
        db,
        identity: !missing,
        // No exported PostgreSQL snapshot receipt exists in this staging model.
        observed: null,
        issue: fault === 'timeout' ? 'timeout' : undefined,
      };
      const signing = vi.spyOn(evidence, 'signed').mockImplementation(() => {
        throw Error('unexpected original signature');
      });
      const promoted = vi.spyOn(objects, 'promote').mockImplementation(() => {
        throw Error('unexpected promotion');
      });
      const archived = vi
        .spyOn(images, 'archive')
        .mockImplementation(async function* (_input, record) {
          yield layer.subarray(0, 2);
          yield layer.subarray(2);
          record(p.config);
        });
      const written = vi.spyOn(objects, 'store');
      const seal = (reservation = r, identity = producer) =>
        finalize(
          s,
          e,
          p,
          reservation,
          identity,
          services,
          boundary,
          outcome,
          report,
          '140.1.2.3',
          null,
          metrics(),
        );
      if (fault === 'authorization') {
        const changed = (patch: Partial<typeof r.claim>) => ({
          ...r,
          claim: { ...r.claim, ...patch },
        });
        await expect(seal(changed({ nonce: randomUUID() }))).rejects.toThrow(/^denied$/);
        await expect(seal(changed({ digest: sha('crossed') }))).rejects.toThrow(/^denied$/);
        await expect(seal(r, { ...producer, key: issuer() })).rejects.toThrow(/^denied$/);
        await expect(seal(r, { ...producer, signer: sha('foreign') })).rejects.toThrow(/^denied$/);
        s.ring.revoked.push(producer.signer);
        try {
          await expect(seal()).rejects.toThrow(/^denied$/);
        } finally {
          s.ring.revoked.pop();
        }
        const clock = vi.spyOn(Date, 'now').mockReturnValue(op.expires);
        try {
          await expect(seal()).rejects.toThrow(/^expired$/);
        } finally {
          clock.mockRestore();
        }
        expect(s.state.ops.get(nonce)?.status).toBe('claimed');
        append(s, { type: 'abort', nonce });
        update(s.root, s.state);
        await expect(seal()).rejects.toThrow(/^denied$/);
        expect(
          signing.mock.calls.length +
            archived.mock.calls.length +
            written.mock.calls.length +
            promoted.mock.calls.length,
        ).toBe(0);
        return;
      }
      if (fault === 'foreign') r.reuse = { ...db!, role: 'image', file: sha('absent') };
      expect(s.state.limits.minimumFree).toBeGreaterThan(0);
      const floor = vi.spyOn(files, 'free').mockReturnValue(0);
      try {
        await expect(seal()).rejects.toThrow(/^reserve$/);
        expect(floor.mock.calls.length).toBe(1);
      } finally {
        floor.mockRestore();
      }
      expect(signing.mock.calls.length + promoted.mock.calls.length).toBe(0);
      expect(archived.mock.calls.length).toBe(
        ['full', 'manual', 'overflow'].includes(fault) ? 1 : 0,
      );
      const index = written.mock.calls.findIndex((args) => args[2].role === 'manifest');
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBe(written.mock.calls.length - 1);
      const manifest = (await written.mock.results[index]!.value) as objects.BlobRef;
      const path = join(s.root, 'staging', nonce + '-' + manifest.file);
      const bytes = objects.verifyObject(s.root, s.ring, manifest, path);
      expect(sha(bytes)).toBe(manifest.hash);
      const parsed = Manifest.parse(JSON.parse(bytes.toString('utf8')));
      expect(await matchesPolicy(parsed)).toBe(true);
      expect(parsed.attempt).toEqual(attempt);
      expect(parsed.outcome).toEqual(outcome);
      expect(parsed.outcome).toMatchObject({
        status: 'failed',
        expected: 'passed',
        assertion: 'mismatch',
      });
      expect(parsed.runtime.browser).toBe('140.1.2');
      expect(s.state.ops.get(nonce)?.status).toBe('claimed');
      expect(s.state.captures.size).toBe(0);
      expect(readdirSync(join(s.root, 'objects'))).toEqual([]);
      expect(readdirSync(join(s.root, 'staging')).length).toBe(
        1 + Number(!!db) + Number(['full', 'manual'].includes(fault)),
      );
      append(s, { type: 'abort', nonce });
      update(s.root, s.state);
      return parsed;
    });
    await access(store, false, async (s) => {
      expect([...s.state.ops.values()].map((o) => o.status)).toEqual(['aborted']);
      expect(s.state.captures.size + s.state.transfers.size).toBe(0);
      expect(drift(s.root, s.state)).toBe('ok');
      expect(readdirSync(join(s.root, 'objects'))).toEqual([]);
    });
    return doc;
  } finally {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
it('Q4 refuses crossed, revoked, expired or already aborted production claims before image export or manifest staging', async () => {
  expect(await stage(await enrollment(), 'authorization')).toBeUndefined();
});
it('Q6 retains a failed assertion and distinguishes timeouts from missing snapshots when no component survives', async () => {
  const e = await enrollment();
  for (const fault of ['timeout', 'missing'] as const) {
    const m = (await stage(e, fault))!;
    expect(m.completeness).toBe('failed');
    expect(m.recipe.mode).toBe('absent');
    expect(m.components.map((c) => c.result)).toEqual([
      { state: 'failed', reason: fault },
      { state: 'failed', reason: 'unsafe' },
      { state: 'failed', reason: fault === 'missing' ? 'missing' : 'unsafe' },
    ]);
  }
});
it('Q6 rejects foreign reuse and bounds aggregate archive output without offering a full restore', async () => {
  const e = await enrollment();
  for (const fault of ['no-room', 'overflow', 'foreign', 'database-only'] as const) {
    const m = (await stage(e, fault))!;
    expect(m.completeness).toBe('partial');
    expect(m.components.map((c) => c.result)).toEqual([
      { state: 'saved', bytes: data.length, sha256: sha(data) },
      {
        state: 'failed',
        reason: fault === 'database-only' ? 'missing' : fault === 'foreign' ? 'unsafe' : 'limit',
      },
      { state: 'excluded', reason: 'policy' },
    ]);
    if (fault === 'database-only')
      expect(m.recipe).toMatchObject({
        mode: 'database-only',
        services: [{ role: 'database', dependsOn: [] }],
      });
    else expect(m.recipe.mode).toBe('absent');
  }
});
it('Q6 binds saved image metadata to a staged recipe only with proved ordering and stops at the free space fence', async () => {
  const e = await enrollment();
  for (const fault of ['full', 'manual'] as const) {
    const m = (await stage(e, fault))!;
    expect(m.components[1]!.result).toEqual({
      state: 'saved',
      bytes: layer.length,
      sha256: sha(layer),
    });
    expect(m.build).toMatchObject({
      state: 'verified',
      config: sha('config'),
      layers: [sha(layer)],
    });
    if (fault === 'full') {
      expect(m.completeness).toBe('complete');
      expect(m.recipe).toMatchObject({
        mode: 'full',
        services: [
          { role: 'database', dependsOn: [] },
          { role: 'application', dependsOn: [e.policy.data.service] },
        ],
      });
    } else {
      expect(m.completeness).toBe('partial');
      expect(m.recipe.mode).toBe('absent');
    }
  }
});
