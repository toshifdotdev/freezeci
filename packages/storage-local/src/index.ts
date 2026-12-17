import { fingerprint, Id } from '@freezeci/contracts/v1';
import { bootstrap, session, verifyBackup, type Session } from './ledger.js';
import { createGate, locked } from './database.js';
import { free, homePath } from './files.js';
import { drift, rebuild } from './catalog.js';
import { usage } from './accounting.js';
import { auditSnapshots } from './lab/checkpoints.js';
import { defaults, empty, live, pending } from './model.js';
import { problem, fail, safe } from './errors.js';
import { unlock, type Provider } from './keys.js';
import { find, inspect, verifyCapture, type Publication } from './evidence.js';
import { claimFor, propose, receipt, type Command, type Review } from './authorization.js';
import { execute } from './mutations.js';

export { problem, StorageError } from './errors.js';
export { chunks } from './evidence.js';
export type { Provider, Review, Command, Publication };
export type Options = { home: string; provider: Provider };
export type Confirmation = (review: Review) => Promise<boolean>;
export async function initialize(
  options: Options,
  approve: (selection: Options) => Promise<boolean>,
) {
  const { home, provider } = options;
  if ((await approve({ home, provider })) !== true) fail('denied');
  return safe(async () => {
    homePath(home, true);
    if (free(home) < defaults.minimumFree + 4194304) fail('reserve');
    createGate(home);
    bootstrap(home, provider);
    rebuild(home, empty());
    return {
      schema: 'freezeci.library/1',
      provider,
      initialized: true,
      encrypted: true,
      recoveryVerified: false,
    };
  });
}
export function library(options: Options) {
  const { home, provider } = options;
  let master: Buffer | undefined,
    closed = false;
  function access<T>(write: boolean, fn: (s: Session) => Promise<T>, restore?: string) {
    return safe(() =>
      locked(home, write, () => {
        if (closed) fail('locked');
        return session(
          home,
          provider,
          write,
          fn,
          (id) => {
            if (provider === 'secret-service' || provider === 'disposable')
              return unlock(provider, id);
            master ??= unlock(provider, id);
            return Buffer.from(master);
          },
          restore,
        );
      }),
    );
  }
  const views = new Map<string, { input: Command; review: Review }>();
  return {
    close() {
      closed = true;
      master?.fill(0);
      views.clear();
    },
    async plan(input: Command) {
      if (views.size >= 128) fail('quota');
      const copy = structuredClone(input);
      const review = await access(false, async (s) => propose(s, copy));
      views.set(review.nonce, { review, input: copy });
      return structuredClone(review);
    },
    async execute(
      review: Review,
      approve: Confirmation,
      parts?: Publication['parts'],
      signal: AbortSignal = new AbortController().signal,
    ) {
      const known = views.get(review.nonce);
      if (!known || (await fingerprint(known.review)) !== (await fingerprint(review)))
        fail('denied');
      const consent = await claimFor(known.review, approve, signal);
      return access(true, (s) => execute(s, known.review, known.input, consent, parts));
    },
    operations() {
      return access(false, async (s) => [...s.state.ops.values()].map(receipt));
    },
    list() {
      return access(false, async (s) =>
        live(s.state).map((c) => ({
          id: c.id,
          project: c.project,
          manifest: c.manifest,
          pinned: s.state.pins.has(c.id),
          generated: c.fixture,
          verification: 'required',
          executable: false,
        })),
      );
    },
    inspect(id: string) {
      return access(false, async (s) => inspect(s, find(s, id)));
    },
    verify(id: string) {
      return access(false, async (s) => {
        if (drift(s.root, s.state) !== 'ok') fail('catalog');
        return inspect(s, find(s, id));
      });
    },
    compare(a: string, b: string) {
      return access(false, async (s) => {
        const x = await verifyCapture(s, find(s, a)),
          y = await verifyCapture(s, find(s, b));
        return {
          sameProject: x.attempt.projectId === y.attempt.projectId,
          samePolicy: x.policyDigest === y.policyDigest,
          sameBuild: (await fingerprint(x.build)) === (await fingerprint(y.build)),
          sameOutcome: (await fingerprint(x.outcome)) === (await fingerprint(y.outcome)),
          roles: x.components.map((c) => ({
            role: c.role,
            same: sameResult(c.result, y.components.find((v) => v.role === c.role)?.result),
          })),
        };
      });
    },
    trust() {
      return access(false, async (s) => ({
        provider,
        epoch: s.ring.epoch,
        unlock: 'available',
        disposable: provider === 'disposable',
        recovery: 'requires-current-backup-verification',
        signers: Object.keys(s.ring.public).map((id) => ({
          fingerprint: id,
          status: s.ring.revoked.includes(id)
            ? 'revoked'
            : id === s.ring.signer.id
              ? 'active'
              : 'retired',
        })),
      }));
    },
    verifyBackup(id: string) {
      return access(false, async (s) => verifyBackup(s, id));
    },
    async recoverKeys(id: string, approve: (backup: string) => Promise<boolean>) {
      if (!Id.safeParse(id).success || (await approve(id)) !== true) fail('denied');
      return access(true, async () => ({ backup: id, restored: true }), id);
    },
    usage() {
      return access(false, async (s) => usage(home, s.state));
    },
    async check() {
      return access(false, async (s) => {
        const catalog = drift(home, s.state);
        const checks = [];
        for (const c of live(s.state)) checks.push(await inspect(s, c));
        const repair = pending(s.state).map(receipt);
        const accounting = usage(home, s.state);
        const checkpointHealth = auditSnapshots(s);
        const quarantine = checks
          .filter((c) => c.status !== 'verified')
          .map((c) => ({ id: c.id, reason: c.status }));
        return {
          schema: 'freezeci.health/1',
          catalog,
          provider,
          accounting,
          repair,
          transfers: [...s.state.transfers.keys()],
          quarantine,
          checkpointHealth,
          head: s.state.seq,
          ready: false,
          healthy:
            checkpointHealth.healthy &&
            catalog === 'ok' &&
            !quarantine.length &&
            !repair.length &&
            !s.state.transfers.size &&
            !accounting.residualFiles,
          next:
            catalog === 'unsupported'
              ? 'upgrade'
              : catalog === 'migration'
                ? 'migrate'
                : catalog !== 'ok'
                  ? 'rebuild'
                  : repair.length
                    ? 'reconcile'
                    : !checkpointHealth.healthy || quarantine.length || accounting.residualFiles
                      ? 'review'
                      : 'none',
        };
      });
    },
    async diagnose() {
      try {
        return await this.check();
      } catch (error) {
        return { healthy: false, problem: problem(error) };
      }
    },
  };
}
function sameResult(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export {
  captureSample,
  previewCapture,
  type SampleOptions,
  type SampleReview,
} from './capture/sample.js';
export {
  perform,
  proposeChange,
  exchangeIdentity,
  storageHealth,
  dependencies,
  policyView,
  control,
  enroll,
  Rejection,
  notify,
  type LiveResult,
  type Store,
} from './developer/plans.js';
export {
  overview,
  investigations,
  copies,
  checkpoints,
  resourceList,
  activity,
  events,
  recovery,
  type Filters,
} from './developer/views.js';
export { withProvider } from './keys.js';
export { openDispatch, type DispatchRequest, type Exposure } from './developer/dispatch.js';
export { CaptureError } from './capture/process.js';
export { environments, type Approval, type RestorePlan } from './restore/api.js';
export type { Status } from './model.js';
export type { Check, Outcome, Phase, Experiment, Mode, Action } from './restore/types.js';

export { sampleDefinition } from './restore/profiles.js';
