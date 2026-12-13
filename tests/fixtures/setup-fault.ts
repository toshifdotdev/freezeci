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
  if (fault === 'space' && String(path).endsWith('/intent'))
    throw Object.assign(new Error(), { code: 'ENOSPC' });
  return open(path, flags, mode);
};
syncBuiltinESMExports();
await import('../../apps/cli/dist/main.js');
