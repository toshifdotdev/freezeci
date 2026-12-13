import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { controller } from './controller.js';
import type { CheckoutService } from './service.js';
export { PostgresCheckout } from './service.js';
export type { CheckoutService } from './service.js';

export function createApp(
  service: CheckoutService,
  mode: 'source' | 'restored',
  run: string,
): express.Express {
  const app = express();
  const handlers = controller(service, mode, run);
  app.disable('x-powered-by');
  app.disable('etag');
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    );
    next();
  });
  app.get('/health', handlers.health);
  app.get('/checkout/:marker', handlers.checkout);
  app.post('/checkout/:marker', handlers.checkout);
  const errors: ErrorRequestHandler = (_err, _req, res, _next) => {
    void _next;
    res.status(500).send('Checkout unavailable');
  };
  app.use(errors);
  return app;
}
