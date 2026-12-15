import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { ArchiveIndex, Manifest, archiveLimits } from '@freezeci/contracts/v1';
import { sample } from '../fixtures/library-sample.ts';
import { initialize } from '../../packages/storage-local/src/index.ts';
import { access } from '../../packages/storage-local/src/developer/plans.ts';
import { pair, sha, signature } from '../../packages/storage-local/src/keys.ts';
import { describe } from '../../packages/storage-local/src/evidence.ts';
import {
  certificate,
  exportMessage,
  scope,
} from '../../packages/storage-local/src/exchange/proof.ts';
import { read, prefix, length } from '../../packages/storage-local/src/exchange/frame.ts';

// In-memory negative vectors only. These ephemeral signers never belong
// to a library. The presented bytes stop at the manifest, without payloads.
it('Q4 verifies producer and exporter statements separately from the identity and build described by the manifest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fz-crossed-'));
  try {
    const o = { home: join(root, 'vault'), provider: 'disposable' as const };
    await initialize(o, async (v) => v.home === o.home && v.provider === o.provider);
    await access(o, false, async (s) => {
      const head = s.state.hash;
      const exporter = pair(),
        signer = pair(),
        worker = pair();
      const recipient = 'age1' + 'a'.repeat(58);
      const fixture = sample('crossed-index', 16);
      const doc = Manifest.parse(JSON.parse(fixture.input.manifest.toString()));
      const revision = 'a'.repeat(40);
      doc.attempt.origin = {
        kind: 'github-actions',
        authority: 'runner-reported',
        branch: 'main',
        repositoryId: '1',
        runId: '1',
        workflow: 'm1-3.yml',
        workflowAttempt: 1,
        job: 'synthetic',
        matrix: null,
        shard: 'single',
        checkout: revision,
        dirty: false,
        pullRequest: null,
      };
      const bytes = Buffer.from(JSON.stringify(doc));
      const info = await describe(bytes, false, s.id, signer.id);
      const digest = sha(randomUUID());
      if (doc.build.state !== 'verified') throw Error('expected synthetic build');
      const proof = signature(
        worker.private,
        Buffer.from('freezeci.producer/1/' + digest + '/' + info.hash),
      );
      const base = ArchiveIndex.parse({
        schema: 'freezeci.archive/1',
        project: doc.attempt.projectId,
        capture: doc.attempt.captureId,
        investigation: doc.attempt.investigationId,
        selection: 'full',
        recipient: sha(recipient),
        exporter: exporter.pub,
        signer: signer.pub,
        browser: '1.0.0.1',
        certificate: '0'.repeat(128),
        signature: signature(
          signer.private,
          Buffer.concat([Buffer.from('freezeci.capture/1\0'), bytes]),
        ),
        witness: {
          key: worker.pub,
          digest,
          signature: proof,
          image: doc.build.image,
          config: doc.build.config,
          attempt: info.attempt,
          worker: 0,
          shard: 'single',
          revision,
        },
        parts: info.specs.map(({ role, component, size, hash }) => ({
          role,
          component,
          size,
          hash,
        })),
      });
      const prepare = vi.fn(async () => {
        throw Error('unexpected preparation');
      });
      async function inspect(index: ArchiveIndex) {
        const trust = new Set([
          scope(index.project, 'exporter', exporter.id),
          scope(index.project, 'producer', signer.id),
        ]);
        const view = {
          ...s,
          state: { ...s.state, trusted: trust },
          ring: { ...s.ring, exchange: { identity: 'unused', recipient, exporter } },
        };
        index.certificate = signature(signer.private, certificate(index));
        const signed = signature(exporter.private, exportMessage(index));
        async function* source() {
          yield prefix(index, signed);
          yield bytes;
        }
        return read(view, source(), () => {}, prepare);
      }
      // Fully aligned synthetic data is still outside the enrolled application profiles.
      await expect(inspect(structuredClone(base))).rejects.toMatchObject({ reason: 'unsupported' });
      for (const field of [
        'project',
        'investigation',
        'attempt',
        'revision',
        'shard',
        'image',
        'config',
      ] as const) {
        const index = structuredClone(base);
        if (field === 'project' || field === 'investigation') index[field] = randomUUID();
        else if (field === 'shard') index.witness.shard = 'other';
        else index.witness[field] = 'b'.repeat(field === 'revision' ? 40 : 64);
        await expect(inspect(index), field).rejects.toMatchObject({ reason: 'producer' });
      }
      for (const size of [0, archiveLimits.index + 1]) {
        async function* invalid() {
          const b = Buffer.alloc(4);
          b.writeUInt32BE(size);
          yield b;
        }
        await expect(read(s, invalid(), () => {}, prepare)).rejects.toMatchObject({
          reason: 'archive-limit',
        });
      }
      const bad = structuredClone(base);
      bad.parts[1]!.size = archiveLimits.plain;
      expect(() => length(bad, '0'.repeat(128))).toThrow(/^archive-limit$/);
      bad.parts = Array.from({ length: 256 }, () => base.parts[1]!);
      expect(() => prefix(bad, '0'.repeat(128))).toThrow(/^archive-limit$/);
      expect(prepare.mock.calls.length).toBe(0);
      expect(s.state.hash).toBe(head);
      expect(s.state.captures.size + s.state.transfers.size + s.state.trusted.size).toBe(0);
      expect(s.ring.exchange).toBeUndefined();
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
});
