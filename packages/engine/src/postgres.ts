import { once } from 'node:events';
import { z } from 'zod';
import { Marker, PG_VERSION } from '@freezeci/contracts';
import type { Fault, Policy } from '@freezeci/contracts';
import { fail } from './errors.js';
import { json, validated } from './files.js';
import { docker, dockerText, launch } from './process.js';
import { HexId } from './docker.js';
import type { Secrets } from './docker.js';

const ddl = `
CREATE SCHEMA checkout AUTHORIZATION fixture_owner;
CREATE TABLE checkout.orders(
 marker text PRIMARY KEY CHECK (marker ~ '^pr184-[a-f0-9]{32}-[01]$'),
 status text NOT NULL CHECK (status IN ('pending','confirmed')),
 amount_cents integer NOT NULL CHECK(amount_cents=2400)
);
CREATE TABLE checkout.payments(
 marker text PRIMARY KEY REFERENCES checkout.orders ON DELETE CASCADE,
 status text NOT NULL CHECK (status='succeeded'),
 event_id text NOT NULL CHECK (event_id='evt_pr184'),
 UNIQUE(marker,event_id)
);
CREATE TABLE checkout.deliveries(
 marker text NOT NULL,
 event_id text NOT NULL,
 delivery integer NOT NULL CHECK(delivery BETWEEN 1 AND 3),
 PRIMARY KEY(marker,delivery),
 FOREIGN KEY(marker,event_id) REFERENCES checkout.payments(marker,event_id) ON DELETE CASCADE
);`;
const psql = (container: string, user: string) => [
  'exec',
  '-i',
  HexId.parse(container),
  'psql',
  '-X',
  '-qAt',
  '-v',
  'ON_ERROR_STOP=1',
  '-U',
  user,
  '-d',
  'fixture',
];
async function sql(db: string, input: string, user = 'fixture_owner', signal?: AbortSignal) {
  return dockerText(psql(db, user), { input, timeout: 40_000, ...(signal ? { signal } : {}) });
}

export async function initialize(db: string, mode: 'source' | 'restored', secrets: Secrets) {
  // Only generated hexadecimal secrets cross this private stdin pipe. No URLs, env files or source credentials.
  const password = z
    .string()
    .regex(/^[a-f0-9]{48}$/)
    .parse(secrets.app);
  await sql(
    db,
    `
    REVOKE ALL ON DATABASE fixture FROM PUBLIC;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    CREATE ROLE fixture_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
    CREATE ROLE checkout_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}';
    GRANT CONNECT, CREATE ON DATABASE fixture TO fixture_owner;
    GRANT CONNECT ON DATABASE fixture TO checkout_app;
    ALTER ROLE fixture_owner SET statement_timeout='10s';
    ALTER ROLE fixture_owner SET idle_in_transaction_session_timeout='32s';
    ALTER ROLE checkout_app SET statement_timeout='10s';
  `,
    'postgres',
  );
  if (mode === 'source') {
    await sql(db, ddl);
    await grantApplication(db, 'source');
  }
}
async function grantApplication(db: string, mode: 'source' | 'restored') {
  await sql(
    db,
    `
    GRANT USAGE ON SCHEMA checkout TO checkout_app;
    GRANT SELECT${mode === 'source' ? ', INSERT' : ''} ON ALL TABLES IN SCHEMA checkout TO checkout_app;
  `,
  );
  const grants = await sql(
    db,
    `
      REVOKE CREATE ON DATABASE fixture FROM fixture_owner;
      SELECT json_build_object(
        'readOnlyExceptInsert',bool_and(
          has_table_privilege('checkout_app', oid, 'SELECT') AND
          NOT has_table_privilege('checkout_app', oid, 'UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        ),
        'insert',bool_and(has_table_privilege('checkout_app', oid, 'INSERT')=${mode === 'source' ? 'true' : 'false'}),
        'roles',(SELECT count(*) FROM pg_roles WHERE rolname IN ('checkout_app','fixture_owner') AND
          NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AND
          NOT has_database_privilege(rolname,'fixture','CREATE'))
      ) FROM pg_class WHERE relnamespace='checkout'::regnamespace AND relkind='r';
    `,
    'postgres',
  );
  validated(
    z.strictObject({
      readOnlyExceptInsert: z.literal(true),
      insert: z.literal(true),
      roles: z.literal(2),
    }),
    json(grants),
    'fixture role permissions',
  );
}

