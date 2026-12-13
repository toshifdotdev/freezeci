import { Policy, fingerprint } from '@freezeci/contracts/v1';
import { stringify } from 'yaml';
import { Authoring, SetupError, type Location } from './parse.js';
import { explain } from './explain.js';

export type Restrictions = {
  exportMs?: number;
  boundaryMs?: number;
  captureBytes?: number;
  unpinnedDays?: number;
  trace?: 'excluded';
  ci?: 'disabled';
  retryComparison?: false;
};
export type Layers = Partial<Record<'home' | 'profile' | 'switch' | 'cli', Restrictions>>;
export const defaults = {
  capture: {
    framework: 'playwright',
    local: 'manual',
    boundary: 'before-owned-cleanup',
    ci: 'disabled',
    retryComparison: false,
    trace: 'excluded',
  },
  data: { class: 'synthetic', isolation: 'disposable-attempt', adapter: 'postgres' },
  application: { outbound: 'denied', mocks: [] },
  storage: { destination: 'local', unpinnedDays: 7 },
  limits: { exportMs: 10000, boundaryMs: 30000, captureBytes: 240000000 },
} as const;
export function render(value: Policy) {
  return stringify(value, { lineWidth: 0, collectionStyle: 'block' });
}
export async function resolvePolicy(
  input: Authoring,
  locations = new Map<string, Location>(),
  layers: Layers = {},
  source = 'project',
) {
  const parsed = Authoring.safeParse(input);
  if (!parsed.success) throw new SetupError('invalid-field');
  const v = parsed.data;
  const combined = {
    ...v,
    capture: { ...defaults.capture, ...v.capture },
    data: { ...defaults.data, ...v.data },
    application: { ...defaults.application, mocks: [], ...v.application },
    storage: { ...defaults.storage, ...v.storage },
    limits: { ...defaults.limits, ...v.limits },
  };
  const initial = Policy.safeParse(combined);
  if (!initial.success) throw new SetupError('conflicting-policy');
  const policy = initial.data;
  const changes = new Map<string, string[]>();
  for (const layer of ['home', 'profile', 'switch', 'cli'] as const) {
    for (const [key, value] of Object.entries(layers[layer] ?? {})) {
      const group =
        key === 'unpinnedDays'
          ? 'storage'
          : Object.hasOwn(defaults.limits, key)
            ? 'limits'
            : 'capture';
      const target = policy[group] as Record<string, unknown>;
      const path = group + '.' + key;
      const old = target[key];
      const safe =
        group === 'capture'
          ? (key === 'ci' && value === 'disabled') ||
            (key === 'trace' && value === 'excluded') ||
            (key === 'retryComparison' && value === false)
          : typeof value === 'number' && typeof old === 'number' && value <= old;
      if (!safe) throw new SetupError('conflicting-policy', Object.hasOwn(target, key) ? path : '');
      target[key] = value;
      changes.set(path, [...(changes.get(path) ?? []), layer]);
    }
  }
  if (!Policy.safeParse(policy).success) throw new SetupError('conflicting-policy');
  // This digest binds the declared profile references. No installed profile is trusted.
  const profileDigest = await fingerprint({
    profile: policy.profile,
    image: policy.application.imageProfile,
    schema: policy.data.schemaProfile,
  });
  const digest = await fingerprint({ policy, profileDigest });
  return {
    policy,
    profileDigest,
    digest,
    fields: explain(policy, v, locations, changes, source),
    yaml: render(policy),
  };
}
