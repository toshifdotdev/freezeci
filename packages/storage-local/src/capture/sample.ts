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
export async function previewCapture(input: SampleOptions) {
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
  principal: string;
  signer: string;
  library: string;
  producer: string;
  execution: string;
  expires: number;
};
export async function captureSample(
  options: SampleOptions,
  approve: (review: SampleReview) => Promise<boolean>,
  signal: AbortSignal = new AbortController().signal,
) {
  const input = structuredClone(options);
  try {
    const e = await reviewTarget(input);
    const plan = await previewCapture(input);
    const key = issuer();
    let entered = false;
    async function proceed(sessionContext?: Session, blocked?: string) {
      entered = true;
      const s = sessionContext;
      if (
        s &&
        (pending(s.state).length ||
          drift(s.root, s.state) !== 'ok' ||
          s.ring.revoked.includes(s.ring.signer.id))
      )
        fail('incomplete');
      const issuedMs = Date.now(),
        expires = issuedMs + 300000;
      const review: SampleReview = {
        ...plan,
        principal: s?.principal ?? 'test-only',
        signer: s?.ring.signer.id ?? 'none',
        library: s?.id ?? 'none',
        producer: key.id,
        execution: e.executionId,
        expires,
        enabled: !!s,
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
      const current = await reviewTarget(input);
      requireCheck(
        e.policyDigest === plan.policy &&
          current.policyDigest === plan.policy &&
          current.profileDigest === e.profileDigest,
        'identity',
      );
      const take = consent(ch, 'yes', Date.now, signal);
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
    if (!input.enabled) return await proceed();
    try {
      return await locked(input.home, true, () =>
        session(
          input.home,
          input.provider,
          true,
          (s) => proceed(s),
          (id) => unlock(input.provider, id),
        ),
      );
    } catch (error) {
      if (entered) throw error;
      return await proceed(undefined, reason(error));
    }
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    return sanitizedFailure(reason(error));
  }
}
