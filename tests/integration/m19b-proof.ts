import assert from 'node:assert/strict';
import { lstatSync, readdirSync, realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../../packages/storage-local/dist/keys.js';
import { inspectWire, wireSize } from '../../packages/storage-local/dist/exchange/age.js';

const hash = /^[0-9a-f]{64}$/,
  id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const maximum = 110_000_000;
export const project = '31cf5c24-4121-4d8a-9e63-c9a0f314c066';
export const machine = () => sha(readFileSync('/proc/sys/kernel/random/boot_id'));
export const folder = () => join(process.env.RUNNER_TEMP!, 'fz19b-wire');
export type Part = { role: string; component: string; hash: string; size: number };
export interface Proof {
  revision: string;
  run: string;
  attempt: string;
  experiment: string;
  recipient: string;
  vm: string;
  library: string;
  producer: string;
  exporter: string;
  wire: string;
  bytes: number;
  plain: number;
  file: string;
  capture: string;
  investigation: string;
  manifest: string;
  signature: string;
  image: string;
  parts: Part[];
  retry: string;
  project: string;
  execution: string;
}
export function validate(p: Proof, e: NodeJS.ProcessEnv, receiver: boolean) {
  assert.deepEqual(
    Object.keys(p).sort(),
    'revision run attempt experiment recipient vm library producer exporter wire bytes plain file capture investigation manifest signature image parts retry project execution'
      .split(' ')
      .sort(),
  );
  assert(
    /^[a-f0-9]{40}$/.test(p.revision) &&
      p.revision === e.GITHUB_SHA &&
      p.revision === e.FREEZECI_APPROVED_SHA,
  );
  assert(
    /^[1-9]\d+$/.test(p.run) &&
      p.run === e.GITHUB_RUN_ID &&
      p.attempt === '1' &&
      p.attempt === e.GITHUB_RUN_ATTEMPT,
  );
  assert(
    /^x[0-9a-f]{24}$/.test(p.experiment) &&
      p.experiment === e.EXPERIMENT &&
      p.file === p.experiment + '.freezeci',
  );
  assert(p.project === project && p.capture !== p.retry && p.producer !== p.exporter);
  assert(
    [p.capture, p.investigation, p.retry, p.execution].every(
      (x) => typeof x === 'string' && id.test(x),
    ),
  );
  assert(
    [
      p.signature,
      p.manifest,
      p.image,
      p.wire,
      p.recipient,
      p.producer,
      p.exporter,
      p.vm,
      p.library,
    ].every((x) => typeof x === 'string' && hash.test(x)),
  );
  assert(
    /^age1[ac-hj-np-z02-9]{58}$/.test(e.PUBLIC_RECIPIENT!) &&
      p.recipient === e.RECIPIENT_PIN &&
      sha(e.PUBLIC_RECIPIENT!) === p.recipient,
  );
  assert(
    Number.isSafeInteger(p.bytes) &&
      p.bytes <= maximum &&
      Number.isSafeInteger(p.plain) &&
      p.plain > 0 &&
      wireSize(p.plain) === p.bytes,
  );
  assert.deepEqual(
    p.parts.map((x) => x.role),
    ['manifest', 'database', 'image'],
  );
  for (const x of p.parts) {
    assert.deepEqual(Object.keys(x).sort(), ['component', 'hash', 'role', 'size']);
    assert(
      typeof x.component === 'string' &&
        id.test(x.component) &&
        typeof x.hash === 'string' &&
        hash.test(x.hash) &&
        Number.isSafeInteger(x.size) &&
        x.size > 0,
    );
  }
  assert(
    p.parts[0]!.hash === p.manifest &&
      p.parts[0]!.component === p.capture &&
      p.parts.reduce((n, x) => n + x.size, 0) < p.plain,
  );
  if (receiver) assert.notEqual(p.vm, machine());
}
export function checked(dir: string, p: Proof) {
  const d = lstatSync(dir);
  assert(
    realpathSync(dir) === dir &&
      d.isDirectory() &&
      d.uid === process.getuid!() &&
      (d.mode & 0o777) === 0o700,
  );
  assert.deepEqual(readdirSync(dir), [p.file]);
  const path = join(dir, p.file),
    f = lstatSync(path);
  assert(
    f.isFile() &&
      f.uid === d.uid &&
      f.nlink === 1 &&
      (f.mode & 0o777) === 0o600 &&
      f.size === p.bytes &&
      f.size <= maximum,
  );
  const v = inspectWire(path, () => {});
  assert(v.wire === p.wire && v.bytes === p.bytes);
  return path;
}
