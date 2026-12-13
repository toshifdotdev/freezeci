// Force an OS-level interruption at the last write without adding a special
// test mode to the engine. This process has only a public key and test data.
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { examine, persist } from '../../packages/engine/dist/evidence.js';
import { signatureFile } from '../../packages/engine/dist/authority.js';
const [source, key, target] = process.argv.slice(2);
if (!source || !key || !target || !process.send) throw new Error('Expected the test harness');
const { review, signature, bytes, parts } = await examine(source, key, true);
if (!review.authenticated || !signature) throw new Error('Expected an authentic test record');
const write = fs.writeFile;
mock.method(fs, 'writeFile', async (...args: Parameters<typeof write>) => {
  if (basename(String(args[0])) === signatureFile) {
    await new Promise<void>(() => {
      setInterval(() => {}, 60_000);
      process.send?.('signature-pending');
    });
  }
  return write(...args);
});
syncBuiltinESMExports();
await persist(target, bytes, signature, review.manifest, parts);
