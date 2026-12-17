import { accepts, descriptor, type Wire } from '@freezeci/contracts/descriptor';
import { useEffect, useRef, useState } from 'react';
import { Button, Glyph } from '@freezeci/ui';
import { Investigation } from './investigation';
import { Attempts } from './attempts';
import { Refused } from './client';
import type { Session } from './session';

type Request = Wire['InvestigationSearch'];
type Page = Wire['Investigations'];
const initial: Request = {
  repository: null,
  branch: null,
  revision: null,
  pullRequest: null,
  run: null,
  test: null,
  term: null,
  trust: null,
  completeness: null,
  availability: null,
  pinned: null,
  status: 'failed',
  retention: null,
  from: null,
  through: null,
  limit: 50,
  cursor: null,
};
const fields = {
  repository: 'Repository ID',
  branch: 'Branch',
  revision: 'Commit',
  pullRequest: 'Pull request',
  run: 'Run ID',
  test: 'Test name',
  from: 'From (UTC)',
  through: 'Through (UTC)',
  status: 'Outcome',
  trust: 'Manifest',
  completeness: 'Capture',
  availability: 'Availability',
  retention: 'Retention',
  pinned: 'Pin status',
  term: 'Search',
} as const;
type Key = keyof typeof fields;
const choices = {
  status: ['failed', 'passed', 'skipped', 'interrupted', 'timedOut', 'unknown'],
  availability: ['original', 'full', 'database-only', 'unavailable'],
  trust: ['verified', 'unverified'],
  completeness: ['complete', 'partial', 'failed'],
  pinned: ['true', 'false'],
  retention: ['pinned', 'review', 'retained'],
} as const;
const names: Record<string, string> = {
  true: 'Pinned',
  false: 'Unpinned',
  review: 'Due for review',
  timedOut: 'Timed out',
  'database-only': 'Database only',
  verified: 'Signature verified',
};
function show(value: string) {
  return names[value] ?? value.slice(0, 1).toUpperCase() + value.slice(1);
}
function date(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}
const keys = Object.keys(fields) as Key[];
type Draft = Record<Key, string>;
function draftOf(source: Request): Draft {
  return Object.fromEntries(
    keys.map((k) => {
      const v = source[k];
      return [k, v === null ? '' : k === 'from' || k === 'through' ? date(Number(v)) : String(v)];
    }),
  ) as Draft;
}
function parse(fields: Draft, limit: number) {
  const value: Request = { ...initial, status: null, limit };
  for (const key of keys) {
    const term = fields[key].trim();
    if (!term) continue;
    if (key === 'through' || key === 'from') {
      const stamp = Date.parse(term + 'T00:00:00.000Z');
      if (stamp > 253402214400000 || !Number.isFinite(stamp) || date(stamp) !== term || stamp < 0)
        return null;
      value[key] = stamp + (key === 'through' ? 86399999 : 0);
    } else if (key === 'pullRequest') {
      if (!/^[1-9][0-9]*$/.test(term) || !Number.isSafeInteger(Number(term))) return null;
      value[key] = Number(term);
    } else if (key === 'pinned') value.pinned = term === 'true';
    else Object.assign(value, { [key]: term });
  }
  if (!accepts(descriptor.schemas.InvestigationSearch, value)) return null;
  return value.from !== null && value.through !== null && value.from > value.through ? null : value;
}

