'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, FilterBar, Glyph, Notice, ProductMark } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import { trusted } from './client';
import { session, type Session, type View } from './session';

import { Welcome } from './welcome';
import { Dashboard } from './dashboard';

const themes = ['System', 'Carbon', 'Frost'] as const;
const records = {
  organize: 'Saved project items',
  pin: 'Pin request',
  cancel: 'Cancellation',
  reconcile: 'Reconciliation',
};
const titles = {
  organize: 'Change saved project items',
  pin: 'Pin capture',
  cancel: 'Cancel queued pin',
  reconcile: 'Reconcile record',
};
const outcomes = {
  complete: 'Complete',
  queued: 'Queued',
  started: 'Started',
  uncertain: 'Outcome unconfirmed',
  failed: 'Failed',
  abandoned: 'No effect recorded',
  cancelled: 'Cancelled',
  denied: 'Declined',
  expired: 'Decision expired',
};
const reasons = {
  ready: 'Keep this capture locally with a new pin. Approve in the terminal.',
  pinned: 'This capture is pinned. The original stays in your local library.',
  pending: 'A pin is already in progress. Select its record to check progress.',
  setup: 'Choose a source to start.',
  hold: 'An unresolved operation is blocking new pins. Inspect the record or use the terminal.',
};
function Outcome({
  row,
  busy,
  plan,
  uniquePrefix,
}: {
  row: Wire['Status'];
  busy: boolean;
  plan: () => void;
  uniquePrefix: boolean;
}) {
  return (
    <section className="focus-record" aria-label="Selected operation">
      <div className="detail-label">
        <Glyph name="receipt" />
        {row.receipt ? 'Local receipt' : 'Operation detail'}{' '}
        {uniquePrefix && <span className="short-id">{row.operation.slice(0, 8)}…</span>}
      </div>
      <div className="record-line">
        <span className="index">{records[row.action]}</span>
        <h2>{outcomes[row.state]}</h2>
      </div>
      {row.receipt ? (
        <>
          <div className="receipt-result" data-state={row.receipt.result}>
            <Glyph name={row.receipt.result === 'complete' ? 'check' : 'cancel'} />
            {row.receipt.result} · exit {row.receipt.exit}
            {row.receipt.reason !== 'none' && ' · Reason code: ' + row.receipt.reason}
          </div>
          <p className="receipt-note">
            <Glyph name="info" />
            {row.action === 'organize'
              ? row.state === 'expired'
                ? 'This review expired or the saved items changed. No change applied. Reopen Investigations for a fresh review.'
                : 'Reopen Investigations to check the current saved items.'
              : 'Recorded result. Refresh activity to check the capture now.'}
          </p>
        </>
      ) : (
        <p>
          {row.cancellable
            ? 'Waiting to start. Cancellation needs a separate terminal decision.'
            : row.recoverable
              ? 'The signed record is available for reconciliation. This will never repeat the pin.'
              : row.state === 'queued' || row.state === 'started' || row.state === 'uncertain'
                ? 'Waiting for a verified outcome. Do not submit again.'
                : 'No receipt is available for this record.'}
        </p>
      )}
      <dl className="receipt-fields">
        <div>
          <dt>{row.receipt?.id === row.operation ? 'Operation and receipt ID' : 'Operation ID'}</dt>
          <dd>
            <code className={row.receipt?.id === row.operation ? 'receipt-id' : undefined}>
              {row.operation}
            </code>
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>
            <time dateTime={new Date(row.created).toISOString()}>
              {new Date(row.created).toISOString().replace('T', ' ').slice(0, 19)} UTC
            </time>
          </dd>
        </div>
        {row.subject && (
          <div>
            <dt>For operation</dt>
            <dd>
              <code>{row.subject}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>Terminal decision</dt>
          <dd>Decision unavailable</dd>
        </div>
        {row.receipt && row.receipt.id !== row.operation && (
          <div>
            <dt>Receipt ID</dt>
            <dd>
              <code className="receipt-id">{row.receipt.id}</code>
            </dd>
          </div>
        )}
      </dl>
      {(row.cancellable || row.recoverable) && (
        <Button className="quiet-action" isDisabled={busy} onPress={plan}>
          {row.cancellable ? 'Review cancellation' : 'Review reconciliation'}
        </Button>
      )}
    </section>
  );
}

function Activity({ view, api, split }: { view: View; api: Session; split: number }) {
  const { page, working, selected, plan } = view;
  const busy =
    !!view.unresolved || working || plan?.decision === 'waiting' || plan?.decision === 'approved';
  const [expanded, expand] = useState<string>();
  const [width, resize] = useState<number>();
  const [adjusting, adjust] = useState(false);
  const focusButton = useRef<HTMLButtonElement>(null);
  const adjustButton = useRef<HTMLButtonElement>(null);
  const solo = !!selected && expanded === selected.operation;
  const history = useRef<HTMLElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const [search, find] = useState('');
  const [filter, limit] = useState('All outcomes');
  const [filters, openFilters] = useState(false);
  const shown = page.items.filter(
    (item) =>
      (filter === 'All outcomes' || filter === outcomes[item.state]) &&
      [records[item.action], titles[item.action], item.operation, outcomes[item.state]].some(
        (field) => field.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  const position = selected ? shown.findIndex((item) => item.operation === selected.operation) : -1;
  const outsideFilter = !!selected && position < 0;
  function backToRecords() {
    const current = history.current?.querySelector<HTMLButtonElement>(
      'li button[aria-current]:enabled',
    );
    (current ?? filterButton.current)?.focus();
  }
  function moveSelection(offset: -1 | 1) {
    const target = shown[position + offset];
    if (!busy && position >= 0 && target) void api.select(target.operation);
  }
  function reset() {
    find('');
    limit('All outcomes');
  }
  function clearFilters() {
    reset();
    history.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }
  useLayoutEffect(() => {
    if (filters) history.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  }, [filters]);
  const operationIds = new Set(page.items.map((item) => item.operation));
  if (selected) operationIds.add(selected.operation);
  const prefixes = Array.from(operationIds, (id) => id.slice(0, 8));
  const collisions = new Set(prefixes.filter((id, i) => prefixes.indexOf(id) !== i));
  const feedback = useRef<HTMLParagraphElement>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = row.current;
    if (!panel || solo || !window.ResizeObserver) return;
    // Keep a long history in reach without trapping a tall receipt in an
    // inner scroll area. A stacked view always uses normal document flow.
    function fit() {
      if (!panel) return;
      const gap = parseFloat(getComputedStyle(panel).scrollMarginTop);
      const available = document.documentElement.clientHeight - 2 * gap;
      panel.toggleAttribute('data-fits', panel.getBoundingClientRect().height <= available);
    }
    const observer = new ResizeObserver(fit);
    observer.observe(panel);
    window.addEventListener('resize', fit);
    fit();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', fit);
      panel.removeAttribute('data-fits');
    };
  }, [selected?.operation, solo]);
  useLayoutEffect(() => {
    if (plan?.plan) focus.current?.focus();
  }, [plan?.plan]);
  useLayoutEffect(() => {
    if (!selected?.operation || !row.current) return;
    const receipt = row.current;
    receipt.focus({ preventScroll: true });
    const rect = receipt.getBoundingClientRect();
    if (rect.top < 8 || rect.bottom > window.innerHeight - 8)
      receipt.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [selected?.operation]);
  useLayoutEffect(() => {
    if (!working && document.activeElement === document.body) feedback.current?.focus();
  }, [working, view.epoch, plan?.decision, selected?.state]);
  return (
    <>
      <div className="record-line activity-title">
        <h1 tabIndex={-1}>Capture activity</h1>
        <div className="action-rail">
          {view.reason === 'ready' && (
            <Button
              className="action"
              onPress={() => {
                void api.plan(null);
              }}
              isDisabled={busy}
            >
              <Glyph name="pin" /> New pin request
            </Button>
          )}
          <Button
            className="quiet-action"
            onPress={() => {
              reset();
              expand(undefined);
              adjust(false);
              void api.refresh();
            }}
            isDisabled={busy}
          >
            <Glyph name="reconcile" />{' '}
            <span>
              Refresh<span className="refresh-scope"> activity</span>
            </span>
          </Button>
        </div>
      </div>
      <p>{reasons[view.reason]}</p>
      {view.unresolved && (
        <div className="decision">
          <p>
            Pending outcome <code>{view.unresolved}</code>
          </p>
          <Button
            isDisabled={working}
            className="quiet-action"
            onPress={() => {
              void api.checkOutcome();
            }}
          >
            Check outcome
          </Button>
        </div>
      )}
      {plan && (
        <section className="decision" aria-label="Terminal decision">
          <div>
            <h2 tabIndex={-1} ref={focus}>
              {titles[plan.action]}
            </h2>
            <p>
              Reference <strong className="ref">{plan.reference}</strong>
            </p>
            <p className="identifier">New operation · {plan.operation}</p>
            {plan.subject && <p className="identifier">Affects operation · {plan.subject}</p>}
          </div>
          <div>
            {plan.decision === 'waiting' ? (
              <p>
                Check the target and effect in your trusted terminal. Decide there only if the
                reference matches.
              </p>
            ) : plan.decision === 'approved' ? (
              <Button
                className="action"
                isDisabled={working}
                onPress={() => {
                  void api.submit();
                }}
              >
                Submit approved{' '}
                {plan.action === 'organize'
                  ? 'change'
                  : plan.action === 'pin'
                    ? 'pin'
                    : plan.action === 'cancel'
                      ? 'cancellation'
                      : 'reconciliation'}
              </Button>
            ) : (
              <p>
                {plan.decision === 'denied'
                  ? 'Declined in the terminal.'
                  : plan.decision === 'consumed'
                    ? 'Approval consumed.'
                    : 'This approval is no longer active.'}
              </p>
            )}
            {busy && (
              <p>
                Valid until{' '}
                <time dateTime={new Date(plan.expires).toISOString()}>
                  {new Date(plan.expires).toISOString().slice(11, 19)} UTC
                </time>
              </p>
            )}
          </div>
        </section>
      )}
      <p
        className="feedback"
        data-notice={!!view.message || working}
        role="status"
        tabIndex={-1}
        ref={feedback}
      >
        {selected?.receipt && (
          <span className="sr-only">
            Selected record · {records[selected.action]} · {outcomes[selected.state]}.{' '}
          </span>
        )}
        {view.message || (working ? 'Checking the local service…' : '')}
      </p>
      {selected && (
        <div className="viewer-actions">
          <button
            type="button"
            className="jump"
            ref={focusButton}
            aria-pressed={solo}
            onClick={() => {
              expand(solo ? undefined : selected.operation);
              if (!solo) row.current?.focus();
              adjust(false);
            }}
          >
            {solo ? 'Show operation list' : 'Focus on details'}
          </button>
          {!solo && (
            <button
              type="button"
              className="jump resize-toggle"
              ref={adjustButton}
              aria-expanded={adjusting}
              onClick={() => adjust(!adjusting)}
            >
              Resize panes
            </button>
          )}
          {!solo && adjusting && (
            <div className="resize-choice">
              <label htmlFor="list-share">List width</label>
              <input
                id="list-share"
                aria-describedby="share-tip"
                type="range"
                min={25}
                max={75}
                value={width ?? split}
                aria-valuetext={(width ?? split) + ' percent'}
                onChange={(event) => resize(event.currentTarget.valueAsNumber)}
              />
              <span>{width ?? split}%</span>
              <button
                className="jump"
                type="button"
                onClick={() => {
                  resize(undefined);
                  adjust(false);
                  adjustButton.current?.focus();
                }}
              >
                Use saved layout
              </button>
              <span id="share-tip">This tab only. Narrow layouts stack the panes.</span>
            </div>
          )}
        </div>
      )}
      <div className="records" data-focus={solo} data-resize={width}>
        {selected ? (
          <div
            className="receipt"
            ref={row}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && solo) {
                expand(undefined);
                focusButton.current?.focus();
                return;
              }
              if (e.key === 'Escape') backToRecords();
            }}
          >
            {!solo && (
              <div className="receipt-pager" role="group" aria-label="Browse operation records">
                <button type="button" className="jump" onClick={backToRecords}>
                  {outsideFilter || busy ? 'Back to list' : 'Back to row'}
                </button>
                {position >= 0 && shown.length > 1 && (
                  <div>
                    <button
                      type="button"
                      className="jump"
                      disabled={busy || position === 0}
                      aria-label="Previous operation"
                      onClick={() => moveSelection(-1)}
                    >
                      <span aria-hidden="true">←</span>
                    </button>
                    <span>
                      {position + 1} of {shown.length}
                    </span>
                    <button
                      type="button"
                      className="jump"
                      disabled={busy || position === shown.length - 1}
                      aria-label="Next operation"
                      onClick={() => moveSelection(1)}
                    >
                      <span aria-hidden="true">→</span>
                    </button>
                  </div>
                )}
              </div>
            )}
            <Outcome
              key={selected.operation}
              row={selected}
              uniquePrefix={!collisions.has(selected.operation.slice(0, 8))}
              busy={busy}
              plan={() => {
                void api.plan(selected);
              }}
            />
          </div>
        ) : (
          <div className="receipt empty-receipt">
            <Glyph name="receipt" />
            <h2>Operation detail</h2>
            <p>
              {page.items.length
                ? 'Select an operation to inspect its status and any local receipt.'
                : 'When an operation is recorded, its details will appear here.'}
            </p>
          </div>
        )}
        <section className="activity" ref={history} aria-labelledby="records" hidden={solo}>
          <div className="record-line">
            <h2 id="records">Operation records</h2>
            <span aria-live="polite" aria-atomic="true">
              {shown.length} of {page.items.length} on page{page.next ? ' · more available' : ''}
            </span>
          </div>
          <button
            className="jump"
            type="button"
            ref={filterButton}
            aria-expanded={filters}
            onClick={() => {
              if (filters) reset();
              openFilters(!filters);
            }}
          >
            <Glyph name="search" />
            {filters ? 'Close filters' : 'Find an operation'}
          </button>
          {filters && (
            <FilterBar
              query={search}
              filter={filter}
              options={['All outcomes', ...Object.values(outcomes)]}
              onQuery={find}
              onFilter={limit}
            />
          )}
          {outsideFilter && filters && (
            <p className="outside-filter">
              The selected operation is outside these results. Its details remain open.
            </p>
          )}
          {!page.items.length ? (
            <Notice
              tone="info"
              art="empty"
              title="No records on this page."
              detail="Refresh to check for changes."
            />
          ) : !shown.length ? (
            <Notice
              tone="search"
              art="filtered"
              title="No matching operations on this page."
              detail="Try a different reference or clear your filters."
              action={{ label: 'Clear filters', run: clearFilters }}
            />
          ) : (
            <>
              {!selected && <p className="record-cue">Select a record for details.</p>}
              <div className="column-names" aria-hidden="true">
                <span>Operation</span>
                <span>Reference</span>
                <span>Outcome</span>
                <span>Created (UTC)</span>
              </div>
              <ol>
                {shown.map((item) => (
                  <li key={item.operation}>
                    <button
                      type="button"
                      disabled={busy}
                      aria-current={item.operation === selected?.operation ? 'true' : undefined}
                      onClick={() => {
                        void api.select(item.operation);
                      }}
                    >
                      <span className="operation-name">
                        <Glyph name={item.action === 'organize' ? 'receipt' : item.action} />
                        <span className="sr-only">View details for </span>
                        {records[item.action]}
                      </span>
                      <code
                        data-full={collisions.has(item.operation.slice(0, 8))}
                        title={item.operation}
                      >
                        {item.operation}
                      </code>
                      <time
                        title={'Created ' + new Date(item.created).toISOString()}
                        dateTime={new Date(item.created).toISOString()}
                      >
                        <span className="sr-only">
                          Created {new Date(item.created).toISOString().slice(0, 10)}{' '}
                        </span>
                        {new Date(item.created).toISOString().slice(11, 19)} UTC
                      </time>
                      <strong data-state={item.state}>
                        <Glyph
                          name={
                            item.state === 'complete'
                              ? 'check'
                              : item.state === 'failed' || item.state === 'denied'
                                ? 'cancel'
                                : 'clock'
                          }
                        />
                        {outcomes[item.state]}
                      </strong>
                    </button>
                  </li>
                ))}
              </ol>
            </>
          )}
          {page.next && (
            <Button
              className="quiet-action"
              isDisabled={busy}
              onPress={() => {
                reset();
                if (page.next) void api.refresh(page.next);
              }}
            >
              Older records
            </Button>
          )}
        </section>
      </div>
      <p className="footnote">
        Switching away clears this tab. Check activity after pairing again. Closing a tab does not
        cancel a started pin.
      </p>
    </>
  );
}

