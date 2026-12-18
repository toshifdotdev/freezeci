import { compileFunction } from 'node:vm';
import { createHash } from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Dashboard } from '@freezeci/local/dashboard';
import { anchor } from './anchor.js';

export interface Host {
  origin: string;
  issue: () => string;
  ids: () => string[];
  timing: (enable?: boolean) => number[];
  revoke: (id: string) => void;
  all: () => void;
  close: () => Promise<void>;
}
type Start = (api: Dashboard, assets: unknown, port: 0 | 4747) => Promise<Host>;

function insist(ok: unknown): asserts ok {
  if (!ok) throw new Error('Companion unavailable');
}
export function installed() {
  insist(
    process.platform === 'linux' &&
      process.arch === 'x64' &&
      process.version === 'v22.23.2' &&
      !process.execArgv.length &&
      !process.env.NODE_PATH &&
      !process.env.NODE_OPTIONS &&
      !process.env.LD_PRELOAD &&
      !process.env.LD_LIBRARY_PATH &&
      !process.env.NODE_V8_COVERAGE &&
      ![
        'DEBUG',
        'NODE_DEBUG',
        'NODE_DEBUG_NATIVE',
        'NODE_COMPILE_CACHE',
        'NODE_REDIRECT_WARNINGS',
        'NODE_INSPECT_RESUME_ON_START',
      ].some((key) => process.env[key]) &&
      /^[a-f0-9]{64}$/.test(anchor),
  );
  const dir = resolve(import.meta.dirname, '..', '..', 'local-api');
  insist(dir.endsWith('/node_modules/@freezeci/local-api') && realpathSync(dir) === dir);
  for (let p = dir; p !== '/'; p = dirname(p)) {
    const info = lstatSync(p);
    insist(
      info.isDirectory() &&
        (info.uid === 0 || info.uid === process.getuid!()) &&
        (!(info.mode & 0o022) || (p === '/tmp' && info.uid === 0 && info.mode & 0o1000)),
    );
  }
  const list = ['NOTICES.txt', 'assets.json', 'host.mjs', 'package.json'];
  const hash = createHash('sha256').update('freezeci.companion/1/linux-x64/node22.23.2\0');
  insist(JSON.stringify(readdirSync(dir).sort()) === JSON.stringify(list));
  const input = list.map((name) => {
    const file = join(dir, name);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      insist(
        info.isFile() &&
          info.nlink === 1 &&
          info.size > 0 &&
          info.size <= (name === 'assets.json' ? 48 : 8) * 1048576 &&
          !(info.mode & 0o022) &&
          (info.uid === 0 || info.uid === process.getuid!()),
      );
      const bytes = readFileSync(fd);
      insist(info.size === bytes.length);
      hash.update(name + '\0' + bytes.length + '\0').update(bytes);
      return bytes;
    } finally {
      closeSync(fd);
    }
  });
  insist(hash.digest('hex') === anchor);
  const pkg = JSON.parse(input[3]!.toString());
  insist(
    pkg.name === '@freezeci/local-api' && pkg.version === '0.1.0-m1.8.2' && pkg.private === true,
  );
  // Compile only the authenticated snapshot. Avoid retaining a second
  // base64 copy as an ESM cache key. This is trusted code, not a sandbox.
  // No dynamic import callback, package lookup or file reload.
  const factory = compileFunction(
    input[2]!.toString('utf8') + '\nreturn freezeHost;',
    ['require'],
    { filename: 'freezeci-host.mjs' },
  );
  const assets = JSON.parse(input[1]!.toString());
  const builtin = (name: string) => {
    const value = process.getBuiltinModule(name);
    insist(value);
    return value;
  };
  return async (api: Dashboard, port: 0 | 4747) => {
    const host = factory(builtin) as { start: Start };
    insist(typeof host?.start === 'function');
    return host.start(api, assets, port);
  };
}
