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
console.log('Package references, module graph and browser dependency closure verified');
