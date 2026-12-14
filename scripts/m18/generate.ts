import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { buildFor, spec } from './spec.ts';

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.platform !== 'linux')
  throw new Error('Hosted contract check required');
const build = buildFor(process.env.GITHUB_SHA ?? '');
const dir = mkdtempSync(resolve('node_modules/m18-wire-'));
try {
  const source = join(dir, 'openapi.json');
  writeFileSync(source, JSON.stringify(spec), { flag: 'wx' });
  for (const file of ['api.ts', 'repeat.ts'])
    execFileSync(resolve('tools/schema/node_modules/.bin/openapi-typescript'), [
      source,
      '--output',
      join(dir, file),
    ]);
  assert.deepEqual(readFileSync(join(dir, 'api.ts')), readFileSync(join(dir, 'repeat.ts')));
  const client = join(dir, 'consumer.ts');
  writeFileSync(
    client,
    `import createClient from 'openapi-fetch';
import { negotiate, type Build, type Version, Problem, type AttemptSummary } from '@freezeci/contracts/local-web/v1';
import type { paths, components } from './api.ts';
type Any<T> = 0 extends (1 & T) ? true : false;
type Keys<T> = T extends unknown ? keyof T : never;
type Equal<A, B> = true extends Any<A> | Any<B> ? false :
  [A, B, Keys<A>, Keys<B>] extends [B, A, Keys<B>, Keys<A>] ? true : false;
type Wire = paths['/local/v1/version']['get']['responses'];
type ResponseOf<K extends keyof Wire> = Wire[K] extends { content: { 'application/json': infer T } } ? T : never;
type Header<K extends keyof Wire> = Wire[K] extends { headers: { 'Cache-Control': infer T; 'X-Request-ID':string } } ? T : never;
const headers: [Equal<'no-store',Header<200>>, Equal<'no-store',Header<400>>,
  Equal<'no-store',Header<409>>, Equal<'no-store',Header<503>>] = [true,true,true,true];
const parity: [
  Equal<Build, components['schemas']['Build']>,
  Equal<Problem, components['schemas']['Problem']>,
  Equal<Version, ResponseOf<200>>,
  Equal<Problem, ResponseOf<400>>,
  Equal<Problem, ResponseOf<409>>,
  Equal<Problem, ResponseOf<503>>
] = [true,true,true,true,true,true];
const exact: [Equal<Version, components['schemas']['Version']>, Equal<AttemptSummary, components['schemas']['AttemptSummary']>] = [true, true];
const build = ${JSON.stringify(build)} as const;
const requestId='11111111-1111-4111-8111-111111111111';
const response: Version = { schema: 'freezeci.local-web.version/1', build, challenge: 'a'.repeat(64) };
const api = createClient<paths>({
  baseUrl:'http://127.0.0.1',
  fetch: async request => {
    if(request.method !== 'GET' || new URL(request.url).pathname !== '/local/v1/version') throw Error('Unexpected request');
    return Response.json(response, { headers: { 'Cache-Control': 'no-store', 'X-Request-ID':requestId } });
  },
});
const result = await api.GET('/local/v1/version', { parseAs: 'arrayBuffer' });
if(result.response.headers.get('X-Request-ID') !== requestId || !headers.every(Boolean) || !parity.every(Boolean) || result.response.headers.get('Cache-Control') !== 'no-store' || !exact[0] || !result.data || !negotiate(build, new Uint8Array(result.data))) throw Error('Version drift');
for(const [status,reason,retryable,next] of [[400,'invalid',false,'stop'],[409,'incompatible',false,'check-installation'],[503,'unavailable',true,'retry-read']] as const) {
  const problem = {schema:'freezeci.local-web.problem/1',requestId,reason,retryable,next};
  const probe = createClient<paths>({baseUrl:'http://127.0.0.1',fetch:async () =>
    Response.json(problem,{status,headers:{'Cache-Control':'no-store','X-Request-ID':requestId}})});
  const result = await probe.GET('/local/v1/version');
  if(result.response.headers.get('X-Request-ID') !== problem.requestId || result.data !== undefined || result.response.status !== status || result.response.headers.get('Cache-Control') !== 'no-store' ||
    JSON.stringify(Problem.parse(result.error)) !== JSON.stringify(problem))
    throw Error('Problem drift');
}
if(false) {
  // @ts-expect-error No browser-controlled approval route.
  await api.POST('/local/v1/approve');
}
`,
    { flag: 'wx' },
  );
  // Node strips types only outside node_modules. Use the workspace compiler
  // for the independent client and execute its emitted JS with a mock fetch.
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  execFileSync(resolve('node_modules/.bin/tsc'), [
    '--ignoreConfig',
    '--target',
    'es2023',
    '--module',
    'nodenext',
    '--strict',
    '--rewriteRelativeImportExtensions',
    '--outDir',
    join(dir, 'compiled'),
    client,
  ]);
  execFileSync(process.execPath, [join(dir, 'compiled/consumer.js')]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
