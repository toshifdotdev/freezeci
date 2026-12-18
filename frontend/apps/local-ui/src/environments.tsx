import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph, Notice } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import type { Session, CheckpointRequest } from './session';
import { Checkpoints } from './checkpoints';

type Control = Copy['controls'][number];
type Review = { request: (item: Selection, action?: Control) => void; blocked: boolean };
type Archive = {
  openWorkbench: (selection: Selection, database: boolean) => void;
  checkpoint: (request: CheckpointRequest) => void;
};
type Props = Review & Archive & { api: Session; project: string };
type Report = Wire['Environments'];
type Copy = Report['items'][number];
type Selection = Pick<Copy, 'handle' | 'generation' | 'revision'>;
type Snapshot = { report: Report; history: Wire['Checkpoints'] | undefined; expires: number };

const phases = {
  creating: 'Creating',
  running: 'Running',
  stopping: 'Stopping',
  stopped: 'Stopped',
  starting: 'Starting',
  removing: 'Removing',
  attention: 'Needs attention',
};
const recovery = {
  residual: 'Resources may remain.',
  'pending-edit': 'An edit is unresolved.',
  attention: 'This copy needs attention.',
  none: '',
};

function name(item: Copy) {
  return 'Copy ' + String(item.number).padStart(2, '0');
}

function mode(item: Copy) {
  return item.mode === 'full' ? 'Full restore' : 'Database only';
}

function stamp(value: number) {
  const iso = new Date(value).toISOString();
  return <time dateTime={iso}>{iso.slice(0, 19).replace('T', ' ')} UTC</time>;
}

function verificationTime(item: Copy, checkedAt: number) {
  if (!item.verified) return 'Unverified';
  if (item.verifiedAt === null || item.verifiedAt > checkedAt) return 'Time unknown';
  const iso = new Date(item.verifiedAt).toISOString();
  const sameDay = iso.slice(0, 10) === new Date(checkedAt).toISOString().slice(0, 10);
  return (
    <time dateTime={iso} title={iso}>
      {sameDay ? iso.slice(11, 16) + ' UTC' : iso.slice(0, 10)}
    </time>
  );
}

function disk(bytes: number) {
  if (!bytes) return 'Unknown';
  if (bytes < 1048576) return '<1 MiB';
  return (bytes / 1048576).toLocaleString('en', { maximumFractionDigits: 1 }) + ' MiB';
}

function Phase({ item }: { item: Copy }) {
  const warning = item.recovery !== 'none' || item.replacement || item.phase === 'attention';
  return (
    <span className="copy-phase" data-warning={warning}>
      {warning ? (
        <Glyph name="warning" />
      ) : (
        <span className="copy-symbol" aria-hidden="true" data-phase={item.phase} />
      )}
      <span>
        <span className="sr-only">Recorded phase </span>
        <span className="copy-recorded" aria-hidden="true">
          Recorded ·{' '}
        </span>
        {phases[item.phase]}
      </span>
      {warning && <span className="sr-only">Review required</span>}
    </span>
  );
}

function Service({ database, label }: { database: boolean; label: string }) {
  return (
    <span className="copy-service" data-database={database}>
      <svg
        aria-hidden="true"
        focusable="false"
        width="74"
        height="70"
        viewBox="0 0 74 70"
        fill="var(--surface)"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <path d="M3 47 37 33 71 47v6L37 67 3 53Zm0 0 34 14 34-14M37 61v6" />
        {database ? (
          <>
            <path d="M15 18v26a22 8 0 0 0 44 0V18" fill="var(--tint)" />
            <ellipse cx="37" cy="18" rx="22" ry="8" />
            <path d="M15 27a22 8 0 0 0 44 0M15 36a22 8 0 0 0 44 0" fill="none" />
            <path d="M52 28v1m0 8v1m0 8v1" strokeWidth="2.5" />
          </>
        ) : (
          <>
            <path d="M3 16 37 2l34 14v24L37 54 3 40Z" fill="var(--tint)" />
            <path
              d="M3 16 37 30l34-14M37 30v24M15 26l-5 3 5 7m10-6 5 7-5 3m-3-13-4 13M46 31v9m5-11v9m5-11v9m5-11v9"
              fill="none"
            />
          </>
        )}
      </svg>
      <strong>{label}</strong>
    </span>
  );
}

