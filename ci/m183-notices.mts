// Offline follow-up for the frozen platform's twelve identities without recognized licenses.
// Signals are leads only. Never emit paths, strings from the packages or license text.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { qualify } from '../scripts/m18/intake.ts';

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.FREEZECI_M182_TIER, 'styles');
assert.equal(
  process.env.GITHUB_WORKFLOW_REF,
  'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main',
);
const expected = process.env.FREEZECI_APPROVED_LOCK ?? '';
const notices = readFileSync('apps/local-api/NOTICES.txt', 'utf8').split('\n');
const signal = /licen[cs]e|copying|copyright|notice|ofl|third[-_]party/i;
const header = /SPDX-License-Identifier:|@license\b|copyright\b/i;
assert(signal.test('THIRD-PARTY.txt') && !signal.test('index.js'));
assert(header.test('/* @license */') && !header.test('export default 1'));

qualify(expected, ({ keys, installed, licenses, roots }) => {
  const index = createHash('sha256').update(keys.join('\n')).digest('hex');
  assert.equal(index, '1d8c98d27d4ec430fe78d127b740be47f119288b12af980f007eb00f864f26c3');
  const gaps = keys.flatMap((key, i) => (installed.has(key) && !licenses.has(key) ? [i] : []));
  assert.deepEqual(gaps, [25, 47, 61, 116, 127, 145, 225, 226, 310, 361, 386, 388]);
  for (const id of gaps) {
    const key = keys[id]!;
    const dirs = roots.get(key);
    assert(dirs && dirs.length > 0 && dirs.length <= 2);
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
    // Shared keys retain both independently inspected physical roots.
    for (const dir of dirs) {
      assert(lstatSync(dir).isDirectory());
      assert.equal(realpathSync(dir), dir);
      const file = join(dir, 'package.json');
      assert(lstatSync(file).isFile());
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(pkg.name + '@' + pkg.version, key);
      inspect(dir, 0);
    }
    const listed = Number(notices.some((line) => line.startsWith(key + ' ')));
    console.log(
      'M183 license',
      id,
      dirs.length,
      scanned,
      alternate,
      nested,
      headers,
      binaries,
      listed,
    );
  }
});
