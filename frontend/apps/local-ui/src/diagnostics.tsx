import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import type { Session } from './session';

type Page = Wire['Diagnostics'];
type Field = 'health' | 'operations' | 'resources' | 'copies';
const choices = {
  health: 'Library state',
  operations: 'Operation counts',
  resources: 'Available disk space',
  copies: 'Working-copy counts',
};
const tabs = ['Health', 'Compatibility', 'Recovery', 'Report', 'Check history'] as const;
function utc(value: number) {
  const iso = new Date(value).toISOString();
  return <time dateTime={iso}>{iso.slice(0, 19).replace('T', ' ')} UTC</time>;
}
function checks(row: Page) {
  const list = [
    {
      title: 'Unresolved operations',
      result: row.unknown ? row.unknown + ' uncertain' : 'None recorded',
      rank: row.unknown ? 0 : 3,
      detail:
        'Check the signed receipt before trying a change again. Resolve any pending database ticket against the original generation.',
      open: 'activity',
    },
    {
      title: 'Evidence library',
      result:
        row.reason === 'hold'
          ? 'Review required'
          : row.reason === 'pending'
            ? 'Operation pending'
            : row.reason === 'pinned'
              ? 'Pinned'
              : 'Available',
      rank: row.reason === 'hold' ? 0 : row.reason === 'pending' ? 1 : 3,
      detail:
        'This status covers the paired capture. It does not prove that all evidence is present or that a restore will succeed.',
      open: 'investigations',
    },
    {
      title: 'Working copies',
      result:
        row.attention === null
          ? 'Not inspected'
          : row.attention
            ? row.attention + ' need attention'
            : 'No attention flags',
      rank: row.attention === null ? 2 : row.attention ? 0 : 3,
      detail:
        'Counts come from project receipts. Review retained volumes and pending changes before resuming or removing a copy.',
      open: 'environments',
    },
    {
      title: 'Library disk',
      result:
        row.availableMiB === null ? 'Unknown' : row.availableMiB.toLocaleString('en') + ' MiB free',
      rank: row.availableMiB === null ? 2 : row.availableMiB < 516 ? 0 : 3,
      detail:
        'Allow at least 512 MiB free plus 4 MiB for recovery, reservations and the operation peak. A restore checks its own destinations.',
      open: 'storage',
    },
    {
      title: 'Docker and browser',
      result: 'Not probed',
      rank: 2,
      detail:
        'This check did not contact the daemon or start Chromium. Use the specific restore or application plan for a fresh preflight.',
      open: 'environments',
    },
  ] as const;
  return [...list].sort((a, b) => a.rank - b.rank);
}
function guidance(row: Wire['Status']) {
  if (row.state === 'queued' || row.state === 'started')
    return 'Check current progress. A pending operation can still finish.';
  if (row.recoverable) return 'Open the operation to review reconciliation. No replay is needed.';
  if (row.action === 'exchange export')
    return 'Check the transfer journal in the terminal. Keep staged files intact. After recovery, reopen the original record with the same destination and recipient.';
  if (row.action === 'db edit' || row.action === 'db reconcile')
    return 'Open the affected copy in Environments, then open Database recovery. Verify the ticket before reconciling the original operation. Never repeat an uncertain edit.';
  if (
    row.action.startsWith('restore-') ||
    row.action.startsWith('env ') ||
    row.action === 'app replace'
  )
    return 'Check the exact generation in Environments. Recovery needs a new terminal decision and can remove an incomplete volume. Recheck the original receipt afterward.';
  if (row.action === 'rerun')
    return 'Compare the observed test exit with the separate cleanup result.';
  return 'Read the signed operation record before taking another action.';
}