const views = [
  'Overview',
  'Services',
  'Resources',
  'Logs',
  'Checkpoints',
  'Configuration',
  'Activity',
] as const;
type ViewName = (typeof views)[number];
function ancestry(item: Copy) {
  const kind =
    item.origin === 'checkpoint'
      ? 'Checkpoint'
      : item.origin === 'working-copy'
        ? 'Working state'
        : 'Paired capture';
  return kind + (item.fromGeneration === null ? '' : ' · Generation ' + item.fromGeneration);
}
function Inspector({
  item,
  project,
  checkpoints,
  open,
}: {
  item: Copy;
  project: string;
  checkpoints: boolean;
  open: () => void;
}) {
  const [view, select] = useState<ViewName>('Overview');
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const { passed, failed, skipped } = item.verification;
  const full = item.mode === 'full';
  const tabs = views;
  return (
    <div className="copy-inspector">
      <div
        role="tablist"
        aria-label="Copy details"
        className="copy-tabs"
        onKeyDown={(e) => {
          if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          const index = tabs.indexOf(view);
          const target =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? tabs.length - 1
                : e.key === 'ArrowLeft'
                  ? (index + tabs.length - 1) % tabs.length
                  : e.key === 'ArrowRight'
                    ? (index + 1) % tabs.length
                    : -1;
          if (target < 0) return;
          e.preventDefault();
          select(tabs[target]!);
          refs.current[target]?.focus();
        }}
      >
        {tabs.map((id, index) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            tabIndex={view === id ? 0 : -1}
            ref={(node) => {
              refs.current[index] = node;
            }}
            id={'copy-' + id}
            aria-controls="copy-pane"
            onClick={() => select(id)}
          >
            {id}
          </button>
        ))}
      </div>
      <section role="tabpanel" tabIndex={0} id="copy-pane" aria-labelledby={'copy-' + view}>
        {view === 'Overview' ? (
          <>
            <p>Source · {ancestry(item)}</p>
            <Overview item={item} project={project} />
          </>
        ) : view === 'Services' ? (
          <>
            <h3>Service connections</h3>
            <figure className="copy-diagram">
              {full && (
                <>
                  <Service database={false} label={project + ' app'} />
                  <span className="copy-link">Private loopback</span>
                </>
              )}
              <Service database label="PostgreSQL 17" />
              <figcaption>
                Configured connections within this generation. Live reachability requires
                verification.
              </figcaption>
            </figure>
            <dl className="copy-facts">
              <div>
                <dt>Application</dt>
                <dd>{full ? 'Private database listener' : 'Excluded'}</dd>
              </div>
              <div>
                <dt>PostgreSQL 17</dt>
                <dd>Copy only · No published port</dd>
              </div>
              <div>
                <dt>Last recorded phase</dt>
                <dd>{phases[item.phase]}</dd>
              </div>
            </dl>
          </>
        ) : view === 'Resources' ? (
          <>
            <h3>Local usage and limits</h3>
            <dl className="copy-facts">
              <div>
                <dt>CPU limit</dt>
                <dd>1 core per service</dd>
              </div>
              <div>
                <dt>Memory limit</dt>
                <dd>Database 384 MiB{full ? ' · App 192 MiB' : ''}</dd>
              </div>
              <div>
                <dt>Process limit</dt>
                <dd>96 per service</dd>
              </div>
              <div>
                <dt>Recorded disk usage</dt>
                <dd>
                  {item.diskBytes ? item.diskBytes.toLocaleString('en') + ' bytes' : 'Unknown'}
                </dd>
              </div>
              <div>
                <dt>Last activity</dt>
                <dd>{stamp(item.lastActive)}</dd>
              </div>
            </dl>
            <p>
              Live CPU and memory use are unknown. Stopping releases compute and retains the
              database on disk.
            </p>
          </>
        ) : view === 'Logs' ? (
          <>
            <h3>Verification summary</h3>
            <p>
              Docker logging is disabled. Counts come from the signed copy record. No service output
              is shown.
            </p>
            <dl className="copy-facts">
              <div>
                <dt>Passed</dt>
                <dd>{passed}</dd>
              </div>
              <div>
                <dt>Failed</dt>
                <dd data-warning={failed > 0}>{failed}</dd>
              </div>
              <div>
                <dt>Skipped</dt>
                <dd>{skipped}</dd>
              </div>
            </dl>
          </>
        ) : view === 'Checkpoints' ? (
          <>
            <h3>Saved states</h3>
            <p>Source · {ancestry(item)}</p>
            {checkpoints ? (
              <Button className="quiet-action" onPress={open}>
                Open checkpoint history
              </Button>
            ) : (
              <p>The terminal did not enable checkpoint history for this session.</p>
            )}
          </>
        ) : view === 'Configuration' ? (
          <>
            <h3>Recorded configuration</h3>
            <dl className="copy-facts">
              <div>
                <dt>Scope</dt>
                <dd>{mode(item)}</dd>
              </div>
              <div>
                <dt>Application</dt>
                <dd>
                  {full ? (item.replacement ? 'Replacement build' : 'Original build') : 'Excluded'}
                </dd>
              </div>
              <div>
                <dt>Database</dt>
                <dd>PostgreSQL 17</dd>
              </div>
              <div>
                <dt>Network policy</dt>
                <dd>Outbound blocked</dd>
              </div>
              <div>
                <dt>Idle reminder</dt>
                <dd>{item.idleMinutes ? item.idleMinutes + ' min' : 'Off'}</dd>
              </div>
              <div>
                <dt>Credentials</dt>
                <dd>Hidden</dd>
              </div>
            </dl>
          </>
        ) : (
          <>
            <h3>Copy activity</h3>
            <dl className="copy-facts">
              <div>
                <dt>Latest service action</dt>
                <dd>
                  {item.lastAction} · {item.outcome ?? 'Awaiting receipt'}
                </dd>
              </div>
              <div>
                <dt>Recorded edits</dt>
                <dd>{item.edits}</dd>
              </div>
              <div>
                <dt>Last verification</dt>
                <dd>{item.verifiedAt === null ? 'Unknown' : stamp(item.verifiedAt)}</dd>
              </div>
              <div>
                <dt>Last activity</dt>
                <dd>{stamp(item.lastActive)}</dd>
              </div>
            </dl>
            <p>Open Operations for the paired capture’s approval and recovery receipts.</p>
          </>
        )}
      </section>
    </div>
  );
}
function Overview({ item, project }: { item: Copy; project: string }) {
  return (
    <>
      <figure className="copy-diagram">
        {item.mode === 'full' && <Service database={false} label={project + ' app'} />}
        <Service database label="PostgreSQL" />
        <figcaption>{mode(item)} · Service health and connections are unknown.</figcaption>
      </figure>
      <dl className="copy-facts">
        <div>
          <dt>Recorded volume size</dt>
          <dd>{item.diskBytes ? item.diskBytes.toLocaleString('en') + ' bytes' : 'Unknown'}</dd>
        </div>
        <div>
          <dt>Last activity</dt>
          <dd>{stamp(item.lastActive)}</dd>
        </div>
        <div>
          <dt>Verification on record</dt>
          <dd>{item.verified ? 'Verified' : 'Unverified'}</dd>
        </div>
        <div>
          <dt>Last verification time</dt>
          <dd>{item.verifiedAt === null ? 'Unavailable' : stamp(item.verifiedAt)}</dd>
        </div>
      </dl>
      <p>Stopping a copy retains its database volume. The original capture stays read-only.</p>
    </>
  );
}

