import type { Wire } from '@freezeci/contracts/descriptor';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Layers } from './attempts';
import { Glyph } from '@freezeci/ui';
type Part = Wire['Component'];
type Entry = Wire['Components']['items'][number];
type Source = number | 'assertion' | 'manifest';
type Format = 'Fields' | 'JSON' | 'Properties';
type RecordInfo = Wire['Investigation'];
export const roles = {
  image: 'Application image',
  database: 'Database snapshot',
  trace: 'Browser trace',
  log: 'Log',
  screenshot: 'Screenshot',
};
const componentIcons = {
  image: 'environments',
  database: 'storage',
  trace: 'diagnostics',
  log: 'workbench',
  screenshot: 'rail',
} as const;
export const states = {
  present: 'Present',
  missing: 'Missing',
  omitted: 'Omitted from import',
  corrupt: 'Wrong size',
  excluded: 'Excluded by policy',
  failed: 'Capture failed',
};
export function size(part: Part | Wire['Components']['items'][number]) {
  if (part.bytes === null || part.state !== 'present') return states[part.state];
  return part.bytes >= 1048576
    ? (part.bytes / 1048576).toFixed(1) + ' MiB'
    : part.bytes >= 1024
      ? (part.bytes / 1024).toFixed(1) + ' KiB'
      : part.bytes + ' B';
}
const time = (ms: number | null) => (ms === null ? 'Time unknown' : new Date(ms).toISOString());
const formats = ['Fields', 'JSON', 'Properties'] as const;
const purpose = { both: 'Both restore modes', full: 'Full restore', optional: 'Optional' };

function describe(
  r: RecordInfo,
  id: Source,
  part: Part | undefined,
): { [key: string]: string | number | boolean | null } {
  if (id === 'assertion')
    return {
      test: r.test,
      recordedStatus: r.status,
      expectedStatus: r.expected,
      assertion: r.assertion,
      detected: time(r.timing.detectedAt),
    };
  if (id === 'manifest')
    return {
      origin: r.origin,
      selection: r.selection,
      attempt: r.retry + 1,
      created: time(r.created),
      finalized: time(r.finalized),
      capture: r.completeness,
      cleanup: r.timing.cleanup,
      writes: r.timing.writes,
    };
  if (!part) return {};
  return {
    component: roles[part.role],
    availability: states[part.state],
    ...(part.reason ? { reason: part.reason } : {}),
    requiredFor: purpose[part.requiredFor],
    recordedBytes: part.bytes,
    attempt: r.retry + 1,
    ...(part.role === 'database' ? { snapshot: time(r.timing.snapshotAt) } : {}),
    recordedSHA256: part.sha256,
  };
}

function readable(key: string) {
  return (key[0]!.toUpperCase() + key.slice(1))
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace('SHA256', 'SHA-256');
}

function Divider({ width, set }: { width: number; set: (width: number) => void }) {
  const adjust = (n: number) => set(Math.min(45, Math.max(25, Math.round(n / 5) * 5)));
  return (
    <div
      role="separator"
      aria-label="Components width"
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={25}
      aria-valuemax={45}
      aria-valuenow={width}
      aria-valuetext={width + ' percent'}
      className="split-control"
      onPointerDown={(event) => {
        if (event.isPrimary && event.button === 0)
          event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
        adjust((100 * (event.clientX - bounds.left)) / bounds.width);
      }}
      onDoubleClick={() => set(35)}
      onKeyDown={(event) => {
        const next =
          event.key === 'ArrowRight'
            ? width + 5
            : event.key === 'ArrowLeft'
              ? width - 5
              : event.key === 'Home'
                ? 25
                : event.key === 'End'
                  ? 45
                  : event.key === 'Enter'
                    ? 35
                    : null;
        if (next !== null) {
          event.preventDefault();
          adjust(next);
        }
      }}
    />
  );
}

