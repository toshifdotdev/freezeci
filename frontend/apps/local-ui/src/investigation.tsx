import type { Wire } from '@freezeci/contracts/descriptor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { destinations } from './foundation';
import type { Session } from './session';
import { Exposure } from './exchange';
import { Layers } from './attempts';
import { Inspector, roles, size, states } from './evidence';
import { Button, Glyph } from '@freezeci/ui';

type Row = Wire['Investigations']['items'][number];
type Detail = { record: Wire['Investigation']; parts: Wire['Components'] };
type Props = {
  openOperation: (id: string) => void;
  request: (
    change:
      | {
          kind: 'runner';
          request: { action: 'finding list'; handle: string; generation: number; revision: number };
        }
      | { kind: 'exchange'; attempt: string; mode: 'full' | 'database-only' }
      | { kind: 'restore'; attempt: string; mode: 'full' | 'database-only' },
  ) => void;
  api: Session;
  attempt: string;
  items: Row[];
  source: string | undefined;
  onOpen: (attempt: string, source: string) => void;
  onBack: () => void;
  backLabel?: string;
  openCopies: (() => void) | undefined;
};
type Part = Wire['Component'];
const statuses = {
  passed: 'Passed',
  failed: 'Failed',
  timedOut: 'Timed out',
  interrupted: 'Interrupted',
  skipped: 'Skipped',
  unknown: 'Unknown',
};
const tabs = ['Overview', 'Evidence', 'Attempts', 'Activity', 'Findings'] as const;
type Tab = (typeof tabs)[number];
function stamp(t: number | null) {
  if (t === null) return 'Time unknown';
  const value = new Date(t).toISOString();
  return <time dateTime={value}>{value.slice(0, -1).replace('T', ' ')} UTC</time>;
}
function label(n: number) {
  return n === 0 ? 'Original' : 'Retry ' + n;
}
function mark(status: Row['status'], retry: number) {
  return (
    <span className="result-badge" data-result={status}>
      <Glyph name={status === 'passed' ? 'check' : status === 'failed' ? 'cancel' : 'clock'} />
      {label(retry)} · {statuses[status]}
    </span>
  );
}
type Fact = {
  id: keyof Pick<
    Detail['record']['timing'],
    'detectedAt' | 'exportStart' | 'snapshotAt' | 'exportEnd' | 'cleanupStart' | 'cleanupEnd'
  >;
  title: string;
  note: string;
};
function historyOf(record: Detail['record']) {
  const t = record.timing;
  const facts: Fact[] = [
    {
      id: 'detectedAt',
      title: label(record.retry) + ' · ' + statuses[record.status],
      note: 'Result reported by the test runner.',
    },
    {
      id: 'exportStart',
      title: 'DB export started',
      note: 'Beginning of the recorded database export.',
    },
    { id: 'snapshotAt', title: 'Snapshot', note: 'Only committed database state is eligible.' },
    {
      id: 'exportEnd',
      title: 'DB export finished',
      note: 'Write activity during capture was ' + t.writes + '.',
    },
    {
      id: 'cleanupStart',
      title: 'Cleanup started',
      note: 'Order relative to export · ' + t.order + '.',
    },
    {
      id: 'cleanupEnd',
      title: 'Cleanup · ' + t.cleanup,
      note: 'Cleanup describes this attempt. It does not verify the state of a running database.',
    },
  ];
  return facts
    .map((f) => ({ ...f, at: t[f.id] }))
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

function Events({
  record,
  selected,
  pick,
}: {
  record: Detail['record'];
  selected: Fact['id'];
  pick: (key: Fact['id']) => void;
}) {
  const ordered = historyOf(record),
    t = record.timing;
  const active = ordered.find((f) => f.id === selected)!;
  return (
    <section className="history-events" aria-label="Recorded events">
      <div className="record-line">
        <h2>Recorded events</h2>
        <span>UTC · milliseconds</span>
      </div>
      {t.order !== 'proved' && (
        <p>Times as recorded. The order of export and cleanup has not been verified.</p>
      )}
      {[false, true].map((unknown) => {
        const group = ordered.filter((item) => (item.at === null) === unknown);
        return group.length ? (
          <div key={String(unknown)}>
            {unknown && <h3>Order unknown</h3>}
            <ol>
              {group.map(({ title, at, id }, i) => (
                <li key={id}>
                  <button
                    type="button"
                    aria-pressed={id === selected}
                    onClick={() => pick(id)}
                    onKeyDown={(e) => {
                      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
                      const next =
                        e.key === 'ArrowDown'
                          ? e.currentTarget.parentElement?.nextElementSibling
                          : e.key === 'ArrowUp'
                            ? e.currentTarget.parentElement?.previousElementSibling
                            : null;
                      const control = next?.querySelector('button');
                      if (control) {
                        e.preventDefault();
                        control.focus();
                        control.click();
                      }
                    }}
                  >
                    <span>
                      {!unknown && <small>{String(i + 1).padStart(2, '0')} · </small>}
                      {title}
                    </span>
                    {stamp(at)}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ) : null;
      })}
      <p aria-live="polite">
        <strong>{active.title}</strong> · {active.note}{' '}
        {active.at === null ? 'Time unknown.' : stamp(active.at)}{' '}
      </p>
      <p>
        Source · {record.origin} · Signed manifest · <code>{active.id}</code>
      </p>
    </section>
  );
}

// X positions are event ordinals, never a measured duration. Only the
// signed timestamps place events. Filesystem observations are shown separately.
function Tracks({
  data,
  selected,
  pick,
}: {
  data: Detail;
  selected: Fact['id'];
  pick: (key: Fact['id']) => void;
}) {
  const { record, parts } = data,
    t = record.timing;
  const events = historyOf(record).filter((f) => f.at !== null);
  const active = events.find((f) => f.id === selected);
  const db = parts.items.find((c) => c.role === 'database');
  const at = active?.at;
  const known = at !== null && at !== undefined;
  const reached = (id: Fact['id']) => {
    const time = t[id];
    return known && time !== null && (at > time || (at === time && selected === id));
  };
  const crossed = reached('snapshotAt');
  const cleanup = reached('cleanupEnd');
  const exported = reached('exportEnd');
  const saved = crossed && db?.state === 'present' && exported;
  const position = (time: number) =>
    8 +
    (Math.max(
      0,
      events.findIndex((event) => event.at === time),
    ) *
      84) /
      Math.max(events.length - 1, 1);
  const end = known ? position(at) : 0;
  const sourceEnd = cleanup && t.cleanup === 'succeeded' ? position(t.cleanupEnd!) : end;
  return (
    <section className="capture-path" aria-label="Capture timeline">
      <div className="event-ruler">
        {events.map(({ id, title, at }) => (
          <button key={id} type="button" aria-pressed={id === selected} onClick={() => pick(id)}>
            {title}
            <time>{new Date(at!).toISOString().slice(11, 23)}</time>
          </button>
        ))}
      </div>
      <div className="capture-tracks">
        <span>Test DB</span>
        <svg viewBox="0 0 100 8" aria-hidden="true" preserveAspectRatio="none">
          <path className="track-guide" d="M8 4H92" />
          {known && (
            <>
              <path d={'M8 4H' + sourceEnd} />
              <path d={'M' + sourceEnd + ' 1v6'} />
            </>
          )}
        </svg>
        <strong>
          {!known
            ? 'Order unknown'
            : cleanup
              ? 'Cleanup ' + t.cleanup
              : 'Cleanup not confirmed at this event'}
        </strong>
        <span>DB snapshot</span>
        <svg viewBox="0 0 100 8" aria-hidden="true" preserveAspectRatio="none">
          <path className="track-guide" d="M8 4H92" />
          {crossed && (
            <path
              d={'M' + position(t.snapshotAt!) + ' 1v6m0 -3H' + end}
              strokeDasharray={saved ? undefined : '4 3'}
            />
          )}
        </svg>
        <strong>
          {db?.state === 'failed'
            ? 'Export failed'
            : exported && t.snapshotAt === null
              ? 'Export finished · snapshot time unknown'
              : !known || t.snapshotAt === null
                ? 'Time unknown'
                : !crossed
                  ? at === t.snapshotAt
                    ? 'Order unknown'
                    : 'Before snapshot'
                  : saved
                    ? 'Recorded · present by size'
                    : db?.state === 'present'
                      ? 'Export not yet confirmed'
                      : db
                        ? states[db.state]
                        : 'Not recorded'}
        </strong>
      </div>
      <p>
        {!active ? 'Selected event has no recorded time.' : active.title + ' · ' + active.note}{' '}
        Equal timestamps do not establish order.
      </p>
    </section>
  );
}
function AttemptSheet({
  data,
  other,
  open,
  checking,
}: {
  data: Detail;
  other: Detail | undefined;
  open: (id: string) => void;
  checking: boolean;
}) {
  const attempts = other ? [data, other].sort((a, b) => a.record.retry - b.record.retry) : [data];
  function components({ parts }: Detail) {
    return (
      parts.items.filter((part) => part.state === 'present').length + ' of ' + parts.items.length
    );
  }
  function traces({ parts }: Detail) {
    const trace = parts.items.filter((p) => p.role === 'trace');
    return trace.length ? trace.map((p) => states[p.state]).join(' · ') : 'Not recorded';
  }
  const fields: [string, (d: Detail) => string][] = [
    [
      'Detected · UTC',
      (d) => new Date(d.record.timing.detectedAt).toISOString().replace('T', ' ').slice(0, -1),
    ],
    ['Expected status', (d) => statuses[d.record.expected]],
    ['Observed status', (d) => statuses[d.record.status]],
    ['Assertion', (d) => d.record.assertion],
    ['Capture', (d) => d.record.completeness],
    ['Present by size', components],
    ['Browser trace', traces],
    ['Cleanup', (d) => d.record.timing.cleanup],
    [
      'Snapshot',
      (d) =>
        d.record.timing.snapshotAt === null
          ? 'Time unknown'
          : new Date(d.record.timing.snapshotAt).toISOString(),
    ],
    [
      'Source',
      ({ record }) =>
        record.origin +
        ' · ' +
        (record.selection === 'original'
          ? 'Direct capture'
          : record.selection === 'full'
            ? 'Full import'
            : 'Database-only import'),
    ],
  ];
  return (
    <section>
      <h2>Recorded attempts</h2>
      {checking && <p role="status">Checking the related attempt…</p>}
      <table className="attempt-sheet" aria-label="Recorded outcomes">
        <thead>
          <tr>
            <th scope="col">Field</th>
            {attempts.map(({ record: r }) => (
              <th scope="col" key={r.attempt}>
                {mark(r.status, r.retry)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map(([name, get]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {attempts.map((a) => (
                <td
                  key={a.record.attempt}
                  data-result={name === 'Observed status' ? a.record.status : undefined}
                  data-mismatch={name === 'Assertion' && a.record.assertion === 'mismatch'}
                >
                  {get(a)}
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <th scope="row">Evidence</th>
            {attempts.map(({ record: r }) => (
              <td key={r.attempt}>
                <button className="jump" type="button" onClick={() => open(r.attempt)}>
                  {data.record.attempt === r.attempt
                    ? 'Inspect evidence'
                    : 'Open ' + label(r.retry).toLowerCase()}
                </button>
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <p>
        {other
          ? 'Each attempt retains its own evidence. A later result cannot explain the original failure.'
          : checking
            ? 'The selected attempt is shown separately.'
            : 'No unique signed comparison is available for this attempt.'}{' '}
        Assertion results come from the capture. The compared values were not retained.
      </p>
    </section>
  );
}
type Bookmark = { kind: 'event'; id: Fact['id'] } | { kind: 'component'; id: string };
function sameSource(a: Bookmark, b: Bookmark) {
  return a.kind === b.kind && a.id === b.id;
}

function RestoreReview({
  record,
  parts,
  back,
  submit,
}: {
  record: Detail['record'];
  parts: Detail['parts'];
  back: () => void;
  submit: (mode: 'full' | 'database-only') => void;
}) {
  const available = (role: 'database' | 'image') =>
    parts.items.some((item) => item.role === role && item.state === 'present');
  const database = available('database'),
    image = available('image');
  const [mode, choose] = useState<'full' | 'database-only' | null>(null);
  const ready = database && (mode === 'database-only' || (mode === 'full' && image));
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      className="restore-review"
      aria-label="Review restore"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          back();
        }
      }}
    >
      <div className="record-line">
        <h1 ref={heading} tabIndex={-1}>
          Review restore
        </h1>
        <button type="button" className="jump" onClick={back}>
          Back to investigation
        </button>
      </div>
      <div className="record-line history-meta">
        <span>
          {record.project} · {record.test} · {label(record.retry)}
        </span>
        <span>This machine · Local only</span>
      </div>
      <div className="restore-columns">
        <div>
          <fieldset aria-describedby="restore-retention">
            <legend>What to restore</legend>
            <p id="restore-retention">
              Both modes keep a <strong>plaintext database</strong> on this machine until you remove
              the copy.
            </p>
            {database && <p>Review disk space before terminal approval.</p>}
            <div className="restore-modes">
              <label>
                <input
                  type="radio"
                  name="restore-mode"
                  value="full"
                  checked={mode === 'full'}
                  disabled={!database || !image}
                  onChange={() => choose('full')}
                />
                <span>
                  App + database
                  <small>
                    {image ? (
                      <>
                        Run the saved app with PostgreSQL · <b>1 GiB peak</b>
                      </>
                    ) : (
                      'App image unavailable'
                    )}
                  </small>
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="restore-mode"
                  value="database-only"
                  checked={mode === 'database-only'}
                  disabled={!database}
                  onChange={() => choose('database-only')}
                />
                <span>
                  Database only
                  <small>
                    PostgreSQL without the app · <b>512 MiB peak</b>
                  </small>
                </span>
              </label>
            </div>
          </fieldset>
          <h2>Source and destination</h2>
          <ol className="restore-route">
            <li>
              <span>
                <Glyph name="receipt" />
              </span>
              <div>
                Saved state · Read-only
                <small>
                  {stamp(record.timing.snapshotAt)} · Test outcome · {statuses[record.status]}
                </small>
              </div>
            </li>
            <li>
              <span>
                <Glyph name="rail" />
              </span>
              <div>
                {mode === 'full'
                  ? 'New app and database copy'
                  : mode === 'database-only'
                    ? 'New database copy'
                    : 'New local copy'}
                <small>
                  <strong>Plaintext volume</strong> · Kept until removed
                </small>
              </div>
            </li>
          </ol>
          <p>Existing copies stay unchanged. No browser trace or test rerun.</p>
        </div>
        <div>
          <h2>Local checks</h2>
          <dl>
            <dt>Signature</dt>
            <dd>Verified</dd>
            <dt>Database file</dt>
            <dd>{database ? 'Present' : 'Unavailable'}</dd>
            <dt>App image</dt>
            <dd>{mode === 'database-only' ? 'Excluded' : image ? 'Present' : 'Unavailable'}</dd>
            <dt>Network</dt>
            <dd>Private loopback only</dd>
            <dt>Peak allowance</dt>
            <dd>
              {mode === 'full' ? '1 GiB' : mode === 'database-only' ? '512 MiB' : 'Choose a mode'}
            </dd>
          </dl>
          <p role="status">
            {!database
              ? 'A database snapshot is required. Check Evidence for the recorded reason.'
              : mode === 'full' && !image
                ? 'The image is unavailable. Select Database only.'
                : ready
                  ? 'Requesting review checks the local Docker daemon, disk capacity and decrypted evidence before prompting in the terminal.'
                  : 'Choose a mode to see the required disk allowance.'}
          </p>
          {mode === 'full' && image && (
            <p>
              The saved application will run in isolation. Use only a trusted local Docker daemon.
            </p>
          )}
        </div>
      </div>
      <div className="restore-footer">
        <p>
          {!database
            ? 'A database snapshot is needed before approval can be requested.'
            : !ready
              ? 'Choose an available restore mode to request terminal approval.'
              : 'Request approval, then match the reference in the paired terminal before submitting.'}
        </p>
        <Button
          className="action"
          isDisabled={!ready}
          onPress={() => {
            if (ready && mode) submit(mode);
          }}
        >
          Request terminal approval
        </Button>
      </div>
    </section>
  );
}

type LocalHistory = Awaited<ReturnType<ReturnType<Session['access']>['attemptActivity']>>;
function ActivitySheet({
  data,
  openOperation,
  paired,
  local,
  select,
}: {
  data: Detail;
  paired: boolean;
  local: LocalHistory | undefined;
  openOperation: Props['openOperation'];
  select: (id: Fact['id']) => void;
}) {
  const { record } = data;
  const events = local?.activity;
  return (
    <section className="case-journal">
      <div className="record-line">
        <h2>Activity by source</h2>
        <span>UTC · milliseconds</span>
      </div>
      <div className="case-columns">
        <div>
          <h3>
            {record.origin === 'github-actions'
              ? 'GitHub Actions'
              : record.origin === 'manual'
                ? 'Manual capture'
                : 'Local capture'}{' '}
            · {label(record.retry)}
          </h3>
          <ol className="case-stream">
            {historyOf(record).map((item) => (
              <li key={item.id}>
                <button type="button" className="jump" onClick={() => select(item.id)}>
                  {item.title}
                </button>
                {stamp(item.at)}
              </li>
            ))}
          </ol>
          <p>Recorded order · {record.timing.order}. Missing timestamps stay unordered.</p>
        </div>
        <div>
          <h3>On this machine</h3>
          {!paired ? (
            <p>Pair with this exact attempt to see local operation receipts.</p>
          ) : !events ? (
            <p role="status">Checking local history…</p>
          ) : (
            <>
              <p>
                Request times across this attempt’s copies. Operation status is separate from the
                test result.
              </p>
              {!events.items.length && <p>No operations on record.</p>}
              <ol className="case-stream">
                {events.items.map((row) => (
                  <li key={row.operation}>
                    <button
                      type="button"
                      className="jump"
                      onClick={() => openOperation(row.operation)}
                    >
                      {row.action} · {row.state.replaceAll('-', ' ')} →
                    </button>
                    {stamp(row.created)}
                    {row.receipt && (
                      <small>
                        Operation exit {row.receipt.exit} · {row.receipt.result}
                      </small>
                    )}
                  </li>
                ))}
              </ol>
              {events.next && <p>More operations are available in Activity.</p>}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
const questions = {
  database: {
    label: 'Does the starting database matter?',
    change: 'Keep the build fixed. Compare the captured snapshot with the clean profile seed.',
    alternative: 'The same failure on both seeds would weaken this explanation.',
  },
  application: {
    label: 'Does the application build matter?',
    change: 'Keep the same seed and test source. Review a replacement before comparing builds.',
    alternative: 'A change to the seed, profile or source could explain the difference.',
  },
  repeat: {
    label: 'Does the outcome vary without a change?',
    change: 'Request another run separately with identical source, build, profile and seed.',
    alternative: 'An interruption or missing observation cannot establish variability.',
  },
};
function FindingsSheet({
  record,
  linked,
  paired,
  local,
  change,
  review,
  openCopies,
}: {
  record: Detail['record'];
  linked: Detail | undefined;
  paired: boolean;
  local: LocalHistory | undefined;
  change: (tab: Tab) => void;
  review: (copy: Wire['Environments']['items'][number]) => void;
  openCopies: Props['openCopies'];
}) {
  const [question, ask] = useState<keyof typeof questions>('database');
  const [prediction, predict] = useState('');
  const [handle, choose] = useState('');
  const selected = local?.copies?.items.find((x) => x.handle === handle);
  const check = questions[question];
  const ready =
    selected?.reviewRuns &&
    selected.mode === 'full' &&
    selected.phase === 'running' &&
    selected.recovery === 'none' &&
    !!openCopies;
  return (
    <section className="case-journal">
      <div className="record-line">
        <h2>What the evidence shows</h2>
        <span>Attempt {record.retry + 1}</span>
      </div>
      <div className="case-observation">
        <Glyph
          name={
            record.status === 'passed' ? 'check' : record.status === 'failed' ? 'cancel' : 'clock'
          }
        />
        <div>
          <h3>Recorded observation</h3>
          <p>
            Expected {statuses[record.expected].toLowerCase()} · observed{' '}
            {statuses[record.status].toLowerCase()} · assertion {record.assertion}.
          </p>
        </div>
        <button type="button" className="jump" onClick={() => change('Evidence')}>
          Source evidence
        </button>
      </div>
      <div className="case-observation">
        <Glyph name="receipt" />
        <div>
          <h3>Related result</h3>
          <p>
            {linked
              ? label(linked.record.retry) + ' · ' + statuses[linked.record.status]
              : 'No verified related result in the current selection.'}
          </p>
        </div>
        <button type="button" className="jump" onClick={() => change('Attempts')}>
          Attempts
        </button>
      </div>
      <div className="case-observation">
        <Glyph name="info" />
        <div>
          <h3>Cause</h3>
          <p>A retry or similar failure alone cannot establish why this happened.</p>
        </div>
        <span>Unresolved</span>
      </div>
      <div className="case-columns">
        <div>
          <h3>Finding history</h3>
          {!paired ? (
            <p>Pair with this attempt to review its local experiments.</p>
          ) : !local ? (
            <p role="status">Checking the selected attempt…</p>
          ) : !local.copies ? (
            <p>Working-copy access is disabled in this session.</p>
          ) : !local.copies.items.length ? (
            <p>No working copies for this capture.</p>
          ) : (
            <>
              <label>
                Source copy
                <select
                  value={selected?.handle ?? ''}
                  onChange={(e) => choose(e.currentTarget.value)}
                >
                  <option value="">Choose a copy</option>
                  {local.copies.items.map((row) => (
                    <option key={row.handle} value={row.handle}>
                      Copy {row.number} · Gen {row.generation} · Rev {row.revision}
                    </option>
                  ))}
                </select>
              </label>
              {handle && !selected && (
                <p role="status">The copy changed. Check the new revision before continuing.</p>
              )}
              {selected && !ready && (
                <p>
                  {selected.reviewRuns
                    ? 'A running full copy with no outstanding recovery is required.'
                    : 'Enable --review-runs in a new paired session.'}
                </p>
              )}
              <p>
                Each read requires terminal approval. Open the receipt to compare runs and review
                linked findings.
              </p>
              <Button
                className="quiet-action"
                isDisabled={!ready}
                onPress={() => {
                  if (selected && ready) review(selected);
                }}
              >
                Review history access
              </Button>
            </>
          )}
          {paired && openCopies && (
            <button className="jump" type="button" onClick={openCopies}>
              Working copies →
            </button>
          )}
        </div>
        <div>
          <h3>Experiment scratchpad</h3>
          <p>Temporary · clears when leaving Findings. No steps run automatically.</p>
          <label>
            Question
            <select
              value={question}
              onChange={(event) => {
                ask(event.currentTarget.value as keyof typeof questions);
                predict('');
              }}
            >
              {Object.entries(questions).map(([key, value]) => (
                <option key={key} value={key}>
                  {value.label}
                </option>
              ))}
            </select>
          </label>
          <p>
            Baseline · {label(record.retry)} · {record.status}
          </p>
          <p>{check.change}</p>
          <label>
            Prediction
            <select value={prediction} onChange={(e) => predict(e.currentTarget.value)}>
              <option value="">Choose an expected observation</option>
              <option value="same">Matching failure</option>
              <option value="different">Different failure</option>
              <option value="pass">Passing result</option>
            </select>
          </label>
          {prediction && (
            <p>{check.alternative} An inconclusive result leaves the question open.</p>
          )}
          <p>
            Checkpoint, edit and rerun requests need separate approval. Captured and clean reruns
            both exclude edited rows.
          </p>
        </div>
      </div>
    </section>
  );
}

export function Investigation({
  request,
  openOperation,
  api,
  attempt,
  items,
  source,
  onBack,
  onOpen,
  backLabel,
  openCopies,
}: Props) {
  const [data, display] = useState<Detail>();
  const [local, setLocal] = useState<LocalHistory>();
  const [restoring, review] = useState(false);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const [tab, select] = useState<Tab>('Overview');
  const [failed, fail] = useState(false);
  const [focus, toggle] = useState(false);
  const [marks, setMarks] = useState<Bookmark[]>([]);
  const marked = (mark: Bookmark) => marks.some((saved) => sameSource(saved, mark));
  const update = (mark: Bookmark) =>
    setMarks((prior) =>
      prior.some((saved) => sameSource(saved, mark))
        ? prior.filter((saved) => !sameSource(saved, mark))
        : [...prior, mark],
    );
  const [index, choose] = useState(0);
  const [selected, point] = useState<Fact['id']>('detectedAt');
  const eventMark: Bookmark = { kind: 'event', id: selected };
  function pick(id: Fact['id']) {
    point(id);
    if (id === 'detectedAt') return;
    const item = data?.parts.items.findIndex((item) => item.role === 'database');
    if (item !== undefined && item >= 0) choose(item);
  }
  function layer(i: number) {
    const role = data?.parts.items[i]?.role;
    if (role === 'database') point('snapshotAt');
    choose(i);
  }
  const observed = useRef<string | undefined>(undefined);
  const [part, show] = useState<Part>();
  const [other, compare] = useState<Detail>();
  const [version, retry] = useState(0);
  const expires = useRef<number | undefined>(undefined);
  const root = useRef<HTMLElement>(null);
  const current = items.find((row) => row.attempt === attempt);
  const enrolled = current?.pairedCapture === true;
  const paired = items.find((row) => row.attempt === source && row.related?.attempt === attempt);
  const related = current
    ? current.relationship === 'linked'
      ? current.related
      : null
    : paired?.relationship === 'linked'
      ? paired
      : null;
  const peer = related?.attempt;
  function locate(path: string) {
    try {
      if (location.pathname !== path) window.history.replaceState(null, '', path);
      return true;
    } catch {
      api.end('Navigation unavailable. Pair again from the terminal.');
      return false;
    }
  }
  useLayoutEffect(() => {
    locate(
      restoring && data?.record.reviewRestore
        ? destinations.C06
        : tab === 'Evidence'
          ? destinations.C05
          : destinations.C04,
    );
    if (!restoring && returning.current) {
      returning.current = false;
      restoreButton.current?.focus();
    }
  }, [tab, restoring, data?.record.reviewRestore]);
  useLayoutEffect(() => {
    root.current?.querySelector('h1')?.focus();
  }, [attempt]);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>,
      deadline: ReturnType<typeof setTimeout>;
    if (expires.current !== undefined) {
      deadline = setTimeout(stop, Math.max(0, expires.current - performance.now()));
    }
    function stop() {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      clearTimeout(deadline);
      expires.current = undefined;
      observed.current = undefined;
      review(false);
      setMarks([]);
      setLocal(undefined);
      display(undefined);
      show(undefined);
      compare(undefined);
      fail(true);
    }
    async function load() {
      if (!live) return;
      try {
        const host = api.access();
        const started = performance.now();
        const result = await host.inspect(attempt);
        if (!live) return;
        const { parts, record } = result;
        // Capture identity and component order are immutable for this selection.
        // Never carry a cursor into a substituted record or a recycled handle.
        const identity = JSON.stringify([
          record.manifest,
          parts.items.map((row) => [row.component, row.role]),
        ]);
        if (observed.current !== undefined && observed.current !== identity) return stop();
        const entry = parts.items[index];
        if (!entry) return stop();
        const projected =
          tab === 'Evidence'
            ? await host.component(attempt, record.manifest, entry.component)
            : undefined;
        if (!live) return;
        if (
          projected &&
          (projected.component !== entry.component ||
            projected.role !== entry.role ||
            projected.state !== entry.state ||
            projected.reason !== entry.reason ||
            projected.sha256 !== entry.sha256 ||
            projected.bytes !== entry.bytes ||
            projected.requiredFor !== entry.requiredFor)
        )
          return stop();
        const linked =
          peer && (tab === 'Attempts' || tab === 'Findings') ? await host.inspect(peer) : undefined;
        if (!live) return;
        if (
          linked &&
          (linked.record.test !== record.test ||
            linked.record.attempt !== peer ||
            !related ||
            linked.record.status !== related.status ||
            linked.record.retry !== related.retry ||
            (linked.record.retry === 0) === (record.retry === 0))
        )
          return stop();
        const local =
          enrolled && (tab === 'Activity' || tab === 'Findings')
            ? await host.attemptActivity(attempt, tab === 'Activity')
            : undefined;
        if (!live) return;
        const age = performance.now() - started;
        if (age >= 14500) {
          stop();
          return;
        }
        clearTimeout(deadline);
        expires.current = started + 14500;
        observed.current = identity;
        setLocal(local);
        display(result);
        compare(linked);
        show(projected);
        fail(false);
        deadline = setTimeout(stop, 14500 - age);
        timer = setTimeout(
          () => {
            void load();
          },
          Math.max(0, 9500 - age),
        );
      } catch {
        stop();
      }
    }
    show(undefined);
    setLocal(undefined);
    compare(undefined);
    fail(false);
    void Promise.resolve().then(load);
    return () => {
      live = false;
      clearTimeout(deadline);
      clearTimeout(timer);
    };
  }, [api, attempt, index, enrolled, peer, related?.status, related?.retry, tab, version]);
  function change(k: Tab) {
    select(k);
    root.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[tabs.indexOf(k)]?.focus();
  }
  function revisit(saved: Bookmark) {
    if (!data) return;
    if (saved.kind === 'event') {
      pick(saved.id);
      change('Overview');
    } else {
      const cursor = data.parts.items.findIndex((x) => x.component === saved.id);
      if (cursor === -1) return;
      layer(cursor);
      change('Evidence');
    }
    // Clear the preview synchronously, even on a second visit to the same source.
    // The next read checks the original signed identity and opaque handles.
    display(undefined);
    show(undefined);
    compare(undefined);
    retry((v) => v + 1);
  }
  const record = data?.record;
  if (restoring && data && data.record.reviewRestore && current?.pairedCapture && openCopies)
    return (
      <section className="investigation" ref={root}>
        <RestoreReview
          record={data.record}
          parts={data.parts}
          back={() => {
            returning.current = true;
            review(false);
          }}
          submit={(mode) => {
            if (
              expires.current !== undefined &&
              performance.now() < expires.current &&
              api.alive(data.record.epoch)
            )
              request({ kind: 'restore', attempt, mode });
            else {
              review(false);
              display(undefined);
              retry((n) => n + 1);
            }
          }}
        />
      </section>
    );
  const keys = current;
  const opening = record ? label(record.retry) : 'Attempt';
  return (
    <section ref={root} className="investigation" data-focus={focus} aria-label="Investigation">
      <div className="case-actions">
        <button
          type="button"
          className="jump"
          onClick={() => {
            if (locate(backLabel ? destinations.C02 : destinations.C03)) onBack();
          }}
        >
          ← {backLabel ?? 'Investigations'}
        </button>{' '}
        {tab === 'Overview' && (
          <button
            type="button"
            className="jump"
            aria-pressed={focus}
            onClick={() => toggle(!focus)}
          >
            {focus ? 'Exit focus' : 'Focus on outcome'}
          </button>
        )}
      </div>
      <div className="record-line">
        <h1 tabIndex={-1}>{record?.test ?? keys?.test ?? 'Investigation'}</h1>
        {record && (
          <div className="attempt-marks">
            {[
              mark(record.status, record.retry),
              related && related.retry !== null ? mark(related.status, related.retry) : null,
            ].map((item, i) => (
              <span key={i}>{item}</span>
            ))}
          </div>
        )}
      </div>
      <div className="record-line history-meta">
        <span>
          {opening}
          {keys?.pullRequest ? ' · PR ' + keys.pullRequest : ''}
          {record && <span> · {record.project}</span>}
          {keys?.run && <span> · Run {keys.run}</span>}
          {keys?.revision && <code> · {keys.revision.slice(0, 8)}</code>} · Read-only
        </span>
        {record && <span>Recorded · {stamp(record.created)}</span>}
      </div>
      <div className="chapter-line">
        <div
          role="tablist"
          aria-label="Investigation sections"
          onKeyDown={(event) => {
            const i = tabs.indexOf(tab);
            const next =
              event.key === 'ArrowLeft'
                ? i - 1
                : event.key === 'ArrowRight'
                  ? i + 1
                  : event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? tabs.length - 1
                      : null;
            if (next !== null) {
              event.preventDefault();
              change(tabs[(next + tabs.length) % tabs.length]!);
            }
          }}
        >
          {tabs.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              id={'show-' + name}
              tabIndex={name === tab ? 0 : -1}
              aria-controls="investigation-section"
              onClick={() => change(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {marks.length > 0 && data && (
        <details className="source-marks">
          <summary>Bookmarks · {marks.length}</summary>
          <p>Available while this investigation is open. Each visit rechecks the signed source.</p>
          {marks.map((saved) => {
            const position = data.parts.items.findIndex((item) => item.component === saved.id);
            const item = data.parts.items[position];
            const title =
              saved.kind === 'event'
                ? historyOf(data.record).find((event) => event.id === saved.id)?.title
                : item
                  ? roles[item.role] + ' · Component ' + (position + 1)
                  : undefined;
            return title ? (
              <button
                type="button"
                className="jump"
                onClick={() => revisit(saved)}
                key={saved.kind + saved.id}
              >
                {title}
              </button>
            ) : null;
          })}
        </details>
      )}
      <div role="tabpanel" tabIndex={0} id="investigation-section" aria-labelledby={'show-' + tab}>
        {failed ? (
          <div role="alert">
            <p>
              These details could not be verified. Check the project and refresh history if the
              selection has expired.
            </p>
            <button
              type="button"
              className="jump"
              onClick={() => {
                choose(0);
                point('detectedAt');
                change('Overview');
                retry(version + 1);
              }}
            >
              Check again
            </button>
          </div>
        ) : !record || !data ? (
          <p role="status">Checking the signed manifest…</p>
        ) : tab === 'Activity' ? (
          <ActivitySheet
            openOperation={(id) => {
              if (
                enrolled &&
                local?.attempt === attempt &&
                expires.current &&
                performance.now() < expires.current &&
                local.activity?.items.some((row) => row.operation === id) &&
                api.alive(data.record.epoch)
              )
                openOperation(id);
            }}
            data={data}
            paired={enrolled}
            local={local}
            select={(id) => {
              pick(id);
              change('Overview');
            }}
          />
        ) : tab === 'Findings' ? (
          <FindingsSheet
            record={record}
            linked={other}
            paired={enrolled}
            local={local}
            change={change}
            openCopies={openCopies}
            review={(copy) => {
              if (
                !enrolled ||
                !expires.current ||
                performance.now() >= expires.current ||
                local?.attempt !== attempt ||
                !local.copies?.items.includes(copy)
              )
                return;
              request({
                kind: 'runner',
                request: {
                  action: 'finding list',
                  handle: copy.handle,
                  generation: copy.generation,
                  revision: copy.revision,
                },
              });
            }}
          />
        ) : tab === 'Attempts' ? (
          <AttemptSheet
            data={data}
            other={other}
            checking={!!peer && !other}
            open={(id) => (id === attempt ? change('Evidence') : onOpen(id, attempt))}
          />
        ) : tab === 'Evidence' ? (
          <Inspector
            record={record}
            items={data.parts.items}
            part={part}
            index={index}
            pick={layer}
            marked={marked({ kind: 'component', id: data.parts.items[index]!.component })}
            toggleMark={() => update({ kind: 'component', id: data.parts.items[index]!.component })}
            compare={peer ? () => change('Attempts') : undefined}
          />
        ) : (
          <>
            {!focus && <Tracks data={data} selected={selected} pick={pick} />}
            <div className="case-columns" data-tab={tab}>
              <div>
                <h2>Test outcome</h2>
                <dl className="assertion">
                  <dt>Expected</dt>
                  <dd>{statuses[record.expected]}</dd>
                  <dt>Observed</dt>
                  <dd data-result={record.status}>{statuses[record.status]}</dd>
                </dl>
                <p>
                  {record.status !== record.expected
                    ? 'The recorded status differs from the expected status.'
                    : 'Status from the signed manifest.'}{' '}
                  Recorded assertion result: {record.assertion}. Assertion values were not recorded.
                </p>
                <Events record={record} selected={selected} pick={pick} />
                <button
                  className="jump"
                  type="button"
                  aria-pressed={marked(eventMark)}
                  onClick={() => update(eventMark)}
                >
                  {marked(eventMark) ? 'Remove event bookmark' : 'Bookmark event'}
                </button>
              </div>
              {!focus && (
                <div className="component-list">
                  <h2>Captured components</h2>
                  <Layers items={data.parts.items} index={index} choose={layer} />
                  <p className="selected-layer" aria-live="polite">
                    {data.parts.items[index] && (
                      <>
                        {roles[data.parts.items[index].role]} ·{' '}
                        {states[data.parts.items[index].state]} · checked{' '}
                        {stamp(data.parts.checkedAt)}
                        {data.parts.items[index].role !== 'database' &&
                          ' · No capture time linked to this layer.'}
                      </>
                    )}
                  </p>
                  {data.parts.items.map((item, i) => (
                    <button
                      key={i}
                      type="button"
                      aria-pressed={index === i}
                      onClick={() => {
                        layer(i);
                        change('Evidence');
                      }}
                    >
                      <span>{roles[item.role]}</span>
                      <span>{size(item)}</span>
                    </button>
                  ))}
                  <p>
                    <Glyph name="check" /> Signature verified · {record.completeness} capture
                  </p>
                  <p>
                    File checks here cover presence and size. Content integrity requires separate
                    verification.
                  </p>
                  <button type="button" className="jump" onClick={() => change('Evidence')}>
                    Inspect evidence →
                  </button>
                  <Exposure
                    key={record.attempt + record.manifest}
                    record={record}
                    review={
                      enrolled
                        ? (mode) => {
                            if (
                              record.reviewExport === mode &&
                              expires.current !== undefined &&
                              performance.now() < expires.current &&
                              api.alive(record.epoch)
                            )
                              request({ kind: 'exchange', attempt, mode });
                          }
                        : undefined
                    }
                    items={data.parts.items}
                  />
                  {!current && (
                    <p>
                      To see available restore, activity and findings controls, return to
                      Investigations, clear filters and open this attempt directly.
                    </p>
                  )}
                  {current?.pairedCapture && openCopies && (
                    <div className="originals">
                      <h2>Local copies</h2>
                      <p>
                        Review the separate working copies recorded for this attempt. The capture
                        stays read-only.
                      </p>
                      {record.reviewRestore && (
                        <div className="action-rail">
                          <Button
                            ref={restoreButton}
                            className="action"
                            onPress={() => review(true)}
                          >
                            Review restore
                          </Button>
                        </div>
                      )}
                      <button className="jump" type="button" onClick={openCopies}>
                        View working copies →
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
