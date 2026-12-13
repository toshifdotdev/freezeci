import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { createApp } from '@freezeci/checkout';
import { markerFor } from '@freezeci/contracts';

const run = randomUUID();
const path = '/checkout/' + markerFor(run, 0);
const id = run.replaceAll('-', '');
function stub() {
  return {
    order: vi.fn(async () => 'pending' as const),
    purchase: vi.fn(async () => {}),
    ready: vi.fn(async () => true),
  };
}
describe('Fjord Press fixture', () => {
  it('displays customer state without delivery details or integrations', async () => {
    const app = createApp(stub(), 'restored', id);
    const res = await request(app).get(path).expect(200);
    expect(res.text).toContain('Payment pending');
    expect(res.text).not.toMatch(/delivery|evt_pr184|https?:\/\/|<form/);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    const health = await request(app).get('/health').expect(200);
    expect(health.body).toEqual({
      ready: true,
      mode: 'restored',
      payments: 'in-process-fake',
      jobs: false,
      migrations: false,
      webhooks: false,
    });
  });
  it('blocks purchases on restored copies', async () => {
    const service = stub();
    await request(createApp(service, 'restored', id))
      .post(path)
      .expect(403);
    expect(service.purchase).not.toHaveBeenCalled();
  });
  it('accepts purchases only for the source and current run', async () => {
    const service = stub();
    const app = createApp(service, 'source', id);
    await request(app)
      .post('/checkout/' + markerFor(randomUUID(), 0))
      .expect(404);
    await request(app).post('/checkout/bad').expect(404);
    await request(app).post(path).expect(303).expect('Location', path);
    expect(service.purchase).toHaveBeenCalledTimes(1);
  });
  it('does not leak database errors', async () => {
    const service = stub();
    service.order.mockRejectedValueOnce(new Error('private-sentinel'));
    const res = await request(createApp(service, 'restored', id))
      .get(path)
      .expect(500);
    expect(res.text).toBe('Checkout unavailable');
  });
});