function Properties({ record: r, part }: { record: RecordInfo; part: Part | undefined }) {
  return (
    <section className="source-properties">
      <h3>Properties</h3>
      <dl>
        <dt>Source</dt>
        <dd>
          {r.origin} · {r.selection}
        </dd>
        <dt>Attempt</dt>
        <dd>{r.retry === 0 ? 'Original' : 'Retry ' + r.retry}</dd>
        <dt>Capture</dt>
        <dd>{r.completeness}</dd>
        <dt>Manifest</dt>
        <dd>Signature verified</dd>
        <dt>Signer ID</dt>
        <dd>
          <code>{r.signer}</code>
        </dd>
        <dt>Manifest SHA-256</dt>
        <dd>
          <code>{r.manifest}</code>
        </dd>
        {part && (
          <>
            <dt>File</dt>
            <dd>{states[part.state]}</dd>
            <dt>Integrity</dt>
            <dd>{part.state === 'present' ? 'Size checked only' : 'Not verified'}</dd>
            <dt>Last check</dt>
            <dd>{time(part.checkedAt)}</dd>
          </>
        )}
        <dt>Retention</dt>
        <dd>{r.pinned ? 'Pinned' : 'Review due ' + time(r.reviewAt)}</dd>
      </dl>
    </section>
  );
}

