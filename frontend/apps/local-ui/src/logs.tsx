import { useLayoutEffect, useRef, useState } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';

type Inputs = {
  attempt: Wire['Investigation'];
  copy: Wire['Environments']['items'][number] | undefined;
  parts: Wire['Components'];
  activity: Wire['Page'];
  checks: (() => void) | undefined;
  open: (operation: string) => void;
};
type Entry = {
  id: string;
  at: number | null;
  service: string;
  level: string;
  message: string;
  source: string;
  detail: string;
  version: string;
};
const channels = ['Captured', 'Live', 'Operations', 'Trace', 'Timeline'] as const;
type Channel = (typeof channels)[number];
function timestamp(t: number) {
  return new Date(t).toISOString().replace('T', ' ').slice(0, 19);
}
function collect({ attempt, parts, copy, activity }: Inputs, channel: Channel) {
  const { timing } = attempt;
  const entries: Entry[] = [];
  function add(
    id: string,
    at: number | null,
    service: string,
    level: string,
    message: string,
    source: string,
    detail: string,
  ) {
    entries.push({
      id,
      at,
      service,
      level,
      message,
      source,
      detail,
      version: [id, at, level, message, detail].join('/'),
    });
  }
  if (channel === 'Operations') {
    for (const row of activity.items) {
      const receipt = row.receipt;
      add(
        row.operation,
        row.created,
        'local',
        row.state,
        row.action,
        'Operation requested',
        'Event sequence ' +
          row.sequence +
          ' · ' +
          (receipt ? 'Receipt ' + receipt.result + ' · Exit ' + receipt.exit : 'No final receipt'),
      );
    }
  } else if (channel === 'Live') {
    if (copy) {
      add(
        'activity',
        copy.lastActive,
        'copy',
        copy.phase,
        'Last recorded activity',
        'Working copy ' + copy.number,
        'Generation ' +
          copy.generation +
          ' · Revision ' +
          copy.revision +
          ' · ' +
          copy.lastAction +
          ' · ' +
          (copy.outcome ?? 'No final outcome'),
      );
      if (copy.verifiedAt !== null)
        add(
          'checked',
          copy.verifiedAt,
          'checks',
          copy.verified ? 'verified' : 'recorded',
          'Service checks',
          'Local host',
          copy.verification.passed +
            ' passed · ' +
            copy.verification.failed +
            ' failed · ' +
            copy.verification.skipped +
            ' skipped',
        );
      if (copy.lastEdit)
        add(
          'edit',
          copy.lastEdit.at,
          'database',
          copy.lastEdit.outcome,
          'Temporary ' + copy.lastEdit.kind,
          'Local ticket',
          'Revision ' + copy.lastEdit.revision,
        );
    }
  } else {
    const origin = 'Attempt ' + (attempt.retry + 1) + ' · ' + attempt.origin;
    if (channel !== 'Trace') {
      add(
        'test',
        timing.detectedAt,
        'test',
        attempt.status,
        attempt.test,
        origin,
        'Expected ' +
          attempt.expected +
          ' · Observed ' +
          attempt.status +
          ' · Assertion ' +
          attempt.assertion,
      );
      const points = [
        [
          'start',
          timing.exportStart,
          'capture',
          'Export started',
          'Write state · ' + timing.writes,
        ],
        [
          'snapshot',
          timing.snapshotAt,
          'database',
          'Snapshot recorded',
          'Capture order · ' + timing.order,
        ],
        [
          'end',
          timing.exportEnd,
          'capture',
          'Export ended',
          'Completeness · ' + attempt.completeness,
        ],
        ['clean', timing.cleanupStart, 'cleanup', 'Cleanup started', 'Recorded by the producer'],
        ['settled', timing.cleanupEnd, 'cleanup', 'Cleanup ended', 'Outcome · ' + timing.cleanup],
      ] as const;
      for (const [id, at, service, message, detail] of points) {
        if (at !== null)
          add(id, at, service, id === 'settled' ? timing.cleanup : 'info', message, origin, detail);
      }
      add(
        'receipt',
        attempt.finalized,
        'evidence',
        attempt.completeness,
        'Capture finalized',
        origin,
        'Signed manifest · ' + attempt.selection,
      );
    }
    if (channel !== 'Timeline') {
      const role = channel === 'Trace' ? 'trace' : 'log';
      for (const part of parts.items.filter((p) => p.role === role)) {
        add(
          part.component,
          null,
          'evidence',
          part.state,
          role === 'trace' ? 'Playwright trace' : 'Log component',
          origin,
          (part.reason ? 'Reason · ' + part.reason + '. ' : '') +
            (part.bytes === null ? 'No size recorded.' : part.bytes + ' bytes recorded.') +
            ' Component metadata only.',
        );
      }
    }
  }
  return entries.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}
