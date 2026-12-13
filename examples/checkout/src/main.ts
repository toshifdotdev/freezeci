import { Pool } from 'pg';
import { z } from 'zod';
import { createApp, PostgresCheckout } from './index.js';

const env = z
  .object({
    CHECKOUT_MODE: z.enum(['source', 'restored']),
    CHECKOUT_RUN: z.string().regex(/^[0-9a-f]{32}$/),
    CHECKOUT_PASSWORD: z.string().regex(/^[0-9a-f]{48}$/),
  })
  .safeParse(process.env);
if (!env.success) process.exit(2);

const pool = new Pool({
  host: 'postgres',
  port: 5432,
  user: 'checkout_app',
  database: 'fixture',
  password: env.data.CHECKOUT_PASSWORD,
  max: 3,
  connectionTimeoutMillis: 10000,
  statement_timeout: 10000,
  idleTimeoutMillis: 60000,
});
pool.on('error', () => {
  process.exitCode = 1;
});
const app = createApp(new PostgresCheckout(pool), env.data.CHECKOUT_MODE, env.data.CHECKOUT_RUN);
const server = app.listen(3000, '127.0.0.1');
process.on('SIGTERM', () =>
  server.close(() => {
    void pool.end();
  }),
);
