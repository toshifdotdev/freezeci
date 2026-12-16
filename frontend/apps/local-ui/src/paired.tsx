'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import { trusted } from './client';
import { session, type Session, type View } from './session';

const themes = ['System', 'Carbon', 'Frost'] as const;
const titles = { pin: 'Pin capture', cancel: 'Cancel queued pin', reconcile: 'Reconcile record' };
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
  ready: 'You can request a pin to keep this capture in your local library.',
  pinned: 'This capture is pinned. The original stays in your local library.',
  pending: 'A pin is already in progress. Select its record to check progress.',
  hold: 'An unresolved operation is blocking new pins. Inspect the record or use the terminal.',
};
function Outcome({ row, busy, plan }: { row: Wire['Status']; busy: boolean; plan: () => void }) {
  return (
    <section className="focus-record" aria-label="Selected operation">
      <div className="record-line">
        <span className="index">{titles[row.action]}</span>
        <h2>{outcomes[row.state]}</h2>
      </div>
      <p className="identifier">{row.operation}</p>
      {row.subject && (
        <p>
          For operation <code>{row.subject}</code>
        </p>
      )}
      {row.receipt ? (
        <p>
          Local receipt · exit {row.receipt.exit} · {row.receipt.result}
          {row.receipt.reason !== 'none' && ' · ' + row.receipt.reason}
        </p>
      ) : (
        <p>
          {row.cancellable
            ? 'Waiting to start. Cancellation needs a separate terminal decision.'
            : row.recoverable
              ? 'The signed record is available for reconciliation. This will never repeat the pin.'
              : 'Waiting for a verified outcome. Do not submit again.'}
        </p>
      )}
      {(row.cancellable || row.recoverable) && (
        <Button className="quiet-action" isDisabled={busy} onPress={plan}>
          {row.cancellable ? 'Review cancellation' : 'Review reconciliation'}
        </Button>
      )}
    </section>
  );
}

function Activity({ view, api }: { view: View; api: Session }) {
  const { page, working, selected, plan } = view;
  const busy =
    !!view.unresolved || working || plan?.decision === 'waiting' || plan?.decision === 'approved';
  const feedback = useRef<HTMLParagraphElement>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (plan?.plan) focus.current?.focus();
  }, [plan?.plan]);
  useLayoutEffect(() => {
    if (selected?.operation) row.current?.focus();
  }, [selected?.operation]);
  useLayoutEffect(() => {
    if (!working && document.activeElement === document.body) feedback.current?.focus();
  }, [working, view.epoch, plan?.decision, selected?.state]);
  return (
    <>
      <div className="intro">
        <span className="index">
          Local session / {view.project === 'checkout' ? 'Checkout' : 'Reservation'}
        </span>
        <div className="record-line">
          <h1>Capture activity</h1>
          <Button
            className="quiet-action"
            onPress={() => {
              void api.close();
            }}
          >
            End session
          </Button>
        </div>
        <p>{reasons[view.reason]}</p>
      </div>
      <div className="action-rail">
        {view.reason === 'ready' && (
          <Button
            className="action"
            onPress={() => {
              void api.plan(null);
            }}
            isDisabled={busy}
          >
            Review pin
          </Button>
        )}
        <Button
          className="quiet-action"
          onPress={() => {
            void api.refresh();
          }}
          isDisabled={busy}
        >
          Refresh activity
        </Button>
      </div>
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
                {plan.action === 'pin'
                  ? 'pin'
                  : plan.action === 'cancel'
                    ? 'cancellation'
                    : 'reconciliation'}
              </Button>
            ) : (
              <p>
                {plan.decision === 'denied'
                  ? 'Declined in the terminal.'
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
      <p className="feedback" role="status" tabIndex={-1} ref={feedback}>
        {selected?.receipt && outcomes[selected.state] + '. '}
        {view.message || (working ? 'Checking the local service…' : '')}
      </p>
      {selected && (
        <div ref={row} tabIndex={-1}>
          <Outcome
            row={selected}
            busy={busy}
            plan={() => {
              void api.plan(selected);
            }}
          />
        </div>
      )}
      <section className="activity" aria-labelledby="records">
        <h2 id="records">Operation records</h2>
        {!page.items.length ? (
          <p>No records on this page. Refresh to check for changes.</p>
        ) : (
          <ol>
            {page.items.map((item) => (
              <li key={item.operation}>
                <button
                  type="button"
                  disabled={busy}
                  aria-current={item.operation === selected?.operation ? 'true' : undefined}
                  onClick={() => {
                    void api.select(item.operation);
                  }}
                >
                  <span>{titles[item.action]}</span>
                  <code>{item.operation}</code>
                  <time dateTime={new Date(item.created).toISOString()}>
                    {new Date(item.created).toISOString().replace('T', ' ').slice(0, 19)} UTC
                  </time>
                  <strong>{outcomes[item.state]}</strong>
                </button>
              </li>
            ))}
          </ol>
        )}
        {page.next && (
          <Button
            className="quiet-action"
            isDisabled={busy}
            onPress={() => {
              if (page.next) void api.refresh(page.next);
            }}
          >
            Older records
          </Button>
        )}
      </section>
      <p className="footnote">
        Switching away clears this tab. Check activity after pairing again. Closing a tab does not
        cancel a started pin.
      </p>
    </>
  );
}