function Stream({
  channel,
  inputs,
  bookmarks,
  mark,
}: {
  channel: Channel;
  inputs: Inputs;
  bookmarks: string[];
  mark: (id: string) => void;
}) {
  const [filters, expandFilters] = useState(false);
  const [search, find] = useState(''),
    [service, filter] = useState(''),
    [only, pin] = useState(false);
  const [selected, pick] = useState<string>(),
    [comparison, compare] = useState<string>();
  const [since, start] = useState(''),
    [through, end] = useState('');
  const [anchor, hold] = useState<string[]>();
  const [finished, stop] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const eventHeading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const entries = collect(inputs, channel);
  const traces =
    channel === 'Trace' ? inputs.parts.items.filter((part) => part.role === 'trace') : [];
  const live = channel === 'Live' || channel === 'Operations';
  const ids = entries.map((e) => e.version);
  const unread = anchor ? ids.filter((id) => !anchor.includes(id)).length : 0;
  const services = [...new Set(entries.map((e) => e.service))];
  const text = search.trim().toLowerCase();
  const matches = entries.filter((e) => {
    if (only && !bookmarks.includes(e.id)) return false;
    if (service && e.service !== service) return false;
    const at = e.at === null ? '' : timestamp(e.at).slice(11, 19);
    if ((since && (!at || at < since)) || (through && (!at || at > through.padEnd(8, ':59'))))
      return false;
    return [e.message, e.detail, e.level, e.source, e.service, at]
      .join(' ')
      .toLowerCase()
      .includes(text);
  });
  const current = selected
    ? matches.find((e) => e.id === selected)
    : live && !anchor
      ? matches.at(-1)
      : matches[0];
  const other = matches.find((e) => e.id === comparison && e !== current);
  function focus(id: string) {
    pick(id);
    if (live && !anchor) hold(ids);
  }
  function latest(follow: boolean) {
    hold(follow ? undefined : ids);
    pick(follow ? undefined : matches.at(-1)?.id);
    const region = body.current;
    if (region) region.scrollTop = region.scrollHeight;
  }
  function reset() {
    find('');
    filter('');
    pin(false);
    start('');
    end('');
    pick(undefined);
    compare(undefined);
  }
  useLayoutEffect(() => {
    const region = body.current;
    if (
      region &&
      live &&
      !anchor &&
      !selected &&
      !finished &&
      current &&
      !region.contains(document.activeElement)
    )
      region.scrollTop = region.scrollHeight;
  }, [anchor, current?.version, selected, live, finished]);
  if (channel === 'Live' && !inputs.copy)
    return <p>Select a working copy to follow recorded service status.</p>;
  if (finished)
    return (
      <p>
        Follow ended.{' '}
        <button
          className="jump"
          type="button"
          onClick={() => {
            reset();
            hold(undefined);
            stop(false);
          }}
        >
          Reopen latest records
        </button>
      </p>
    );
  return (
    <div
      className="log-stream"
      onKeyDown={(e) => {
        if (
          e.key === '/' &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !(e.target instanceof HTMLInputElement)
        ) {
          e.preventDefault();
          searchBox.current?.focus();
        }
      }}
    >
      {channel === 'Trace' && (
        <p className="trace-availability">
          <strong>
            {traces.length === 0
              ? 'No trace metadata recorded.'
              : traces.every((part) => part.state === 'excluded' && part.reason === 'policy')
                ? 'Playwright trace excluded by policy.'
                : 'Trace availability from the manifest.'}
          </strong>{' '}
          These profiles have no approved trace player or sanitized browser steps.
        </p>
      )}
      <div className="log-toolbar">
        <input
          ref={searchBox}
          type="search"
          maxLength={100}
          value={search}
          onChange={(e) => find(e.currentTarget.value)}
          aria-label="Search events"
          placeholder="Search events    /"
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="button"
          className="log-options"
          aria-expanded={filters}
          onClick={() => expandFilters(!filters)}
        >
          Filters{service || only || since || through ? ' · on' : ''}
        </button>
        <div className="log-options-list" data-open={filters}>
          <select
            aria-label="Event service"
            value={service}
            onChange={(e) => filter(e.currentTarget.value)}
          >
            <option value="">All services</option>
            {services.map((s) => (
              <option value={s} key={s}>
                {s}
              </option>
            ))}
          </select>
          <button type="button" aria-pressed={only} onClick={() => pin(!only)}>
            Bookmarks
          </button>
          <details>
            <summary>Time · UTC</summary>
            <label>
              From{' '}
              <input
                type="time"
                step="1"
                value={since}
                onChange={(e) => start(e.currentTarget.value)}
              />
            </label>
            <label>
              Through{' '}
              <input
                type="time"
                step="1"
                value={through}
                onChange={(e) => end(e.currentTarget.value)}
              />
            </label>
          </details>
        </div>
        {current && (
          <button className="log-jump" type="button" onClick={() => eventHeading.current?.focus()}>
            Event {matches.indexOf(current) + 1} details ↓
          </button>
        )}
        <span role="status">
          {matches.length} of {entries.length} {entries.length === 1 ? 'event' : 'events'} shown
        </span>
      </div>
      {live && (
        <div className="log-follow">
          <span>{anchor ? 'Selection paused' : 'Following latest'} · Refresh every 10 s</span>
          <button type="button" onClick={() => latest(!!anchor)}>
            {anchor ? 'Resume follow' : 'Pause follow'}
          </button>
          {anchor && (
            <button type="button" onClick={() => latest(false)}>
              {unread} updated · Jump once
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              reset();
              stop(true);
            }}
          >
            End view
          </button>
        </div>
      )}
      {channel === 'Operations' && inputs.activity.next && (
        <p>Latest operation window only. Earlier entries are available in Operations.</p>
      )}
      {channel === 'Live' && (
        <p>
          Recorded checks and state changes only. The sample profile does not collect daemon output.
          {inputs.checks ? (
            <button type="button" className="jump" onClick={inputs.checks}>
              Review service check details →
            </button>
          ) : (
            ' A running full copy and separate terminal permission are required for check details.'
          )}
        </p>
      )}
      {channel === 'Captured' && (
        <p>Signed attempt events and log availability. Raw output is withheld.</p>
      )}
      {channel === 'Timeline' && <p>Recorded timestamps only. Missing spans are omitted.</p>}
      {anchor && selected && !entries.some((e) => e.id === selected) && (
        <p role="status">
          The selected event left the current window. Check the latest records before comparing.
        </p>
      )}
      {current ? (
        <div className="log-body">
          <div
            className="log-rows"
            ref={body}
            onScroll={(e) => {
              const target = e.currentTarget;
              if (
                live &&
                !anchor &&
                target.scrollHeight - target.scrollTop - target.clientHeight > 12
              ) {
                hold(ids);
                pick(current.id);
              }
            }}
            role="group"
            aria-label="Events"
          >
            <div className="log-columns" aria-hidden="true">
              <span>UTC</span>
              <span>Service</span>
              <span>State</span>
              <span>Event</span>
            </div>
            {matches.map((e, index) => (
              <button
                type="button"
                key={e.id}
                className="log-columns"
                aria-current={current === e ? 'true' : undefined}
                tabIndex={e === current ? 0 : -1}
                onClick={() => focus(e.id)}
                onKeyDown={(ev) => {
                  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) return;
                  ev.preventDefault();
                  const n =
                    ev.key === 'Home'
                      ? 0
                      : ev.key === 'End'
                        ? matches.length - 1
                        : index + (ev.key === 'ArrowDown' ? 1 : -1);
                  const item = matches[n];
                  if (item) {
                    focus(item.id);
                    body.current?.querySelectorAll('button')[n]?.focus();
                  }
                }}
              >
                <span>{e.at === null ? '—' : timestamp(e.at).slice(11)}</span>
                <span>{e.service}</span>
                <span data-bad={['failed', 'uncertain', 'corrupt'].includes(e.level)}>
                  {e.level}
                </span>
                <span>
                  {bookmarks.includes(e.id) ? '★ ' : ''}
                  {e.message}
                </span>
              </button>
            ))}
          </div>
          <aside>
            <div className="db-title">
              <h3 ref={eventHeading} tabIndex={-1}>
                Event details
              </h3>
              <span>
                {matches.indexOf(current) + 1} / {matches.length}
              </span>
            </div>
            <div aria-live="polite">
              <strong>{current.message}</strong>
              {current.id === 'test' ? (
                <dl className="bench-delta">
                  <div>
                    <dt>Expected</dt>
                    <dd>{inputs.attempt.expected}</dd>
                  </div>
                  <div>
                    <dt>Observed</dt>
                    <dd data-fail={inputs.attempt.status === 'failed'}>{inputs.attempt.status}</dd>
                  </div>
                  <div>
                    <dt>Assertion</dt>
                    <dd>{inputs.attempt.assertion}</dd>
                  </div>
                </dl>
              ) : (
                <p>{current.detail}</p>
              )}
            </div>
            <dl className="bench-delta">
              <div>
                <dt>Time</dt>
                <dd>{current.at === null ? 'Unavailable' : timestamp(current.at) + ' UTC'}</dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>{current.source}</dd>
              </div>
              <div>
                <dt>State</dt>
                <dd>{current.level}</dd>
              </div>
            </dl>
            <div className="log-toolbar">
              <button
                type="button"
                aria-pressed={bookmarks.includes(current.id)}
                onClick={() => mark(current.id)}
              >
                Bookmark
              </button>
              {matches.length > 1 && (
                <button type="button" onClick={() => compare(comparison ? undefined : current.id)}>
                  {comparison ? 'End comparison' : 'Compare events'}
                </button>
              )}
            </div>
            {comparison &&
              (other ? (
                <div className="log-pair">
                  <h4>Compared with</h4>
                  <strong>{other.message}</strong>
                  <p>
                    {other.level} → {current.level}
                  </p>
                  <p>{other.detail}</p>
                  {other.at !== null && current.at !== null && (
                    <p>Time difference · {Math.abs(current.at - other.at)} ms</p>
                  )}
                </div>
              ) : (
                <p>
                  {comparison === current.id
                    ? 'Choose another event to compare.'
                    : 'Reference unavailable under these filters.'}
                </p>
              ))}
            {channel === 'Operations' && (
              <button type="button" className="jump" onClick={() => inputs.open(current.id)}>
                Inspect this operation →
              </button>
            )}
          </aside>
        </div>
      ) : (
        <div className="log-empty">
          <h3>
            {selected
              ? 'Selected event is outside this view'
              : entries.length
                ? 'No matching events'
                : 'No events recorded'}
          </h3>
          {selected && matches.length > 0 && (
            <button type="button" className="jump" onClick={() => pick(undefined)}>
              Show matching events
            </button>
          )}
          {entries.length > 0 && (
            <button type="button" className="jump" onClick={reset}>
              Clear filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
export function Logs(inputs: Inputs) {
  const [channel, set] = useState<Channel>('Captured');
  return (
    <LogView
      key={[inputs.copy?.handle, inputs.copy?.generation, inputs.copy?.revision].join(':')}
      inputs={inputs}
      channel={channel}
      set={set}
    />
  );
}
function LogView({
  inputs,
  channel,
  set,
}: {
  inputs: Inputs;
  channel: Channel;
  set: (value: Channel) => void;
}) {
  const [bookmarks, save] = useState<string[]>([]);
  return (
    <section className="log-book" aria-label="Event viewer">
      <div className="fact-format" role="group" aria-label="Event channel">
        {channels.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={channel === item}
            onClick={() => set(item)}
          >
            {item}
          </button>
        ))}
      </div>
      <Stream
        key={channel}
        inputs={inputs}
        channel={channel}
        bookmarks={bookmarks}
        mark={(id) =>
          save((list) =>
            list.includes(id) ? list.filter((item) => item !== id) : [...list.slice(-49), id],
          )
        }
      />
      <p>Bookmarks stay in this view only. Up to 50 recent selections.</p>
    </section>
  );
}
