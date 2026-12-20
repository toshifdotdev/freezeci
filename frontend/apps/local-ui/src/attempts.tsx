import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';
import { Glyph } from '@freezeci/ui';

type Items = Wire['Investigations']['items'];
type Item = Items[number];
type Props = {
  pin?: ((attempt: string) => void) | undefined;
  organize?: (row: Item) => void;
  filterBy?: (fields: Pick<Item, 'repository' | 'pullRequest' | 'revision'>) => void;
  onPreview?: (id: string | undefined) => void;
  components?: Wire['Components'] | undefined;
  items: Items;
  grouped: boolean;
  onOpen: (attempt: string, source?: string) => void;
};

const outcomes = {
  failed: 'Failed',
  passed: 'Passed',
  timedOut: 'Timed out',
  skipped: 'Skipped',
  interrupted: 'Interrupted',
  unknown: 'Unknown',
};
const availability = {
  original: 'Original',
  full: 'Full import',
  'database-only': 'Database only',
  unavailable: 'Unavailable',
};

function groups(items: Items, grouped: boolean) {
  const rows = new Map<string, Items>();
  for (const item of items) {
    const { repository, pullRequest, attempt } = item;
    const key = !grouped
      ? 'all'
      : repository && pullRequest
        ? `pr:${repository}:${pullRequest}`
        : `single:${attempt}`;
    const group = rows.get(key);
    if (group) group.push(item);
    else rows.set(key, [item]);
  }
  return rows;
}

function outcome(item: Item | Item['related']) {
  if (!item) return 'Unknown';
  const { retry, status } = item;
  const name = retry === null ? 'Number unknown' : `#${retry + 1} ${retry ? 'Retry' : 'Original'}`;
  const icon = status === 'passed' ? 'check' : status === 'failed' ? 'cancel' : 'clock';
  return (
    <span className="attempt-outcome">
      {name}
      <span data-result={status}>
        <Glyph name={icon} />
        {outcomes[status]}
      </span>
    </span>
  );
}

function related(item: Item) {
  if (item.relationship === 'linked') return outcome(item.related);
  if (item.relationship === 'unknown') return 'Unknown';
  return item.retry === 0 ? 'No linked retry' : 'No related attempt';
}

function saved(item: Item) {
  return item.saved === null ? 'Unknown' : `${item.saved} saved`;
}

function evidence(item: Item) {
  return item.availability === 'unavailable' ? 'Unavailable' : saved(item);
}

function stamp(value: number) {
  const iso = new Date(value).toISOString();
  return <time dateTime={iso}>{iso.replace('T', ' ').split('.')[0]} UTC</time>;
}