export async function checkTools(db: string) {
  HexId.parse(db);
  const [server, dump, restore] = await Promise.all([
    sql(
      db,
      `SELECT json_build_object('version',split_part(current_setting('server_version'),' ',1),
     'encoding',current_setting('server_encoding'),'locale',datcollate,'ctype',datctype,
     'extensions',(SELECT json_agg(extname ORDER BY extname) FROM pg_extension)) FROM pg_database WHERE datname=current_database();`,
      'postgres',
    ),
    dockerText(['exec', db, 'pg_dump', '--version']),
    dockerText(['exec', db, 'pg_restore', '--version']),
  ]);
  validated(
    z.strictObject({
      version: z.literal(PG_VERSION),
      encoding: z.literal('UTF8'),
      locale: z.literal('C'),
      ctype: z.literal('C'),
      extensions: z.tuple([z.literal('plpgsql')]),
    }),
    json(server),
    'PostgreSQL server, locale or extensions',
  );
  if (
    dump !== 'pg_dump (PostgreSQL) ' + PG_VERSION ||
    restore !== 'pg_restore (PostgreSQL) ' + PG_VERSION
  )
    fail('DB', 'Tool mismatch', 'Use the pinned PostgreSQL image for both export and restore.');
}

export const Rows = z.strictObject({
  orders: z
    .array(
      z.strictObject({
        marker: Marker,
        status: z.enum(['pending', 'confirmed']),
        amount_cents: z.literal(2400),
      }),
    )
    .max(2),
  payments: z
    .array(
      z.strictObject({
        marker: Marker,
        status: z.literal('succeeded'),
        event_id: z.literal('evt_pr184'),
      }),
    )
    .max(2),
  deliveries: z
    .array(
      z.strictObject({
        marker: Marker,
        event_id: z.literal('evt_pr184'),
        delivery: z.int().min(1).max(3),
      }),
    )
    .max(4),
});
export type Rows = z.infer<typeof Rows>;
const rowsQuery = `SELECT json_build_object(
 'orders',COALESCE((SELECT json_agg(o ORDER BY marker) FROM checkout.orders o),'[]'),
 'payments',COALESCE((SELECT json_agg(p ORDER BY marker) FROM checkout.payments p),'[]'),
 'deliveries',COALESCE((SELECT json_agg(d ORDER BY marker,delivery) FROM checkout.deliveries d),'[]'))`;
export async function readRows(db: string): Promise<Rows> {
  return validated(
    Rows,
    json(await sql(db, 'BEGIN READ ONLY; ' + rowsQuery + '; COMMIT;')),
    'approved rows',
  );
}
export function expectedRows(rows: Rows, marker: string) {
  const first = marker.endsWith('-0');
  return (
    rows.orders.length === 1 &&
    rows.orders[0]?.marker === marker &&
    rows.orders[0].status === (first ? 'pending' : 'confirmed') &&
    rows.orders[0].amount_cents === 2400 &&
    rows.payments.length === 1 &&
    rows.payments[0]?.marker === marker &&
    rows.payments[0]?.status === 'succeeded' &&
    rows.deliveries.length === (first ? 2 : 1) &&
    rows.deliveries.every(
      (d, i) =>
        d.marker === marker && d.delivery === i + 1 && d.event_id === rows.payments[0]?.event_id,
    )
  );
}