export function Diagnostics({
  api,
  openOperation,
  go,
  blocked,
}: {
  api: Session;
  openOperation: (id: string) => void;
  go: (name: 'environments' | 'investigations' | 'storage' | 'activity') => void;
  blocked: boolean;
}) {
  const [tab, view] = useState<(typeof tabs)[number]>('Health');
  const [selected, choose] = useState('');
  const [data, show] = useState<Page>();
  const [history, remember] = useState<Page[]>([]);
  const [fields, pick] = useState<Field[]>(['health']);
  const [report, preview] = useState<Wire['DiagnosticReport']>();
  const [operations, list] = useState<Wire['Page']>();
  const [busy, wait] = useState(false);
  const [error, tell] = useState('');
  const [revision, tick] = useState(0);
  const stamp = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const owner = ++stamp.current;
    const purge = () => {
      if (owner !== stamp.current) return;
      stamp.current++;
      show(undefined);
      remember([]);
      list(undefined);
      preview(undefined);
      wait(false);
      tell('The check expired. Check this machine again.');
    };
    const hidden = () => {
      if (document.hidden) purge();
    };
    const timer = setTimeout(purge, 14500);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('offline', purge);
    async function load() {
      if (owner !== stamp.current || document.hidden) return purge();
      try {
        const info = await api.access().diagnostics();
        if (owner !== stamp.current || !api.alive(info.epoch)) return;
        show(info);
        remember((rows) => [info, ...rows.slice(0, 9)]);
      } catch {
        if (owner === stamp.current) {
          tell('Checks unavailable. Check your paired terminal and local library.');
          remember([]);
        }
      }
    }
    void Promise.resolve().then(load);
    return () => {
      stamp.current++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('offline', purge);
    };
  }, [api, revision]);
  async function inspect(cursor = '') {
    if (!data || blocked || busy || document.hidden || !api.alive(data.epoch)) return;
    const owner = stamp.current;
    wait(true);
    list(undefined);
    tell('');
    try {
      const page = await api.access().recoveryPage(cursor);
      if (owner !== stamp.current || !api.alive(data.epoch) || document.hidden) return;
      list(page);
    } catch {
      if (owner === stamp.current)
        tell('The operation list changed or is unavailable. Start from the latest records.');
    } finally {
      if (owner === stamp.current) wait(false);
    }
  }
  async function request() {
    if (busy || blocked || !data || !fields.length) return;
    const owner = stamp.current;
    wait(true);
    tell('');
    preview(undefined);
    try {
      const result = await api.access().report({
        health: fields.includes('health'),
        operations: fields.includes('operations'),
        resources: fields.includes('resources'),
        copies: fields.includes('copies'),
      });
      if (owner !== stamp.current || !api.alive(result.epoch)) return;
      preview(result);
    } catch {
      if (owner === stamp.current) tell('Report unavailable. No file was created.');
    } finally {
      if (owner === stamp.current) wait(false);
    }
  }
  const items = data ? checks(data) : [];
  const issues = operations?.items.filter(
    (row) =>
      row.state === 'failed' ||
      row.state === 'uncertain' ||
      row.state === 'queued' ||
      row.state === 'started',
  );
  const active = items.find((item) => item.title === selected) ?? items[0];
  const refresh = () => {
    heading.current?.focus();
    list(undefined);
    show(undefined);
    preview(undefined);
    tell('');
    choose('');
    tick((n) => n + 1);
  };
  return (
    <section className="diagnostic-desk">
      <div className="record-line">
        <h1 tabIndex={-1} ref={heading}>
          Diagnostics
        </h1>
        <button
          type="button"
          className="jump"
          disabled={busy || blocked || (!data && !error)}
          onClick={refresh}
        >
          Refresh quick checks
        </button>
      </div>
      <div className="fact-format" role="group" aria-label="Diagnostics">
        {tabs.map((name) => (
          <button
            key={name}
            type="button"
            disabled={busy}
            aria-pressed={tab === name}
            onClick={() => {
              view(name);
              list(undefined);
              preview(undefined);
              if (data) tell('');
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {tab === 'Compatibility' ? (
        <>
          <h2>Check before running</h2>
          <p>
            The paired API accepted this browser contract. Runtime and project compatibility require
            separate checks.
          </p>
          <dl className="bench-delta">
            <div>
              <dt>Reviewed profiles</dt>
              <dd>Checkout and reservation</dd>
            </div>
            <div>
              <dt>Database</dt>
              <dd>PostgreSQL 17</dd>
            </div>
            <div>
              <dt>Test browser</dt>
              <dd>Headless Chromium</dd>
            </div>
            <div>
              <dt>Working copies</dt>
              <dd>Require a trusted isolated local runtime</dd>
            </div>
          </dl>
          <p>
            Use <code>freezeci doctor</code> in the selected project for static setup checks. A
            declared service is not proof of isolation.
          </p>
        </>
      ) : !data ? (
        !error && <p role="status">Reading recent receipts…</p>
      ) : (
        <>
          <p>Local only · {utc(data.checkedAt)} · No workload started</p>
          {tab === 'Health' && active ? (
            <div className="storage-pair">
              <div>
                <h2>Latest checks</h2>
                <details>
                  <summary>
                    Access at last check · {data.access.sessions} paired{' '}
                    {data.access.sessions === 1 ? 'tab' : 'tabs'}
                  </summary>
                  <p>
                    Project history · Working copy receipts{' '}
                    {data.access.workingCopies ? 'for this capture only' : 'off'}. This tab expires
                    by {new Date(data.access.expires).toLocaleString()}.
                  </p>
                  <p>
                    Review Security in Settings or enter <code>revoke all</code> in the paired
                    terminal to end every session.
                  </p>
                </details>
                {items.map((row) => (
                  <div className="health-entry" key={row.title}>
                    <button
                      className="run-row"
                      type="button"
                      aria-pressed={active === row}
                      onClick={() => choose(row.title)}
                    >
                      <span>
                        <Glyph
                          name={row.rank === 0 ? 'warning' : row.rank === 3 ? 'check' : 'info'}
                        />{' '}
                        {row.title}
                      </span>
                      <strong>{row.result}</strong>
                    </button>
                    {active === row && (
                      <p className="health-note">
                        {row.title === 'Docker and browser'
                          ? 'Quick checks skip Docker and Chromium. Use a restore or application plan for preflight.'
                          : 'See the check details and next action below.'}
                      </p>
                    )}
                  </div>
                ))}
                <p>
                  Only existing local records and enabled machine observations are included. Use
                  --machine-summary for disk and copy counts.
                </p>
              </div>
              <aside aria-live="polite">
                <h2>{active.title}</h2>
                <strong>{active.result}</strong>
                <p>{active.detail}</p>
                {api.menu().some((item) => item.id === active.open) && (
                  <Button
                    className="quiet-action"
                    isDisabled={blocked}
                    onPress={() => go(active.open)}
                  >
                    Open {active.open === 'activity' ? 'operations' : active.open}
                  </Button>
                )}
              </aside>
            </div>
          ) : tab === 'Check history' ? (
            <>
              <h2>Checks in this view</h2>
              <p>Evidence library only. Quick checks do not probe Docker or the browser.</p>
              {history.map((row, i) => (
                <div className="run-row" key={i}>
                  {utc(row.checkedAt)}
                  <span>
                    <strong>Library · {row.reason}</strong> · {row.unknown} unresolved
                  </span>
                </div>
              ))}
              {!history.length && <p>Check history cleared. Durable receipts are unchanged.</p>}
              <button className="jump" type="button" onClick={() => remember([])}>
                Clear check history
              </button>
            </>
          ) : tab === 'Recovery' ? (
            <>
              <h2>Resolve uncertainty first</h2>
              <p>
                {data.unknown} uncertain · {data.active} pending · {data.failed} failed operations
                for this capture.
              </p>
              <div className="db-step">
                <Button
                  className="quiet-action"
                  isDisabled={busy || blocked}
                  onPress={() => void inspect()}
                >
                  {operations ? 'Refresh operation list' : 'Find affected operations'}
                </Button>
                {operations?.next && (
                  <Button
                    className="quiet-action"
                    isDisabled={busy || blocked}
                    onPress={() => void inspect(operations.next ?? '')}
                  >
                    Next records
                  </Button>
                )}
              </div>
              {operations && issues && (
                <section aria-label="Affected operations">
                  <p role="status">
                    {issues.length} pending, uncertain or failed in this group of{' '}
                    {operations.items.length} records.{' '}
                    {operations.next && 'More records available.'}
                  </p>
                  {issues.map((row) => (
                    <details key={row.operation}>
                      <summary>
                        {row.action} · {row.state} · {new Date(row.created).toISOString()}
                      </summary>
                      <p>{guidance(row)}</p>
                      <Button
                        className="quiet-action"
                        isDisabled={busy || blocked}
                        onPress={() => {
                          if (!api.alive(data.epoch) || document.hidden || blocked) return;
                          openOperation(row.operation);
                        }}
                      >
                        Check current status
                      </Button>
                    </details>
                  ))}
                </section>
              )}
              <details open={data.unknown > 0}>
                <summary>Missing or interrupted result</summary>
                <p>
                  Open the original operation. Refresh its status and request reconciliation only
                  when offered. A lost reply cannot establish whether a write happened.
                </p>
                <Button
                  className="quiet-action"
                  isDisabled={blocked}
                  onPress={() => go('activity')}
                >
                  Inspect operations
                </Button>
              </details>
              <details>
                <summary>Retained working copy</summary>
                <p>
                  Check the exact generation and volume. If import or replacement failed, review the
                  retained resources before removing anything. A pending database edit requires its
                  own ticket check.
                </p>
              </details>
              <details>
                <summary>Interrupted archive transfer</summary>
                <p>
                  Run <code>freezeci storage health</code> in the selected library. Review the
                  specific transfer with <code>freezeci storage recover OPERATION</code> before
                  approving any cleanup. Reconcile the original export with the same recipient and
                  file selection. Do not delete partial files manually.
                </p>
              </details>
              <details>
                <summary>Library or signing key unavailable</summary>
                <p>
                  Keep the original library and its protected key material intact. Verify the
                  selected home and key provider. Do not initialize another library in its place.
                </p>
              </details>
            </>
          ) : (
            <div className="storage-pair">
              <div>
                <h2>Include in local preview</h2>
                {(Object.keys(choices) as Field[]).map((key) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={fields.includes(key)}
                      onChange={(event) => {
                        pick(
                          event.currentTarget.checked
                            ? [...fields, key]
                            : fields.filter((f) => f !== key),
                        );
                        preview(undefined);
                      }}
                    />
                    {choices[key]}
                  </label>
                ))}
                <p>Excludes paths, names, operation IDs, credentials, evidence and logs.</p>
                <Button
                  className="quiet-action"
                  isDisabled={!fields.length || busy || blocked}
                  onPress={() => void request()}
                >
                  Preview selected fields
                </Button>
              </div>
              <aside>
                <h2>Report preview</h2>
                {report ? (
                  <pre>{JSON.stringify(report.fields, null, 2)}</pre>
                ) : (
                  <p>
                    Select the results to inspect. Resource values may be unavailable without
                    machine access.
                  </p>
                )}
                {report?.review ? (
                  <>
                    <h3>Encrypted local export</h3>
                    <p>
                      In the paired terminal, type the command below within one minute. It closes
                      pairing and opens a separate approval prompt for this snapshot. Check every
                      value, recipient and filename. Unavailable fields are omitted.
                    </p>
                    <code>review support {report.review} --apply</code>
                    <p>
                      Omit <code>--apply</code> for a plan only. Each new preview replaces the last
                      reference for this tab. Nothing is transmitted.
                    </p>
                  </>
                ) : (
                  <p>
                    No data sent. To review an encrypted local export, start a new session with{' '}
                    <code>--export-mode support</code>, a public recipient and a new output
                    filename.
                  </p>
                )}
              </aside>
            </div>
          )}
        </>
      )}
    </section>
  );
}
