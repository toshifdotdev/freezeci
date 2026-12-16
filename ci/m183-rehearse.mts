// Offline only. The scene module cannot select a path or publish anything.
import assert from 'node:assert/strict';
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { render, renderStage, validateActions } from './m183-shapes.mts';
import { scenes, packet, stripped, verifyPacket } from './m183-frame.mts';
import { sha } from './review18/packet.mts';

let phase = 'identity';
async function renderFrame(actions: string[]) {
  phase = 'render';
  const png = await render(actions);
  phase = 'png';
  return stripped(png);
}

async function rehearse() {
  const [revision, run, path, identity, mode] = process.argv.slice(2);
  assert(revision && run && path && identity);
  assert(mode === 'all' || mode === 'chosen');
  assert.match(run, /^[1-9]\d{0,15}$/);
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(process.version, 'v22.23.2');
  assert.equal(process.cwd(), '/tmp/freezeci-182-' + run);
  assert.equal(readFileSync('.owned', 'utf8'), revision);
  const stage = '/home/runner/work/_temp/m183-' + run + '-1';
  function reserved() {
    const meta = lstatSync(stage, { bigint: true });
    assert.equal(realpathSync(stage), stage);
    assert.equal(meta.dev + ':' + meta.ino, identity);
    assert(
      meta.isDirectory() &&
        meta.uid === BigInt(process.getuid!()) &&
        (meta.mode & 0o777n) === 0o700n,
    );
    assert.deepEqual(readdirSync(stage), []);
  }
  phase = 'reservation';
  reserved();
  phase = 'actions';
  const request = { revision, run, path };
  const [start, ...actions] = path.split('.');
  assert.equal(start, 'start');
  assert(scenes.includes(path));
  validateActions(actions);
  for (const scene of scenes) validateActions(scene.split('.').slice(1));
  for (const bad of [
    ['enter'],
    ['escape'],
    ['click-circle', 'enter', 'tab'],
    ['click-square', 'tab'],
    ['../'],
  ])
    assert.throws(() => validateActions(bad));
  const frame = await renderFrame(actions);
  if (mode === 'all') {
    // Exercise every permitted prefix without delivery. All frames except
    // the selected one stay in memory, including the identical second render.
    for (const scene of scenes) {
      const sample = await renderFrame(scene.split('.').slice(1));
      phase = 'packet';
      const request = { revision, run, path: scene };
      const bytes = packet(request, sample);
      assert(verifyPacket(request, bytes, sha(bytes)).equals(sample));
      if (scene === path) assert(sample.equals(frame));
    }
  }
  phase = 'negatives';
  const archive = packet(request, frame);
  const digest = sha(archive);
  for (const invalid of ['start.enter', 'start.click-square.tab', 'start.tab.enter.tab']) {
    assert.throws(() => packet({ ...request, path: invalid }, frame));
    assert.throws(() => verifyPacket({ ...request, path: invalid }, archive, digest));
  }
  assert(verifyPacket(request, archive, digest).equals(frame));
  for (const offset of [0, 6, 8, 18, 28, 30, 39, archive.length - 45, archive.length - 1]) {
    const changed = Buffer.from(archive);
    changed[offset] = changed[offset]! ^ 1;
    assert.throws(() => verifyPacket(request, changed, sha(changed)));
  }
  for (const bad of [archive.subarray(0, -1), Buffer.concat([archive, Buffer.alloc(1)])])
    assert.throws(() => verifyPacket(request, bad, sha(bad)));
  assert.throws(() => verifyPacket({ ...request, run: run === '1' ? '2' : '1' }, archive, digest));
  assert.throws(() => verifyPacket(request, archive, '0'.repeat(64)));

  // Interrupt a write before delivery. Reconcile ownership and empty stage before reuse.
  const out = join(stage, 'synthetic-frame.zip');
  const place = (body: Buffer) => {
    reserved();
    writeFileSync(out, body, { flag: 'wx', mode: 0o400 });
    const info = lstatSync(out);
    assert(
      info.isFile() &&
        info.nlink === 1 &&
        info.uid === process.getuid!() &&
        info.size === body.length,
    );
    assert.equal(realpathSync(out), out);
    assert.deepEqual(readdirSync(stage), ['synthetic-frame.zip']);
    assert(readFileSync(out).equals(body));
  };
  phase = 'partial';
  place(archive.subarray(0, 64));
  assert.throws(() => verifyPacket(request, readFileSync(out), digest));
  unlinkSync(out);
  reserved();
  phase = 'complete';
  place(archive);
  assert(verifyPacket(request, readFileSync(out), digest).equals(frame));
  console.log(digest, archive.length, sha(frame));
}
try {
  await rehearse();
} catch {
  console.log('reject', phase === 'render' ? renderStage : phase);
  process.exitCode = 1;
}