export async function checkSchema(db: string) {
  const schema = await sql(
    db,
    `
    SELECT json_build_object(
      'columns',(SELECT json_agg(table_name||'.'||column_name||':'||data_type ORDER BY table_name COLLATE "C",ordinal_position)
       FROM information_schema.columns WHERE table_schema='checkout'),
      'required',(SELECT bool_and(is_nullable='NO' AND column_default IS NULL AND is_identity='NO' AND is_generated='NEVER')
       FROM information_schema.columns WHERE table_schema='checkout'),
      'constraints',(SELECT json_agg(definition ORDER BY definition COLLATE "C") FROM (
        SELECT c.relname||':'||pg_get_constraintdef(k.oid,false) AS definition
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
        WHERE k.connamespace='checkout'::regnamespace AND k.convalidated
       ) AS definitions),
      'indexes',(SELECT count(*) FROM pg_class WHERE relnamespace='checkout'::regnamespace AND relkind='i'),
      'policies',(SELECT count(*) FROM pg_policies WHERE schemaname='checkout'),
      'schemaOwner',(SELECT nspowner='fixture_owner'::regrole FROM pg_namespace WHERE nspname='checkout'),
      'tables',(SELECT count(*) FROM pg_class WHERE relnamespace='checkout'::regnamespace AND relkind='r'),
      'extra',(SELECT count(*) FROM pg_class WHERE relnamespace='checkout'::regnamespace AND relkind NOT IN ('r','i')),
      'procedures',(SELECT count(*) FROM pg_proc WHERE pronamespace='checkout'::regnamespace),
      'owner',(SELECT bool_and(relowner='fixture_owner'::regrole) FROM pg_class WHERE relnamespace='checkout'::regnamespace),
      'triggers',(SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='checkout'::regnamespace AND NOT t.tgisinternal));`,
  );
  validated(
    z.strictObject({
      columns: z.literal(
        JSON.stringify([
          'deliveries.marker:text',
          'deliveries.event_id:text',
          'deliveries.delivery:integer',
          'orders.marker:text',
          'orders.status:text',
          'orders.amount_cents:integer',
          'payments.marker:text',
          'payments.status:text',
          'payments.event_id:text',
        ]),
      ),
      required: z.literal(true),
      constraints: z.literal(
        JSON.stringify([
          'deliveries:CHECK (((delivery >= 1) AND (delivery <= 3)))',
          'deliveries:FOREIGN KEY (marker, event_id) REFERENCES checkout.payments(marker, event_id) ON DELETE CASCADE',
          'deliveries:PRIMARY KEY (marker, delivery)',
          'orders:CHECK ((amount_cents = 2400))',
          "orders:CHECK ((marker ~ '^pr184-[a-f0-9]{32}-[01]$'::text))",
          "orders:CHECK ((status = ANY (ARRAY['pending'::text, 'confirmed'::text])))",
          'orders:PRIMARY KEY (marker)',
          "payments:CHECK ((event_id = 'evt_pr184'::text))",
          "payments:CHECK ((status = 'succeeded'::text))",
          'payments:FOREIGN KEY (marker) REFERENCES checkout.orders(marker) ON DELETE CASCADE',
          'payments:PRIMARY KEY (marker)',
          'payments:UNIQUE (marker, event_id)',
        ]),
      ),
      indexes: z.literal(4),
      policies: z.literal(0),
      schemaOwner: z.literal(true),
      tables: z.literal(3),
      extra: z.literal(0),
      procedures: z.literal(0),
      owner: z.literal(true),
      triggers: z.literal(0),
    }),
    stringifyArrays(json(schema)),
    'checkout schema and ownership',
  );
}
function stringifyArrays(data: unknown) {
  const obj = z.record(z.string(), z.unknown()).parse(data);
  return {
    ...obj,
    columns: JSON.stringify(obj.columns),
    constraints: JSON.stringify(obj.constraints),
  };
}

export async function eraseAttempt(db: string, marker: string) {
  const result = await sql(
    db,
    `DELETE FROM checkout.orders WHERE marker='${Marker.parse(marker)}';
    SELECT (SELECT count(*) FROM checkout.orders)+(SELECT count(*) FROM checkout.payments)+(SELECT count(*) FROM checkout.deliveries);`,
  );
  if (result !== '0') fail('DB', 'Cleanup left rows behind', 'Discard this isolated runner.');
}
export async function changeOrder(db: string, marker: string) {
  const result = await sql(
    db,
    `UPDATE checkout.orders SET status='confirmed' WHERE marker='${Marker.parse(marker)}' AND status='pending' RETURNING status;`,
  );
  if (result !== 'confirmed')
    fail('DB', 'Working copy unchanged', 'Check that the selected order was pending.');
}
export async function rollBackDelivery(db: string, marker: string) {
  const result = await sql(
    db,
    `BEGIN; INSERT INTO checkout.deliveries VALUES ('${Marker.parse(marker)}','evt_pr184',3) RETURNING delivery; ROLLBACK;`,
  );
  if (result !== '3') fail('DB', 'Rollback control failed', 'Inspect the source fixture.');
}

