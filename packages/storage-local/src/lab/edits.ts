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
    row: edit.kind === 'update' ? 'original' : 'debug-' + edit.key,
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
// A pending catalog record fences every other operation on this generation.
// A row lock orders rollback reconciliation against a statement already in flight.
export async function editRows(c: Context, w: Work, p: Profile, rows: Rows, edit: Edit) {
  const change = prepareEdit(p, rows, edit);
  c.check();
  w.revision = (w.revision ?? 0) + 1;
  w.pending = {
    id: c.id,
    digest: c.digest,
    revision: w.revision,
    before: w.facts,
    after: change.after,
    kind: edit.kind,
  };
  w.dirty = true;
  w.verified = false;
  w.verifiedAt = null;
  w.promoted = false;
  w.lastActive = Date.now();
  checkpoint(c.s, w, 'pending-mutation');
  progress.getStore()?.('editing');
  const predicate = whereTicket(w);
  const n = p.definition.schema;
  const setup = `BEGIN;SET LOCAL lock_timeout=2000;CREATE SCHEMA IF NOT EXISTS fz_control;
 REVOKE ALL ON SCHEMA fz_control FROM PUBLIC;
 CREATE TABLE IF NOT EXISTS fz_control.edits(id uuid PRIMARY KEY,plan text NOT NULL,revision bigint UNIQUE NOT NULL,status text NOT NULL);
 INSERT INTO fz_control.edits VALUES ('${c.id}','${c.digest}',${w.revision},'open');COMMIT`;
  try {
    await query(w.db, setup);
    w.pending.armed = true;
    checkpoint(c.s, w, 'mutation-armed');
    c.check();
    // All identifiers come from fixed profiles. Dynamic parts are validated UUIDs,
    // hashes, integers and the checked original primary key. No user SQL.
    const sql = `BEGIN; SET LOCAL statement_timeout=4000; SET LOCAL lock_timeout=2000;
 SELECT 1/count(*) FROM (SELECT id FROM fz_control.edits WHERE ${predicate} AND status='open' FOR UPDATE) AS ticket;
 CREATE ROLE fz_editor NOLOGIN;
 GRANT USAGE ON SCHEMA ${n} TO fz_editor;
 GRANT SELECT,${edit.kind.toUpperCase()} ON ${change.table} TO fz_editor;
 SET LOCAL ROLE fz_editor;
 WITH changed AS (${change.sql} RETURNING 1) SELECT 1/(count(*)=1)::int FROM changed;
 RESET ROLE; DROP OWNED BY fz_editor; DROP ROLE fz_editor;
 UPDATE fz_control.edits SET status='committed' WHERE ${predicate};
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
  const has = await query(w.db, "select to_regclass('fz_control.edits') is not null");
  const verdict =
    has === 't'
      ? await query(
          w.db,
          "BEGIN;SET LOCAL lock_timeout=4000;UPDATE fz_control.edits SET status=CASE WHEN status='open' THEN 'rolled-back' ELSE status END WHERE " +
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
