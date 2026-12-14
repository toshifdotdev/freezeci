import { sha } from '../keys.js';
import { structure, query } from '../capture/postgres.js';
import { docker, dockerArgs, run, version } from '../capture/process.js';
import { demand, refuse, type Work } from './types.js';
import { data, credential } from './resources.js';
import type { Evidence } from './eligibility.js';
import type { Profile } from './profiles.js';

const probe = 'consistency_probe';
function definitions(p: Profile): Record<string, string> {
  return { ...p.columns, [probe]: 'id' };
}
export async function boot(w: Work, fresh: boolean) {
  if (fresh)
    await docker(
      [
        'exec',
        w.db,
        'initdb',
        '--no-instructions',
        '--auth-local=trust',
        '--auth-host=scram-sha-256',
        '--encoding=UTF8',
        '--locale=C',
        '-D',
        data,
      ],
      undefined,
      30000,
    );
  else await docker(['exec', w.db, 'test', '-s', data + '/PG_VERSION']);
  await docker(
    [
      'exec',
      w.db,
      'pg_ctl',
      '-D',
      data,
      '-l',
      '/dev/null',
      '-w',
      '-t',
      '20',
      '-o',
      '-h 127.0.0.1 -k /var/run/postgresql -c max_connections=15 -c shared_buffers=24MB -c log_min_error_statement=panic -c log_statement=none -c idle_in_transaction_session_timeout=10000',
      'start',
    ],
    undefined,
    25000,
  );
  if (fresh) await docker(['exec', w.db, 'createdb', '-U', 'postgres', 'sample']);
  const utility = async (program: string) =>
    version(await docker(['exec', w.db, program, '--version']));
  demand(
    (await utility('pg_restore')) === '17.11' &&
      (await utility('pg_dump')) === '17.11' &&
      (await query(
        w.db,
        `select current_setting('server_version_num'),current_setting('server_encoding'),datcollate,(select string_agg(extname,',') from pg_extension) from pg_database where datname=current_database()`,
      )) === '170011|UTF8|C|plpgsql',
    'tools',
  );
}
export function inventory(p: Profile, list: string) {
  const schema = p.definition.schema;
  const required = [
    'SCHEMA - ' + schema,
    ...Object.keys(definitions(p)).flatMap((name) => [
      'TABLE ' + schema + ' ' + name,
      'TABLE DATA ' + schema + ' ' + name,
    ]),
    ...[...p.pk, probe].map((name) => 'CONSTRAINT ' + schema + ' ' + name + ' ' + name + '_pkey'),
    ...p.fk.map(
      (name) =>
        'FK CONSTRAINT ' +
        schema +
        ' ' +
        name +
        ' ' +
        name +
        '_' +
        (schema === 'sales' ? 'marker' : name === 'adjustments' ? 'ref' : 'sku') +
        '_fkey',
    ),
  ];
  const lines = list.split('\n').filter((line) => line && !line.startsWith(';'));
  for (const line of lines) {
    const m = /^\d+; \d+ \d+ (.+) postgres$/.exec(line);
    demand(m, 'inventory');
    const index = required.indexOf(m[1]!);
    demand(index !== -1, 'inventory');
    required.splice(index, 1);
  }
  demand(!required.length, 'inventory');
}
export function rows(p: Profile, sql: string, passed: boolean) {
  const columns = definitions(p),
    schema = p.definition.schema;
  const saved = new Map<string, string[]>();
  const lines = sql.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.startsWith('COPY ')) {
      demand(
        !line ||
          line.startsWith('--') ||
          line.startsWith('SET ') ||
          line.startsWith('SELECT pg_catalog.set_config(') ||
          /^\\(?:un)?restrict [a-zA-Z0-9]+$/.test(line),
        'dump',
      );
      continue;
    }
    const name = Object.keys(columns).find(
      (n) => line === 'COPY ' + schema + '.' + n + ' (' + columns[n] + ') FROM stdin;',
    );
    demand(name && !saved.has(name), 'inventory');
    const data: string[] = [];
    while (++i < lines.length && lines[i] !== '\\.') {
      const row = lines[i]!;
      demand(data.length < 4 && /^[a-z0-9_\t-]{1,128}$/.test(row), 'facts');
      data.push(row);
    }
    demand(i < lines.length, 'dump');
    saved.set(name, data.sort());
  }
  const get = (name: string) => saved.get(name)?.join('\n');
  demand(saved.size === 4 && get(probe) === '1', 'facts');
  if (schema === 'sales') {
    const marker = get('orders')?.split('\t')[0];
    demand(
      marker &&
        /^purchase-[a-f0-9-]{36}$/.test(marker) &&
        get('orders') === marker + '\t' + (passed ? 'confirmed' : 'pending') + '\t2400' &&
        get('payments') === marker + '\tsucceeded\tevent184' &&
        get('deliveries') === marker + '\t1' + (passed ? '' : '\n' + marker + '\t2'),
      'facts',
    );
  } else {
    const ref = get('reservations')?.split('\t')[0];
    demand(
      ref &&
        /^hold_[a-f0-9]{32}$/.test(ref) &&
        get('inventory') === '77\t8' &&
        get('reservations') === ref + '\t77\t2\theld' &&
        get('adjustments') === '1007\t' + ref + '\t-2',
      'facts',
    );
  }
  return saved;
}
export async function decode(w: Work, e: Evidence) {
  async function render(flags: string[]) {
    return (
      await run(
        'docker',
        dockerArgs(['exec', '-i', w.db, 'timeout', '12', 'pg_restore', ...flags]),
        e.dump,
        15000,
        262144,
      )
    ).toString();
  }
  inventory(e.approved, await render(['--list']));
  return rows(
    e.approved,
    await render(['--data-only', '--no-owner', '--no-privileges', '--file=-']),
    e.doc.outcome.status === 'passed',
  );
}
const path = (p: Profile) => 'SET search_path TO ' + p.definition.schema + ',pg_catalog;';
export async function seed(w: Work, e: Evidence) {
  const p = e.approved,
    n = p.definition.schema;
  await query(
    w.db,
    `BEGIN;
 REVOKE ALL ON SCHEMA public FROM public;
 REVOKE CREATE,TEMPORARY ON DATABASE sample FROM public;
 CREATE ROLE sample_reader LOGIN;
 CREATE ROLE sample_app LOGIN;
 CREATE ROLE sample_import LOGIN;
 CREATE SCHEMA ${n};${path(p)}
 ${p.ddl}
 CREATE TABLE consistency_probe(id int primary key);
 GRANT USAGE ON SCHEMA ${n} TO sample_reader,sample_app;
 GRANT SELECT ON ALL TABLES IN SCHEMA ${n} TO sample_reader;
 GRANT INSERT,SELECT,UPDATE ON ALL TABLES IN SCHEMA ${n} TO sample_app;
 REVOKE ALL ON consistency_probe FROM sample_app;
 ALTER ROLE sample_app SET search_path TO ${n},pg_catalog; COMMIT`,
  );
  demand(
    sha(await query(w.db, path(p) + structure(n), 'sample_reader')) ===
      e.doc.runtime.schemaFingerprint,
    'schema',
  );
  await query(
    w.db,
    `BEGIN;REVOKE INSERT,UPDATE ON ALL TABLES IN SCHEMA ${n} FROM sample_app;
 GRANT USAGE ON SCHEMA ${n} TO sample_import;
 GRANT INSERT ON ALL TABLES IN SCHEMA ${n} TO sample_import;
 ALTER ROLE sample_app SET default_transaction_read_only=on;ALTER ROLE sample_reader SET default_transaction_read_only=on;COMMIT`,
  );
}
export async function importRows(
  w: Work,
  p: Profile,
  saved: Map<string, string[]>,
  signal: AbortSignal,
) {
  const cols = definitions(p);
  // Never send SQL from pg_restore to the server. Fresh DDL and COPY commands are trusted constants.
  const statements = Object.keys(cols)
    .filter((name) => saved.get(name)!.length > 0)
    .map(
      (name) =>
        'COPY ' +
        p.definition.schema +
        '.' +
        name +
        ' (' +
        cols[name] +
        ') FROM STDIN;\n' +
        saved.get(name)!.join('\n') +
        '\n\\.\n',
    )
    .join('');
  try {
    await query(
      w.db,
      'BEGIN;SET LOCAL statement_timeout=5000;\n' + statements + 'COMMIT',
      'sample_import',
      signal,
    );
  } catch {
    await query(w.db, 'ALTER ROLE sample_import NOLOGIN');
    await query(
      w.db,
      "select pg_terminate_backend(pid,2500) from pg_stat_activity where usename='sample_import'",
    );
    demand(
      (await query(w.db, "select count(*) from pg_stat_activity where usename='sample_import'")) ===
        '0',
      'rollback',
    );
    const tables = Object.keys(cols).map(
      (name) => '(select count(*) from ' + p.definition.schema + '.' + name + ')',
    );
    demand((await query(w.db, 'select ' + tables.join('+'))) === '0', 'rollback');
    return refuse(signal.aborted ? 'cancelled' : 'import');
  }
  await query(w.db, 'DROP OWNED BY sample_import;DROP ROLE sample_import');
}
export async function grant(w: Work) {
  const key = credential();
  await query(w.db, "ALTER ROLE sample_app PASSWORD '" + key + "'");
  return key;
}
export async function checkSchema(w: Work, p: Profile) {
  const n = p.definition.schema;
  const result = await query(
    w.db,
    `select count(*)=4 and bool_and(c.relowner='postgres'::regrole
 and not c.relrowsecurity and not has_table_privilege('sample_reader',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
 and has_table_privilege('sample_reader',c.oid,'SELECT')
 and not has_table_privilege('sample_app',c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
 and has_table_privilege('sample_app',c.oid,'SELECT')=(c.relname<>'consistency_probe'))
 and not exists(select from pg_roles where rolname='sample_import')
 and not exists(select from pg_extension where extname<>'plpgsql')
 and not exists(select from pg_namespace where nspname !~ '^pg_' and nspname not in ('information_schema','public','fz_control','${n}'))
 and not exists(select from pg_namespace where nspname='fz_control' and (nspowner<>'postgres'::regrole or has_schema_privilege('sample_app',oid,'USAGE,CREATE') or has_schema_privilege('sample_reader',oid,'USAGE,CREATE')))
 and not exists(select from pg_roles where rolname='fz_editor')
 and not exists(select from pg_auth_members join pg_roles on member=pg_roles.oid where rolname in ('sample_app','sample_reader'))
 and (select rolconfig @> array['default_transaction_read_only=on','search_path=${n}, pg_catalog'] from pg_roles where rolname='sample_app')
 and (select rolconfig @> array['default_transaction_read_only=on'] from pg_roles where rolname='sample_reader')
 and not exists(select from pg_roles where rolname in ('sample_reader','sample_app') and (rolsuper or rolcreatedb or rolcreaterole or rolbypassrls or rolreplication or has_database_privilege(oid,'sample','CREATE,TEMPORARY') or has_schema_privilege(oid,'${n}','CREATE')))
 and not exists(select from pg_proc where pronamespace='${n}'::regnamespace)
 from pg_class c where relnamespace='${n}'::regnamespace and relkind='r'`,
  );
  demand(result === 't', 'permissions');
  return sha(await query(w.db, path(p) + structure(n), 'sample_reader'));
}
export async function facts(w: Work, p: Profile, saved?: Map<string, string[]>) {
  const canonical: string[] = [];
  for (const name of Object.keys(definitions(p))) {
    const text = await query(
      w.db,
      'COPY ' + p.definition.schema + '.' + name + ' TO STDOUT',
      'sample_reader',
    );
    const ordered = text.split('\n').sort().join('\n');
    if (saved) demand(ordered === saved.get(name)?.join('\n'), 'facts');
    canonical.push(ordered);
  }
  return sha(JSON.stringify(canonical));
}
