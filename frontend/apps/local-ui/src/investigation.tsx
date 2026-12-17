import type { Wire } from '@freezeci/contracts/descriptor';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Session } from './session';
import { Layers } from './attempts';
import { Glyph } from '@freezeci/ui';

type Row = Wire['Investigations']['items'][number];
type Detail = { record: Wire['Investigation']; parts: Wire['Components'] };
type Props = {
  api: Session;
  attempt: string;
  items: Row[];
  source: string | undefined;
  onOpen: (attempt: string, source: string) => void;
  onBack: () => void;
  backLabel?: string;
};
type Part = Wire['Component'];
const roles = {
  image: 'Application image',
  database: 'Database snapshot',
  trace: 'Browser trace',
  log: 'Log',
  screenshot: 'Screenshot',
};
const states = {
  present: 'Present',
  missing: 'Missing',
  omitted: 'Omitted from import',
  corrupt: 'Wrong size',
  excluded: 'Excluded by policy',
  failed: 'Capture failed',
};
const statuses = {
  passed: 'Passed',
  failed: 'Failed',
  timedOut: 'Timed out',
  interrupted: 'Interrupted',
  skipped: 'Skipped',
  unknown: 'Unknown',
};
const tabs = ['Overview', 'Evidence', 'Attempts'] as const;
type Tab = (typeof tabs)[number];
function stamp(t: number | null) {
  if (t === null) return 'Time unknown';
  const value = new Date(t).toISOString();
  return <time dateTime={value}>{value.slice(0, -1).replace('T', ' ')} UTC</time>;
}
function size(part: Part | Wire['Components']['items'][number]) {
  if (part.bytes === null || part.state !== 'present') return states[part.state];
  return part.bytes >= 1048576
    ? (part.bytes / 1048576).toFixed(1) + ' MiB'
    : part.bytes >= 1024
      ? (part.bytes / 1024).toFixed(1) + ' KiB'
      : part.bytes + ' B';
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
          {known && (
            <>
              <path d={'M8 4H' + sourceEnd} />
              <path d={'M' + sourceEnd + ' 1v6'} />
            </>
          )}
        </svg>
        <strong>
          {!known ? 'Order unknown' : cleanup ? 'Cleanup ' + t.cleanup : 'Removal unconfirmed'}
        </strong>
        <span>DB snapshot</span>
        <svg viewBox="0 0 100 8" aria-hidden="true" preserveAspectRatio="none">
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
export function Investigation({ api, attempt, items, source, onBack, onOpen, backLabel }: Props) {
  const [data, display] = useState<Detail>();
  const [tab, select] = useState<Tab>('Overview');
  const [failed, fail] = useState(false);
  const [focus, toggle] = useState(false);
  const [index, choose] = useState(0);
  const [selected, point] = useState<Fact['id']>('detectedAt');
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
  const [part, show] = useState<Part>();
  const [other, compare] = useState<Detail>();
  const [version, retry] = useState(0);
  const expires = useRef<number | undefined>(undefined);
  const root = useRef<HTMLElement>(null);
  const current = items.find((row) => row.attempt === attempt);
  const paired = items.find((row) => row.attempt === source && row.related?.attempt === attempt);
  const related = current ? current.related : paired;
  const peer = related?.attempt;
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
        const entry = parts.items[index];
        const projected =
          entry && tab === 'Evidence'
            ? await host.component(attempt, record.manifest, entry.component)
            : undefined;
        if (!live) return;
        const linked = peer && tab === 'Attempts' ? await host.inspect(peer) : undefined;
        if (!live) return;
        const age = performance.now() - started;
        if (age >= 14500) {
          stop();
          return;
        }
        clearTimeout(deadline);
        expires.current = started + 14500;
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
    compare(undefined);
    fail(false);
    void Promise.resolve().then(load);
    return () => {
      live = false;
      clearTimeout(deadline);
      clearTimeout(timer);
    };
  }, [api, attempt, index, peer, tab, version]);
  function change(k: Tab) {
    select(k);
    root.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[tabs.indexOf(k)]?.focus();
  }
  const record = data?.record;
  const keys = current;
  const opening = record ? label(record.retry) : 'Attempt';
  return (
    <section ref={root} className="investigation" data-focus={focus} aria-label="Investigation">
      <button type="button" className="jump" onClick={onBack}>
        ← {backLabel ?? 'Investigations'}
      </button>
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
          {keys?.revision && <code> · {keys.revision.slice(0, 8)}</code>} · Read-only
        </span>
        {record && stamp(record.created)}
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
        {tab === 'Overview' && (
          <button
            type="button"
            className="jump"
            aria-pressed={focus}
            onClick={() => toggle(!focus)}
          >
            {focus ? 'Exit focus' : 'Focus'}
          </button>
        )}
      </div>
      <div role="tabpanel" tabIndex={0} id="investigation-section" aria-labelledby={'show-' + tab}>
        {failed ? (
          <div role="alert">
            <p>
              These details could not be verified. Check the project and refresh history if the
              selection has expired.
            </p>
            <button type="button" className="jump" onClick={() => retry(version + 1)}>
              Check again
            </button>
          </div>
        ) : !record || !data ? (
          <p role="status">Checking the signed manifest…</p>
        ) : tab === 'Attempts' ? (
          <section>
            <h2>Linked attempts</h2>
            <div className="compare-attempts">
              {[data, other]
                .filter((item): item is Detail => !!item)
                .sort((a, b) => a.record.retry - b.record.retry)
                .map(({ record: r, parts }) => (
                  <div key={r.attempt}>
                    <h3>{mark(r.status, r.retry)}</h3>
                    <dl>
                      <dt>Detected</dt>
                      <dd>{stamp(r.timing.detectedAt)}</dd>
                      <dt>Expected</dt>
                      <dd>{statuses[r.expected]}</dd>
                      <dt>Observed</dt>
                      <dd>{statuses[r.status]}</dd>
                      <dt>Assertion</dt>
                      <dd>{r.assertion}</dd>
                      <dt>Present by size</dt>
                      <dd>
                        {parts.items.filter((item) => item.state === 'present').length} of{' '}
                        {parts.items.length}
                      </dd>
                      <dt>Cleanup</dt>
                      <dd>{r.timing.cleanup}</dd>
                    </dl>
                    <button
                      type="button"
                      className="jump"
                      onClick={() =>
                        r.attempt === attempt ? change('Evidence') : onOpen(r.attempt, attempt)
                      }
                    >
                      {r.attempt === attempt
                        ? 'Inspect evidence'
                        : 'Open ' + label(r.retry).toLowerCase()}
                    </button>
                  </div>
                ))}
            </div>
            <p>
              {other
                ? 'Each attempt retains its own evidence. A later result cannot explain the original failure.'
                : 'No unique signed comparison is available for this attempt.'}
            </p>
          </section>
        ) : (
          <>
            {tab === 'Overview' && !focus && <Tracks data={data} selected={selected} pick={pick} />}
            <div className="case-columns" data-tab={tab}>
              {tab === 'Overview' && (
                <div>
                  <h2>{record.assertion === 'mismatch' ? 'Assertion mismatch' : 'Test outcome'}</h2>
                  <dl className="assertion">
                    <dt>Expected</dt>
                    <dd>{statuses[record.expected]}</dd>
                    <dt>Observed</dt>
                    <dd data-result={record.status}>{statuses[record.status]}</dd>
                  </dl>
                  <p>Test status from the signed manifest. Assertion values were not recorded.</p>
                  <Events record={record} selected={selected} pick={pick} />
                </div>
              )}
              {(tab !== 'Overview' || !focus) && (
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
                        if (tab !== 'Evidence') change('Evidence');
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
                  {tab === 'Overview' ? (
                    <button type="button" className="jump" onClick={() => change('Evidence')}>
                      Inspect evidence →
                    </button>
                  ) : (
                    <details>
                      <summary>Manifest and signer</summary>
                      <dl>
                        <dt>Source</dt>
                        <dd>
                          {record.origin} · {record.selection}
                        </dd>
                        <dt>Manifest SHA-256</dt>
                        <dd>
                          <code>{record.manifest}</code>
                        </dd>
                        <dt>Signing key ID</dt>
                        <dd>
                          <code>{record.signer}</code>
                        </dd>
                        <dt>Retention</dt>
                        <dd>
                          {record.pinned ? 'Pinned' : 'Review due'} · {stamp(record.reviewAt)}
                        </dd>
                      </dl>
                    </details>
                  )}
                </div>
              )}
              {tab === 'Evidence' && part && (
                <div>
                  <h2>{roles[part.role]}</h2>
                  <dl>
                    <dt>Availability</dt>
                    <dd>
                      {states[part.state]}
                      {part.reason && ' · ' + part.reason}
                    </dd>
                    <dt>Required for</dt>
                    <dd>
                      {part.requiredFor === 'both'
                        ? 'Both restore modes'
                        : part.requiredFor === 'full'
                          ? 'Full restore'
                          : 'Optional'}
                    </dd>
                    <dt>Recorded size</dt>
                    <dd>
                      {part.bytes === null ? 'Unknown' : part.bytes.toLocaleString() + ' bytes'}
                    </dd>
                    <dt>SHA-256</dt>
                    <dd>
                      <code>{part.sha256 ?? 'Not recorded'}</code>
                    </dd>
                    <dt>Checked</dt>
                    <dd>{stamp(part.checkedAt)}</dd>
                  </dl>
                  <p>
                    Original evidence stays read-only. These details contain no component contents
                    or database rows.
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
