import { SetupError, parseConfig } from './parse.js';
import { resolvePolicy } from './resolve.js';

export async function migration(text: string) {
  const old = parseConfig(text);
  if (old.kind !== 'legacy') throw new SetupError('unsupported-version');
  const { limits } = old.policy;
  return resolvePolicy(
    {
      schema: 'freezeci.config/1',
      project: 'checkout',
      profile: 'checkout-linux-pg17',
      capture: { project: 'chromium', selector: 'checkout-confirms' },
      application: { service: 'checkout', imageProfile: 'reviewed-build', mocks: ['payments'] },
      data: { service: 'db', schemaProfile: 'checkout-v1', credentialRef: 'test-db-reader' },
      limits: { captureBytes: limits.bundleBytes, exportMs: limits.dumpTimeoutMs },
    },
    undefined,
    {},
    'migration suggestion',
  );
}
