import { it, expect, vi } from 'vitest';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import type * as Child from 'node:child_process';
import { installed } from '../../apps/cli/src/companion.ts';
import {
  sha,
  unseal,
  unlock,
  verifier,
  type Provider,
} from '../../packages/storage-local/src/keys.ts';

// Record whether the preconditions reach the trust boundary. This double
// cannot supply a digest or let the test load a packaged companion.
vi.mock('../../apps/cli/src/anchor.ts', () => ({
  get anchor(): never {
    throw Error('reached trust boundary');
  },
}));
// Shadow process only for the synchronous decision. Every rejected context
// must stop before the next check. The unmodified sealed host runs separately.
it('Q1 blocks unsupported runtimes and inherited execution overrides before consulting the companion', () => {
  const runtime = ['platform', 'arch', 'version', 'execArgv'] as const;
  const options = [
    'NODE_PATH',
    'NODE_OPTIONS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'NODE_V8_COVERAGE',
    'DEBUG',
    'NODE_DEBUG',
    'NODE_DEBUG_NATIVE',
    'NODE_COMPILE_CACHE',
    'NODE_REDIRECT_WARNINGS',
    'NODE_INSPECT_RESUME_ON_START',
  ];
  const main = process;
  for (const field of [...runtime, ...options, 'control']) {
    const seen: string[] = [];
    const runtimeValues = { platform: 'linux', arch: 'x64', version: 'v22.23.2', execArgv: [] };
    const overrides = {
      platform: 'other',
      arch: 'arm64',
      version: 'v22.0.0',
      execArgv: ['--trace-warnings'],
    };
    const env = new Proxy(
      {},
      {
        get(_target, k) {
          if (typeof k !== 'string' || !options.includes(k)) return undefined;
          seen.push(k);
          return k === field ? 'active' : undefined;
        },
      },
    );
    const local = Object.create(main, { env: { value: env } });
    for (const k of runtime)
      Object.defineProperty(local, k, {
        get: () => {
          seen.push(k);
          return k === field ? overrides[k] : runtimeValues[k];
        },
      });
    let error: unknown;
    vi.stubGlobal('process', local);
    try {
      installed();
    } catch (e) {
      error = e;
    } finally {
      vi.unstubAllGlobals();
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      field === 'control' ? 'reached trust boundary' : 'Companion unavailable',
    );
    const order = [...runtime, ...options];
    expect(seen).toEqual(field === 'control' ? order : order.slice(0, order.indexOf(field) + 1));
    expect(process === main).toBe(true);
  }
});

const tool = vi.hoisted(() => ({
  id: '',
  calls: 0,
  status: 0,
  stdout: '',
  stderr: '',
  unavailable: false,
  unexpected: false,
}));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof Child>()),
  spawnSync(
    file: string,
    args: string[],
    opts: { input: string; timeout: number; maxBuffer: number },
  ) {
    if (
      !tool.id ||
      file !== '/usr/bin/secret-tool' ||
      args.join(' ') !== 'lookup application freezeci library ' + tool.id ||
      opts.input !== '' ||
      opts.timeout !== 7000 ||
      opts.maxBuffer !== 1024
    ) {
      tool.unexpected = true;
      throw Error('unexpected provider access');
    }
    tool.calls++;
    return {
      error: tool.unavailable ? Error('unavailable') : undefined,
      stdout: tool.stdout,
      stderr: tool.stderr,
      status: tool.status,
    };
  },
}));
it('Q4 distinguishes a locked provider from absent, malformed and unavailable key material without writing through the provider', () => {
  tool.id = randomUUID();
  try {
    for (const [status, stdout, stderr, unavailable, reason] of [
      [0, '', '', true, 'unavailable'],
      [1, '', 'Locked', false, 'locked'],
      [1, '', 'unavailable', false, 'unavailable'],
      [1, '', '', false, 'missing-key'],
      [0, 'bad-response', '', false, 'missing-key'],
    ] as const) {
      Object.assign(tool, { status, stdout, stderr, unavailable });
      const calls = tool.calls;
      expect(() => unlock('secret-service', tool.id)).toThrow(new RegExp('^' + reason + '$'));
      expect(tool.calls).toBe(calls + 1);
    }
    const placeholder = sha(tool.id);
    tool.stdout = placeholder + '\n';
    const copy = unlock('secret-service', tool.id);
    try {
      expect(copy.equals(Buffer.from(placeholder, 'hex'))).toBe(true);
    } finally {
      copy.fill(0);
    }
    expect(() => unlock('disposable', tool.id)).toThrow(/^missing-key$/);
    expect(() => unlock('unknown' as Provider, tool.id)).toThrow(/^unsupported$/);
    expect(tool.calls).toBe(6);
    expect(tool.unexpected).toBe(false);
  } finally {
    tool.id = '';
    tool.stdout = '';
  }
});
it('Q4 rejects every truncated GCM envelope header and a well formed public key of the wrong algorithm', () => {
  const key = Buffer.alloc(32);
  for (let length = 0; length < 28; length++)
    expect(() => unseal(key, Buffer.alloc(length), 'synthetic')).toThrow(/^corrupt$/);
  const pub = generateKeyPairSync('x25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('hex');
  expect(verifier(pub)(Buffer.from('synthetic'), '0'.repeat(128))).toBe(false);
});
