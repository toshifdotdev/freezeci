import express from 'express';
import { Pool } from 'pg';
import { z } from 'zod';

const env = z
  .object({
    RUN: z.string().uuid(),
    DB_SERVICE: z.string().regex(/^[a-z]+$/),
    APP_PASSWORD: z.string().regex(/^[a-f0-9]{48}$/),
    VARIANT: z.enum(['first', 'retry']),
  })
  .parse(process.env);
const pool = new Pool({
  host: env.DB_SERVICE,
  user: 'sample_app',
  database: 'sample',
  password: env.APP_PASSWORD,
  max: 2,
  statement_timeout: 3000,
  connectionTimeoutMillis: 4000,
});
const app = express();
app.get('/ready', async (_req, res) => {
  await pool.query('select 1');
  res.send('ready');
});
app.post('/submit', async (_req, res) => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const marker = 'purchase-' + env.RUN;
    const status = env.VARIANT === 'first' ? 'pending' : 'confirmed';
    await c.query('insert into orders values($1,$2,2400)', [marker, status]);
    await c.query("insert into payments values($1,'succeeded','event184')", [marker]);
    await c.query('insert into deliveries select $1,i from generate_series(1,$2::int) i', [
      marker,
      status === 'pending' ? 2 : 1,
    ]);
    const display = (await c.query('select status from orders where marker=$1', [marker])).rows[0]
      .status;
    await c.query('commit');
    res.type('html').send('<main>' + display + '</main>');
  } catch {
    await c.query('rollback');
    res.sendStatus(500);
  } finally {
    c.release();
  }
});
app.listen(3000, '127.0.0.1');