function fact(label: string, value: ReactNode) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function Attempts({
  items,
  grouped,
  onOpen,
  onPreview,
  components,
  filterBy,
  organize,
  pin,
}: Props) {
  const [menu, present] = useState<string>();
  const actions = items.find((item) => item.attempt === menu);
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, [actions?.attempt]);
  function close() {
    panel.current?.close();
    present(undefined);
  }
  const [selection, select] = useState<string>();
  const [origin, remember] = useState<string>();
  const current = items.find((item) => item.attempt === selection);
  const preview = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const active = current?.attempt;
  useLayoutEffect(() => {
    onPreview?.(active);
  }, [active, onPreview]);
  useLayoutEffect(() => {
    if (active) heading.current?.focus();
    else if (origin) {
      anchor.current?.focus();
      remember(undefined);
      select(undefined);
    }
  }, [active, origin]);

  const link = current?.relationship === 'linked' ? current.related : null;
  const peer = link && items.find((item) => item.attempt === link.attempt);
  return (
    <section
      className="attempts"
      aria-label="Investigation results"
      onKeyDown={(event) => {
        if (actions) return;
        if (current && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          select(undefined);
        }
      }}
    >
      <div className="attempt-layout" data-preview={!!current}>
        <div className="attempt-list" data-actions={!!filterBy}>
          <div className="attempt-head" aria-hidden="true">
            <span>Test</span>
            <span className="attempt-pr">PR / Commit</span>
            <span>This attempt</span>
            <span>Related attempt</span>
            <span className="attempt-evidence">Evidence</span>
            <span className="attempt-time">Created</span>
          </div>
          {Array.from(groups(items, grouped), ([key, rows]) => (
            <div key={key}>
              {grouped && (
                <h2 className="attempt-group">
                  PR {rows[0]?.pullRequest ?? 'unknown'}
                  <span>Repository {rows[0]?.repository ?? 'unknown'}</span>
                  <span>
                    {rows.length} {rows.length === 1 ? 'attempt' : 'attempts'} on this page
                  </span>
                </h2>
              )}
              <ol>
                {rows.map((item) => (
                  <li key={item.attempt}>
                    <button
                      type="button"
                      className="attempt-row"
                      ref={origin === item.attempt ? anchor : undefined}
                      aria-current={active === item.attempt || undefined}
                      aria-expanded={active === item.attempt}
                      aria-controls={active === item.attempt ? preview : undefined}
                      onClick={() => {
                        remember(item.attempt);
                        select(active === item.attempt ? undefined : item.attempt);
                      }}
                    >
                      <span className="attempt-test">
                        <span className="sr-only">Preview </span>
                        {item.test ?? 'Unknown test'}
                        {item.pinned && (
                          <>
                            <Glyph name="pin" />
                            <span className="sr-only">Pinned</span>
                          </>
                        )}
                        <code>Run {item.run ?? 'unknown'}</code>
                        <span className="attempt-compact">
                          PR {item.pullRequest ?? 'unknown'} ·{' '}
                          <code>{item.revision?.slice(0, 8) ?? 'Unknown commit'}</code>
                          {' · '}Evidence {evidence(item)}
                          {stamp(item.created)}
                        </span>
                      </span>
                      <span className="attempt-pr">
                        PR {item.pullRequest ?? 'unknown'}
                        <code>{item.revision?.slice(0, 8) ?? 'Unknown commit'}</code>
                      </span>
                      <span className="attempt-current">
                        <span className="attempt-label">This attempt </span>
                        {outcome(item)}
                      </span>
                      <span>
                        <span className="attempt-label">Related attempt </span>
                        {related(item)}
                      </span>
                      <span className="attempt-evidence">
                        <span className="attempt-label">Evidence </span>
                        {evidence(item)}
                      </span>
                      <span className="attempt-time">
                        <span className="attempt-label">Created </span>
                        {stamp(item.created)}
                      </span>
                    </button>
                    {filterBy && (
                      <button
                        className="attempt-actions"
                        type="button"
                        aria-label={
                          'Actions for ' +
                          (item.test ?? 'unknown test') +
                          ' · attempt ' +
                          (item.retry === null ? 'unknown' : item.retry + 1) +
                          ' · ' +
                          new Date(item.created).toISOString()
                        }
                        aria-haspopup="dialog"
                        onClick={() => present(item.attempt)}
                      >
                        •••
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
        {actions && filterBy && (
          <dialog
            ref={panel}
            className="saved-project"
            aria-labelledby={preview + '-actions'}
            onCancel={close}
          >
            <div className="record-line">
              <h2 id={preview + '-actions'}>{actions.test ?? 'Unknown test'}</h2>
              <button
                type="button"
                className="jump"
                aria-label="Close attempt actions"
                onClick={close}
              >
                <Glyph name="cancel" />
              </button>
            </div>
            <p>
              PR {actions.pullRequest ?? 'unknown'} · {outcome(actions)} · {stamp(actions.created)}
            </p>
            <ul>
              <li>
                <button
                  type="button"
                  className="jump"
                  onClick={() => {
                    close();
                    remember(actions.attempt);
                    select(actions.attempt);
                  }}
                >
                  Preview attempt
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="jump"
                  onClick={() => {
                    close();
                    onOpen(actions.attempt);
                  }}
                >
                  Open investigation
                </button>
              </li>
              {actions.repository && actions.pullRequest && (
                <li>
                  <button
                    type="button"
                    className="jump"
                    onClick={() => {
                      close();
                      filterBy({
                        repository: actions.repository,
                        pullRequest: actions.pullRequest,
                        revision: null,
                      });
                    }}
                  >
                    Find this PR
                  </button>
                </li>
              )}
              {actions.revision && (
                <li>
                  <button
                    type="button"
                    className="jump"
                    onClick={() => {
                      close();
                      filterBy({
                        repository: actions.repository,
                        pullRequest: null,
                        revision: actions.revision,
                      });
                    }}
                  >
                    Find this commit
                  </button>
                </li>
              )}
              {organize && (
                <li>
                  <button
                    type="button"
                    className="jump"
                    onClick={() => {
                      close();
                      organize(actions);
                    }}
                  >
                    Manage collections
                  </button>
                </li>
              )}
            </ul>
          </dialog>
        )}
        {current && (
          <aside id={preview} className="attempt-preview" aria-label="Quick preview">
            <button type="button" className="jump" onClick={() => select(undefined)}>
              <Glyph name="cancel" /> Back to results
            </button>
            <h2 ref={heading} tabIndex={-1}>
              {current.test ?? 'Unknown test'}
              <span>
                PR {current.pullRequest ?? 'unknown'} · Attempt{' '}
                {current.retry === null ? 'unknown' : current.retry + 1} · {stamp(current.created)}
              </span>
            </h2>
            {onPreview &&
              (current.trust !== 'verified' ? (
                <p>Components unavailable without a trusted manifest.</p>
              ) : components?.attempt === current.attempt ? (
                <>
                  <Layers items={components.items} />
                  <p>Presence and size only · contents unchecked</p>
                </>
              ) : (
                <p role="status">Checking evidence…</p>
              ))}
            <dl>
              <div className="attempt-current">
                <dt>This attempt</dt>
                <dd>{outcome(current)}</dd>
              </div>
              <div>
                <dt>Related attempt</dt>
                <dd>
                  {related(current)}
                  {link && (
                    <button
                      type="button"
                      className="jump"
                      onClick={() =>
                        peer ? select(peer.attempt) : onOpen(link.attempt, current.attempt)
                      }
                    >
                      {peer ? 'Preview' : 'Open'} {link.retry === 0 ? 'original' : 'retry'}
                    </button>
                  )}
                </dd>
              </div>
              {fact('Repository', current.repository ?? 'Unknown')}
              {fact('Branch', <code>{current.branch ?? 'Unknown'}</code>)}
              {fact('Commit', <code>{current.revision ?? 'Unknown'}</code>)}
              {fact('Run', <code>{current.run ?? 'Unknown'}</code>)}
            </dl>
            {filterBy && (current.revision || (current.pullRequest && current.repository)) && (
              <div className="related-filters">
                <h3>Find other attempts</h3>
                {current.pullRequest && current.repository && (
                  <button
                    type="button"
                    className="jump"
                    onClick={() =>
                      filterBy({
                        repository: current.repository,
                        pullRequest: current.pullRequest,
                        revision: null,
                      })
                    }
                  >
                    All results for PR {current.pullRequest} →
                  </button>
                )}
                {current.revision && (
                  <button
                    type="button"
                    className="jump"
                    onClick={() =>
                      filterBy({
                        repository: current.repository,
                        pullRequest: null,
                        revision: current.revision,
                      })
                    }
                  >
                    All results for commit {current.revision.slice(0, 8)} →
                  </button>
                )}
              </div>
            )}
            {organize && (
              <button type="button" className="jump" onClick={() => organize(current)}>
                Manage collections →
              </button>
            )}
            <h3>Evidence</h3>
            <dl>
              {fact('Items', saved(current))}
              {fact('Capture', current.completeness)}
              {fact('Trust', current.trust)}
              {fact('Availability', availability[current.availability])}
              {fact('Retention', current.pinned ? 'Pinned' : 'Not pinned')}
              {fact('Review date', stamp(current.reviewAt))}
            </dl>
            {organize &&
              !current.pinned &&
              (current.pairedCapture &&
              current.trust === 'verified' &&
              current.availability === 'original' &&
              pin ? (
                <button type="button" className="jump" onClick={() => pin(current.attempt)}>
                  Review pin in terminal →
                </button>
              ) : (
                <p>
                  {current.pairedCapture
                    ? 'Pin review is unavailable. Check trust and the paired terminal.'
                    : 'Only an eligible local capture selected at launch can be pinned from this tab.'}
                </p>
              ))}
            <button type="button" className="action" onClick={() => onOpen(current.attempt)}>
              Open investigation
            </button>
          </aside>
        )}
      </div>
    </section>
  );
}

type Piece = Wire['Components']['items'][number];
const plateLabels = {
  image: 'App image',
  database: 'Database',
  screenshot: 'Screenshot',
  trace: 'Browser trace',
  log: 'Log',
};
const plateStates = {
  present: 'Size checked only',
  missing: 'Missing',
  omitted: 'Not transferred',
  corrupt: 'Size mismatch',
  failed: 'Capture failed',
  excluded: 'Excluded',
};
function Plate({ item }: { item: Piece }) {
  const solid = item.state === 'present';
  return (
    <svg
      className="plate"
      aria-hidden="true"
      viewBox="0 0 176 64"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
      fill="none"
    >
      <path
        d="M9 39 88 20 167 39 88 58Z"
        className="plane"
        strokeDasharray={solid ? undefined : '4 4'}
      />
      {solid && (
        <>
          <path d="M9 39v4l79 19 79-19v-4M88 58v4" />
          <path
            opacity=".38"
            d="M29 34l79 19M49 29l79 19M69 24l79 19M29 44l79-19M49 49l79-19M69 54l79-19"
          />
          {item.role === 'database' ? (
            <g className="ink">
              <path d="M64 14V36a24 7 0 0 0 48 0V14" />
              <ellipse cx="88" cy="14" rx="24" ry="7" />
              <path d="M64 21a24 7 0 0 0 48 0M64 28a24 7 0 0 0 48 0" />
              <path strokeWidth="2.5" d="M104 25h2m-2 7h2m-2 7h2" />
            </g>
          ) : item.role === 'image' ? (
            <g className="ink">
              <path d="M44 16l36-9 33 8v17l-36 9-33-8Z" />
              <path d="M44 16l33 8 36-9M77 24v17" />
              <path d="M77 32l32-8 24 6v12l-32 8-24-6Z" />
              <path d="M77 32l24 6 32-8m-32 8v12m7-12v8m5-9v8m5-9v8m5-10v8" />
            </g>
          ) : item.role === 'trace' ? (
            <path strokeWidth="2" d="M45 39h21l6-6 7 13 8-20 7 17 5-6h28" />
          ) : item.role === 'log' ? (
            <path d="M52 36l31-8m-22 12 39-10M75 43l39-10M88 46l38-10" />
          ) : (
            <g className="ink">
              <path d="M65 14h46v28H65Z" />
              <path d="M67 39l14-12 8 6 6-5 14 11" />
              <circle cx="98" cy="21" r="3" />
            </g>
          )}
        </>
      )}
      <path d="M167 39h9" />
    </svg>
  );
}
export function Layers({
  items,
  index,
  choose,
}: {
  items: Piece[];
  index?: number;
  choose?: (i: number) => void;
}) {
  const layers = (['image', 'database', 'trace', 'log', 'screenshot'] as const).flatMap((role) => {
    const first = items.findIndex((item) => item.role === role);
    if (first < 0) return [];
    return [index !== undefined && items[index]?.role === role ? index : first];
  });
  return (
    <div className="layer-stack">
      {layers.map((i) => {
        const item = items[i]!;
        const count = items.filter((v) => v.role === item.role).length;
        const label = (
          <>
            <Plate item={item} />
            <span>
              {plateLabels[item.role]}
              {count > 1
                ? ' ' +
                  (items.slice(0, i).filter((v) => v.role === item.role).length + 1) +
                  ' of ' +
                  count
                : ''}
              <small>{plateStates[item.state]}</small>
            </span>
          </>
        );
        return choose ? (
          <button
            key={item.role}
            type="button"
            data-presence={item.state}
            aria-pressed={index === i}
            onClick={() => choose(i)}
          >
            {label}
          </button>
        ) : (
          <div key={item.role} data-presence={item.state}>
            {label}
          </div>
        );
      })}
    </div>
  );
}
