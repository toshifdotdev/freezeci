import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { expect, it } from 'vitest';
import { FreezeError } from '@freezeci/engine';
import { markerFor } from '@freezeci/contracts';
import { checkReadiness, openBridge } from '../packages/engine/dist/bridge.js';

it('retries one transient readiness read and refuses invalid provider settings immediately', async () => {
  const healthy = {
    ready: true,
    mode: 'restored',
    payments: 'in-process-fake',
    jobs: false,
    migrations: false,
    webhooks: false,
  };
  const ok = { status: 200, body: JSON.stringify(healthy) };
  for (const problem of ['transport', 'not-ready']) {
    let calls = 0;
    await checkReadiness('restored', async () => {
      if (++calls === 2) return ok;
      if (problem === 'transport')
        throw new FreezeError('ENV', 'Local command failed', 'Check transport.');
      return { status: 503, body: '' };
    });
    expect(calls).toBe(2);
  }
  let calls = 0;
  await expect(
    checkReadiness('restored', async () => {
      calls++;
      return { status: 200, body: JSON.stringify({ ...healthy, webhooks: true }) };
    }),
  ).rejects.toThrow('FZ-CFG');
  expect(calls).toBe(1);
  calls = 0;
  await expect(
    checkReadiness('source', async () => {
      calls++;
      return { status: 503, body: '' };
    }),
  ).rejects.toThrow('FZ-RST');
  expect(calls).toBe(2);
});

it('rejects forged hosts, cross-origin requests and unauthenticated reads on the local viewer', async () => {
  const id = randomUUID();
  const bridge = await openBridge('1'.repeat(64), id, 'restored');
  try {
    const receipt = bridge.origin + '/checkout/' + markerFor(id, 0);
    expect(bridge.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const forged = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(bridge.launchUrl, { headers: { Host: 'example.invalid' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.once('error', reject);
      req.end();
    });
    expect(forged).toBe(403);
    expect((await fetch(receipt)).status).toBe(403);
    expect(
      (await fetch(bridge.launchUrl, { headers: { origin: 'https://example.invalid' } })).status,
    ).toBe(403);
    const session = await fetch(bridge.launchUrl, { redirect: 'manual' });
    expect(session.status).toBe(303);
    expect(session.headers.get('location')).toBe('/checkout/' + markerFor(id, 0));
    const token = session.headers.get('set-cookie')!;
    expect(token).toContain('HttpOnly; SameSite=Strict');
    const cookie = token.split(';')[0]!;
    expect((await fetch(receipt, { headers: { cookie, origin: 'null' } })).status).toBe(403);
    expect(
      (await fetch(receipt, { method: 'POST', headers: { cookie, origin: bridge.origin } })).status,
    ).toBe(403);
    expect((await fetch(bridge.origin + '/health', { headers: { cookie } })).status).toBe(403);
  } finally {
    await bridge.close();
  }
});
it('does not accept missing, opaque or unrelated source origins for purchase', async () => {
  const id = randomUUID();
  const bridge = await openBridge('2'.repeat(64), id, 'source');
  try {
    const receipt = bridge.origin + '/checkout/' + markerFor(id, 0);
    for (const origin of ['null', 'https://example.invalid', '']) {
      const response = await fetch(receipt, { method: 'POST', headers: origin ? { origin } : {} });
      expect(response.status).toBe(403);
      expect(response.headers.get('referrer-policy')).toBe('same-origin');
    }
  } finally {
    await bridge.close();
  }
});
