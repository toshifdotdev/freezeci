import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import fc from 'fast-check';
import { build, signer, state } from './fixture.ts';
import { sessions, Boundary } from '../../apps/local-api/src/sessions.ts';
import type { Wire } from '@freezeci/contracts/local-web/v1/protected';

const origin = 'http://127.0.0.1:12345';
function bench() {
  let time = 0,
    drift = 0;
  const revoked: string[] = [];
  const service = sessions(
    build,
    origin,
    (id) => revoked.push(id),
    () => ({ wall: time + drift, elapsed: time }),
  );
  const key = signer(origin, service.challenge);
  const begin = (code: string, fields: Partial<Wire['Exchange']> = {}) => {
    const { input, m } = key.exchange(code, fields);
    return service.beginExchange(input, m);
  };
  const pair = () => begin(service.issue())(state);
  const read = (tab: Wire['Session']) => key.message('/local/v1/capabilities', { tab });
  return {
    service,
    key,
    read,
    revoked,
    begin,
    pair,
    tick: (ms: number) => {
      time += ms;
    },
    skew: (ms: number) => {
      drift += ms;
    },
  };
}
function rejects(fn: () => unknown, code: string, status = 401) {
  let admitted = false;
  try {
    fn();
    admitted = true;
  } catch (error) {
    expect(error).toBeInstanceOf(Boundary);
    expect(error).toMatchObject({ status, code });
  }
  expect(admitted, 'm182-' + code + '-denial').toBe(false);
}
it('Q3 consumes a code once, rejects stale proof, disallows shared keys and isolates a second tab', () => {
  const { service, key, begin, revoked, read } = bench();
  const code = service.issue();
  const finish = begin(code);
  rejects(() => begin(code), 'code');
  const tab = finish(state);
  rejects(() => finish(state), 'issuance');
  expect(tab.nonces).toHaveLength(4);
  expect(new Set(tab.nonces).size).toBe(4);
  expect(tab.bearer).toMatch(/^[0-9a-f]{64}$/);
  const next = service.issue();
  rejects(() => begin(next), 'pair');
  const other = signer(origin, service.challenge);
  const { input, m } = other.exchange(next);
  const sibling = service.beginExchange(input, m)(state);
  const message = read(tab);
  const t = service.authorize(message);
  rejects(() => service.authorize(message), 'replay', 409);
  rejects(
    () => service.authorize({ ...key.message(message.path, { tab }), bearer: sibling.bearer }),
    'proof',
  );
  rejects(() => service.authorize(other.message(message.path, { tab })), 'proof');
  expect(service.ids()).toEqual([tab.session, sibling.session]);
  service.revoke(tab.session);
  expect(t.abort.signal.aborted).toBe(true);
  expect([t.nonces.size, t.cursors.size, t.seen.size]).toEqual([0, 0, 0]);
  expect(revoked).toEqual([tab.session]);
  rejects(() => service.authorize(read(tab)), 'session');
  expect(service.authorize(other.message(message.path, { tab: sibling })).id).toBe(sibling.session);
  service.all();
  expect(service.ids()).toEqual([]);
});
it('Q3 rejects wrong build, challenge, degenerate keys and failed attempts before checking the library', () => {
  const { service, begin, tick } = bench();
  const code = service.issue();
  for (const field of [
    { build: { ...build, contract: '0'.repeat(64) } },
    { challenge: 'b'.repeat(64) },
    { publicKey: '0'.repeat(64) },
    { publicKey: 'f'.repeat(64) },
    { publicKey: '01' + '00'.repeat(31) },
  ])
    rejects(() => begin(code, field), 'pair');
  rejects(() => begin(code), 'code');
  for (let i = 0; i < 10; i++) rejects(() => begin(code), 'code');
  rejects(() => begin(service.issue()), 'pair-limit', 429);
  expect(service.ids()).toEqual([]);
  tick(60000);
  const old = service.issue();
  tick(60000);
  rejects(() => begin(old), 'code');
  const valid = service.issue();
  tick(59999);
  const delayed = begin(valid);
  tick(1);
  rejects(() => delayed(state), 'issuance');
  expect(service.ids()).toEqual([]);
});
it('Q3 blocks stale issuance after code replacement or revocation and limits active tabs', () => {
  const { service, begin } = bench();
  const finish = begin(service.issue());
  service.issue();
  rejects(() => finish(state), 'issuance');
  const stale = begin(service.issue());
  service.all();
  rejects(() => stale(state), 'issuance');
  for (let i = 0; i < 4; i++) {
    const { input, m } = signer(origin, service.challenge).exchange(service.issue());
    service.beginExchange(input, m)(state);
  }
  rejects(() => begin(service.issue()), 'pair-limit', 429);
  expect(service.ids()).toHaveLength(4);
});
it('Q3 checks each signed component and consumes a nonce once even when requests race', () => {
  const { service, key, pair } = bench();
  const tab = pair();
  const write = () =>
    key.message('/local/v1/plans', { method: 'POST', content: '{}', tab, nonce: tab.nonces[0]! });
  const m = write();
  fc.assert(
    fc.property(
      fc.constantFrom('path', 'method', 'nonce', 'views', 'cursor', 'request', 'proof'),
      fc.uuid(),
      (name, value) => {
        rejects(() => service.authorize({ ...m, [name]: value }), 'proof');
      },
    ),
    { seed: 182, numRuns: 42 },
  );
  rejects(() => service.authorize({ ...m, bytes: Buffer.from('[]') }), 'proof');
  const t = service.authorize(m);
  rejects(() => service.authorize(write()), 'nonce', 409);
  expect(t.nonces.size).toBe(3);
  expect(service.renew(t, state, []).nonces).not.toContain(m.nonce);
  t.seen = new Set(Array.from({ length: 32768 }, (_, i) => String(i)));
  rejects(() => service.authorize(write()), 'window');
  expect(service.ids()).toEqual([]);
});
it('Q3 refreshes a short lease without renewing idle or unbounded absolute authority', () => {
  for (const manual of [false, true]) {
    const { service, tick, pair, read, revoked } = bench();
    const tab = pair(),
      t = service.authorize(read(tab));
    const max = manual ? 14400000 : 900000;
    for (let elapsed = 4000; elapsed < max; elapsed += 4000) {
      tick(4000);
      if (manual) service.touch(t);
      const renewed = service.renew(t, state, []);
      if (!manual && elapsed === 60000) {
        expect(renewed.idleUntil).toBe(900000);
        expect(renewed.nonces).not.toContain(tab.nonces[0]);
      }
    }
    tick(3999);
    expect(service.renew(t, state, []).leaseMs).toBe(1);
    tick(1);
    rejects(() => service.renew(t, state, []), 'session');
    expect(revoked).toEqual([tab.session]);
  }
});
it('Q4 fails closed on suspension, clock drift, stale revisions and trust rotation', () => {
  for (const anomaly of [-1, 3001, Number.NaN]) {
    const { service, skew, pair } = bench();
    pair();
    skew(anomaly);
    rejects(service.sweep, 'clock');
    rejects(service.issue, 'clock');
    expect(service.ids()).toEqual([]);
  }
  const { service, pair, read, tick } = bench();
  const tab = pair(),
    t = service.authorize(read(tab));
  const gate = service.grant(t);
  expect(gate.valid()).toBe(true);
  const moved = { ...state, revision: randomUUID() };
  rejects(() => service.fence(t, moved), 'revision', 409);
  const writer = service.grant(t);
  const priorWriter = service.grant(t);
  const stop = writer.followWrite!(() => moved.revision);
  priorWriter.followWrite!(() => moved.revision)();
  const revised = service.renew(t, moved, [randomUUID()]);
  // Check the original read grant at the first epoch change, before the
  // separate assertions about which writer can follow its own commit.
  expect(gate.valid(), 'm182-epoch-denial').toBe(false);
  expect(writer.valid()).toBe(true);
  expect(priorWriter.valid()).toBe(false);
  const unrelated = { ...state, revision: randomUUID() };
  service.renew(t, unrelated, []);
  expect(writer.valid()).toBe(false);
  service.renew(t, moved, []);
  expect(writer.valid()).toBe(false);
  stop();
  const revoked = service.grant(t);
  const detach = revoked.followWrite!(() => moved.revision);
  expect(revised.epoch).not.toBe(tab.epoch);
  expect(revised.nonces).not.toContain(tab.nonces[0]);
  expect(gate.valid()).toBe(false);
  rejects(() => service.renew(t, { ...moved, trust: randomUUID() }, []), 'trust');
  expect(t.abort.signal.aborted).toBe(true);
  expect(revoked.valid()).toBe(false);
  detach();
  const last = service.authorize(read(pair()));
  tick(4999);
  expect(service.valid(last)).toBe(true);
  tick(1);
  service.sweep();
  expect(service.valid(last)).toBe(false);
  expect(service.ids()).toEqual([]);
});
