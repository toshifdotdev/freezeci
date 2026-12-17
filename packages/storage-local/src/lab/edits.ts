import type { Edit } from '@freezeci/contracts/v1';
import type { Profile } from '../restore/profiles.js';
import { checkpoint, demand, progress, refuse, type Work } from '../restore/types.js';
import { query } from '../capture/postgres.js';
import { checkSchema, facts } from '../restore/database.js';
import { disk, isolated } from '../restore/resources.js';
import { type Context } from './generations.js';
import { hashRows, type Rows } from './checkpoints.js';

export function editScope(p: Profile, edit: Edit) {
  const sales = p.definition.schema === 'sales';
  return {
    table: sales ? 'sales.orders' : 'warehouse.inventory',
    field: sales ? 'amount_cents' : 'available',
    row:
      edit.kind === 'update'
        ? sales
          ? 'original'
          : '77'
        : sales
          ? 'debug-' + edit.key
          : String(1000 + edit.key),
    current: edit.kind === 'insert' ? null : edit.before,
    proposed: edit.kind === 'delete' ? null : edit.kind === 'insert' ? edit.value : edit.after,
    expectedRows: 1,
    restrictions:
      'One primary key. Integer 0 to 10000. No foreign key changes. Delete only an added debug row.',
    rollback:
      'The transaction rolls back on error. After commit use a checkpoint or an independently reviewed inverse edit.',
  };
}
export function prepareEdit(p: Profile, rows: Rows, edit: Edit) {
  const sales = p.definition.schema === 'sales',
    table = p.primary,
    index = sales ? 2 : 1,
    source = rows.get(table)!;
  const primary = source.find((line) =>
    sales ? line.startsWith('purchase-') : line.startsWith('77\t'),
  );
  demand(primary, 'facts');
  const key =
    edit.kind === 'update'
      ? primary.split('\t')[0]!
      : sales
        ? 'debug-' + edit.key
        : String(1000 + edit.key);
  demand(
    sales
      ? /^(?:purchase-[0-9a-f-]{36}|debug-[0-9]{1,2})$/.test(key)
      : /^(?:77|10[0-9]{2})$/.test(key),
    'facts',
  );
  const prior = source.find((line) => line.startsWith(key + '\t'));
  demand(
    edit.kind === 'insert' ? !prior : !!prior && String(edit.before) === prior.split('\t')[index],
    'stale',
  );
  const where = (sales ? 'marker=' : 'sku=') + (sales ? "'" + key + "'" : key);
  const scope = editScope(p, edit);
  const guard = where + ' AND ' + scope.field + '=' + scope.current;
  const next = source.filter((x) => x !== prior);
  let sql: string;
  if (edit.kind === 'update') {
    demand(edit.after !== edit.before, 'state');
    const record = prior!.split('\t');
    record[index] = String(edit.after);
    next.push(record.join('\t'));
    sql = 'UPDATE ' + scope.table + ' SET ' + scope.field + '=' + edit.after + ' WHERE ' + guard;
  } else if (edit.kind === 'insert') {
    next.push(key + (sales ? '\tpending\t' : '\t') + edit.value);
    sql =
      'INSERT INTO ' +
      scope.table +
      ' VALUES (' +
      (sales ? "'" + key + "','pending'," : key + ',') +
      edit.value +
      ')';
  } else sql = 'DELETE FROM ' + scope.table + ' WHERE ' + guard;
  const after = structuredClone(rows);
  after.set(table, next.sort());
  return { after: hashRows(after), sql, table: scope.table };
}
// Previous open tickets remain reconcilable, never executable. New tickets
// bind both times in the signed work record and the locked PostgreSQL row.
function openTicket(w: Work) {
  const window = w.pending?.window;
  if (window === undefined) return 'open';
  demand(
    window &&
      Number.isSafeInteger(window.approved) &&
      window.approved > 0 &&
      Number.isSafeInteger(window.deadline) &&
      window.deadline > window.approved &&
      window.deadline - window.approved <= 60000,
    'receipt',
  );
  return 'open:' + window.approved + ':' + window.deadline;
}
function editWindow(c: Context) {
  const decision = c.editDecision;
  demand(decision, 'expiry');
  const { approved, monotonic } = decision;
  const deadline = Math.min(c.expires, decision.deadline, approved + 60000);
  const elapsed = performance.now() - monotonic,
    now = Date.now();
  demand(
    Number.isSafeInteger(approved) &&
      approved > 0 &&
      Number.isSafeInteger(deadline) &&
      elapsed >= 0 &&
      now >= approved &&
      now < deadline &&
      elapsed < deadline - approved &&
      Math.abs(now - approved - elapsed) < 1000,
    'expiry',
  );
  decision.guard?.();
  return { approved, deadline };
}
// A pending catalog record fences every other operation on this generation.
// A row lock orders rollback reconciliation against a statement already in flight.
export async function editRows(c: Context, w: Work, p: Profile, rows: Rows, edit: Edit) {
  const window = editWindow(c);
  await control(w);
  const change = prepareEdit(p, rows, edit);
  c.check();
  editWindow(c);
  w.revision = (w.revision ?? 0) + 1;
  w.pending = {
    id: c.id,
    digest: c.digest,
    revision: w.revision,
    before: w.facts,
    after: change.after,
    kind: edit.kind,
    window,
  };
  w.dirty = true;
  w.verified = false;
  w.verifiedAt = null;
  w.promoted = false;
  w.lastActive = Date.now();
  checkpoint(c.s, w, 'pending-mutation');
  progress.getStore()?.('editing');
  const predicate = whereTicket(w);
  const ticket = openTicket(w);
  const n = p.definition.schema;
  const setup = `BEGIN;SET LOCAL lock_timeout=2000;CREATE SCHEMA IF NOT EXISTS fz_control;
 REVOKE ALL ON SCHEMA fz_control FROM PUBLIC;
 CREATE TABLE IF NOT EXISTS fz_control.edits(id uuid PRIMARY KEY,plan text NOT NULL,revision bigint UNIQUE NOT NULL,status text NOT NULL);
 INSERT INTO fz_control.edits VALUES ('${c.id}','${c.digest}',${w.revision},'${ticket}');COMMIT`;
  try {
    await query(w.db, setup);
    demand(await control(w), 'permissions');
    w.pending.armed = true;
    checkpoint(c.s, w, 'mutation-armed');
    c.check();
    editWindow(c);
    const sent = Date.now();
    demand(sent >= window.approved && sent < window.deadline, 'expiry');
    // PostgreSQL clock_timestamp advances across lock waits. Abort the
    // transaction on backward clock movement or a late statement.
    const fence = `SELECT 1/((ms >= ${sent} AND ms < ${window.deadline})::int) FROM
      (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms) AS inspected;`;
    // All identifiers come from fixed profiles. Dynamic parts are validated UUIDs,
    // hashes, integers and the checked original primary key. No user SQL.
    const sql = `BEGIN; SET LOCAL statement_timeout=4000; SET LOCAL lock_timeout=2000;
 SELECT 1/count(*) FROM (SELECT id FROM fz_control.edits WHERE ${predicate} AND status='${ticket}' FOR UPDATE) AS ticket;
 LOCK TABLE ${change.table} IN EXCLUSIVE MODE;
 CREATE ROLE fz_editor NOLOGIN;
 GRANT USAGE ON SCHEMA ${n} TO fz_editor;
 GRANT SELECT,${edit.kind.toUpperCase()} ON ${change.table} TO fz_editor;
 SET LOCAL ROLE fz_editor;
 ${fence}
 WITH changed AS (${change.sql} RETURNING 1) SELECT 1/(count(*)=1)::int FROM changed;
 RESET ROLE; DROP OWNED BY fz_editor; DROP ROLE fz_editor;
 UPDATE fz_control.edits SET status='committed' WHERE ${predicate};
 ${fence}
 COMMIT`;
    await query(w.db, sql, 'postgres', c.signal);
  } catch {
    const actual = await reconcileEdit(c, w, p);
    if (actual.outcome === 'committed') return actual;
    return refuse(c.signal.aborted ? 'cancelled' : 'rollback');
  }
  progress.getStore()?.('witness');
  return reconcileEdit(c, w, p);
}
async function control(w: Work) {
  const status = await query(
    w.db,
    `SELECT CASE WHEN to_regnamespace('fz_control') IS NULL THEN 'absent'
 WHEN EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='fz_control' AND c.relname='edits' AND c.relkind='r' AND c.relpersistence='p'
 AND c.relowner='postgres'::regrole AND n.nspowner=c.relowner AND NOT c.relrowsecurity
 AND NOT c.relhastriggers AND NOT c.relhasrules AND NOT c.relhassubclass AND NOT c.relispartition
 AND NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=c.oid)
 AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname IN ('sample_app','sample_reader') AND
 (has_schema_privilege(oid,n.oid,'USAGE,CREATE') OR has_table_privilege(oid,c.oid,'INSERT,SELECT,UPDATE,DELETE,TRUNCATE,TRIGGER')))
 AND (SELECT string_agg(attname||':'||atttypid::regtype::text,',' ORDER BY attnum)='id:uuid,plan:text,revision:bigint,status:text'
 AND bool_and(attnotnull AND NOT atthasdef AND NOT attisdropped AND attidentity='' AND attgenerated='' AND attacl IS NULL)
 FROM pg_attribute WHERE attrelid=c.oid AND attnum>0)
 AND (SELECT string_agg(contype::text||conkey::text,',' ORDER BY contype)='p{1},u{3}' AND bool_and(convalidated AND NOT condeferrable)
 FROM pg_constraint WHERE conrelid=c.oid AND contype<>'n')
 AND (SELECT count(*)=2 AND bool_and(indisvalid AND indisunique AND indexprs IS NULL AND indpred IS NULL) FROM pg_index WHERE indrelid=c.oid)
 ) THEN 'trusted' ELSE 'blocked' END`,
  );
  demand(status === 'absent' || status === 'trusted', 'permissions');
  return status === 'trusted';
}
function whereTicket(w: Work) {
  const t = w.pending;
  demand(
    t &&
      /^[0-9a-f-]{36}$/.test(t.id) &&
      /^[0-9a-f]{64}$/.test(t.digest) &&
      Number.isSafeInteger(t.revision) &&
      w.revision === t.revision,
    'receipt',
  );
  return "id='" + t.id + "' AND plan='" + t.digest + "' AND revision=" + t.revision;
}
export async function reconcileEdit(c: Context, w: Work, p: Profile) {
  const t = w.pending;
  demand(t, 'state');
  await isolated(w, w.mode === 'full');
  demand((await checkSchema(w, p)) === w.schemaDigest, 'schema');
  const has = await control(w);
  const verdict = has
    ? await query(
        w.db,
        "BEGIN;SET LOCAL lock_timeout=4000;UPDATE fz_control.edits SET status=CASE WHEN status='" +
          openTicket(w) +
          "' THEN 'rolled-back' ELSE status END WHERE " +
          whereTicket(w) +
          ' RETURNING status;COMMIT',
      )
    : '';
  demand(
    verdict === 'committed' ||
      verdict === 'rolled-back' ||
      (!verdict && !t.armed && w.intent === 'pending-mutation'),
    'receipt',
  );
  const observed = await facts(w, p);
  demand(
    observed === (verdict === 'committed' ? t.after : t.before) &&
      (await checkSchema(w, p)) === w.schemaDigest,
    'facts',
  );
  w.facts = observed;
  const outcome = verdict === 'committed' ? 'committed' : 'rolled-back';
  w.edits = [
    ...(w.edits ?? []),
    { id: t.id, revision: t.revision, kind: t.kind, outcome, at: Date.now() },
  ].slice(-100);
  delete w.pending;
  w.diskBytes = await disk(w);
  checkpoint(c.s, w, 'mutation-' + outcome);
  return {
    mutation: t.id,
    outcome,
    revision: w.revision,
    verified: false,
    affected: outcome === 'committed' ? 1 : 0,
  };
}
