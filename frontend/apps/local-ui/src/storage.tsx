import { useLayoutEffect, useState, useRef } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';
import { Button, Glyph } from '@freezeci/ui';
import type { Session } from './session';
import { Refused } from './client';

type Usage = Wire['Storage'];
type Dependencies = Wire['Dependencies'];
type Sample = Pick<
  Usage,
  'physical' | 'reserved' | 'checkedAt' | 'capacity' | 'warningPercent' | 'criticalPercent'
>;
const views = [
  'Overview',
  'Explorer',
  'Space map',
  'Cleanup',
  'Usage history',
  'Limits and location',
] as const;
type Mode = (typeof views)[number];
function bytes(n: number) {
  if (n < 1000) return n + ' B';
  const unit = n >= 1e9 ? 'GB' : n >= 1e6 ? 'MB' : 'kB';
  return (
    (n / (unit === 'GB' ? 1e9 : unit === 'MB' ? 1e6 : 1000)).toLocaleString('en', {
      maximumFractionDigits: 2,
    }) +
    ' ' +
    unit
  );
}
function observed(t: number, compact = false) {
  const iso = new Date(t).toISOString();
  return <time dateTime={iso}>{iso.slice(0, compact ? 19 : -1).replace('T', ' ')} UTC</time>;
}
function History({ samples }: { samples: Sample[] }) {
  const [chart, showChart] = useState(true);
  const [index, select] = useState(samples.length - 1);
  const current = samples[index];
  if (!current) return <p>No usage checks in this view.</p>;
  const before = samples[index - 1];
  const change = before
    ? current.physical + current.reserved - before.physical - before.reserved
    : null;
  const top = Math.max(
    1,
    ...samples.map((row) => Math.max(row.capacity, row.physical + row.reserved)),
  );
  const y = (n: number) => 208 - 192 * (n / top);
  const column = 620 / samples.length;
  const width = Math.min(46, column * 0.66);
  const markers = [current.warningPercent, current.criticalPercent];
  return (
    <div className="storage-pair">
      <section>
        <div className="record-line">
          <h2>Measured commitments · {bytes(current.physical + current.reserved)}</h2>
          <div className="fact-format" role="group" aria-label="History display">
            <button type="button" aria-pressed={chart} onClick={() => showChart(true)}>
              Chart
            </button>
            <button type="button" aria-pressed={!chart} onClick={() => showChart(false)}>
              Table
            </button>
          </div>
        </div>
        <p>Up to 20 checks in this view, in refresh order. Time between checks varies.</p>
        {chart ? (
          <>
            <div className="run-tools">
              <span>Stored + reserved</span>
              <span>Scale 0 – {bytes(top)}</span>
            </div>
            <svg aria-hidden="true" className="usage-history" viewBox="0 0 640 228">
              {samples.map((s, i) => {
                const x = 10 + column * (i + 0.5) - width / 2;
                const storedY = y(s.physical);
                const committed = y(s.physical + s.reserved);
                return (
                  <g key={i} opacity={index === i ? 1 : 0.63}>
                    <rect data-slot="0" x={x} y={storedY} width={width} height={208 - storedY} />
                    <rect
                      data-slot="7"
                      x={x}
                      y={committed}
                      width={width}
                      height={storedY - committed}
                    />
                    {index === i && <line x1={x - 3} x2={x + width + 3} y1={217} y2={217} />}
                  </g>
                );
              })}
              {markers.map((percent) => {
                const at = y((current.capacity * percent) / 100);
                return <line key={percent} strokeDasharray="6 5" x1={6} x2={634} y1={at} y2={at} />;
              })}
            </svg>
            <p>Dashed lines mark {markers.join('% and ')}% of the selected limit.</p>
            <label className="usage-slider">
              Check {index + 1} of {samples.length}
              <input
                type="range"
                min={1}
                max={samples.length}
                value={index + 1}
                disabled={samples.length === 1}
                aria-label="Storage check"
                aria-valuetext={
                  'Check ' +
                  (index + 1) +
                  ', ' +
                  bytes(current.physical + current.reserved) +
                  ' committed'
                }
                onChange={(event) => select(Number(event.currentTarget.value) - 1)}
              />
            </label>
          </>
        ) : (
          <div role="group" aria-label="Select an observation">
            {samples.map((item, i) => (
              <button
                className="usage-line"
                type="button"
                key={i}
                aria-pressed={index === i}
                onClick={() => select(i)}
              >
                {observed(item.checkedAt)}
                <span>{bytes(item.physical)} stored</span>
                <span>{bytes(item.reserved)} reserved</span>
                <strong>
                  {bytes(item.physical + item.reserved)} / {bytes(item.capacity)}
                </strong>
              </button>
            ))}
          </div>
        )}
      </section>
      <aside>
        <div aria-live="polite" aria-atomic="true">
          <h2>{observed(current.checkedAt)}</h2>
          <strong className="usage-figure">{bytes(current.physical + current.reserved)}</strong>
          <p>Committed against {bytes(current.capacity)}</p>
          <dl className="bench-delta">
            <div>
              <dt>Stored</dt>
              <dd>{bytes(current.physical)}</dd>
            </div>
            <div>
              <dt>Reserved</dt>
              <dd>{bytes(current.reserved)}</dd>
            </div>
            <div>
              <dt>Since previous check</dt>
              <dd>
                {change === null
                  ? 'First check'
                  : change === 0
                    ? 'Unchanged'
                    : (change > 0 ? '+' : '−') + bytes(Math.abs(change))}
              </dd>
            </div>
          </dl>
        </div>
        <h2>Forecast unavailable</h2>
        <p>
          A short series of manual checks cannot establish a reliable growth rate. Refresh to
          measure again.
        </p>
      </aside>
    </div>
  );
}

