import type { Policy } from '@freezeci/contracts/v1';
import type { Authoring, Location } from './parse.js';

export function explain(
  policy: Policy,
  raw: Authoring,
  locations: Map<string, Location>,
  changes: Map<string, string[]>,
  source: string,
) {
  const fields: {
    path: string;
    value: unknown;
    source: string;
    at: Location | null;
    overrides: string[];
    restriction: string;
  }[] = [];
  function walk(obj: object, input: unknown, parent: string) {
    for (const [key, value] of Object.entries(obj)) {
      const path = parent ? parent + '.' + key : key;
      const explicit = !!input && typeof input === 'object' && Object.hasOwn(input, key);
      const authored = explicit ? (input as Record<string, unknown>)[key] : undefined;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        walk(value, authored, path);
        continue;
      }
      fields.push({
        path,
        value,
        source: explicit ? source : 'default',
        at: locations.get(path) ?? null,
        overrides: changes.get(path) ?? [],
        restriction:
          path.startsWith('limits.') || key === 'unpinnedDays'
            ? 'tighten only'
            : key === 'credentialRef'
              ? 'handle only'
              : 'no execution permission',
      });
    }
  }
  walk(policy, raw, '');
  return fields;
}
