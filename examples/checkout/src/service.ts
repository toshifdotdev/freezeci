import type { Pool } from 'pg';
import { z } from 'zod';

export const Marker = z.string().regex(/^pr184-[a-f0-9]{32}-[01]$/);
const Order = z.object({ status: z.enum(['pending', 'confirmed']) });
export type Status = z.infer<typeof Order>['status'];
export interface CheckoutService {
  order(marker: string): Promise<Status | null>;
  purchase(marker: string): Promise<void>;
  ready(): Promise<boolean>;
}

// Both paths receive the same successful payment. They deliberately model two
// different order outcomes. The fixture does not claim that delivery count causes either.
function simulatePayment(marker: string) {
  return {
    event: 'evt_pr184',
    status: 'succeeded',
    deliveries: marker.endsWith('-0') ? 2 : 1,
  } as const;
}

export class PostgresCheckout implements CheckoutService {
  constructor(private readonly pool: Pool) {}
  async ready() {
    const check = await this.pool.query(
      "SELECT to_regclass('checkout.orders') IS NOT NULL AS present",
    );
    return check.rows[0]?.present === true;
  }
  async order(marker: string) {
    const result = await this.pool.query('SELECT status FROM checkout.orders WHERE marker=$1', [
      Marker.parse(marker),
    ]);
    return result.rowCount === 0 ? null : Order.parse(result.rows[0]).status;
  }
  async purchase(marker: string) {
    Marker.parse(marker);
    const payment = simulatePayment(marker);
    const connection = await this.pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query(
        'INSERT INTO checkout.orders(marker,status,amount_cents) VALUES ($1,$2,2400)',
        [marker, marker.endsWith('-0') ? 'pending' : 'confirmed'],
      );
      await connection.query(
        'INSERT INTO checkout.payments(marker,status,event_id) VALUES ($1,$2,$3)',
        [marker, payment.status, payment.event],
      );
      await connection.query(
        'INSERT INTO checkout.deliveries(marker,event_id,delivery) SELECT $1,$2,i FROM generate_series(1,$3::int) i',
        [marker, payment.event, payment.deliveries],
      );
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }
}