function entries(u: Usage) {
  return [
    ['Application images', u.images, 'Distinct image objects count once, even across attempts.'],
    [
      'Database snapshots',
      u.databases,
      'Encrypted database objects. Running PostgreSQL volumes are separate.',
    ],
    ['Checkpoints', u.checkpoints, 'Saved working states keep references to their source.'],
    [
      'Other evidence',
      u.physical -
        u.images -
        u.databases -
        u.checkpoints -
        u.staged -
        u.quarantined -
        u.pendingDeletion,
      'Other distinct capture objects on disk.',
    ],
    ['Staged files', u.staged, 'Includes measured external staging during transfers.'],
    ['Quarantine', u.quarantined, 'Ownership must be established before removal.'],
    ['Pending removal', u.pendingDeletion, 'Only a reconciliation can confirm release.'],
  ] as const;
}
function Breakdown({ u, map }: { u: Usage; map: boolean }) {
  const rows = entries(u);
  const [selected, select] = useState(0);
  const row = rows[selected]!;
  const share = u.physical ? ((100 * row[1]) / u.physical).toFixed(2) + '%' : undefined;
  const categories = (
    <div className="usage-categories" role="group" aria-label="Storage categories">
      {rows.map(([title, value], index) => (
        <button
          type="button"
          key={title}
          data-slot={index}
          className="usage-line"
          aria-pressed={selected === index}
          onClick={() => select(index)}
        >
          <span aria-hidden="true">{map ? index + 1 : null}</span>
          <span>
            {title}
            {index === selected && (
              <>
                <span aria-hidden="true"> ✓</span>
                {share && <small className="usage-share">{share} of stored bytes</small>}
              </>
            )}
          </span>
          <strong>{bytes(value)}</strong>
        </button>
      ))}
    </div>
  );
  const boxes: { x: number; y: number; width: number; height: number; id: number }[] = [];
  let x = 0,
    y = 0,
    width = 640,
    height = 330,
    remaining = u.physical;
  for (const { size, id } of rows
    .map(([, size], id) => ({ size, id }))
    .filter((r) => r.size > 0)
    .sort((a, b) => b.size - a.size)) {
    const vertical = width >= height;
    const w = vertical ? (width * size) / remaining : width,
      h = vertical ? height : (height * size) / remaining;
    boxes.push({ x, y, width: w, height: h, id });
    if (vertical) {
      width -= w;
      x += w;
    } else {
      height -= h;
      y += h;
    }
    remaining -= size;
  }
  return (
    <div className="storage-pair" data-map={map}>
      <div>
        <h2>
          {map ? 'Space map · ' : null}
          {bytes(u.physical)} stored
        </h2>
        {map && u.physical > 0 && (
          <svg className="space-map" viewBox="0 0 640 330" aria-hidden="true">
            {boxes.map((b) => (
              <g
                key={b.id}
                data-slot={b.id}
                data-active={selected === b.id}
                data-room={b.width >= 460 && b.height >= 122}
              >
                <rect x={b.x} y={b.y} width={b.width} height={b.height} />
                {b.width >= 215 && b.height >= 76 ? (
                  <>
                    <text x={b.x + 14} y={b.y + b.height - 44}>
                      {rows[b.id]![0]}
                    </text>
                    <text x={b.x + 14} y={b.y + b.height - 16}>
                      {bytes(rows[b.id]![1])}
                    </text>
                  </>
                ) : b.width >= 32 && b.height >= 32 ? (
                  <text
                    x={b.x + b.width / 2}
                    y={b.y + b.height / 2}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {b.id + 1}
                  </text>
                ) : null}
              </g>
            ))}
          </svg>
        )}
        <p>
          Physical storage by category. Select a row to inspect its share. Reservations and Docker
          volumes are excluded.
        </p>
        {!map && categories}
      </div>
      {map && categories}
      <aside aria-live="polite">
        <h2>{row[0]}</h2>
        <p className="usage-figure">{row[1].toLocaleString('en')} B</p>
        <p>
          {share ? share + ' of stored bytes. ' : ''}
          {row[2]}
        </p>
        <h3>Whole library</h3>
        <dl className="bench-delta">
          {(
            [
              ['Logical payload', u.logical],
              ['Unique payload', u.uniquePayload],
              ['Deduplication savings', u.deduplicationSavings],
              ['Pinned objects', u.pinned],
              ['Last recorded working volumes', u.workingVolumesLastObserved],
            ] as const
          ).map(([k, value]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{bytes(value)}</dd>
            </div>
          ))}
        </dl>
        <p>
          Payload figures exclude encryption overhead. Pinned and shared bytes overlap the totals.
          Docker image layers are shared and unattributed.
        </p>
      </aside>
    </div>
  );
}
function Selected({
  review,
  cleanup,
  refresh,
  disabled,
}: {
  review: Dependencies;
  cleanup: boolean;
  refresh: () => void;
  disabled: boolean;
}) {
  const shared = review.parts.reduce((n, p) => n + (p.present && p.shared ? p.bytes : 0), 0);
  return (
    <div className="storage-pair">
      <div>
        <h2>{cleanup ? 'Review one capture' : 'Paired capture'}</h2>
        <p>
          {review.days}-day review period · {observed(review.reviewAt)}
        </p>
        {review.parts.map((part, i) => (
          <div className="usage-line" key={i}>
            <strong>{part.role}</strong>
            <span>
              {!part.present
                ? 'Check required'
                : part.shared
                  ? 'Shared · keep'
                  : review.eligible
                    ? 'Unique · eligible'
                    : 'Retained'}
            </span>
            <span>{bytes(part.bytes)}</span>
          </div>
        ))}
        <p>
          File checks cover recorded size and presence only. Storage outside this capture is
          excluded from the selection.
        </p>
        <Button className="quiet-action" isDisabled={disabled} onPress={refresh}>
          Recheck dependencies
        </Button>
      </div>
      <aside>
        <h2>{review.eligible ? 'Eligible for review' : 'Protected or not yet due'}</h2>
        <dl className="bench-delta">
          <div>
            <dt>Pin</dt>
            <dd>{review.pinned ? 'Pinned' : 'None'}</dd>
          </div>
          <div>
            <dt>Working resources</dt>
            <dd>{review.active}</dd>
          </div>
          <div>
            <dt>Modified or pending</dt>
            <dd>{review.modified}</dd>
          </div>
          <div>
            <dt>Checkpoints</dt>
            <dd>{review.checkpoints}</dd>
          </div>
          <div>
            <dt>Operation hold</dt>
            <dd>{review.pending ? 'Yes' : 'No'}</dd>
          </div>
          <div>
            <dt>Shared · kept</dt>
            <dd>{bytes(shared)}</dd>
          </div>
        </dl>
        {review.integrity !== 'observed' && (
          <p role="alert">Resolve missing files or catalog inconsistencies first.</p>
        )}
        <p className="usage-figure">{bytes(review.estimate)}</p>
        <p>Estimated removal. Actual disk space freed may differ. No files have been removed.</p>
        {cleanup && review.eligible && (
          <>
            <p>
              Removal permanently retires this evidence. Shared objects and the audit record stay.
              In the paired terminal, type the following to close all tabs and preview the exact
              capture and library.
            </p>
            <code>review cleanup</code>
            <p>
              For a separate decision, use <code>review cleanup --apply</code> while paired. The
              terminal checks eligibility again and asks for the exact capture ID. If the plan
              changes, decline and inspect the new references.
            </p>
          </>
        )}
      </aside>
    </div>
  );
}
const policies = [
  ['capacity', 'Capacity (bytes)'],
  ['minimumFree', 'Free space reserve (bytes)'],
  ['retentionDays', 'Unpinned review (days)'],
  ['warningPercent', 'First warning (%)'],
  ['criticalPercent', 'Critical warning (%)'],
] as const;
function Limits({ data }: { data: Usage }) {
  const initial = {
    capacity: String(data.capacity),
    minimumFree: String(data.minimumFree),
    retentionDays: String(data.retentionDays),
    warningPercent: String(data.warningPercent),
    criticalPercent: String(data.criticalPercent),
  };
  const [draft, change] = useState(initial);
  const dirty = policies.some(([key]) => initial[key] !== draft[key]);
  const used = data.physical + data.reserved;
  const capacity = Number(draft.capacity);
  const reserve = Number(draft.minimumFree);
  const warning = Number(draft.warningPercent),
    critical = Number(draft.criticalPercent);
  const error = policies.some(
    ([key]) => !/^[1-9][0-9]{0,15}$/.test(draft[key]) || !Number.isSafeInteger(Number(draft[key])),
  )
    ? 'Use positive whole numbers only.'
    : reserve < 536870912
      ? 'Keep at least 512 MiB free on the library volume.'
      : capacity < used
        ? 'Capacity cannot be below the measured commitments in this preview.'
        : Number(draft.retentionDays) > 36500
          ? 'The review interval cannot exceed 36,500 days.'
          : warning >= critical || critical > 100
            ? 'Keep the first warning below the critical warning and both at or below 100%.'
            : '';
  const available = Math.max(
    0,
    Math.min(data.diskFree - reserve - data.recoveryHeadroom, capacity - data.physical) -
      data.reserved,
  );
  return (
    <section>
      <h2>Local policy</h2>
      <dl className="bench-delta">
        <div>
          <dt>Evidence capacity</dt>
          <dd>{bytes(data.capacity)}</dd>
        </div>
        <div>
          <dt>First warning</dt>
          <dd>{data.warningPercent}% committed</dd>
        </div>
        <div>
          <dt>Critical warning</dt>
          <dd>{data.criticalPercent}% committed</dd>
        </div>
        <div>
          <dt>Review unpinned evidence</dt>
          <dd>
            After {data.retentionDays} {data.retentionDays === 1 ? 'day' : 'days'}
          </dd>
        </div>
        <div>
          <dt>Automatic deletion</dt>
          <dd>Off</dd>
        </div>
      </dl>
      <details className="usage-policy">
        <summary>Preview new limits</summary>
        <p>
          Applies to this library. A shorter project review period still takes precedence. Existing
          captures keep their recorded review dates.
        </p>
        {policies.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              value={draft[key]}
              inputMode="numeric"
              maxLength={16}
              autoComplete="off"
              onChange={(e) => change({ ...draft, [key]: e.currentTarget.value })}
            />
          </label>
        ))}
        <button className="jump" type="button" onClick={() => change(initial)} disabled={!dirty}>
          Reset draft
        </button>
        {dirty &&
          (error ? (
            <p role="alert">{error}</p>
          ) : (
            <>
              <p role="status">
                Estimated available space would change from {bytes(data.available)} to{' '}
                {bytes(available)}.{' '}
                {(100 * used) / capacity >= critical
                  ? 'Critical threshold reached.'
                  : (100 * used) / capacity >= warning
                    ? 'Warning threshold reached.'
                    : 'Below the first warning.'}
              </p>
              <p>
                Type this in the pairing terminal to close all tabs and review the new limits for
                the same library.
              </p>
              <code>review limits {policies.map(([key]) => draft[key]).join(' ')}</code>
              <p>
                For a separate decision, append <strong>--apply</strong> while paired. Compare the
                fresh terminal plan before approving. This never removes evidence.
              </p>
            </>
          ))}
      </details>
    </section>
  );
}
export function Storage({
  api,
  blocked,
  open,
}: {
  api: Session;
  blocked: boolean;
  open: () => void;
}) {
  const [tab, select] = useState<Mode>('Overview');
  const [revision, request] = useState(0);
  const [data, show] = useState<Usage>();
  const [review, detail] = useState<Dependencies>();
  const [history, samples] = useState<Sample[]>([]);
  const [error, tell] = useState('');
  const [checking, wait] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = useRef(false);
  const stamp = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    let live = true;
    const until = performance.now() + 44500;
    const close = () => {
      if (!live) return;
      live = false;
      stamp.current++;
      clearTimeout(pending.current);
      busy.current = false;
      wait(false);
      show(undefined);
      samples([]);
      detail(undefined);
      tell('Storage information cleared. Refresh to check this machine again.');
    };
    const timer = setTimeout(close, 44500);
    const hidden = () => {
      if (document.hidden) close();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('offline', close);
    async function load() {
      if (!live || document.hidden) return close();
      try {
        const value = await api.access().storage();
        if (!live || performance.now() >= until || !api.alive(value.epoch)) return close();
        const { physical, reserved, checkedAt, capacity, warningPercent, criticalPercent } = value;
        samples((previous) => [
          ...previous.slice(-19),
          { physical, reserved, checkedAt, capacity, warningPercent, criticalPercent },
        ]);
        show(value);
      } catch (e) {
        if (live) {
          samples([]);
          tell(
            e instanceof Refused && e.status === 404
              ? 'Enable --storage-summary with --project-history in a new terminal session for library totals and this capture’s dependencies.'
              : 'Storage unavailable. Check the local library and its permissions.',
          );
        }
      }
    }
    void Promise.resolve().then(load);
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(pending.current);
      stamp.current++;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('offline', close);
    };
  }, [api, revision]);
  async function inspect() {
    if (blocked || busy.current || !data) return;
    busy.current = true;
    wait(true);
    tell('');
    detail(undefined);
    clearTimeout(pending.current);
    const mark = ++stamp.current;
    try {
      const result = await api.access().dependencies();
      if (mark !== stamp.current || !api.alive(result.epoch) || result.epoch !== data.epoch) return;
      detail(result);
      pending.current = setTimeout(() => {
        if (mark === stamp.current) detail(undefined);
      }, 14000);
    } catch {
      if (mark === stamp.current) tell('Dependency check failed. No cleanup was requested.');
    } finally {
      if (mark === stamp.current) {
        busy.current = false;
        wait(false);
      }
    }
  }
  const used = data ? data.physical + data.reserved : 0;
  const percent = data ? (100 * used) / data.capacity : 0;
  const level = !data
    ? 'Unknown'
    : percent >= data.criticalPercent
      ? 'Critical'
      : percent >= data.warningPercent
        ? 'Warning'
        : 'Within budget';
  const total = data ? Math.max(data.capacity, used) : 1;
  return (
    <section className="storage-desk">
      <div className="record-line">
        <h1 ref={heading} tabIndex={-1}>
          Storage
        </h1>
        <button
          type="button"
          className="jump"
          disabled={blocked || checking || (!data && !error)}
          onClick={() => {
            heading.current?.focus();
            show(undefined);
            detail(undefined);
            tell('');
            request((x) => x + 1);
          }}
        >
          Refresh usage
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data ? (
        <>
          <div className="fact-format" role="group" aria-label="Storage views">
            {views.map((name) => (
              <button
                type="button"
                key={name}
                disabled={checking}
                aria-pressed={tab === name}
                onClick={() => {
                  select(name);
                  detail(undefined);
                  tell('');
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <p>Whole library · {observed(data.checkedAt, true)} · Manual cleanup only.</p>
          {tab === 'Overview' && (
            <>
              <div className="record-line storage-totals">
                <h2>
                  <strong className="usage-figure">{bytes(used)}</strong>{' '}
                  <span>of {bytes(data.capacity)} committed</span>
                </h2>
                <span>
                  {level} · {percent.toFixed(1)}%
                </span>
              </div>
              <svg
                className="usage-meter"
                aria-hidden="true"
                viewBox="0 0 1000 20"
                preserveAspectRatio="none"
              >
                {[...entries(data).map(([, n]) => n), data.reserved].map((value, i, a) => (
                  <rect
                    key={i}
                    data-slot={i}
                    x={(1000 * a.slice(0, i).reduce((n, x) => n + x, 0)) / total}
                    y={0}
                    height={20}
                    width={(1000 * value) / total}
                  />
                ))}
                {[data.warningPercent, data.criticalPercent].map((t) => (
                  <line
                    key={t}
                    x1={(10 * t * data.capacity) / total}
                    x2={(10 * t * data.capacity) / total}
                    y1={0}
                    y2={20}
                  />
                ))}
              </svg>
              <div className="run-tools">
                <strong>{bytes(data.available)} available</strong>
                <span>{bytes(data.reserved)} reserved</span>
                <span>
                  Warning {data.warningPercent}% · Critical {data.criticalPercent}%
                </span>
              </div>
              {(data.residualFiles > 0 || data.missingOrWrongLength > 0) && (
                <p role="alert">
                  <Glyph name="warning" /> {data.residualFiles} residual files ·{' '}
                  {data.missingOrWrongLength} missing or mismatched objects. Check ownership before
                  cleanup.
                </p>
              )}
            </>
          )}
          {tab === 'Overview' || tab === 'Space map' ? (
            <Breakdown u={data} map={tab === 'Space map'} />
          ) : tab === 'Usage history' ? (
            <History samples={history} />
          ) : tab === 'Limits and location' ? (
            <>
              <Limits data={data} />
              <h2>Local library filesystem</h2>
              <dl className="bench-delta">
                {(
                  [
                    ['Available on disk', data.diskFree],
                    ['Minimum free', data.minimumFree],
                    ['Recovery headroom', data.recoveryHeadroom],
                    ['Library files', data.totalLibrary],
                    ['Backups', data.backup],
                    ['External staging', data.externalStaging],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{bytes(v)}</dd>
                  </div>
                ))}
              </dl>
              <p>
                Headroom is the smaller of the library and disk allowances after reservations and
                the recovery reserve. Docker and export destinations require independent checks.
              </p>
              <p>
                The terminal selects the library location. A move requires a verified copy, separate
                cutover and rollback plan. This view cannot change paths or policy.
              </p>
            </>
          ) : review ? (
            <Selected
              review={review}
              cleanup={tab === 'Cleanup'}
              refresh={() => void inspect()}
              disabled={blocked || checking}
            />
          ) : (
            <>
              <h2>{tab === 'Cleanup' ? 'Review cleanup' : 'Capture explorer'}</h2>
              <p>
                Check the paired capture’s retention, shared files, pins, active working copies and
                checkpoints. The result clears after 14 seconds.
              </p>
              <Button
                className="action"
                isDisabled={blocked || checking}
                onPress={() => void inspect()}
              >
                {checking ? 'Checking…' : 'Check paired capture'}
              </Button>
              <button type="button" className="jump" disabled={blocked || checking} onClick={open}>
                Browse investigations →
              </button>
            </>
          )}
        </>
      ) : (
        !error && <p role="status">Measuring local library usage…</p>
      )}
    </section>
  );
}
