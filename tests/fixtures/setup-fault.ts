import child from 'node:child_process';
import net from 'node:net';
import dns from 'node:dns';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const fault = process.argv.splice(2, 1)[0];
const link = fs.link,
  open = fs.open;
fs.link = async (a, b) => {
  if (
    (fault === 'install' && String(a).endsWith('/new')) ||
    (fault === 'restore' && String(a).endsWith('/original'))
  )
    process.exit(77);
  return link(a, b);
};
fs.open = async (path, flags, mode) => {
  if (fault === 'stamp' && String(path).endsWith('/stamp')) process.exit(77);
  if (fault === 'space' && String(path).endsWith('/intent'))
    throw Object.assign(new Error(), { code: 'ENOSPC' });
  return open(path, flags, mode);
};
if (fault === 'static') {
  const deny = (): never => process.exit(87);
  for (const [owner, names] of [
    [child, ['exec', 'execFile', 'spawn', 'fork', 'execSync', 'spawnSync', 'execFileSync']],
    [fs, ['writeFile', 'mkdir', 'unlink', 'link', 'rename', 'appendFile', 'copyFile', 'rm']],
    [net.Socket.prototype, ['connect']],
    [dns, ['lookup', 'resolve']],
    [globalThis, ['fetch']],
  ] as const) {
    for (const name of names) Object.defineProperty(owner, name, { value: deny });
  }
  const stat = fs.lstat;
  fs.lstat = new Proxy(stat, {
    apply(target, self, args) {
      const name = String(args[0]);
      if (name.endsWith('/docker'))
        return Promise.reject(Object.assign(new Error(), { code: 'ENOENT' }));
      if (name.endsWith('.env') || name.endsWith('.ts')) deny();
      return Reflect.apply(target, self, args);
    },
  });
  fs.open = async (path, flags, mode) => {
    if (typeof flags !== 'number' || (flags & 3) !== 0 || String(path).endsWith('.env')) deny();
    return open(path, flags, mode);
  };
}
syncBuiltinESMExports();
await import('../../apps/cli/dist/main.js');
