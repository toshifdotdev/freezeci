import { strict as assert } from 'node:assert';
import { generate } from './browser.ts';
import { hostDescriptor } from './spec.ts';
import type { Shape } from '@freezeci/contracts/local-web/v1/codec';
// An ordinary offline build gets declarations without any release identity.
// The hosted pack is separate and the bare CLI anchor stays unbound.
const hosted = process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const descriptor = hostDescriptor(hosted ? (process.env.GITHUB_SHA ?? '') : '0'.repeat(40));
function check(shape: Shape) {
  const fields = [
    'type',
    'enum',
    'const',
    'pattern',
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
    'items',
    'anyOf',
    'properties',
    'additionalProperties',
    'required',
  ];
  assert(Object.keys(shape).every((k) => fields.includes(k)));
  if (shape.type === 'object') {
    assert.equal(shape.additionalProperties, false);
    assert.deepEqual(
      Object.keys(shape.properties ?? {}).sort(),
      [...(shape.required ?? [])].sort(),
    );
    Object.values(shape.properties!).forEach(check);
  }
  if (shape.type === 'array') {
    assert(shape.maxItems && shape.items);
    check(shape.items);
  }
  if (shape.type === 'string') assert(shape.pattern || shape.enum || shape.const);
  shape.anyOf?.forEach(check);
}
Object.values(descriptor.schemas).forEach(check);
await generate(descriptor);
