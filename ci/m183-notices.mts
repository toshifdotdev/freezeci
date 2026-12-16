// Offline follow-up for the frozen platform's twelve unrecognized package roots.
// Signals are leads only. Never emit paths, strings from the packages or license text.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { qualify } from '../scripts/m18/intake.ts';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.FREEZECI_M182_TIER, 'styles');
assert.equal(
  process.env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main',
);
const expected = 'c00e0a1b70053ad67c3ae7c925c7bbd12ff41caf1514b40ccc5085ff567d27b4';
const notices = readFileSync('apps/local-api/NOTICES.txt', 'utf8').split('\n');
const root = resolve('node_modules/.pnpm');
assert.equal(realpathSync(root), root);
const folders = readdirSync(root, { withFileTypes: true }).filter((f) => f.isDirectory());
const signal = /licen[cs]e|copying|copyright|notice|ofl|third[-_]party/i;
const header = /SPDX-License-Identifier:|@license\b|copyright\b/i;
assert(signal.test('THIRD-PARTY.txt') && !signal.test('index.js'));
assert(header.test('/* @license */') && !header.test('export default 1'));

qualify(expected, ({ keys, installed, licenses }) => {
  const index = createHash('sha256').update(keys.join('\n')).digest('hex');
  assert.equal(index, '179ba18eecc48357c21ed04c32796c656a6afaf7800e0fd06beaca6559ee6a85');
  const gaps = keys.flatMap((key, i) => (installed.has(key) && !licenses.has(key) ? [i] : []));
  assert.deepEqual(gaps, [22, 44, 58, 113, 124, 142, 213, 214, 295, 341, 366, 368]);
  for (const id of gaps) {
    const key = keys[id]!;
    const name = key.slice(0, key.lastIndexOf('@'));
    let roots = 0;
    let scanned = 0;
    let alternate = 0;
    let nested = 0;
    let headers = 0;
    let binaries = 0;
    function inspect(dir: string, depth: number) {
      assert(depth <= 16 && realpathSync(dir) === dir);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          inspect(path, depth + 1);
          continue;
        }
        assert(entry.isFile() && ++scanned <= 25000);
        const size = lstatSync(path).size;
        if (signal.test(entry.name) && size > 0) {
          if (depth) nested++;
          else alternate++;
        }
        if (/\.(node|wasm|so)(\.|$)/.test(entry.name) || entry.name === 'esbuild') binaries++;
        if (size <= 1048576 && /\.(?:[cm]?[jt]s|css|md|txt)$/.test(entry.name)) {
          if (header.test(readFileSync(path, 'utf8').slice(0, 4096))) headers++;
        }
      }
    }
    for (const folder of folders) {
      const dir = join(root, folder.name, 'node_modules', name);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      assert.equal(realpathSync(dir), dir);
      const file = join(dir, 'package.json');
      assert(lstatSync(file).isFile());
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      if (pkg.name + '@' + pkg.version !== key) continue;
      roots++;
      inspect(dir, 0);
    }
    assert(roots > 0);
    const listed = Number(notices.some((line) => line.startsWith(key + ' ')));
    console.log('M183 license', id, roots, scanned, alternate, nested, headers, binaries, listed);
  }
});
