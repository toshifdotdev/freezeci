import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { readDocument } from '@freezeci/runtime';

// An isolated test process, inside an owned temporary tree. Exchange a
// directory for another real directory between lstat and open.
const original = fs.open;
let swapped = false;
fs.open = async (path, flags, mode) => {
  if (!swapped && path === './nested') {
    await fs.rename('nested', 'earlier');
    await fs.mkdir('nested');
    await fs.copyFile('earlier/example.json', 'nested/example.json');
    swapped = true;
  }
  return original(path, flags, mode);
};
syncBuiltinESMExports();
try {
  await assert.rejects(readDocument('nested/example.json'), { reason: 'unsafe-input' });
  assert(swapped);
} finally {
  fs.open = original;
  syncBuiltinESMExports();
}
