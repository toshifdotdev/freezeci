'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import {
  columns,
  relations,
  tables,
  defaults,
  valid,
  statement,
  parseSelect,
  related,
} from './query.ts';
import type { Session } from './session';

type Query = Wire['DatabaseQuery'];
type Table = Query['table'];
type Field = Query['fields'][number];
type Project = Wire['Capabilities']['project'];
type Copy = Wire['Environments']['items'][number];
type Selection = NonNullable<Parameters<Session['plan']>[1]>;
type Request = Extract<Selection, { kind: 'database' }>['request'];
function EditReview({
  project,
  copy,
  blocked,
  until,
  request,
  close,
  protectEditor,
}: {
  protectEditor: (value: boolean) => void;
  project: Project;
  copy: Copy;
  blocked: boolean;
  until: number;
  request: (value: Selection) => void;
  close: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    protectEditor(true);
    title.current?.focus();
    return () => protectEditor(false);
  }, [protectEditor]);
  const [kind, choose] = useState<Wire['DatabaseEdit']['kind']>('update');
  const [key, identify] = useState(''),
    [before, old] = useState(''),
    [after, propose] = useState('');
  const [confirmed, confirm] = useState(false);
  const checkout = project === 'checkout',
    insert = kind === 'insert',
    remove = kind === 'delete';
  const field = checkout ? 'sales.orders.amount_cents' : 'warehouse.inventory.available';
  const validValue = (v: string) => /^(?:0|[1-9][0-9]{0,4})$/.test(v) && Number(v) <= 10000;
  const validKey = /^[1-9][0-9]?$/.test(key) && Number(key) >= 3;
  const ready =
    (kind === 'update' || validKey) &&
    (insert || validValue(before)) &&
    (remove || validValue(after)) &&
    (kind !== 'update' || before !== after);
  const target =
    kind === 'update'
      ? checkout
        ? 'Original order'
        : 'SKU 77'
      : !validKey
        ? 'Choose a debug key'
        : checkout
          ? 'Debug order ' + key
          : 'SKU ' + (1000 + Number(key));
  function submit() {
    if (!ready || blocked || !confirmed || performance.now() >= until) return;
    const edit: Wire['DatabaseEdit'] =
      kind === 'insert'
        ? { kind, key: Number(key), value: Number(after) }
        : kind === 'update'
          ? { kind, before: Number(before), after: Number(after) }
          : { kind, key: Number(key), before: Number(before), confirm: 'delete-one' };
    request({
      kind: 'mutation',
      request: {
        action: 'db edit',
        handle: copy.handle,
        generation: copy.generation,
        revision: copy.revision,
        edit,
      },
    });
  }
  return (
    <section className="db-query">
      <div className="db-title">
        <h3 tabIndex={-1} ref={title}>
          Temporary edit
        </h3>
        <button type="button" className="db-reset" onClick={close}>
          Discard draft and return to read
        </button>
      </div>
      <p>
        Working copy {copy.number} · Generation {copy.generation} · Revision {copy.revision}
      </p>
      <div className="fact-format" role="group" aria-label="Change type">
        {(['update', 'insert', 'delete'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => {
              if (kind !== k) {
                choose(k);
                old('');
                propose('');
                identify('');
                confirm(false);
              }
            }}
          >
            {k === 'update'
              ? 'Update original'
              : k === 'insert'
                ? 'Add debug row'
                : 'Delete debug row'}
          </button>
        ))}
      </div>
      <div className="db-studio">
        <div className="db-builder">
          <div>
            <span>Field</span>
            <code>{field}</code>
          </div>
          {kind !== 'update' && (
            <label>
              <span>Debug key</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                maxLength={2}
                placeholder="3–99"
                value={key}
                onChange={(e) => {
                  confirm(false);
                  identify(e.currentTarget.value);
                }}
              />
            </label>
          )}
          {!insert && (
            <label>
              <span>Expected value</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                maxLength={5}
                placeholder="0–10000"
                value={before}
                onChange={(e) => {
                  confirm(false);
                  old(e.currentTarget.value);
                }}
              />
            </label>
          )}
          {!remove && (
            <label>
              <span>New value</span>
              <input
                inputMode="numeric"
                autoComplete="off"
                maxLength={5}
                placeholder="0–10000"
                value={after}
                onChange={(e) => {
                  confirm(false);
                  propose(e.currentTarget.value);
                }}
              />
            </label>
          )}
          <p>
            {insert
              ? checkout
                ? 'Adds a pending order. The debug key must be unused.'
                : 'Adds inventory at SKU 1000 plus the debug key. The SKU must be unused.'
              : remove
                ? 'Only a previously added debug row can be deleted.'
                : 'Enter the current value from an approved read. The host rejects mismatches and unchanged values.'}
          </p>
        </div>
        <aside>
          <h4>One row · {target}</h4>
          {ready ? (
            <div className="edit-diff">
              <del>{insert ? 'Absent' : before}</del>
              <span>→</span>
              <ins>{remove ? 'Deleted' : after}</ins>
            </div>
          ) : (
            <p>Use whole numbers within the indicated ranges to preview the change.</p>
          )}
          <p>
            Primary and foreign keys stay fixed. An attempted write advances the revision and clears
            verification, even on rollback.
          </p>
          <p>
            After commit, recover from a checkpoint or review a separate inverse change. Never retry
            an unknown outcome.
          </p>
        </aside>
      </div>
      <label className="confirm-loss">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={!ready}
          onChange={(e) => confirm(e.currentTarget.checked)}
        />{' '}
        I reviewed this {kind} on the working copy. The original evidence stays unchanged.
      </label>
      <div className="restore-footer">
        <p>
          Submit once. The ticket lasts at most 60 seconds from terminal approval, including queue
          time.
        </p>
        <Button className="action" isDisabled={blocked || !ready || !confirmed} onPress={submit}>
          Request {kind} approval
        </Button>
      </div>
    </section>
  );
}
export function Database({
  protectEditor,
  project,
  copy,
  blocked,
  until,
  request,
}: {
  protectEditor: (value: boolean) => void;
  project: Project;
  copy: Copy;
  blocked: boolean;
  until: number;
  request: (value: Selection) => void;
}) {
  const [editing, change] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const readReview = useRef<HTMLDivElement>(null);
  const available = tables(project);
  const [draft, set] = useState(() => defaults(available[0] ?? 'orders'));
  const [sql, edit] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const query = sql === null ? (valid(draft) ? draft : null) : parseSelect(sql, project);
  const table = query?.table ?? draft.table;
  const schema = project === 'checkout' ? 'sales' : 'warehouse';
  const readable =
    copy.reviewDatabase &&
    copy.phase === 'running' &&
    (copy.verified || (copy.modified && copy.lastEdit?.revision === copy.revision)) &&
    !copy.replacement &&
    copy.recovery === 'none';
  if (!available.length || !copy.reviewDatabase)
    return <p>Database browsing is unavailable for this pairing.</p>;
  if (copy.recovery === 'pending-edit') {
    return (
      <section>
        <h3>Change outcome unknown</h3>
        <p>
          This revision is locked. Check the transaction ticket and the observed database together.
          Recovery never repeats the edit.
        </p>
        {copy.editDatabase ? (
          <Button
            className="action"
            isDisabled={blocked}
            onPress={() => {
              if (!blocked && performance.now() < until)
                request({
                  kind: 'mutation',
                  request: {
                    action: 'db reconcile',
                    handle: copy.handle,
                    generation: copy.generation,
                    revision: copy.revision,
                  },
                });
            }}
          >
            Review ticket recovery
          </Button>
        ) : (
          <p>Ask the terminal owner to review database recovery.</p>
        )}
      </section>
    );
  }
  if (!readable)
    return <p>Choose a verified, running copy without local changes or pending recovery.</p>;
  if (editing && copy.editDatabase)
    return (
      <EditReview
        {...{ project, copy, blocked, until, request, protectEditor }}
        close={() => {
          change(false);
          requestAnimationFrame(() => editButton.current?.focus());
        }}
      />
    );
  const submit = () => {
    if (!query || performance.now() >= until || blocked) return;
    request({
      kind: 'database',
      request: {
        action: 'db query',
        handle: copy.handle,
        generation: copy.generation,
        revision: copy.revision,
        query,
        pageFrom: null,
      },
    });
  };
  function insert(word: string) {
    const el = input.current;
    if (!el || sql === null) return;
    const pos = el.selectionStart;
    const text = sql.slice(0, pos) + word + sql.slice(el.selectionEnd);
    if (text.length > 384) return;
    edit(text);
    el.focus();
    const end = pos + word.length;
    requestAnimationFrame(() => {
      if (input.current === el) el.setSelectionRange(end, end);
    });
  }
  return (
    <div className="db-query">
      <div className="db-title">
        <h3>Read query</h3>
        <button type="button" className="jump" onClick={() => readReview.current?.focus()}>
          Jump to review ↓
        </button>

        <span>Read-only · PostgreSQL 17</span>
      </div>
      {copy.lastEdit && (
        <p>
          Latest {copy.lastEdit.kind} · {copy.lastEdit.outcome} · Revision {copy.lastEdit.revision}.
          Verification cleared.
        </p>
      )}
      <div className="fact-format" role="group" aria-label="Query editor">
        <button
          type="button"
          aria-pressed={sql === null}
          onClick={() => {
            if (query) set(query);
            edit(null);
          }}
        >
          Visual builder
        </button>
        <button
          type="button"
          aria-pressed={sql !== null}
          disabled={!query && sql === null}
          onClick={() => {
            if (query && sql === null) edit(statement(query));
          }}
        >
          Read-only SQL
        </button>
      </div>
      <div className="db-studio">
        <div>
          {sql === null ? (
            <div className="db-builder">
              <label>
                <span>Table</span>
                <select
                  value={draft.table}
                  onChange={(e) => set(defaults(e.currentTarget.value as Table))}
                >
                  {available.map((t) => (
                    <option key={t} value={t}>
                      {schema}.{t}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <span>Fields</span>
                <div role="group" aria-label="Selected fields" className="db-fields">
                  {columns[draft.table].map((field) => (
                    <label key={field}>
                      <input
                        type="checkbox"
                        checked={draft.fields.includes(field)}
                        onChange={(e) => {
                          const fields = e.currentTarget.checked
                            ? [...draft.fields, field]
                            : draft.fields.filter((f) => f !== field);
                          set({
                            ...draft,
                            fields,
                            filter:
                              draft.filter && fields.includes(draft.filter.field)
                                ? draft.filter
                                : null,
                          });
                        }}
                      />
                      <code>{field}</code>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <span>Filter</span>
                <div className="db-filter">
                  <select
                    aria-label="Filter field"
                    value={draft.filter?.field ?? ''}
                    onChange={(e) => {
                      const field = e.currentTarget.value as Field;
                      set({ ...draft, filter: field ? { field, equals: '' } : null });
                    }}
                  >
                    <option value="">All rows</option>
                    {draft.fields.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                  {draft.filter && (
                    <>
                      <span>=</span>
                      <input
                        aria-label="Match exactly"
                        autoComplete="off"
                        spellCheck={false}
                        autoCapitalize="off"
                        maxLength={48}
                        value={draft.filter.equals}
                        placeholder={draft.filter.field === 'status' ? 'status' : 'integer'}
                        onChange={(e) => {
                          if (draft.filter)
                            set({
                              ...draft,
                              filter: { field: draft.filter.field, equals: e.currentTarget.value },
                            });
                        }}
                      />
                    </>
                  )}
                </div>
              </div>
              <label>
                <span>Stable order</span>
                <select
                  value={draft.direction}
                  onChange={(e) =>
                    set({ ...draft, direction: e.currentTarget.value as Query['direction'] })
                  }
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </label>
              <label>
                <span>Page size</span>
                <select
                  value={draft.limit}
                  onChange={(e) => set({ ...draft, limit: Number(e.currentTarget.value) })}
                >
                  {Array.from({ length: 20 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} {i ? 'records' : 'record'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : (
            <>
              <textarea
                ref={input}
                aria-label="Read-only SQL"
                autoCapitalize="off"
                spellCheck={false}
                autoComplete="off"
                maxLength={384}
                rows={6}
                value={sql}
                onChange={(e) => edit(e.currentTarget.value)}
              />
              <div className="db-suggest" role="group" aria-label="Insert table or field">
                {[...available, ...columns[table]].map((name) => (
                  <button type="button" key={name} onClick={() => insert(name)}>
                    {name}
                  </button>
                ))}
              </div>
              <p>
                One SELECT with optional equality, ORDER BY stable_key and LIMIT 1–20. Use single
                quotes for status. Only the checked selection goes to the host.
              </p>
              <button className="db-reset" type="button" onClick={() => edit(statement(draft))}>
                Restore builder selection
              </button>
            </>
          )}
          {!query && (
            <p role="status">
              {sql !== null
                ? 'Unsupported query. Switching to the builder discards invalid text.'
                : !draft.fields.length
                  ? 'Select at least one field.'
                  : draft.filter?.field === 'status'
                    ? 'Enter a lowercase status token.'
                    : 'Enter a whole number in the PostgreSQL integer range.'}
            </p>
          )}
        </div>
        <aside>
          <h4>
            <Glyph name="environments" /> Read scope
          </h4>
          <dl className="bench-delta">
            <div>
              <dt>Copy</dt>
              <dd>{copy.number}</dd>
            </div>
            <div>
              <dt>Generation</dt>
              <dd>{copy.generation}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{copy.revision}</dd>
            </div>
            <div>
              <dt>Fields</dt>
              <dd>{query?.fields.length ?? 0} selected</dd>
            </div>
            <div>
              <dt>Query history</dt>
              <dd>Off</dd>
            </div>
          </dl>
          <details>
            <summary>Sample schema</summary>
            {available.map((t) => (
              <details key={t}>
                <summary>
                  <code>
                    {schema}.{t}
                  </code>
                </summary>
                <ul>
                  {columns[t].map((f) => (
                    <li key={f}>
                      <code>{f}</code> · {f === 'status' ? 'text' : 'integer'}
                    </li>
                  ))}
                </ul>
                <p>{relations[t]}</p>
              </details>
            ))}
          </details>
        </aside>
      </div>
      <details className="db-link">
        <summary>Review copy or export</summary>
        <p>
          Choose one non-key field and a row limit of 1. To review an encrypted export the terminal
          must have selected field mode, a public recipient and a fresh destination before pairing.
        </p>
        <p>
          Keys, filters, neighbouring values and clipboard access are excluded. A read never
          approves an export.
        </p>
      </details>
      <div
        className="restore-footer"
        ref={readReview}
        tabIndex={-1}
        role="group"
        aria-label="Read review"
      >
        <p>
          The host checks live services and reads all approved sample tables locally. Only the
          selected page reaches this tab.
        </p>
        <Button className="action" isDisabled={!query || blocked} onPress={submit}>
          Review read
        </Button>
      </div>
      {copy.editDatabase && (
        <section className="db-write" aria-label="Working copy edits">
          <p>Working copy only. Each edit needs separate terminal approval.</p>
          <button
            type="button"
            className="db-reset"
            disabled={blocked}
            ref={editButton}
            onClick={() => change(true)}
          >
            Temporary edit
          </button>
        </section>
      )}
    </div>
  );
}

export function ComparisonGrid({
  result,
}: {
  result: NonNullable<Wire['ComparisonResult']['detail']>;
}) {
  const [index, select] = useState(0),
    [all, toggle] = useState(false);
  const pair = result.records[index];
  const type = !pair
    ? ''
    : !pair.before
      ? 'Added'
      : !pair.after
        ? 'Removed'
        : pair.before.some((x, i) => x !== pair.after?.[i])
          ? 'Changed'
          : 'Unchanged';
  const changed = result.fields.filter((_, i) => pair?.before?.[i] !== pair?.after?.[i]).length;
  const pages = Math.max(1, Math.ceil(result.total / 20));
  return (
    <section className="db-page" aria-label="Record comparison">
      <div className="db-title">
        <h4>{result.table}</h4>
        <span>
          {result.changesOnly ? 'Changes' : 'All rows'} · Page {result.page} of {pages}
        </span>
      </div>
      {pair ? (
        <>
          <div className="db-step">
            <button type="button" disabled={index === 0} onClick={() => select(index - 1)}>
              Previous
            </button>
            <span aria-live="polite">
              {type} · {20 * (result.page - 1) + index + 1} of {result.total}
            </span>
            <button
              type="button"
              disabled={index + 1 === result.records.length}
              onClick={() => select(index + 1)}
            >
              Next
            </button>
          </div>
          {type === 'Changed' && changed < result.fields.length && (
            <label className="confirm-loss">
              <input
                type="checkbox"
                checked={all}
                onChange={(e) => toggle(e.currentTarget.checked)}
              />{' '}
              Show unchanged fields
            </label>
          )}
          <table className="db-compare">
            <caption>
              {changed} of {result.fields.length} fields differ
            </caption>
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Source</th>
                <th scope="col">Comparison</th>
              </tr>
            </thead>
            <tbody>
              {result.fields.map((f, i) => {
                const different = pair.before?.[i] !== pair.after?.[i];
                if (!all && type === 'Changed' && !different) return null;
                return (
                  <tr key={f} data-changed={different}>
                    <th scope="row">
                      <code>{f}</code>
                      {different && <span> · {type}</span>}
                    </th>
                    <td>{pair.before?.[i] ?? 'Absent'}</td>
                    <td>{pair.after?.[i] ?? 'Absent'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>Matched by the full key in the same schema. A missing row appears as absent.</p>
        </>
      ) : (
        <p>No records in this selection.</p>
      )}
      {pages > 1 && (
        <p>
          Review another page in Environments → Checkpoints. Each page requires its own approval.
        </p>
      )}
    </section>
  );
}

export function QueryGrid({
  page,
  clear,
  next,
  busy,
}: {
  page: Wire['DatabasePage'];
  clear: () => void;
  next: (request: Request) => void;
  busy: boolean;
}) {
  const { query, at, offset, rows, total, operation, handle, generation, revision } = page;
  const [selected, select] = useState(0);
  const [pin, stick] = useState<Field>();
  const [json, format] = useState(false);
  const body = useRef<HTMLTableSectionElement>(null);
  const fields = pin ? [pin, ...query.fields.filter((f) => f !== pin)] : query.fields;
  const row = rows[selected];
  const linked = row ? related(page.project, query, row) : null;
  function move(index: number) {
    const to = Math.max(0, Math.min(rows.length - 1, index));
    select(to);
    body.current?.rows[to]?.querySelector('button')?.focus();
  }
  const end = offset + rows.length;
  return (
    <div
      className="db-page fact-values"
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="db-title">
        <h4>
          <code>{query.table}</code>
        </h4>
        <span>
          Read-only · {rows.length ? offset + 1 : 0}–{end} of {total}
        </span>
      </div>
      <p>
        Generation {generation} · Revision {revision} ·{' '}
        <time dateTime={new Date(at).toISOString()}>
          {new Date(at).toISOString().slice(11, 19)} UTC
        </time>
      </p>
      <p>
        Stable key {query.direction === 'asc' ? 'ascending' : 'descending'}
        {query.filter ? ' · ' + query.filter.field + ' = ' + query.filter.equals : ''}
      </p>
      {row ? (
        <>
          <div className="db-grid" role="region" aria-label="Selected columns" tabIndex={0}>
            <table>
              <caption className="sr-only">
                Record page. Choose a row number or use the up and down arrows. Choose a column
                heading to pin it.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  {fields.map((field) => (
                    <th scope="col" key={field} data-pinned={pin === field}>
                      <button
                        type="button"
                        aria-pressed={pin === field}
                        aria-label={'Pin ' + field}
                        onClick={() => stick(pin === field ? undefined : field)}
                      >
                        {field}
                        {pin === field ? ' · Pinned' : ''}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody ref={body}>
                {rows.map((values, n) => (
                  <tr key={offset + n} data-active={selected === n}>
                    <th scope="row">
                      <button
                        type="button"
                        aria-pressed={n === selected}
                        tabIndex={n === selected ? 0 : -1}
                        aria-label={'Inspect row ' + (offset + n + 1)}
                        onClick={() => select(n)}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'ArrowUp' ||
                            e.key === 'ArrowDown' ||
                            e.key === 'Home' ||
                            e.key === 'End'
                          ) {
                            e.preventDefault();
                            move(
                              e.key === 'Home'
                                ? 0
                                : e.key === 'End'
                                  ? rows.length - 1
                                  : e.key === 'ArrowDown'
                                    ? n + 1
                                    : n - 1,
                            );
                          }
                        }}
                      >
                        {offset + n + 1}
                      </button>
                    </th>
                    {fields.map((f) => (
                      <td key={f} data-pinned={pin === f}>
                        {values[query.fields.indexOf(f)]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="db-step">
            <button type="button" disabled={!selected} onClick={() => select(selected - 1)}>
              Previous
            </button>
            <span aria-live="polite">
              Row {offset + selected + 1} of {total}
            </span>
            <button
              type="button"
              disabled={selected === rows.length - 1}
              onClick={() => select(selected + 1)}
            >
              Next
            </button>
          </div>
          <div className="fact-format" role="group" aria-label="Inspect row">
            <button type="button" aria-pressed={!json} onClick={() => format(false)}>
              Fields
            </button>
            <button type="button" aria-pressed={json} onClick={() => format(true)}>
              JSON
            </button>
          </div>
          {json ? (
            <pre>
              <code>
                {JSON.stringify(
                  Object.fromEntries(
                    query.fields.map((k, i) => [k, k === 'status' ? row[i] : Number(row[i])]),
                  ),
                  null,
                  2,
                )}
              </code>
            </pre>
          ) : (
            <dl className="receipt-fields">
              {fields.map((field) => (
                <div key={field}>
                  <dt>
                    <code>{field}</code>
                  </dt>
                  <dd>{row[query.fields.indexOf(field)]}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      ) : (
        <p>No rows match this selection.</p>
      )}
      {row && (
        <details key={selected} className="db-link">
          <summary>Related records</summary>
          <p>{relations[query.table]}</p>
          {linked ? (
            <>
              <p>
                Match this visible SKU in <code>{linked.table}</code>. The service will check the
                copy and revision again. This clears the current page.
              </p>
              <code>{statement(linked)}</code>
              <div className="db-step">
                <Button
                  className="quiet-action"
                  isDisabled={busy}
                  onPress={() =>
                    next({
                      action: 'db query',
                      handle,
                      generation,
                      revision,
                      query: linked,
                      pageFrom: null,
                    })
                  }
                >
                  Review related {linked.table}
                </Button>
              </div>
            </>
          ) : (
            <p>
              {(query.table === 'inventory' || query.table === 'reservations') &&
              !query.fields.includes('sku')
                ? 'Include SKU in an approved read to follow the inventory relationship.'
                : 'No eligible link for these fields. Hidden keys cannot be used for navigation.'}
            </p>
          )}
        </details>
      )}
      {page.review && row && (
        <details className="db-link">
          <summary>Review encrypted field export</summary>
          <dl className="receipt-fields">
            <div>
              <dt>Selected record</dt>
              <dd>
                Row {offset + 1} · {query.table}
              </dd>
            </div>
            <div>
              <dt>Selected field</dt>
              <dd>{query.fields[0]}</dd>
            </div>
            <div>
              <dt>Value</dt>
              <dd>{row[0]}</dd>
            </div>
          </dl>
          <p>
            Only this table name, field name and observed value are included in the signed report.
            Keys and clipboard access are excluded.
          </p>
          <p>
            Within one minute, type the following in the paired terminal. This closes pairing.
            Review the exact value, public recipient and protected file separately before approving.
          </p>
          <code>review field {page.review} --apply</code>
          <p>The reference expires on a new operation or session end. No file has been sent.</p>
        </details>
      )}
      <p>
        Temporary snapshot. Leaving this receipt clears the page. Each new page needs its own
        approval.
      </p>
      <div className="db-step">
        <Button className="quiet-action" onPress={clear}>
          Clear page
        </Button>
        {offset > 0 && (
          <Button
            className="quiet-action"
            isDisabled={busy}
            onPress={() =>
              next({
                action: 'db query',
                handle,
                generation,
                revision,
                query,
                pageFrom: { operation, move: 'previous' },
              })
            }
          >
            Review previous page
          </Button>
        )}
        {end < total && (
          <Button
            className="action"
            isDisabled={busy}
            onPress={() =>
              next({
                action: 'db query',
                handle,
                generation,
                revision,
                query,
                pageFrom: { operation, move: 'next' },
              })
            }
          >
            Review next page
          </Button>
        )}
      </div>
    </div>
  );
}