export function Inspector({
  record,
  items,
  index,
  part,
  pick,
  marked,
  toggleMark,
  compare,
}: {
  record: RecordInfo;
  items: Entry[];
  index: number;
  part: Part | undefined;
  pick: (i: number) => void;
  marked: boolean;
  toggleMark: () => void;
  compare: (() => void) | undefined;
}) {
  const [recordView, viewRecord] = useState<'assertion' | 'manifest'>();
  const [layers, diagram] = useState(false);
  const [format, change] = useState<Format>('Fields');
  const [field, selectField] = useState('');
  const [width, setWidth] = useState(35);
  const [wide, expand] = useState(false);
  const [focused, focus] = useState(false);
  const [list, browse] = useState(false);
  const [space, measure] = useState(0);
  const container = useRef<HTMLElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    toggle = useRef<HTMLButtonElement>(null);
  const focusAfterCommit = useRef<'reader' | 'tree' | 'toggle' | null>(null);
  const narrow = space < 49;
  const three = wide && space >= 72 && !focused;
  const showingList = narrow && list && !focused;
  const showProps = three || (focused && !narrow);
  const source = recordView ?? index;
  const active = typeof source === 'number' ? items[source] : undefined;
  const verified = part && active?.component === part.component ? part : undefined;
  const waiting = !!active && !verified;
  const fields = describe(record, source, verified);
  const title = active
    ? roles[active.role]
    : source === 'assertion'
      ? 'Assertion'
      : 'Manifest summary';
  const saved: Source[] = [],
    omissions: Source[] = [];
  for (const [i, entry] of items.entries()) (entry.state === 'present' ? saved : omissions).push(i);
  const records: Source[] = ['assertion', 'manifest'];
  const all = [...saved, ...records, ...omissions];
  const at = all.indexOf(source);
  useLayoutEffect(() => {
    const node = container.current!;
    let previous = 0;
    const fit = () => {
      const spaceAvailable = node.clientWidth / parseFloat(getComputedStyle(node).fontSize);
      const control = document.activeElement;
      if (
        previous >= 49 &&
        spaceAvailable < 49 &&
        control &&
        node.contains(control) &&
        control.closest('.split-control, [aria-label="Component inventory"],.inspector-line')
      ) {
        heading.current?.focus({ preventScroll: true });
      }
      if (previous < 49 && spaceAvailable >= 49) browse(false);
      previous = spaceAvailable;
      measure(spaceAvailable);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The selected row unmounts when the narrow reader opens. Move focus
  // during that commit so the next key cannot fall through to the body.
  useLayoutEffect(() => {
    const target = focusAfterCommit.current;
    if (!target) return;
    focusAfterCommit.current = null;
    if (target === 'reader') heading.current?.focus();
    else if (target === 'toggle') toggle.current?.focus();
    else {
      const button = container.current?.querySelector<HTMLButtonElement>(
        '.source-tree button[aria-pressed="true"]',
      );
      const section = button?.closest('details');
      if (section) section.open = true;
      button?.focus();
    }
  });
  function choose(id: Source) {
    selectField('');
    if (typeof id === 'number') {
      viewRecord(undefined);
      pick(id);
    } else viewRecord(id);
    browse(false);
    if (narrow || focused) focusAfterCommit.current = 'reader';
  }
  function back() {
    focusAfterCommit.current = 'tree';
    browse(true);
  }
  function move(e: KeyboardEvent<HTMLElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const buttons = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('summary,button'),
    ).filter((el) => el.getClientRects().length > 0);
    const current = buttons.indexOf(document.activeElement as HTMLElement);
    if (current === -1) return;
    const group = buttons[current]!.closest('details');
    if (group && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (e.key === 'ArrowLeft' && e.target !== group.firstElementChild)
        group.querySelector('summary')?.focus();
      else group.open = e.key === 'ArrowRight';
      return;
    }
    const next =
      e.key === 'ArrowUp'
        ? current - 1
        : e.key === 'ArrowDown'
          ? current + 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : null;
    if (next !== null) {
      e.preventDefault();
      buttons[next]?.focus();
    }
  }
  function group(label: string, ids: Source[]) {
    if (!ids.length) return null;
    return (
      <details open>
        <summary>
          {label} <span>{ids.length}</span>
        </summary>
        {ids.map((id) => {
          const el = typeof id === 'number' ? items[id] : undefined;
          const name = el ? roles[el.role] : id === 'assertion' ? 'Assertion' : 'Manifest';
          return (
            <button key={id} type="button" aria-pressed={source === id} onClick={() => choose(id)}>
              <span>
                <Glyph
                  name={el ? componentIcons[el.role] : id === 'assertion' ? 'activity' : 'receipt'}
                />
                {name}
                {el && items.filter((entry) => entry.role === el.role).length > 1
                  ? ' ' +
                    items.slice(0, Number(id) + 1).filter((entry) => entry.role === el.role).length
                  : ''}
              </span>
              <small>{el ? size(el) : 'Run record'}</small>
            </button>
          );
        })}
      </details>
    );
  }
  function exit() {
    focusAfterCommit.current = 'toggle';
    focus(false);
  }
  const tab = showProps && format === 'Properties' ? 'Fields' : format;
  return (
    <section
      aria-label="Evidence inspector"
      className="inspector"
      ref={container}
      data-width={width}
      data-mode={narrow ? 'narrow' : focused ? 'focus' : three ? 'three' : 'split'}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        if (focused) {
          e.stopPropagation();
          exit();
        } else if (narrow && !list) {
          e.stopPropagation();
          back();
        }
      }}
    >
      <div className="inspector-line">
        {narrow && focused && <span className="reader-context">Evidence</span>}
        {narrow && !focused && !list && (
          <button className="jump" type="button" onClick={back}>
            ← Components
          </button>
        )}
        {!focused && !narrow && (
          <>
            <button
              type="button"
              className="jump reset-split"
              disabled={width === 35}
              onClick={() => setWidth(35)}
            >
              Reset split
            </button>
            {space >= 72 && (
              <button
                type="button"
                className="jump"
                aria-pressed={three}
                onClick={() => expand(!wide)}
              >
                Three panes
              </button>
            )}
          </>
        )}
        {focused && (
          <>
            <button
              type="button"
              className="jump"
              disabled={at <= 0}
              onClick={() => choose(all[at - 1]!)}
            >
              ← Previous
            </button>
            <button
              type="button"
              className="jump"
              disabled={at === all.length - 1}
              onClick={() => choose(all[at + 1]!)}
            >
              Next →
            </button>
          </>
        )}
        {!showingList && (
          <button
            ref={toggle}
            type="button"
            className="jump"
            aria-pressed={focused}
            onClick={() => {
              if (focused) exit();
              else {
                focusAfterCommit.current = 'reader';
                focus(true);
              }
            }}
          >
            {focused ? 'Exit focus' : 'Focus reader'}
          </button>
        )}
      </div>
      <div className="inspector-body">
        {!focused && (!narrow || list) && (
          <>
            <section aria-label="Component inventory">
              <div className="record-line">
                <h2>Components</h2>
                <button
                  type="button"
                  className="jump"
                  aria-pressed={layers}
                  onClick={() => diagram(!layers)}
                >
                  Layers
                </button>
              </div>
              {layers && <Layers items={items} {...(active ? { index } : {})} choose={choose} />}
              <nav className="source-tree" aria-label="Evidence sources" onKeyDown={move}>
                {group('Available by size', saved)}
                {group('Run records', records)}
                {group('Missing or excluded', omissions)}
              </nav>
              <p>
                <Glyph name="check" /> Signature verified · {record.completeness} capture
              </p>
            </section>
            {!narrow && <Divider width={width} set={setWidth} />}
          </>
        )}
        {!showingList && (
          <>
            <section className="reader">
              <div className="record-line">
                <h2 ref={heading} tabIndex={-1}>
                  {title}
                </h2>
                {source === 'assertion' && (
                  <span className="attempt-badge" data-result={record.status}>
                    {record.retry === 0 ? 'Original' : 'Retry ' + record.retry} · {record.status}
                  </span>
                )}
                {verified && (
                  <button className="jump" type="button" aria-pressed={marked} onClick={toggleMark}>
                    {marked ? 'Remove bookmark' : 'Bookmark component'}
                  </button>
                )}
              </div>
              {source === 'assertion' && (
                <p className="reader-limit">
                  The capture records the assertion result as <strong>{record.assertion}</strong>.{' '}
                  Assertion values were not retained.
                </p>
              )}
              <div className="reader-tabs" role="group" aria-label="Preview format">
                {formats.map((mode) =>
                  mode === 'Properties' && showProps ? null : (
                    <button
                      type="button"
                      key={mode}
                      aria-pressed={tab === mode}
                      onClick={() => change(mode)}
                    >
                      {mode}
                    </button>
                  ),
                )}
              </div>
              {waiting ? (
                <p role="status">Checking this component…</p>
              ) : tab === 'Properties' ? (
                <Properties record={record} part={verified} />
              ) : (
                <>
                  {tab === 'Fields' ? (
                    <>
                      <p className="field-instructions">
                        Select a field, then open JSON to highlight it. Values are read-only.
                      </p>
                      <div className="field-values">
                        {Object.entries(fields).map(([key, value]) => (
                          <button
                            type="button"
                            key={key}
                            aria-pressed={field === key}
                            data-observed={key === 'recordedStatus' ? record.status : undefined}
                            onClick={() => selectField(field === key ? '' : key)}
                          >
                            <span>{readable(key)}</span>
                            <code>{value === null ? 'Not recorded' : String(value)}</code>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <pre className="safe-json">
                      <code>
                        {JSON.stringify(fields, null, 2)
                          .split('\n')
                          .map((line, i) => (
                            <span
                              key={i}
                              data-current={!!field && line.startsWith('  "' + field + '":')}
                            >
                              {line}
                              {'\n'}
                            </span>
                          ))}
                      </code>
                    </pre>
                  )}
                  {verified?.state === 'corrupt' && (
                    <p role="alert">
                      File size differs from the signed record. Do not use this component.
                    </p>
                  )}
                  {source !== 'assertion' && (
                    <p>
                      {source === 'manifest'
                        ? 'Signed summary only. Paths and credential references are excluded.'
                        : verified?.state === 'present'
                          ? 'Metadata only. File contents and database rows stay private. Size alone cannot confirm integrity.'
                          : 'This is the signed inventory entry. No file contents are available in this view.'}
                    </p>
                  )}
                  {verified && verified.state !== 'present' && (
                    <button type="button" className="jump" onClick={() => choose('manifest')}>
                      View manifest summary →
                    </button>
                  )}
                  {compare && (
                    <button className="jump" type="button" onClick={compare}>
                      Compare attempts →
                    </button>
                  )}
                </>
              )}
            </section>
            {showProps && <Properties record={record} part={verified} />}
          </>
        )}
      </div>
    </section>
  );
}