export function Investigations({ api }: { api: Session }) {
  const [detail, open] = useState<string>();
  const refreshed = useRef(0);
  const savedAnchor = useRef<HTMLElement | null>(null);
  const via = useRef<string | undefined>(undefined);
  function onOpen(id: string, source?: string) {
    via.current = source;
    if (!detail)
      savedAnchor.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open(id);
  }
  function back() {
    if (performance.now() - refreshed.current >= 19500) {
      refreshed.current = 0;
      results(undefined);
      moved.current = true;
    }
    open(undefined);
    requestAnimationFrame(() => {
      if (savedAnchor.current?.isConnected) savedAnchor.current.focus();
      else resultTitle.current?.focus();
      savedAnchor.current = null;
    });
  }
  const [values, edit] = useState(() => draftOf(initial));
  const [query, apply] = useState<Request>(initial);
  const [page, results] = useState<Page>();
  const [error, explain] = useState('');
  const [invalid, notify] = useState('');
  const [filters, expand] = useState(false);
  const [grouped, group] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const resultTitle = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const trail = useRef<(string | null)[]>([]);
  useEffect(() => {
    if (detail) return;
    let live = true,
      recurring: ReturnType<typeof setTimeout>,
      limit: ReturnType<typeof setTimeout>;
    if (refreshed.current > 0)
      limit = setTimeout(
        () => refuse(new Refused(409)),
        Math.max(0, refreshed.current + 19500 - performance.now()),
      );
    function refuse(err: unknown) {
      if (!live) return;
      live = false;
      clearTimeout(recurring);
      clearTimeout(limit);
      refreshed.current = 0;
      results(undefined);
      explain(
        err instanceof Refused && err.status === 409
          ? 'History changed or the page expired. Restart with the same filters.'
          : err instanceof Refused && err.status === 404
            ? 'Project history is unavailable. Check the project selected in your terminal.'
            : 'Unable to load this page. Check the local service and try again.',
      );
    }
    async function refresh() {
      if (!live) return;
      try {
        const started = performance.now();
        const response = await api.access().search(query);
        if (!live) return;
        clearTimeout(limit);
        refreshed.current = started;
        results(response);
        limit = setTimeout(
          () => refuse(new Refused(409)),
          Math.max(0, 19500 - (performance.now() - started)),
        );
        recurring = setTimeout(() => {
          void refresh();
        }, 13500);
      } catch (err) {
        refuse(err);
      }
    }
    void Promise.resolve().then(refresh);
    return () => {
      live = false;
      clearTimeout(limit);
      clearTimeout(recurring);
    };
  }, [api, query, detail]);
  useEffect(() => {
    if (moved.current && (page || error)) {
      moved.current = false;
      resultTitle.current?.focus();
    }
  }, [page, error]);
  function load(next: Request) {
    moved.current = true;
    results(undefined);
    explain('');
    notify('');
    refreshed.current = 0;
    apply(next);
  }
  function search(next: Request) {
    trail.current = [];
    const clean = { ...next, cursor: null };
    edit(draftOf(clean));
    load(clean);
  }
  function closeFilters() {
    expand(false);
    filterButton.current?.focus();
  }
  const active = keys.filter((key) => query[key] !== null);
  const criteria = draftOf(query);
  function update(k: Key, v: string) {
    edit({ ...values, [k]: v });
    notify('');
  }
  return (
    <>
      {detail && (
        <Investigation
          key={detail}
          api={api}
          attempt={detail}
          source={via.current}
          items={page?.items ?? []}
          onBack={back}
          onOpen={onOpen}
        />
      )}
      <section hidden={!!detail} className="discovery" aria-labelledby="history-title">
        <div className="record-line">
          <h1 tabIndex={-1} id="history-title">
            Investigations
          </h1>
          <button type="button" className="jump" onClick={() => search(query)}>
            Refresh history
          </button>
        </div>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const next = parse(values, query.limit);
            if (!next) {
              notify(
                'Check the IDs, dates and search text. Use letters, numbers, periods, dashes or underscores.',
              );
              return;
            }
            search(next);
            expand(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && filters) {
              e.preventDefault();
              closeFilters();
            }
          }}
        >
          <div className="history-tools">
            <label className="history-query">
              <Glyph name="search" />
              <input
                type="search"
                aria-label="Search investigations"
                placeholder="Find by test, PR, branch, run or commit"
                maxLength={96}
                value={values.term}
                onChange={(e) => update('term', e.currentTarget.value)}
                spellCheck={false}
              />
            </label>
            <button type="submit" className="quiet-action">
              Find
            </button>
            <button
              type="button"
              ref={filterButton}
              aria-expanded={filters}
              aria-controls="history-filters"
              className="quiet-action"
              onClick={() => expand(!filters)}
            >
              Filters
            </button>
            <button
              type="button"
              aria-pressed={query.pinned === true}
              className="quiet-action"
              onClick={() => search({ ...query, pinned: query.pinned === true ? null : true })}
            >
              <Glyph name="pin" />
              Pinned
            </button>
            <button
              type="button"
              aria-pressed={grouped}
              className="quiet-action"
              onClick={() => group(!grouped)}
            >
              Group by PR
            </button>
          </div>
          <div className="history-chips">
            {active.map((k) => (
              <button
                key={k}
                type="button"
                aria-label={'Remove ' + fields[k] + ' filter'}
                onClick={() => search({ ...query, [k]: null })}
              >
                {fields[k]} · {k in choices ? show(criteria[k]) : criteria[k]}
                <Glyph name="cancel" />
              </button>
            ))}
            {active.length > 0 && (
              <button
                type="button"
                className="jump"
                onClick={() => search({ ...initial, status: null })}
              >
                Clear all
              </button>
            )}
          </div>
          <div className="history-grid" data-filters={filters}>
            <aside hidden={!filters} id="history-filters" aria-label="Filter results">
              {keys
                .filter((k) => k !== 'term')
                .map((k) => (
                  <label key={k}>
                    {fields[k]}
                    {k in choices ? (
                      <select value={values[k]} onChange={(e) => update(k, e.currentTarget.value)}>
                        <option value="">Any</option>
                        {choices[k as keyof typeof choices].map((option) => (
                          <option key={option} value={option}>
                            {show(option)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={values[k]}
                        disabled={!filters}
                        type={k === 'from' || k === 'through' ? 'date' : 'text'}
                        maxLength={96}
                        spellCheck={false}
                        placeholder={
                          k === 'revision'
                            ? '40 lowercase hex digits'
                            : k === 'repository'
                              ? 'Numeric ID'
                              : undefined
                        }
                        onChange={(e) => update(k, e.currentTarget.value)}
                      />
                    )}
                  </label>
                ))}
              <div className="history-tools">
                <Button type="submit" className="action">
                  Apply filters
                </Button>
                <button type="button" className="jump" onClick={closeFilters}>
                  Close
                </button>
              </div>
            </aside>
            <div className="history-list">
              {invalid && <p role="alert">{invalid}</p>}
              <div className="record-line">
                <h2 tabIndex={-1} ref={resultTitle} aria-live="polite">
                  {error
                    ? 'History unavailable'
                    : !page
                      ? 'Loading attempts…'
                      : page.items.length
                        ? page.items.length +
                          ' ' +
                          (page.items.length === 1 ? 'attempt' : 'attempts') +
                          ' on this page'
                        : active.length
                          ? 'No matching attempts'
                          : 'No recorded attempts'}
                </h2>
                <span>Newest first · UTC</span>
              </div>
              {error && (
                <>
                  <p role="alert">{error}</p>
                  <button type="button" className="jump" onClick={() => search(query)}>
                    Restart search
                  </button>
                </>
              )}
              {page && page.items.length === 0 && (
                <p>
                  {active.length
                    ? 'Remove a filter or clear the search to see all recorded attempts.'
                    : 'Record an approved capture in the terminal, then refresh history.'}
                </p>
              )}
              {page && page.items.length > 0 && (
                <>
                  <Attempts items={page.items} grouped={grouped} onOpen={onOpen} />
                  <footer className="record-line">
                    <button
                      type="button"
                      className="jump"
                      disabled={!trail.current.length}
                      onClick={() => load({ ...query, cursor: trail.current.pop() ?? null })}
                    >
                      Previous page
                    </button>
                    {page.next ? (
                      <button
                        type="button"
                        className="jump"
                        onClick={() => {
                          trail.current.push(query.cursor);
                          load({ ...query, cursor: page.next });
                        }}
                      >
                        Next page
                      </button>
                    ) : (
                      <span>End of results</span>
                    )}
                  </footer>
                </>
              )}
            </div>
          </div>
        </form>
      </section>
    </>
  );
}
