import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AttemptSummary, Build, Problem, Version } from '@freezeci/contracts/local-web/v1';

function shape(schema: z.ZodType) {
  const result = z.toJSONSchema(schema, { target: 'draft-2020-12' });
  delete result.$schema;
  return result;
}

function response(description: string, name: 'Version' | 'Problem') {
  return {
    description,
    headers: {
      'X-Request-ID': { required: true, schema: { type: 'string', format: 'uuid' } },
      'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } },
    },
    content: { 'application/json': { schema: { $ref: '#/components/schemas/' + name } } },
  };
}

// This is the entire public wire surface for the compatibility harness.
// AttemptSummary is a contract fixture, never a data-serving route.
export const spec = {
  openapi: '3.1.0',
  info: { title: 'FreezeCI loopback compatibility', version: '1.0.0' },
  paths: {
    '/local/v1/version': {
      get: {
        operationId: 'readVersion',
        responses: {
          200: response('Protocol and public challenge', 'Version'),
          400: response('Malformed request', 'Problem'),
          409: response('Incompatible build', 'Problem'),
          503: response('Unavailable', 'Problem'),
        },
      },
    },
  },
  components: {
    schemas: {
      Version: shape(Version),
      Build: shape(Build),
      Problem: shape(Problem),
      AttemptSummary: shape(AttemptSummary),
    },
  },
};
export const contractDigest = createHash('sha256').update(JSON.stringify(spec)).digest('hex');
export function buildFor(revision: string) {
  return Build.parse({
    revision,
    contract: contractDigest,
    major: 1,
    minimumMinor: 0,
    maximumMinor: 0,
  });
}