const commands: Record<Control, [string, string, string]> = {
  'env stop': [
    'Stop',
    'Release CPU and memory. Keep the volume.',
    'Stopping disconnects active clients and loses process memory. To restart, review Resume separately after the stop completes.',
  ],
  'env resume': [
    'Resume',
    'Start services with the retained data.',
    'The host checks isolation and readiness. If verification fails, it will try to stop this generation and preserve its volume.',
  ],
  'env inspect': [
    'Verify',
    'Check live services and data.',
    'Verification reads the working database and checks original evidence. Failed verification may stop these services.',
  ],
  'env idle-stop': [
    'Stop idle services',
    'Check the idle window again before stopping.',
    'The host checks connections at execution. Review the receipt before assuming services stopped.',
  ],
  'env recover': [
    'Recover',
    'Review resources that may remain.',
    'Recovery can stop services or permanently remove an incomplete generation. Match the exact effect in the terminal.',
  ],
  'env remove': [
    'Remove',
    'Delete this stopped copy and its data.',
    'Removing the volume permanently discards local working changes. The original capture stays read-only.',
  ],
};
function Manage({ item, expires, blocked, request }: { item: Copy; expires: number } & Review) {
  const [chosen, choose] = useState<Control>();
  const [confirmed, confirm] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<Control | null>(null);
  const origin = useRef<HTMLDivElement>(null);
  const action = chosen && item.controls.includes(chosen) ? chosen : undefined;
  const destructive = action === 'env remove' || action === 'env recover';
  useLayoutEffect(() => {
    if (chosen && !action) {
      confirm(false);
      choose(undefined);
    }
    if (action) heading.current?.focus();
    else if (previous.current)
      origin.current
        ?.querySelector<HTMLButtonElement>('[data-review="' + previous.current + '"]')
        ?.focus();
    previous.current = action ?? null;
  }, [action, chosen]);
  function back() {
    choose(undefined);
    confirm(false);
  }
  if (!item.controls.length) return null;
  return (
    <section
      className="manage-copy"
      aria-label="Manage working copy"
      onKeyDown={(event) => {
        if (action && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          back();
        }
      }}
    >
      {action ? (
        <>
          <h3 tabIndex={-1} ref={heading}>
            Review {commands[action][0].toLowerCase()}
          </h3>
          <p>{commands[action][2]}</p>
          {action === 'env recover' && (
            <p>
              For an interrupted restore, pair with both <code>--review-restore</code> and{' '}
              <code>--manage-copies</code>. Match the original operation, generation and proposed
              volume action in the terminal. Recheck the original receipt after recovery.
            </p>
          )}
          <dl className="copy-facts">
            <div>
              <dt>Selected copy</dt>
              <dd>
                {name(item)} · Generation {item.generation} · Revision {item.revision}
              </dd>
            </div>
            <div>
              <dt>Services</dt>
              <dd>{item.mode === 'full' ? 'Application and PostgreSQL' : 'PostgreSQL'}</dd>
            </div>
            <div>
              <dt>Recorded volume</dt>
              <dd>{disk(item.diskBytes)}</dd>
            </div>
            <div>
              <dt>Local changes</dt>
              <dd>
                {item.modified ? 'Modified' : 'Unchanged'} · {item.edits} recorded
              </dd>
            </div>
          </dl>
          {destructive && (
            <label className="confirm-loss">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => confirm(event.currentTarget.checked)}
              />
              I understand this may permanently delete the selected working data.
            </label>
          )}
          <p>
            Review checks local ownership and may inspect Docker and decrypt evidence. Only the
            paired terminal can approve this action.
          </p>
          <div className="action-rail">
            <Button className="quiet-action" onPress={back}>
              Back to copy
            </Button>
            <Button
              className="action"
              isDisabled={blocked || (destructive && !confirmed)}
              onPress={() => {
                if (!blocked && performance.now() < expires && (!destructive || confirmed))
                  request(identity(item), action);
              }}
            >
              Request terminal approval
            </Button>
          </div>
        </>
      ) : (
        <>
          <h3>Manage {name(item)}</h3>
          {item.idleMinutes > 0 && (
            <p>Idle reminder after {item.idleMinutes} minutes. No automatic stop.</p>
          )}
          <div ref={origin} className="manage-options">
            {item.controls.map((command) => (
              <button
                key={command}
                type="button"
                data-review={command}
                data-loss={command === 'env remove'}
                disabled={blocked}
                onClick={() => {
                  if (performance.now() < expires) choose(command);
                }}
              >
                <strong>{commands[command][0]}</strong>
                <span>{commands[command][1]}</span>
                <span aria-hidden="true">›</span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
function matches(item: Copy, selection: Selection) {
  return (
    item.handle === selection.handle &&
    item.generation === selection.generation &&
    item.revision === selection.revision
  );
}

function identity({ handle, generation, revision }: Copy): Selection {
  return { handle, generation, revision };
}

function Copies({
  snapshot,
  project,
  request,
  blocked,
  checkpoint,
  openWorkbench,
}: Review & Archive & { snapshot: Snapshot; project: string }) {
  const { report, expires } = snapshot;
  const { items, more, checkedAt } = report;
  const [selection, select] = useState<Selection | null | undefined>(
    () => items[0] && identity(items[0]),
  );
  const [inspect, switchView] = useState(false);
  const [cards, setCards] = useState(false);
  const current = selection && items.find((item) => matches(item, selection));
  const heading = useRef<HTMLHeadingElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  const focus = useRef<'heading' | 'row' | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (selection === undefined && items[0]) select(identity(items[0]));
    if (!current && selection) {
      select(items.length ? null : undefined);
      switchView(false);
      if (document.activeElement === document.body) panel.current?.focus();
    }
    if (focus.current === 'heading') heading.current?.focus();
    if (focus.current === 'row') row.current?.focus();
    focus.current = null;
  });

  function show(item: Copy, detail: boolean) {
    if (performance.now() >= expires) return;
    focus.current = detail ? 'heading' : 'row';
    select(identity(item));
    switchView(detail);
  }

  const [browsing, browse] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (returnFocus.current && !browsing) {
      launcher.current?.focus();
      returnFocus.current = false;
    }
  }, [browsing]);
  if (browsing && snapshot.history)
    return (
      <Checkpoints
        key={current?.handle ?? 'capture'}
        copy={current || undefined}
        history={snapshot.history}
        request={checkpoint}
        blocked={blocked}
        expires={expires}
        back={() => {
          returnFocus.current = true;
          browse(false);
        }}
      />
    );
  const split = !!current && inspect;
  return (
    <div
      ref={panel}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && inspect && current && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          show(current, false);
        }
      }}
    >
      <div className="record-line copy-intro">
        <p>
          {more ? 'Showing the first ' : ''}
          {items.length} working {items.length === 1 ? 'copy' : 'copies'} from the paired capture on
          this machine
        </p>
        {snapshot.history && (
          <button
            type="button"
            ref={launcher}
            className="jump"
            onClick={() => {
              if (performance.now() < expires) browse(true);
            }}
          >
            <Glyph name="receipt" />
            Checkpoints {current ? '· ' + name(current) : ''}
          </button>
        )}
        {current && (
          <div className="copy-views" role="group" aria-label="Environment view">
            <button
              type="button"
              aria-pressed={!cards && !split}
              onClick={() => {
                setCards(false);
                show(current, false);
              }}
            >
              <Glyph name="activity" /> List
            </button>
            <button
              type="button"
              aria-pressed={!split && cards}
              onClick={() => {
                setCards(true);
                show(current, false);
              }}
            >
              <Glyph name="environments" />
              Cards
            </button>
            <button type="button" aria-pressed={split} onClick={() => show(current, true)}>
              <Glyph name="rail" /> Inspect {name(current)}
            </button>
          </div>
        )}
      </div>
      <p className="copy-observed">
        Read-only records as of {stamp(checkedAt)}. Live status is unknown.
      </p>
      {!items.length ? (
        <Notice
          tone="info"
          art="empty"
          title="No working copies for this capture"
          detail="Open Investigations to review the saved evidence."
        />
      ) : (
        <div className="copy-layout" data-split={split}>
          <div
            className="copy-list"
            data-cards={cards && !split}
            role="group"
            aria-label="Working copies"
          >
            {split ? (
              <h2>Working copies</h2>
            ) : cards ? null : (
              <div aria-hidden="true" className="copy-columns">
                <span>Working copy</span>
                <span>Recorded phase</span>
                <span>Changes</span>
                <span>Verification</span>
                <span>Disk</span>
              </div>
            )}
            {items.map((item, index) => (
              <button
                key={item.handle}
                type="button"
                className="copy-row"
                ref={current === item ? row : undefined}
                aria-current={current === item || undefined}
                onClick={() => show(item, true)}
                onKeyDown={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey) return;
                  const moves: Record<string, number> = {
                    ArrowDown: index + 1,
                    ArrowUp: index - 1,
                    Home: 0,
                    End: items.length - 1,
                  };
                  const target = moves[event.key];
                  if (target === undefined) return;
                  event.preventDefault();
                  const next = items[target];
                  if (!next || performance.now() >= expires) return;
                  focus.current = 'row';
                  select(identity(next));
                }}
              >
                <span className="copy-name">
                  <strong>
                    <Glyph name={item.mode === 'full' ? 'environments' : 'storage'} />
                    <span className="sr-only">Inspect </span>
                    {name(item)}
                  </strong>
                  {mode(item)}
                  {(!cards || split) && item.origin === 'checkpoint' && (
                    <span> · {ancestry(item)}</span>
                  )}
                </span>
                <Phase item={item} />
                {cards && !split && (
                  <span className="copy-card-graph">
                    {item.mode === 'full' && <Service database={false} label={project + ' app'} />}
                    <Service database label="PostgreSQL 17" />
                  </span>
                )}
                {cards && !split && (
                  <span className="copy-card-source">
                    {ancestry(item)} · Current generation {item.generation}
                  </span>
                )}
                <span data-warning={item.modified}>{item.modified ? 'Modified' : 'Unchanged'}</span>
                <span className="copy-age">
                  {item.verified && (
                    <span className={cards && !split ? 'copy-verified' : 'copy-label'}>
                      Verified{' '}
                    </span>
                  )}
                  {verificationTime(item, checkedAt)}
                </span>
                <span className="copy-disk">
                  <span className="copy-label">Disk </span>
                  {disk(item.diskBytes)}
                </span>
              </button>
            ))}
          </div>
          {current ? (
            <section className="copy-detail" aria-label="Selected working copy">
              <div className="record-line">
                <h2 ref={heading} tabIndex={-1}>
                  {name(current)}
                </h2>
                <Phase item={current} />
              </div>
              <p>
                Generation {current.generation} · Copy revision {current.revision} · {mode(current)}
              </p>
              <p data-warning={current.modified}>
                {current.modified ? 'Modified' : 'Unchanged'} · {current.edits} recorded{' '}
                {current.edits === 1 ? 'edit' : 'edits'}
              </p>
              <Button
                className="quiet-action"
                isDisabled={blocked}
                onPress={() => {
                  if (performance.now() < expires)
                    openWorkbench(identity(current), current.recovery === 'pending-edit');
                }}
              >
                <Glyph name="workbench" />{' '}
                {current.recovery === 'pending-edit' ? 'Open database recovery' : 'Open workbench'}
              </Button>
              {current.replacement && <p>Replacement build recorded.</p>}
              {current.recovery !== 'none' && (
                <p data-warning="true">
                  {recovery[current.recovery]} Review the operation in the paired terminal.
                </p>
              )}
              {split ? (
                <>
                  <Inspector
                    key={'details-' + current.handle}
                    item={current}
                    project={project}
                    checkpoints={!!snapshot.history}
                    open={() => {
                      if (performance.now() < expires) browse(true);
                    }}
                  />
                  <Manage
                    key={current.handle}
                    item={current}
                    expires={expires}
                    blocked={blocked}
                    request={request}
                  />
                  {snapshot.history && (
                    <div className="action-rail">
                      <Button
                        className="quiet-action"
                        onPress={() => {
                          if (performance.now() < expires) browse(true);
                        }}
                      >
                        Checkpoints and duplication
                      </Button>
                    </div>
                  )}
                  {current.reviewFacts && (
                    <section className="fact-intro" aria-label="Database record">
                      <h3>Database record</h3>
                      <p>
                        {report.project === 'checkout'
                          ? 'Orders · Status and amount in cents'
                          : 'Inventory · SKU and available units'}
                      </p>
                      {current.verified &&
                      !current.replacement &&
                      !current.modified &&
                      current.recovery === 'none' ? (
                        <>
                          <p>
                            The host checks live services and reads all approved synthetic tables.
                            Approve in the terminal to view one row once in Operations.
                          </p>
                          <Button
                            className="action"
                            isDisabled={blocked}
                            onPress={() => {
                              if (performance.now() < expires) request(identity(current));
                            }}
                          >
                            Review database read
                          </Button>
                        </>
                      ) : (
                        <p>
                          Reading requires a running, verified copy with no changes or pending
                          recovery.
                        </p>
                      )}
                    </section>
                  )}
                  <button type="button" className="jump" onClick={() => show(current, false)}>
                    <Glyph name="activity" /> Back to list
                  </button>
                </>
              ) : (
                <div className="action-rail">
                  <Button className="action" onPress={() => show(current, true)}>
                    <Glyph name="rail" /> Inspect copy
                  </Button>
                </div>
              )}
            </section>
          ) : (
            <p role="status">
              The selected copy changed or left this list. Select a copy to inspect.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function Environments({ api, project, request, checkpoint, blocked, openWorkbench }: Props) {
  const [snapshot, publish] = useState<Snapshot>();
  const [failed, fail] = useState(false);
  const [revision, retry] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const surface = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    let live = true;
    let next: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let expires = performance.now() + 14500;
    function cancel() {
      live = false;
      clearTimeout(next);
      clearTimeout(expiry);
    }
    function stop() {
      if (!live) return;
      cancel();
      if (surface.current?.contains(document.activeElement)) title.current?.focus();
      publish(undefined);
      fail(true);
    }
    async function read() {
      if (!live) return;
      const start = performance.now();
      if (start >= expires) return stop();
      try {
        const report = await api.access().environments();
        if (!live) return;
        const history = report.checkpoints ? await api.access().checkpoints() : undefined;
        if (!live) return;
        if (
          history &&
          (history.project !== report.project ||
            history.epoch !== report.epoch ||
            history.scope !== report.scope)
        )
          return stop();
        const now = performance.now();
        if (now >= expires || report.project !== project.toLowerCase()) return stop();
        // A pending refresh never extends the previous observation's lifetime.
        expires = start + 14500;
        clearTimeout(expiry);
        expiry = setTimeout(stop, expires - now);
        publish({ report, history, expires });
        next = setTimeout(() => void read(), Math.max(0, start + 10000 - now));
      } catch {
        stop();
      }
    }
    publish(undefined);
    fail(false);
    expiry = setTimeout(stop, 14500);
    void read();
    return cancel;
  }, [api, project, revision]);
  return (
    <section ref={surface} className="environments" aria-label="Environment records">
      <h1 tabIndex={-1} ref={title}>
        Environments
      </h1>
      {snapshot ? (
        <Copies
          key={snapshot.report.epoch}
          checkpoint={checkpoint}
          openWorkbench={openWorkbench}
          snapshot={snapshot}
          project={project}
          request={request}
          blocked={blocked}
        />
      ) : failed ? (
        <div role="status">
          <Notice
            tone="warning"
            title="Working copy records are unavailable or out of date"
            detail="Check the paired terminal before relying on an earlier observation."
            action={{
              label: 'Check again',
              run: () => {
                title.current?.focus();
                retry((value) => value + 1);
              },
            }}
          />
        </div>
      ) : (
        <p role="status">Checking working copy records…</p>
      )}
    </section>
  );
}
