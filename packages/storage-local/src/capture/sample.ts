import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { challenge, consent } from '@freezeci/trust';
import { fingerprint } from '@freezeci/contracts/v1';
import { unlock, sha, type Provider } from '../keys.js';
import { session, type Session } from '../ledger.js';
import { locked } from '../database.js';
import { pending } from '../model.js';
import { drift } from '../catalog.js';
import { fail } from '../errors.js';
import { issuer } from './reserve.js';
import { reviewTarget, type Target } from './profile.js';
import { supervise, type Context } from './host.js';
import { reason, requireCheck, CaptureError } from './process.js';

function sanitizedFailure(code: string): never {
  throw Error(code);
}
export type SampleOptions = Target & { home: string; provider: Provider; enabled: boolean };
function validate(input: SampleOptions) {
  requireCheck(
    typeof input.enabled === 'boolean' &&
      typeof input.home === 'string' &&
      input.home.startsWith('/') &&
      !input.home.includes('\0') &&
      ['disposable', 'secret-service', 'headless', 'protected-file'].includes(input.provider),
    'profile',
  );
}
export async function previewCapture(input: SampleOptions) {
  validate(input);
  const e = await reviewTarget(input);
  return {
    schema: 'freezeci.sample-plan/1' as const,
    profile: e.profileDigest,
    policy: e.policyDigest,
    origin: e.origin.kind,
    project: e.policy.project,
    revision: input.revision,
    selector: e.policy.capture.selector,
    shard: input.shard,
    provider: input.provider,
    home: input.home,
    enabled: input.enabled,
    retries: input.retries,
    initialFailures: e.initialFailures,
    omitImage: !!input.omitImage,
    boundary: e.policy.capture.boundary,
    comparison: e.policy.capture.retryComparison,
    trace: e.policy.capture.trace,
    permissions: [
      'isolated-build',
      'run-synthetic-test',
      'remove-owned-services',
      ...(input.enabled ? ['snapshot', 'encrypt', 'local-publication'] : []),
    ],
    promotion: false,
    restore: false,
  };
}
export type SampleReview = Awaited<ReturnType<typeof previewCapture>> & {
  source: Awaited<ReturnType<typeof reviewTarget>>['origin'];
  principal: string;
  signer: string;
  library: string;
  producer: string;
  execution: string;
  expires: number;
  head: string | null;
  epoch: number | null;
  blocked: string | null;
};
export async function captureSample(
  options: SampleOptions,
  approve: (review: SampleReview) => Promise<boolean>,
  signal: AbortSignal = new AbortController().signal,
) {
  return captureSelected(options, approve, signal);
}
export async function captureSelected(
  options: SampleOptions,
  approve: (review: SampleReview) => Promise<boolean>,
  signal: AbortSignal,
  id?: string,
  issued?: number,
) {
  const input = structuredClone(options);
  validate(input);
  try {
    const e = await reviewTarget(input);
    if (id) e.executionId = id;
    const plan = await previewCapture(input);
    const key = issuer();
    let master: Buffer | undefined;
    const provider = (id: string) => {
      if (input.provider === 'headless' || input.provider === 'protected-file') {
        master ??= unlock(input.provider, id);
        return Buffer.from(master);
      }
      return unlock(input.provider, id);
    };
    function witness(s: Session) {
      if (
        pending(s.state).length ||
        drift(s.root, s.state) !== 'ok' ||
        s.ring.revoked.includes(s.ring.signer.id)
      )
        fail('incomplete');
      return {
        principal: s.principal,
        signer: s.ring.signer.id,
        library: s.id,
        head: s.state.hash,
        epoch: s.ring.epoch,
      };
    }
    try {
      let owner: ReturnType<typeof witness> | undefined;
      let blocked: string | undefined;
      if (input.enabled) {
        try {
          owner = await locked(input.home, false, () =>
            session(input.home, input.provider, false, async (s) => witness(s), provider),
          );
        } catch (error) {
          blocked = reason(error);
        }
      }
      const issuedMs = issued ?? Date.now(),
        expires = issuedMs + 300000;
      const review: SampleReview = {
        ...plan,
        source: e.origin,
        principal: owner?.principal ?? 'test-only',
        signer: owner?.signer ?? 'none',
        library: owner?.library ?? 'none',
        producer: key.id,
        execution: e.executionId,
        expires,
        enabled: !!owner,
        permissions: owner ? plan.permissions : plan.permissions.slice(0, 3),
        head: owner?.head ?? null,
        epoch: owner?.epoch ?? null,
        blocked: blocked ?? null,
      };
      const approval = await fingerprint(review);
      const ch = await challenge({
        schema: 'freezeci.change/1',
        action: 'apply',
        operation: randomUUID(),
        principal: sha(review.principal),
        workspace: sha(review.library),
        inputs: approval,
        issuedMs,
        expiresMs: expires,
      });
      requireCheck(
        (await approve(structuredClone(review))) === true && !signal.aborted,
        'approval',
      );
      const take = consent(ch, 'yes', Date.now, signal);
      async function proceed(s?: Session) {
        if (s) requireCheck(JSON.stringify(witness(s)) === JSON.stringify(owner), 'conflict');
        const current = await reviewTarget(input);
        requireCheck(
          e.policyDigest === plan.policy &&
            current.policyDigest === plan.policy &&
            (input.mode !== 'ci' || JSON.stringify(current.origin) === JSON.stringify(e.origin)) &&
            current.profileDigest === e.profileDigest,
          'identity',
        );
        requireCheck(Date.now() >= issuedMs && Date.now() < expires, 'approval');
        take(ch.digest);
        const ctx: Context | undefined = s
          ? { s, producer: { key, approval, expires, signer: s.ring.signer.id, library: s.id } }
          : undefined;
        const scratch = mkdtempSync(join(tmpdir(), 'fz13-'));
        let summary: Awaited<ReturnType<typeof supervise>> | undefined;
        try {
          summary = await supervise(e, scratch, signal, ctx, blocked);
          return summary;
        } finally {
          try {
            rmSync(scratch, { recursive: true, force: true });
          } catch {
            summary?.issues.push('cleanup');
          }
        }
      }
      if (!owner) return await proceed();
      return await locked(input.home, true, () =>
        session(input.home, input.provider, true, (s) => proceed(s), provider),
      );
    } finally {
      master?.fill(0);
    }
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    return sanitizedFailure(reason(error));
  }
}
