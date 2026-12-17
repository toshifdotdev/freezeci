// Owner session. Consume one authenticated packet into RAM. Never serve
// directories, accept writes, start a backend, or execute archive contents.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { openAssets, servePreview, limit } from './m183-owner-assets.mts';

try {
  const [file, expected, revision, length] = process.argv.slice(2);
  assert(
    process.platform === 'win32' &&
      file &&
      expected &&
      revision &&
      length &&
      process.argv.length === 6,
  );
  assert(isAbsolute(file) && file.startsWith('G:\\') && realpathSync(file) === file);
  const meta = lstatSync(file);
  assert(meta.isFile() && meta.nlink === 1 && meta.size === Number(length) && meta.size <= limit);
  const server = await servePreview(openAssets(readFileSync(file), expected, revision));
  const expiry = Date.now() + 3600000;
  console.log(server.origin, expiry, process.pid);
  const timer = setInterval(() => {
    if (Date.now() >= expiry) {
      clearInterval(timer);
      void server.close();
    }
  }, 1000);
} catch {
  console.error('Preview refused');
  process.exitCode = 1;
}