export function Paired() {
  const [palette, select] = useState<(typeof themes)[number]>('System');
  const [view, setView] = useState<View | null>(null);
  const [message, setMessage] = useState('');
  const [pairing, setPairing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scope = useRef<Session | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const hasSession = view !== null;
  function clear() {
    if (input.current) input.current.value = '';
    if (panel.current) panel.current.hidden = true;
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
    if (hasSession) main.current?.focus();
    else if (message) input.current?.focus();
  }, [hasSession, message]);
  useLayoutEffect(() => {
    if (view && panel.current) panel.current.hidden = !scope.current?.alive(view.epoch);
  });
  function connect() {
    if (scope.current || pairing || !input.current) return;
    const code = input.current.value;
    input.current.value = '';
    if (!trusted() || !/^[a-f0-9]{32}$/.test(code)) {
      setMessage(
        'Use the 32 lowercase hexadecimal characters from your terminal in a fresh local tab.',
      );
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
        setPairing(false);
        setMessage(reason);
      },
      clear,
    );
    scope.current = api;
    void api.pair(code);
  }
  return (
    <div className="compat paired" data-palette={palette}>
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
            <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32" fill="none">
              <g stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
                <path d="M16 2 28 9v14l-12 7L4 23V9z" />
                <path d="m4 9 12 7 12-7M16 16v14M16 2v8m-4-2 4 3 4-3M9 21l7-5 7 5" />
              </g>
            </svg>
            FreezeCI
          </div>
          <fieldset>
            <legend className="sr-only">Appearance</legend>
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
          {view && scope.current ? (
            // Masking is synchronous on loss of authority. Keep that hidden
            // node out of the next public pairing render.
            <div key="protected" ref={panel}>
              <Activity view={view} api={scope.current} />
            </div>
          ) : (
            <>
              <div className="intro">
                <span className="index">Local session / Terminal pairing</span>
                <h1>Pair this tab</h1>
                <p>
                  Enter the single-use code shown by <code>freezeci ui</code> on this machine. Keep
                  that terminal open to review requests.
                </p>
              </div>
              <div className="pair-body">
                <div>
                  <label htmlFor="pair-code">Pairing code</label>
                  <input
                    ref={input}
                    id="pair-code"
                    type="password"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={32}
                    disabled={pairing}
                    aria-describedby="code-tip response"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) connect();
                    }}
                  />
                  <p id="code-tip">32 characters · Expires after 60 seconds</p>
                  <Button className="action" isDisabled={pairing} onPress={connect}>
                    {pairing ? 'Pairing…' : 'Pair tab'}
                  </Button>
                  <p role="status" id="response">
                    {message}
                  </p>
                </div>
                <aside aria-label="Terminal controls">
                  <h2>In your terminal</h2>
                  <dl>
                    <dt>
                      <code>pair</code>
                    </dt>
                    <dd>Replace an expired or used code.</dd>
                    <dt>
                      <code>sessions</code>
                    </dt>
                    <dd>List paired tabs.</dd>
                    <dt>
                      <code>stop</code>
                    </dt>
                    <dd>End every session and close the service.</dd>
                  </dl>
                </aside>
              </div>
              <p className="footnote">
                Keep this tab visible. Switching away clears the session from your browser.
              </p>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
