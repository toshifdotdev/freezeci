import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, lstatSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../../packages/storage-local/dist/keys.js';
import { validate, checked, folder, type Proof } from './m19b-proof.ts';
const e = process.env,
  mode = process.argv[2],
  p = JSON.parse(e.PROOF!) as Proof;
const receiving = e.GITHUB_JOB === 'receive';
validate(p, e, receiving);
assert(e.GITHUB_JOB === 'produce' || receiving);
const binding = sha(
  'freezeci.m19b/1\n' + e.GITHUB_WORKFLOW_REF + '\n' + e.ARTIFACT + '\n' + e.PROOF,
);
if (mode !== 'stage') assert(/^[1-9][0-9]{0,15}$/.test(e.ARTIFACT!));
if (receiving) {
  assert(binding === e.BINDING);
  const dir = folder(),
    names = readdirSync(dir);
  if (mode === 'authorize') {
    assert.equal(names.length, 0);
  } else {
    assert(mode === 'retrieved' && names.length === 1);
    // The raw action may derive a filename from Content-Disposition. Only accept
    // the bound bytes in the otherwise empty directory, never a supplied path.
    const path = join(dir, names[0]!),
      s = lstatSync(path);
    assert(s.isFile() && s.nlink === 1 && s.uid === process.getuid!() && s.size === p.bytes);
    chmodSync(path, 0o600);
    if (names[0] !== p.file) renameSync(path, join(dir, p.file));
    checked(dir, p);
    console.log('M19B verified exact ciphertext', binding);
  }
} else {
  const file = checked(folder(), p);
  if (mode === 'seal') {
    assert(e.DIGEST?.replace(/^sha256:/, '') === p.wire);
    appendFileSync(e.GITHUB_OUTPUT!, 'binding=' + binding + '\n');
    console.log('M19B receipt ' + JSON.stringify({ artifact: e.ARTIFACT, binding, proof: p }));
    unlinkSync(file);
  } else assert(mode === 'stage');
}