// json_agg of composite rows can contain real newlines. A Docker pipe may split
// anywhere, including at those newlines. ASCII RS cannot occur unescaped in JSON.
const Snapshot = z.strictObject({
  id: z.string().regex(/^[0-9A-F]{8}-[0-9A-F]{8}-\d+$/),
  rows: Rows,
});
export class SnapshotFrame {
  private readonly buffer = Buffer.alloc(16384);
  private used = 0;
  push(chunk: Buffer) {
    if (this.used + chunk.length > this.buffer.length)
      fail('DB', 'Unexpected snapshot response', 'Restore the approved small fixture.');
    const end = chunk.indexOf(0x1e);
    this.used += chunk.copy(this.buffer, this.used, 0, end < 0 ? chunk.length : end);
    if (end < 0) return null;
    if (!/^\s*$/.test(chunk.subarray(end + 1).toString()))
      fail('DB', 'Unexpected trailing snapshot data', 'Check the native PostgreSQL tools.');
    return validated(Snapshot, json(this.buffer.subarray(0, this.used)), 'database snapshot');
  }
}

/** Hold a read-only transaction until pg_dump has imported exactly its snapshot. */
async function withSnapshot<T>(
  db: string,
  signal: AbortSignal,
  fn: (snapshot: string, rows: Rows) => Promise<T>,
) {
  const holder = launch('docker', psql(db, 'fixture_owner'));
  const closed = once(holder, 'close').catch(() => [1]);
  const abort = () => {
    holder.kill('SIGKILL');
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    holder.stdin.write(`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
      SELECT json_build_object('id',pg_export_snapshot(),'rows',(${rowsQuery}))::text || chr(30);\n`);
    const frame = new SnapshotFrame();
    for await (const chunk of holder.stdout) {
      const snap = frame.push(chunk as Buffer);
      if (snap) return await fn(snap.id, snap.rows);
    }
    fail('DB', 'Snapshot unavailable', 'Check the isolated database and cleanup ordering.');
  } finally {
    holder.stdin.end('ROLLBACK;\n');
    await closed;
    signal.removeEventListener('abort', abort);
  }
}
export type ExportResult = { visible: boolean; correct: boolean; dump?: Buffer };
export async function exportDatabase(
  db: string,
  marker: string,
  limits: Policy['limits'],
  fault: Fault,
): Promise<ExportResult> {
  const signal = AbortSignal.timeout(fault === 'timeout' ? 50 : limits.dumpTimeoutMs);
  try {
    return await withSnapshot(db, signal, async (snapshot, rows) => {
      const visible = rows.orders.some((o) => o.marker === marker);
      if (!expectedRows(rows, marker)) return { visible, correct: false };
      if (fault === 'concurrent') {
        await changeOrder(db, marker);
        if ((await readRows(db)).orders[0]?.status !== 'confirmed')
          fail('DB', 'Writer did not commit', 'Repeat the concurrent writer control.');
      }
      const dump = await docker(
        [
          'exec',
          db,
          'timeout',
          '-k',
          '1',
          '10',
          'pg_dump',
          '-U',
          'fixture_owner',
          '-d',
          'fixture',
          '--no-owner',
          '--no-privileges',
          '--no-comments',
          '--schema=checkout',
          '--strict-names',
          '--format=custom',
          '--compress=0',
          '--lock-wait-timeout=1500',
          '--snapshot=' + snapshot,
        ],
        { signal, maxBytes: limits.dumpBytes },
      );
      if (dump.subarray(0, 5).toString() !== 'PGDMP')
        fail('DB', 'Invalid dump header', 'Check native export.');
      return { visible, correct: true, dump };
    });
  } catch (error) {
    if (signal.aborted)
      fail('CAP', 'Deadline exceeded', 'Capture stopped at the configured limit.');
    throw error;
  }
}

export async function importDatabase(db: string, dump: Buffer) {
  if (dump.subarray(0, 5).toString() !== 'PGDMP')
    fail('DB', 'Invalid archive', 'Obtain the signed original dump.');
  await docker(
    [
      'exec',
      '-i',
      HexId.parse(db),
      'timeout',
      '-k',
      '1',
      '20',
      'pg_restore',
      '--exit-on-error',
      '--single-transaction',
      '--no-owner',
      '--no-privileges',
      '--no-comments',
      '--no-security-labels',
      '-U',
      'fixture_owner',
      '-d',
      'fixture',
    ],
    { input: dump, timeout: 45_000 },
  );
  await checkSchema(db);
  await grantApplication(db, 'restored');
}