const invalidCode = 'Enter the terminal code (32 lowercase hex characters).';

function LockMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
    >
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </svg>
  );
}

export function Paired() {
  const [palette, select] = useState<(typeof themes)[number]>('System');
  const [view, setView] = useState<View | null>(null);
  const [message, setMessage] = useState('');
  const [pairing, setPairing] = useState(false);
  const [shortcutEnabled, enableShortcut] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const scope = useRef<Session | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const hasSession = view !== null;
  const api = scope.current;
  function clear() {
    if (input.current) input.current.value = '';
    if (panel.current) {
      panel.current.hidden = true;
      panel.current.querySelector<HTMLDialogElement>('dialog[open]')?.close();
    }
  }
  useEffect(() => {
    const hide = () => {
      clear();
      scope.current?.end();
    };
    const changed = () => {
      if (!trusted()) hide();
    };
    const offline = () => {
      if (!scope.current) return clear();
      const displaced = panel.current?.contains(document.activeElement);
      scope.current.offline();
      if (displaced) main.current?.focus();
    };
    const workers = navigator.serviceWorker;
    document.addEventListener('visibilitychange', changed);
    document.addEventListener('freeze', hide);
    window.addEventListener('pagehide', hide);
    window.addEventListener('popstate', hide);
    window.addEventListener('hashchange', hide);
    window.addEventListener('offline', offline);
    workers?.addEventListener('controllerchange', hide);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      document.removeEventListener('freeze', hide);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('popstate', hide);
      window.removeEventListener('hashchange', hide);
      window.removeEventListener('offline', offline);
      workers?.removeEventListener('controllerchange', hide);
      scope.current?.stop();
    };
  }, []);
  useLayoutEffect(() => {
    if (hasSession) {
      main.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
    } else if (message) input.current?.focus();
  }, [hasSession, message]);
  useLayoutEffect(() => {
    if (view && panel.current) panel.current.hidden = !scope.current?.alive(view.epoch);
  });
  function connect() {
    if (scope.current || pairing || !input.current) return;
    const code = input.current.value;
    input.current.value = '';
    if (!trusted()) {
      setMessage('Open the local address from your terminal in a new tab.');
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(code)) {
      setMessage(invalidCode);
      input.current.focus();
      return;
    }
    setMessage('');
    setPairing(true);
    const api = session(
      (next) => {
        if (scope.current !== api) return;
        setView(next);
        setPairing(false);
      },
      (reason) => {
        if (scope.current !== api) return;
        clear();
        scope.current = null;
        setView(null);
        select('System');
        setPairing(false);
        setMessage(reason);
      },
      clear,
    );
    scope.current = api;
    void api.pair(code, location.pathname);
  }
  return (
    <div className="compat paired" data-palette={palette} data-entry={!hasSession}>
      <a
        className="skip"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to main
      </a>
      <div className="frame">
        <header className="topline">
          <div className="brand">
            <ProductMark />
            FreezeCI
          </div>
          <div className="session-scope">
            <span>
              <svg
                aria-hidden="true"
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <rect x="2" y="4" width="20" height="13" rx="2" />
                <path d="M8 21h8m-4-4v4" />
              </svg>
              This machine
            </span>
            {!hasSession && (
              <span>
                <LockMark />
                Tab not paired
              </span>
            )}
          </div>
          <fieldset>
            <legend className="sr-only">Appearance</legend>
            <span className="palette-label" aria-hidden="true">
              Theme
            </span>
            {themes.map((name) => (
              <label key={name}>
                <input
                  type="radio"
                  className="sr-only"
                  name="appearance"
                  checked={palette === name}
                  onChange={() => select(name)}
                />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
        </header>
        <main id="main" tabIndex={-1} ref={main}>
          {view && api ? (
            // Masking is synchronous on loss of authority. Keep that hidden
            // node out of the next public pairing render.
            <div key="protected" ref={panel}>
              {view.reason === 'setup' ? (
                <Welcome key={view.epoch} api={api} workspace={view.project === 'workspace'} />
              ) : (
                <Dashboard
                  key={view.epoch + view.reason}
                  view={view}
                  api={api}
                  shortcutEnabled={shortcutEnabled}
                  enableShortcut={enableShortcut}
                >
                  {(split) => <Activity view={view} api={api} split={split} />}
                </Dashboard>
              )}
            </div>
          ) : (
            <>
              <ol className="pair-steps" aria-label="Local session steps">
                <li aria-current="step">
                  <span aria-hidden="true">
                    1<span> / 3</span>
                  </span>
                  Pair this tab
                </li>
                <li>
                  <span aria-hidden="true">2</span>View activity
                </li>
                <li>
                  <span aria-hidden="true">3</span>Review requests
                </li>
              </ol>
              <div className="pair-intro">
                <h1>Pair this tab with your terminal</h1>
                <p>
                  Use the one-time code from <code>freezeci ui</code> on this machine.
                  <br />
                  Keep the terminal open.
                </p>
              </div>
              <div className="pair-body">
                <div className="pair-label">
                  <label htmlFor="pair-code">Pairing code</label>
                  <span id="code-tip">32 characters · expires after 60 seconds</span>
                </div>
                <div className="pair-controls">
                  <input
                    ref={input}
                    id="pair-code"
                    type="password"
                    placeholder="Code from your terminal"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={32}
                    disabled={pairing}
                    aria-invalid={message === invalidCode}
                    aria-describedby="code-tip response"
                    onChange={() => {
                      if (message) setMessage('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) connect();
                    }}
                  />
                  <p role="status" id="response" aria-atomic="true">
                    {pairing ? 'Checking the code with your terminal…' : message}
                  </p>
                  <Button className="action" isDisabled={pairing} onPress={connect}>
                    {pairing ? 'Pairing…' : 'Pair tab'}
                  </Button>
                </div>
                <p className="pair-privacy">
                  <LockMark />
                  <span>
                    Pairing shows this project’s activity. Approve requests separately in your
                    terminal.
                  </span>
                </p>
              </div>
              <section className="pair-help" aria-labelledby="pair-help-title">
                <h2 id="pair-help-title">Can’t find the code?</h2>
                <p>
                  If the code expires, type <code>pair</code> in the same terminal for a new one.
                </p>
                <details>
                  <summary>Session controls</summary>
                  <p>
                    Switching away clears this tab. In the same terminal, type <code>sessions</code>{' '}
                    to list paired tabs or <code>stop</code> to end all sessions and close the
                    service.
                  </p>
                </details>
              </section>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
