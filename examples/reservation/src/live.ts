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
    const ref = 'hold_' + env.RUN.replaceAll('-', '');
    const prior = (await c.query('select available from inventory where sku=77 for update')).rows[0]
      .available;
    await c.query("insert into reservations values($1,77,2,'held')", [ref]);
    await c.query('insert into adjustments values(1007,$1,-2)', [ref]);
    const current = (
      await c.query('update inventory set available=available-2 where sku=77 returning available')
    ).rows[0].available;
    const display = 'available ' + (env.VARIANT === 'first' ? prior : current);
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
