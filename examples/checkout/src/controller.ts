import type { RequestHandler } from 'express';
import { Marker, type CheckoutService } from './service.js';
import { receipt } from './view.js';

export function controller(
  service: CheckoutService,
  mode: 'source' | 'restored',
  run: string,
): { health: RequestHandler; checkout: RequestHandler } {
  const health: RequestHandler = async (_req, res) => {
    const ready = await service.ready();
    res.status(ready ? 200 : 503).json({
      ready,
      mode,
      payments: 'in-process-fake',
      jobs: false,
      migrations: false,
      webhooks: false,
    });
  };
  const checkout: RequestHandler = async (req, res) => {
    const parsed = Marker.safeParse(req.params.marker);
    if (!parsed.success || !parsed.data.startsWith('pr184-' + run + '-')) {
      res.sendStatus(404);
      return;
    }
    const marker = parsed.data;
    if (req.method === 'POST') {
      if (mode !== 'source') {
        res.sendStatus(403);
        return;
      }
      await service.purchase(marker);
      res.redirect(303, '/checkout/' + marker);
      return;
    }
    const status = await service.order(marker);
    if (status === null && mode === 'restored') {
      res.sendStatus(404);
      return;
    }
    res.type('html').send(receipt(marker, status));
  };
  return { health, checkout };
}
