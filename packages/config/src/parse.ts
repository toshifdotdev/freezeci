import { z } from 'zod';
import { Policy } from '@freezeci/contracts/v1';
import { Policy as Historical } from '@freezeci/contracts/m0';
import { LineCounter, parseDocument, isAlias, isMap, isSeq, isScalar } from 'yaml';

export const advice = {
  'invalid-yaml':
    'Use one UTF-8 YAML document, unique keys, plain booleans and decimal integers. Remove tags, anchors and interpolation.',
  'invalid-field':
    'Check the indicated field against config schema. Use short public aliases only, never credentials or paths.',
  'unsupported-version':
    'Use freezeci.config/1 or preview the previous format with config migrate.',
  legacy: 'Run config migrate to inspect the old policy without changing it.',
  'too-large': 'Reduce the file to 64 KiB, depth 8, at most 512 nodes and 32 items per list.',
  'conflicting-policy':
    'Remove conflicting profile or service assignments. Overrides may only reduce access and limits.',
  'invalid-workspace':
    'Review package and workspace declarations. Select one workspace definition with literal paths or a trailing /*.',
  'unsupported-project':
    'Select a JS or TS package declaring pg and @playwright/test. Supply a supported Compose profile for PostgreSQL 17.',
  'ambiguous-project': 'Choose exactly one listed package with --root.',
  'missing-selector':
    'Choose a public test alias with --selector, for example --selector hold-item. Discovery never runs tests.',
  'missing-config': 'Preview init --dry-run, then run init --apply in a terminal.',
  noncanonical:
    'Existing YAML is preserved. Review config diff and edit it manually to retain comments and formatting.',
  'invalid-options':
    'Check help and use one action. Only a terminal can approve a configuration change.',
} as const;
export class SetupError extends Error {
  readonly issue: keyof typeof advice;
  readonly field: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly candidates: readonly string[];
  constructor(
    issue: keyof typeof advice,
    field = '',
    at?: Location,
    candidates: readonly string[] = [],
  ) {
    super(issue);
    this.issue = issue;
    this.field = field;
    this.line = at?.line ?? null;
    this.column = at?.column ?? null;
    this.candidates = candidates;
  }
}
export type Location = { line: number; column: number };
export function yamlData(text: string) {
  if (new TextEncoder().encode(text).length > 65536) throw new SetupError('too-large');
  if (/^[ \t]*%|\$|[\u202a-\u202e\u2066-\u2069]/m.test(text)) throw new SetupError('invalid-yaml');
  const lines = new LineCounter(),
    locations = new Map<string, Location>();
  const position = (offset: number) => {
    const { line, col } = lines.linePos(offset);
    return { line, column: col };
  };
  try {
    const doc = parseDocument(text, {
      lineCounter: lines,
      uniqueKeys: true,
      strict: true,
      prettyErrors: false,
      schema: 'core',
    });
    const issue = doc.errors[0] ?? doc.warnings[0];
    if (issue) throw new SetupError('invalid-yaml', '', position(issue.pos[0]));
    let nodes = 0;
    function walk(n: unknown, path: string, depth: number) {
      if (++nodes > 512 || depth > 8) throw new SetupError('too-large');
      if (!isMap(n) && !isSeq(n) && !isScalar(n)) throw new SetupError('invalid-yaml');
      const at = position(n.range?.[0] ?? 0);
      if (n.anchor || n.tag) throw new SetupError('invalid-yaml', '', at);
      locations.set(path, at);
      if (isMap(n)) {
        for (const pair of n.items) {
          const key = pair.key;
          if (
            !isScalar(key) ||
            key.anchor ||
            key.tag ||
            typeof key.value !== 'string' ||
            !/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(key.value) ||
            ['constructor', 'prototype'].includes(key.value) ||
            isAlias(pair.value)
          )
            throw new SetupError(
              'invalid-yaml',
              '',
              position(isScalar(key) ? (key.range?.[0] ?? 0) : 0),
            );
          walk(pair.value, path ? path + '.' + key.value : key.value, depth + 1);
        }
      } else if (isSeq(n)) {
        if (n.items.length > 32) throw new SetupError('too-large');
        n.items.forEach((value, i) => walk(value, path + '.' + i, depth + 1));
      } else if (
        typeof n.value === 'number'
          ? !Number.isSafeInteger(n.value) || !/^(0|[1-9][0-9]*)$/.test(n.source ?? '')
          : typeof n.value === 'boolean'
            ? !['true', 'false'].includes(n.source ?? '')
            : typeof n.value !== 'string' || n.value.length > 128
      )
        throw new SetupError('invalid-yaml', '', at);
    }
    walk(doc.contents, '', 0);
    return { value: doc.toJS({ maxAliasCount: 0 }) as unknown, locations };
  } catch (e) {
    if (e instanceof SetupError) throw e;
    throw new SetupError('invalid-yaml');
  }
}

// Public aliases only. Never interpret text as code, environment, a path or a URL.
export const Alias = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .describe('Public profile alias. Lowercase letters, digits and hyphens only.');
const shape = Policy.shape;
export const Authoring = z.strictObject({
  schema: shape.schema,
  project: Alias,
  profile: Alias,
  capture: shape.capture
    .partial()
    .extend({ project: Alias, selector: Alias })
    .describe('One test and project. CI, comparisons and trace collection default off.'),
  data: shape.data
    .partial()
    .extend({
      service: Alias,
      adapter: z.literal('postgres').optional(),
      schemaProfile: Alias,
      credentialRef: Alias.describe('Name of a future protected handle. Never enter a credential.'),
    }),
  application: shape.application
    .partial()
    .extend({ service: Alias, imageProfile: Alias, mocks: z.array(Alias).max(12).optional() })
    .describe('One reviewed image profile and only explicitly selected mock aliases.'),
  storage: shape.storage.partial().optional(),
  limits: z.strictObject(shape.limits.shape).partial().optional(),
});
export type Authoring = z.infer<typeof Authoring>;
export function editorSchema() {
  return {
    ...z.toJSONSchema(Authoring),
    $id: 'urn:freezeci:authoring:1',
    title: 'FreezeCI local synthetic configuration v1',
  };
}
export function parseConfig(text: string) {
  const { value, locations } = yamlData(text);
  const schema = (value as { schema?: unknown } | null)?.schema;
  if (schema === 1) {
    const old = Historical.safeParse(value);
    if (!old.success) throw new SetupError('invalid-field');
    return { kind: 'legacy' as const, policy: old.data };
  }
  if (schema !== undefined && schema !== 'freezeci.config/1')
    throw new SetupError('unsupported-version', 'schema', locations.get('schema'));
  const result = Authoring.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const path = issue.path.join('.');
    const bad =
      issue.code === 'unrecognized_keys' ? [path, issue.keys[0]].filter(Boolean).join('.') : path;
    throw new SetupError(
      'invalid-field',
      path,
      locations.get(bad) || locations.get(path) || locations.get(path.split('.')[0]!),
    );
  }
  return { kind: 'current' as const, value: result.data, locations };
}
