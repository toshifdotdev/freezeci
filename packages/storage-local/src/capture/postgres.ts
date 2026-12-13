import { sha } from '../keys.js';
import {
  docker,
  dockerArgs,
  launch,
  requireCheck,
  reject,
  stream,
  stamp,
  version,
} from './process.js';
import type { Enrollment } from './profile.js';

const psql = (id: string, role: string) => [
  'exec',
  '-i',
  id,
  'timeout',
  '-k',
  '1',
  '32',
  'psql',
  '-X',
  '-qAt',
  '-v',
  'ON_ERROR_STOP=1',
  '-U',
  role,
  '-d',
  'sample',
];
export async function query(db: string, sql: string, role = 'postgres', signal?: AbortSignal) {
  return docker(psql(db, role), sql + ';\n', 15000, signal);
}
export type SourceDB = {
  container: string;
  owner: string;
  schema: string;
  witness: string;
  reset: string;
  empty: string;
  run: string;
  fingerprint: string;
  server: string;
  exportTool: string;
  importTool: string;
};
export function structure(schema: string) {
  return `select jsonb_build_object(
 'relations',(select jsonb_agg(jsonb_build_array(c.relname,c.relkind,c.relowner::regrole::text,c.relacl::text,c.relrowsecurity,c.relforcerowsecurity,c.relhastriggers,c.relpersistence) order by c.relname) from pg_class c where c.relnamespace=n.oid),
 'columns',(select jsonb_agg(jsonb_build_array(t.relname,a.attname,a.atttypid,a.atttypmod,a.attnotnull,a.attacl::text,pg_get_expr(d.adbin,d.adrelid)) order by t.relname,a.attnum) from pg_class t join pg_attribute a on a.attrelid=t.oid left join pg_attrdef d on d.adrelid=t.oid and d.adnum=a.attnum where t.relnamespace=n.oid and t.relkind='r' and a.attnum>0 and not a.attisdropped),
 'constraints',(select jsonb_agg(jsonb_build_array(c.conname,pg_get_constraintdef(c.oid),c.convalidated) order by c.conname) from pg_constraint c where c.connamespace=n.oid),
 'indexes',(select jsonb_agg(indexdef order by indexname) from pg_indexes where schemaname=n.nspname),
 'acl',n.nspacl::text,'policies',(select count(*) from pg_policies where schemaname=n.nspname),
 'triggers',(select count(*) from pg_trigger g join pg_class c on g.tgrelid=c.oid where c.relnamespace=n.oid and not g.tgisinternal),
 'roles',(select jsonb_agg(jsonb_build_array(rolname,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication,rolinherit) order by rolname) from pg_roles where rolname in ('sample_app','sample_reader'))
 )::text from pg_namespace n where n.nspname='${schema}'`;
}
function scope(schema: string, run: string) {
  return `SET search_path TO ${schema},pg_catalog;SET sample.run='${run}';`;
}
export async function initializeSource(
  id: string,
  e: Enrollment,
  owner: string,
  run: string,
  app: string,
): Promise<SourceDB> {
  const { schema, tables, witness, reset } = e.profile;
  requireCheck(
    /^[0-9a-f]{48}$/.test(app) && /^[a-f0-9-]{36}$/.test(owner) && /^[a-f0-9-]{36}$/.test(run),
    'profile',
  );
  const server = version(await query(id, 'show server_version').catch(() => reject('db-version')));
  const exportTool = version(await docker(['exec', id, 'pg_dump', '--version'])),
    importTool = version(await docker(['exec', id, 'pg_restore', '--version']));
  requireCheck(
    server === '17.11' &&
      exportTool === server &&
      importTool === server &&
      (await query(
        id,
        "select current_database(),current_setting('server_encoding'),(select datcollate from pg_database where datname=current_database()),(select count(*) from pg_namespace where nspname !~ '^pg_' and nspname<>'information_schema')",
      ).catch(() => reject('db-settings'))) === 'sample|UTF8|C|1',
    'schema',
  );
  await query(
    id,
    `REVOKE ALL ON SCHEMA public FROM public;
 REVOKE CREATE,TEMPORARY ON DATABASE sample FROM public;
 CREATE ROLE sample_app LOGIN PASSWORD '${app}';
 CREATE ROLE sample_reader LOGIN;
 CREATE SCHEMA ${schema};
 CREATE TABLE public.lease(owner text primary key);
 INSERT INTO public.lease values ('${owner}');
 GRANT USAGE ON SCHEMA public TO sample_reader;
 GRANT SELECT ON public.lease TO sample_reader;
 SET search_path TO ${schema},pg_catalog;
 ${tables}
 CREATE TABLE consistency_probe(id int primary key);
 INSERT INTO consistency_probe VALUES(1);
 GRANT USAGE ON SCHEMA ${schema} TO sample_reader,sample_app;
 GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO sample_reader;
 GRANT INSERT,SELECT,UPDATE ON ALL TABLES IN SCHEMA ${schema} TO sample_app;
 REVOKE ALL ON consistency_probe FROM sample_app;
 ALTER ROLE sample_app SET search_path TO ${schema},pg_catalog`,
  ).catch(() => reject('db-definition'));
  const fingerprint = sha(
    await query(id, scope(schema, run) + structure(schema), 'sample_reader').catch(() =>
      reject('db-fingerprint'),
    ),
  );
  return {
    container: id,
    owner,
    schema,
    run,
    witness,
    reset,
    empty: e.profile.empty,
    server,
    exportTool,
    importTool,
    fingerprint,
  };
}
export async function clearSource(d: SourceDB, signal?: AbortSignal) {
  if (signal?.aborted) reject('timeout');
  requireCheck(/^[a-f0-9-]{36}$/.test(d.owner), 'ownership');
  return (
    (await query(
      d.container,
      "BEGIN; LOCK TABLE public.lease IN ACCESS EXCLUSIVE MODE; DO $$ BEGIN IF (SELECT owner FROM public.lease) IS DISTINCT FROM '" +
        d.owner +
        "' THEN RAISE EXCEPTION 'lease'; END IF; END $$;" +
        scope(d.schema, d.run) +
        d.reset +
        ';select (' +
        d.empty +
        ');COMMIT',
      'postgres',
      signal,
    )) === 't'
  );
}
export class Frame {
  private data: Buffer = Buffer.alloc(0);
  feed(chunk: Buffer) {
    requireCheck(this.data.length + chunk.length <= 32768, 'snapshot');
    this.data = Buffer.concat([this.data, chunk]);
    const cut = this.data.indexOf(30);
    if (cut < 0) return;
    requireCheck(
      !this.data
        .subarray(cut + 1)
        .toString()
        .trim(),
      'snapshot',
    );
    return JSON.parse(this.data.subarray(0, cut).toString());
  }
}
export async function snapshot<T>(
  d: SourceDB,
  signal: AbortSignal,
  consume: (data: AsyncIterable<Buffer>, snapshotAt: string) => Promise<T>,
) {
  if (signal.aborted) reject('timeout');
  const { child, done } = launch(
    'docker',
    dockerArgs(psql(d.container, 'sample_reader')),
    32000,
    signal,
  );
  try {
    child.stdin.write(`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
 SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s';
 ${scope(d.schema, d.run)}
 SELECT json_build_object('owner',(select owner from public.lease),'marker',(${d.witness}),
 'snapshot',pg_export_snapshot(),'schema',(${structure(d.schema)}),'database',current_database(),
 'safe',not exists(select from pg_namespace where nspname !~ '^pg_' and nspname not in ('public','information_schema','${d.schema}'))
 and not exists(select from pg_extension where extname<>'plpgsql') and not exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='${d.schema}' and c.relkind not in ('r','i'))
 and not exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='${d.schema}'))::text||chr(30);\n`);
    const frame = new Frame();
    for await (const c of child.stdout) {
      const data = frame.feed(c as Buffer);
      if (!data) continue;
      requireCheck(data.owner === d.owner && data.database === 'sample', 'ownership');
      requireCheck(data.safe === true && sha(String(data.schema)) === d.fingerprint, 'schema');
      requireCheck(data.marker === true, 'boundary');
      requireCheck(/^[A-F0-9]{8}-[A-F0-9]{8}-\d+$/.test(data.snapshot), 'snapshot');
      const instant = stamp();
      const args = dockerArgs([
        'exec',
        d.container,
        'timeout',
        '-k',
        '1',
        '30',
        'pg_dump',
        '-U',
        'sample_reader',
        '-d',
        'sample',
        '--format=custom',
        '--compress=0',
        '--strict-names',
        '--no-owner',
        '--no-privileges',
        '--no-security-labels',
        '--no-comments',
        '--schema=' + d.schema,
        '--lock-wait-timeout=1500',
        '--snapshot=' + data.snapshot,
      ]);
      async function* dump() {
        let magic = Buffer.alloc(0);
        for await (const chunk of stream('docker', args, 24000000, 31000, undefined, signal)) {
          if (magic.length < 5) magic = Buffer.concat([magic, chunk.subarray(0, 5 - magic.length)]);
          yield chunk;
        }
        requireCheck(magic.toString() === 'PGDMP', 'snapshot');
      }
      return await consume(dump(), instant);
    }
    reject('snapshot');
  } catch (error) {
    if (signal.aborted) reject('timeout');
    throw error;
  } finally {
    child.stdin.end('ROLLBACK;\n');
    await done;
  }
}
