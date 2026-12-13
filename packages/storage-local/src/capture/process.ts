import { spawn } from 'node:child_process';
import { StorageError } from '../errors.js';
export const reasons = [
  'profile',
  'origin',
  'approval',
  'identity',
  'ownership',
  'schema',
  'snapshot',
  'timeout',
  'boundary',
  'archive',
  'limit',
  'cleanup',
  'reporter',
  'conflict',
  'unauthorized',
  'attachment',
  'framework',
  'tool',
  'aborted',
  'publication',
  'signing',
  'db-init',
  'db-settings',
  'db-version',
  'db-definition',
  'db-fingerprint',
  'db-start',
  'app-start',
] as const;
export type Reason = (typeof reasons)[number];
export class CaptureError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}
export function reject(reason: Reason): never {
  throw new CaptureError(reason);
}
export function reason(error: unknown) {
  return error instanceof CaptureError || error instanceof StorageError ? error.reason : 'tool';
}
export function requireCheck(value: unknown, issue: Reason): asserts value {
  if (!value) reject(issue);
}
export function environment() {
  const { PATH, HOME, LANG, TMPDIR, PLAYWRIGHT_BROWSERS_PATH } = process.env;
  return {
    PATH,
    HOME,
    LANG,
    TMPDIR,
    PLAYWRIGHT_BROWSERS_PATH,
    COMPOSE_DISABLE_ENV_FILE: 'true',
    CI: 'true',
  };
}
export function launch(file: string, args: string[], ms: number, signal?: AbortSignal) {
  const cancelled = AbortSignal.timeout(ms);
  const child = spawn(file, args, {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: environment(),
    signal: signal ? AbortSignal.any([signal, cancelled]) : cancelled,
    killSignal: 'SIGKILL',
  });
  child.stdin.on('error', () => {});
  const done = new Promise<boolean>((resolve) => {
    child.once('error', () => {
      if (!child.pid) resolve(false);
    });
    child.once('close', (code) => resolve(code === 0));
  });
  return { child, done, cancelled };
}
export async function* stream(
  file: string,
  args: string[],
  limit: number,
  ms = 15000,
  input?: string | Buffer,
  signal?: AbortSignal,
) {
  const { child, done, cancelled } = launch(file, args, ms, signal);
  child.stdin.end(input);
  try {
    let size = 0;
    for await (const chunk of child.stdout) {
      const bytes: Buffer = chunk;
      if ((size += bytes.length) > limit) reject('limit');
      for (let i = 0; i < bytes.length; i += 65536) yield bytes.subarray(i, i + 65536);
    }
    if (!(await done)) reject(cancelled.aborted || signal?.aborted ? 'timeout' : 'tool');
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await done;
  }
}
export async function run(
  file: string,
  args: string[],
  input?: string | Buffer,
  ms = 15000,
  limit = 131072,
  signal?: AbortSignal,
) {
  const chunks: Buffer[] = [];
  for await (const c of stream(file, args, limit, ms, input, signal)) chunks.push(c);
  return Buffer.concat(chunks);
}
export const dockerArgs = (args: string[]) => ['--host', 'unix:///var/run/docker.sock', ...args];
export async function docker(args: string[], input?: string, ms?: number, signal?: AbortSignal) {
  return (await run('docker', dockerArgs(args), input, ms, 131072, signal)).toString().trim();
}
export async function inspect(
  kind: 'image' | 'container' | 'network' | 'volume',
  id: string,
  signal?: AbortSignal,
) {
  const data: unknown = JSON.parse(await docker([kind, 'inspect', id], undefined, 15000, signal));
  requireCheck(Array.isArray(data) && data.length === 1, 'identity');
  return data[0];
}
export function version(text: string) {
  const v = /\b(\d+\.\d+(?:\.\d+)?)/.exec(text.replace(/^v/, ''))?.[1];
  if (!v) reject('profile');
  return v;
}
export const stamp = () => new Date().toISOString();
export const elapsed = (start: number) => Math.round(performance.now() - start);
