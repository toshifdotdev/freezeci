import { createHash } from 'node:crypto';
import { z } from 'zod';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { reasons, type Shape } from '@freezeci/contracts/local-web/v1/codec';
type Name = keyof Wire;

const ref = (name: Name) => ({ $ref: '#/components/schemas/' + name });
const content = (name: Name) => ({
  [name === 'Frame' ? 'text/event-stream' : 'application/json']: { schema: ref(name) },
});
const headers = {
  'X-Request-ID': { required: true, schema: { type: 'string', format: 'uuid' } },
  'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } },
};
export const operations = [
  ['version', 'get', 'version', null, 'Version', 200],
  ['exchange', 'post', 'session/exchange', 'Exchange', 'Session', 200],
  ['close', 'delete', 'session', null, null, 204],
  ['capabilities', 'get', 'capabilities', null, 'Capabilities', 200],
  ['discover', 'post', 'projects/discovery', 'Discovery', 'Candidate', 200],
  ['configuration', 'post', 'configuration/preview', 'Configuration', 'ConfigurationReview', 200],
  ['config', 'get', 'projects/{id}/config', null, 'Candidate', 200],
  ['projects', 'get', 'projects', null, 'Projects', 200],
  ['diagnostics', 'get', 'diagnostics', null, 'Diagnostics', 200],
  ['report', 'post', 'diagnostics/preview', 'DiagnosticSelection', 'DiagnosticReport', 200],
  ['storage', 'get', 'storage', null, 'Storage', 200],
  ['dependencies', 'post', 'storage/dependencies', 'StorageSelection', 'Dependencies', 200],
  ['findings', 'post', 'findings/read', 'FactRequest', 'RunHistory', 200],
  ['channels', 'post', 'channels/read', 'FactRequest', 'ServiceEvents', 200],
  ['facts', 'post', 'queries', 'FactRequest', 'QueryResult', 200],
  ['comparison', 'post', 'comparisons', 'FactRequest', 'ComparisonResult', 200],
  ['environments', 'get', 'environments', null, 'Environments', 200],
  ['checkpoints', 'get', 'checkpoints', null, 'Checkpoints', 200],
  ['saved', 'get', 'investigations/saved', null, 'Saved', 200],
  ['search', 'post', 'investigations/search', 'InvestigationSearch', 'Investigations', 200],
  ['investigation', 'get', 'investigations/{id}', null, 'Investigation', 200],
  ['components', 'get', 'captures/{id}/components', null, 'Components', 200],
  ['component', 'get', 'components/{id}', null, 'Component', 200],
  ['overview', 'get', 'overview', null, 'Overview', 200],
  ['preferences', 'get', 'preferences', null, 'Preferences', 200],
  ['validate', 'post', 'preferences/validate', 'Draft', 'Diff', 200],
  ['save', 'put', 'preferences/presentation', 'Save', 'Preferences', 200],
  ['preview', 'post', 'plans', 'Intent', 'Plan', 200],
  ['decision', 'get', 'plans/{id}', null, 'Plan', 200],
  ['submit', 'post', 'operations', 'Submit', 'Status', 202],
  ['list', 'get', 'operations', null, 'Page', 200],
  ['status', 'get', 'operations/{id}', null, 'Status', 200],
  ['watch', 'get', 'operations/{id}/events', null, 'Frame', 200],
  ['cancel', 'post', 'operations/{id}/cancel', 'Cancellation', 'Plan', 200],
] as const;
const paths: Record<string, Record<string, unknown>> = {};
for (const [operationId, method, route, input, output, status] of operations) {
  const key = '/local/v1/' + route;
  const paired = operationId !== 'version' && operationId !== 'exchange';
  const required = [
    'X-Freezeci-Contract',
    'X-Freezeci-Revision',
    'X-Freezeci-Request',
    ...(operationId === 'version' ? [] : ['X-Freezeci-Proof']),
    ...([
      'projects',
      'discover',
      'configuration',
      'config',
      'overview',
      'facts',
      'diagnostics',
      'report',
      'storage',
      'dependencies',
      'findings',
      'channels',
      'comparison',
      'environments',
      'checkpoints',
      'saved',
      'search',
      'investigation',
      'components',
      'component',
      'preferences',
      'validate',
      'save',
    ].includes(operationId)
      ? ['X-Freezeci-Scope']
      : []),
    ...(paired && method !== 'get' ? ['X-Freezeci-Nonce'] : []),
  ];
  const optional =
    operationId === 'capabilities'
      ? ['X-Freezeci-Views']
      : operationId === 'list' || operationId === 'watch'
        ? ['X-Freezeci-Cursor']
        : [];
  const parameters = [...required, ...optional].map((name) => ({
    in: 'header',
    name,
    required: required.includes(name),
    schema: { type: 'string' },
  }));
  (paths[key] ??= {})[method] = {
    operationId,
    security: paired ? [{ session: [] }] : [],
    parameters: [
      ...parameters,
      ...(route.includes('{id}')
        ? [{ in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } }]
        : []),
    ],
    ...(input
      ? {
          requestBody: { required: true, content: content(input) },
          'x-max-bytes':
            operationId === 'exchange'
              ? 1024
              : operationId === 'submit'
                ? 2048
                : input === 'Draft' || input === 'Save'
                  ? 8192
                  : 16384,
        }
      : {}),
    responses: {
      [status]: {
        description: operationId,
        headers,
        ...(output ? { content: content(output) } : {}),
      },
      ...Object.fromEntries(
        Object.entries(reasons).map(([code, description]) => [
          code,
          { description, headers, content: content('ResponseProblem') },
        ]),
      ),
    },
  };
}
const schema = (s: z.ZodType) => {
  const value = z.toJSONSchema(s, { target: 'draft-2020-12' });
  delete value.$schema;
  return value as Shape;
};
const schemas = Object.fromEntries(Object.entries(dto).map(([k, v]) => [k, schema(v)])) as Record<
  Name,
  Shape
>;
export const protocol = {
  openapi: '3.1.0',
  info: { title: 'FreezeCI paired local service', version: '1.0.0' },
  paths,
  components: { securitySchemes: { session: { type: 'http', scheme: 'bearer' } }, schemas },
};
export function hostDescriptor(revision: string) {
  const contract = createHash('sha256').update(JSON.stringify(protocol)).digest('hex');
  const build = dto.Build.parse({ revision, contract, major: 1, minimumMinor: 0, maximumMinor: 0 });
  return { build, schemas };
}
