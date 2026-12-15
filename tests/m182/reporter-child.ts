// Runner-only synthetic reporter for the actual capture socket. No browser,
// external socket or stdout. Exit 17 distinguishes the deliberately failing
// child from a Node failure or protocol assertion.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const path = process.env.FZ_SOCKET!;
assert.equal(path, join(process.cwd(), 'capture.sock'));
const scenario = process.argv[2];
const key = {
  testId: randomUUID(),
  selector: process.env.FZ_SELECTOR!,
  worker: 1,
  repeat: 0,
  retry: 0,
  project: 'chromium',
};
async function send(input: object | string) {
  const socket = connect({ path });
  try {
    socket.setTimeout(5000, () => socket.destroy(Error('stalled')));
    await once(socket, 'connect');
    if (typeof input === 'string') socket.write(input);
    else {
      socket.write(JSON.stringify(input));
      await pause(2);
      socket.write('\n');
    }
    let response = '';
    for await (const part of socket) {
      response += part.toString();
      assert(response.length < 256);
    }
    return response;
  } finally {
    socket.destroy();
  }
}
async function run() {
  if (scenario === 'oversize') {
    assert.equal(await send('x'.repeat(4097)), '');
    return;
  }
  const report = {
    kind: 'report',
    key,
    status: 'failed',
    expected: 'passed',
    attachment: 'excluded',
  };
  if (scenario === 'orphan') {
    assert.equal(await send({ ...report, status: 'skipped' }), 'ok:');
    assert.equal(await send({ ...report, key: { ...key, retry: 1, worker: 2 } }), 'ok:');
    return;
  }
  const begin = { kind: 'begin', browser: '123.0.1', key };
  const reply = await send(begin);
  if (scenario === 'collision') {
    assert.equal(reply, 'error');
    return;
  }
  assert.match(reply, /^ok:[a-f0-9-]{36}$/);
  const handle = reply.slice(3);
  const submit = { kind: 'submit', key, handle };
  const status =
    scenario === 'passed' || scenario === 'cleanup' || scenario === 'blocked'
      ? 'passed'
      : scenario === 'interrupt'
        ? 'interrupted'
        : 'failed';
  const before = {
    kind: 'before',
    status,
    expected: 'passed',
    key,
    handle,
    remaining: 0,
    manual: false,
  };
  if (scenario === 'mismatch') {
    assert.equal(await send(begin), 'error');
    for (const drift of [
      { testId: randomUUID(), retry: 1 },
      { repeat: 1, retry: 1 },
      { worker: 2 },
    ])
      assert.equal(await send({ ...begin, key: { ...key, ...drift } }), 'error');
    assert.equal(await send({ ...submit, handle: randomUUID() }), 'error');
    assert.equal(await send({ ...submit, key: { ...key, retry: 1 } }), 'error');
    assert.equal(await send({ ...before, manual: true }), 'error');
  }
  assert.equal(await send(submit), 'ok:<main>sample</main>');
  if (scenario === 'missing') return;
  if (scenario === 'mismatch') assert.equal(await send(submit), 'error');
  assert.equal(await send(before), scenario === 'cleanup' ? 'error' : 'ok:');
  assert.equal(await send({ ...report, status }), 'ok:');
  if (scenario === 'mismatch') {
    assert.equal(await send(submit), 'error');
    assert.equal(await send({ ...report, status: 'passed' }), 'error');
  }
}
await run();
process.exitCode = 17;
