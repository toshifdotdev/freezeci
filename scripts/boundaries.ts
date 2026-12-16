import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { verifyGraph } from './graph.ts';

verifyGraph();
const bundle = await build({
  stdin: {
    contents: "export * from '@freezeci/contracts/browser'; export * from '@freezeci/core';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
});
for (const input of Object.keys(bundle.metafile.inputs)) {
  if (
    input !== '<stdin>' &&
    !/^(?:packages\/(?:contracts\/dist\/v1|core\/dist)\/|node_modules\/.*zod\/)/.test(input)
  )
    throw new Error('Unexpected browser input ' + input);
}
const web = await build({
  stdin: {
    contents: "export * from '@freezeci/contracts/local-web/v1';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
});
for (const input of Object.keys(web.metafile.inputs)) {
  if (
    input !== '<stdin>' &&
    !/^(?:packages\/contracts\/dist\/(?:local-web\/v1\/index|v1\/(?:json|errors))\.js$|node_modules\/.*zod\/)/.test(
      input,
    )
  )
    throw new Error('Unexpected web contract input');
}
// The browser consumes only this codec. The separate server-side schema
// validator must never enter the paired client, even through an error import.
const codec = await build({
  stdin: {
    contents: "export * from '@freezeci/contracts/local-web/v1/codec';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
});
const inputs = Object.keys(codec.metafile.inputs).sort();
const allowed = [
  '<stdin>',
  'packages/contracts/dist/local-web/v1/codec.js',
  'packages/contracts/dist/v1/errors.js',
  'packages/contracts/dist/v1/json.js',
];
if (inputs.length !== allowed.length || inputs.some((v, i) => v !== allowed[i]))
  throw new Error('Unexpected paired codec input');

// Resolve the public entries from the actual nested installation. Even an
// identically named codec in the producer would violate this boundary.
const generated = await build({
  stdin: {
    contents:
      "export * from '@freezeci/contracts/descriptor'; export * from '@freezeci/contracts/limit';",
    resolveDir: resolve('frontend/apps/local-ui'),
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  metafile: true,
});
assert.deepEqual(Object.keys(generated.metafile.inputs).sort(), [
  '<stdin>',
  'frontend/packages/contracts/dist/descriptor.js',
  'frontend/packages/contracts/dist/limit.js',
  'frontend/packages/contracts/dist/wire/local-web/v1/codec.js',
  'frontend/packages/contracts/dist/wire/v1/errors.js',
  'frontend/packages/contracts/dist/wire/v1/json.js',
]);
const output = Object.values(generated.metafile.outputs);
assert.equal(output.length, 1);
assert.deepEqual(output[0]!.imports, []);
console.log('Package references, module graph and browser dependency closure verified');
