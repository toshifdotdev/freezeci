import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { hostDescriptor, protocol } from './spec.ts';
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
const out = resolve('apps/local-ui/dist');
mkdirSync(out, { recursive: true, mode: 0o700 });
assert(lstatSync(out).isDirectory());
const source = join(out, 'openapi.json');
writeFileSync(source, JSON.stringify(protocol));
const generator = resolve('tools/schema/node_modules/openapi-typescript');
const bin = JSON.parse(readFileSync(join(generator, 'package.json'), 'utf8')).bin;
const executable = typeof bin === 'string' ? bin : bin['openapi-typescript'];
assert(typeof executable === 'string' && /^(?:\.\/)?bin\/[a-zA-Z0-9._-]+$/.test(executable));
for (const file of ['protocol.d.ts', 'repeat.d.ts']) {
  execFileSync(
    process.execPath,
    [join(generator, executable), source, '--output', join(out, file)],
    { stdio: 'pipe' },
  );
}
assert(readFileSync(join(out, 'protocol.d.ts')).equals(readFileSync(join(out, 'repeat.d.ts'))));
writeFileSync(
  join(out, 'descriptor.js'),
  'export const descriptor=' + JSON.stringify(descriptor) + ';\n',
);
writeFileSync(
  join(out, 'descriptor.d.ts'),
  `import type {Wire} from '@freezeci/contracts/local-web/v1/protected';
import type {Shape} from '@freezeci/contracts/local-web/v1/codec';
export declare const descriptor:{ build:Wire['Build']; schemas:Record<keyof Wire, Shape> };
`,
);
