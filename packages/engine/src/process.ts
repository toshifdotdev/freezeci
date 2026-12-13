import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { FreezeError, fail } from './errors.js';

export interface ExecOptions {
  input?: Buffer | string;
  cwd?: string;
  timeout?: number;
  maxBytes?: number;
  allowNonzero?: boolean;
  variables?: Record<string, string>;
  signal?: AbortSignal;
}

export function cleanEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    COMPOSE_DISABLE_ENV_FILE: '1',
    DOCKER_CLI_HINTS: 'false',
    NO_COLOR: '1',
    CI: '1',
  };
  for (const name of [
    'PATH',
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'TEMP',
    'TMP',
    'TMPDIR',
    'USERPROFILE',
    'HOME',
    'HOMEDRIVE',
    'HOMEPATH',
    'LOCALAPPDATA',
    'APPDATA',
    'ProgramFiles',
    'ProgramData',
    'LANG',
    'XDG_RUNTIME_DIR',
    'PLAYWRIGHT_BROWSERS_PATH',
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}
export function launch(command: string, args: string[], options: ExecOptions = {}) {
  const child = spawn(command, args, {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: options.cwd,
    env: { ...cleanEnvironment(), ...options.variables },
  });
  // A child that exits before reading stdin can close the pipe. Its exit status is authoritative.
  child.stdin.on('error', () => {});
  child.stderr.resume(); // Never reflect subprocess diagnostics, credentials or SQL.
  return child;
}

export async function execute(command: string, args: string[], options: ExecOptions = {}) {
  if (options.signal?.aborted) fail('ENV', 'Deadline exceeded', 'Retry on an idle runner.');
  const child = launch(command, args, options);
  const output: Buffer[] = [];
  let bytes = 0;
  let error: FreezeError | undefined;
  const stop = (reason: string) => {
    if (!error) error = new FreezeError('ENV', reason, 'Check local limits and prerequisites.');
    child.kill('SIGKILL');
  };
  const abort = () => stop('Deadline exceeded');
  options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, options.timeout ?? 60_000);
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > (options.maxBytes ?? 1_048_576)) stop('Byte limit exceeded');
    else output.push(chunk);
  });
  try {
    const closed = once(child, 'close').catch(() =>
      fail('ENV', 'Utility unavailable', 'Run doctor and install the pinned prerequisites.'),
    );
    child.stdin.end(options.input);
    const [code] = (await closed) as [number | null];
    if (error) throw error;
    if (code === null || (!options.allowNonzero && code !== 0)) {
      fail(
        'ENV',
        'Local command failed',
        'Run doctor and check local Docker, Compose and disk capacity.',
      );
    }
    return { code, output: Buffer.concat(output, bytes) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
const allowedOperations = new Set([
  'build',
  'compose',
  'container',
  'context',
  'exec',
  'image',
  'info',
  'network',
  'port',
  'version',
  'volume',
]);
const actions = new Set(['inspect', 'load', 'save', 'ls', 'rm', 'version']);
export async function docker(args: string[], options?: ExecOptions) {
  try {
    return (await execute('docker', args, options)).output;
  } catch (error) {
    if (!(error instanceof FreezeError) || error.family !== 'ENV') throw error;
    // Report only known commands. Arguments may include working paths and
    // transient values and must never appear in diagnostics.
    const operation = allowedOperations.has(args[0] ?? '') ? ' ' + args[0] : '';
    const action = actions.has(args[1] ?? '') ? ' ' + args[1] : '';
    throw new FreezeError(
      'ENV',
      error.reason,
      'Check docker' + operation + action + ' on the local engine. ' + error.action,
    );
  }
}
export const dockerText = async (args: string[], options?: ExecOptions) =>
  (await docker(args, options)).toString().trim();
