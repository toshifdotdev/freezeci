import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph, Notice } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import type { CheckpointRequest } from './session';

type Row = Wire['Checkpoints']['items'][number];
type Copy = Wire['Environments']['items'][number];
type Action = CheckpointRequest['action'];
type Props = {
  history: Wire['Checkpoints'];
  copy: Copy | undefined;
  expires: number;
  blocked: boolean;
  request: (intent: CheckpointRequest) => void;
  back: () => void;
};

const labels = {
  'checkpoint compare': [
    'Compare checkpoints',
    'Authenticate both snapshots. Records are matched on this machine using their full stable keys. Totals exclude no changes.',
  ],
  'checkpoint create': [
    'Save checkpoint',
    'Encrypt the approved, committed database state and retain its build and configuration references.',
  ],
  'env duplicate': [
    'Duplicate copy',
    'Start an independent copy of the current committed state. The source keeps running.',
  ],
  'env reset': [
    'Reset copy',
    'Build a new generation and retire the current volume only after the replacement passes verification.',
  ],
  'checkpoint verify': [
    'Verify checkpoint',
    'Authenticate the stored snapshot and check local prerequisites. No new copy is created.',
  ],
  'checkpoint branch': [
    'Branch from checkpoint',
    'Start an independent working copy. Later changes to the source stay out of this branch.',
  ],
  'checkpoint restore': [
    'Restore as new copy',
    'Restore the saved state separately. No existing working copy is replaced.',
  ],
  'checkpoint remove': [
    'Delete checkpoint',
    'Permanently delete this encrypted snapshot. The original capture stays read-only.',
  ],
} satisfies Record<Action, [string, string]>;
function stamp(at: number) {
  const value = new Date(at).toISOString();
  return <time dateTime={value}>{value.slice(0, 19).replace('T', ' ')} UTC</time>;
}
function code(item: Row) {
  return 'CP\u00a0' + String(item.number).padStart(2, '0') + ' · ' + item.label;
}
function source(copy: Copy) {
  return (
    'Copy ' +
    String(copy.number).padStart(2, '0') +
    ' · Generation ' +
    copy.generation +
    ' · Revision ' +
    copy.revision
  );
}
function lineage(item: Row, rows: Row[]) {
  const links = [item];
  const seen = new Set([item.handle]);
  let current = item;
  while (current.parent !== null) {
    const ancestor = rows[current.parent - 1];
    if (!ancestor || seen.has(ancestor.handle)) return 'Lineage unavailable';
    links.unshift(ancestor);
    seen.add(ancestor.handle);
    current = ancestor;
  }
  return [current.ancestor ? 'Earlier checkpoint' : 'Paired capture', ...links.map(code)].join(
    ' → ',
  );
}

function Review({
  history,
  action,
  copy,
  item,
  other,
  blocked,
  expires,
  request,
  close,
}: Pick<Props, 'history' | 'copy' | 'blocked' | 'expires' | 'request'> & {
  item: Row | undefined;
  other: Row | undefined;
  action: Action;
  close: () => void;
}) {
  const [label, edit] = useState('');
  type Selection = NonNullable<Wire['ComparisonResult']['detail']>;
  const [table, select] = useState<Selection['table']>();
  const [page, choosePage] = useState('1');
  const [changesOnly, filter] = useState(true);
  const tables =
    history.project === 'checkout'
      ? ['orders', 'payments', 'deliveries']
      : ['inventory', 'reservations', 'adjustments'];
  const [loss, choose] = useState<'safety' | 'discard'>();
  const [confirmed, consent] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus(), []);
  const reset = action === 'env reset';
  const remove = action === 'checkpoint remove';
  const create = action === 'checkpoint create';
  const duplicate = action === 'env duplicate';
  const snapshot = reset || create || duplicate ? undefined : item;
  const permanent = remove || (reset && loss === 'discard');
  const valid =
    !blocked &&
    (!snapshot ? reset || create || duplicate : true) &&
    (action !== 'checkpoint compare' ||
      (!!other &&
        (!table ||
          (history.compareRows && tables.includes(table) && /^(?:[1-9]|10|11)$/.test(page))))) &&
    (!permanent || confirmed) &&
    (!reset || !!loss) &&
    (!create || /^[a-z][a-z0-9-]{0,39}$/.test(label)) &&
    (!remove || item?.dependents === 0);
  const destination =
    action === 'checkpoint compare'
      ? 'This paired tab · One view'
      : reset && copy
        ? 'Generation ' + (copy.generation + 1) + ' of the same copy'
        : create
          ? 'Encrypted local checkpoint'
          : remove
            ? 'Permanent removal'
            : action === 'checkpoint verify'
              ? 'Verification receipt only'
              : 'New working copy · Generation 1';
  function proceed() {
    if (!valid || performance.now() >= expires) return;
    if (action === 'env reset' || action === 'env duplicate' || action === 'checkpoint create') {
      if (!copy) return;
      const subject = { handle: copy.handle, generation: copy.generation, revision: copy.revision };
      if (action === 'env reset') {
        if (loss) request({ action, ...subject, checkpoint: item?.handle ?? null, loss });
      } else if (action === 'checkpoint create') request({ action, ...subject, label });
      else request({ action, ...subject });
    } else if (action === 'checkpoint compare') {
      if (item && other)
        request({
          action,
          checkpoint: item.handle,
          other: other.handle,
          selection: table ? { table, changesOnly, page: Number(page) } : null,
        });
    } else if (item) request({ action, checkpoint: item.handle });
  }
  return (
    <section
      className="checkpoint-review"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <h2 tabIndex={-1} ref={title}>
        {labels[action][0]}
      </h2>
      <p>{labels[action][1]}</p>
      {action === 'checkpoint compare' && (
        <div className="db-query">
          {history.compareRows && (
            <div className="db-studio">
              <div className="db-builder">
                <label>
                  <span>Show</span>
                  <select
                    value={table ?? ''}
                    onChange={(e) => {
                      select(
                        e.currentTarget.value
                          ? (e.currentTarget.value as Selection['table'])
                          : undefined,
                      );
                      choosePage('1');
                    }}
                  >
                    <option value="">Totals only</option>
                    {tables.map((t) => (
                      <option key={t} value={t}>
                        {t} · Include records
                      </option>
                    ))}
                  </select>
                </label>
                {table && (
                  <>
                    <label>
                      <span>Record set</span>
                      <select
                        value={changesOnly ? 'changed' : 'all'}
                        onChange={(e) => {
                          filter(e.currentTarget.value === 'changed');
                          choosePage('1');
                        }}
                      >
                        <option value="changed">Changes only</option>
                        <option value="all">All matches and differences</option>
                      </select>
                    </label>
                    <label>
                      <span>Page</span>
                      <input
                        inputMode="numeric"
                        maxLength={2}
                        value={page}
                        onChange={(e) => choosePage(e.currentTarget.value)}
                      />
                    </label>
                  </>
                )}
              </div>
            </div>
          )}
          <p>
            {table
              ? 'Up to 20 record pairs per page. Check the exact visible fields in the terminal. Pages start at 1. An unavailable page fails closed.'
              : 'Only totals reach this tab. No row values.'}
          </p>
        </div>
      )}
      <dl className="copy-facts">
        <div>
          <dt>{reset ? 'Replace' : 'Source'}</dt>
          <dd>{snapshot ? code(snapshot) : copy && source(copy)}</dd>
        </div>
        {action === 'checkpoint verify' && copy && (
          <div>
            <dt>Unchanged by verification</dt>
            <dd>{source(copy)}</dd>
          </div>
        )}
        {other && (
          <div>
            <dt>Compare with</dt>
            <dd>
              {code(other)} · {stamp(other.created)}
            </dd>
          </div>
        )}
        {reset && (
          <div>
            <dt>Restore from</dt>
            <dd>{item ? code(item) : 'Original capture'}</dd>
          </div>
        )}
        {item && (
          <div>
            <dt>Saved</dt>
            <dd>{stamp(item.created)}</dd>
          </div>
        )}
        <div>
          <dt>Destination</dt>
          <dd>{destination}</dd>
        </div>
        <div>
          <dt>Mode</dt>
          <dd>
            {(item ?? copy)?.mode === 'full' ? 'Application and PostgreSQL' : 'PostgreSQL only'}
          </dd>
        </div>
        {reset && copy && (
          <div>
            <dt>Changes at risk</dt>
            <dd>
              {copy.edits} recorded edits · {copy.modified ? 'Modified' : 'No changes recorded'}
            </dd>
          </div>
        )}
        {remove && (
          <div>
            <dt>Dependent records</dt>
            <dd>{item?.dependents}</dd>
          </div>
        )}
      </dl>
      {create && (
        <label className="checkpoint-name">
          Checkpoint label
          <input
            value={label}
            onChange={(e) => edit(e.currentTarget.value)}
            maxLength={40}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            aria-invalid={!!label && !/^[a-z][a-z0-9-]{0,39}$/.test(label)}
            aria-describedby="checkpoint-help"
          />
          <span id="checkpoint-help">
            Start with a lowercase letter. Use up to 40 lowercase letters, numbers or hyphens.
            Visible to paired tabs with checkpoint access.
          </span>
        </label>
      )}
      {reset && (
        <fieldset>
          <legend>What happens to the current changes?</legend>
          <label className="confirm-loss">
            <input
              type="radio"
              name="loss"
              checked={loss === 'safety'}
              onChange={() => {
                choose('safety');
                consent(false);
              }}
            />
            Save a safety checkpoint first. It may remain if reset fails.
          </label>
          <label className="confirm-loss">
            <input
              type="radio"
              name="loss"
              checked={loss === 'discard'}
              onChange={() => {
                choose('discard');
                consent(false);
              }}
            />
            Discard uncheckpointed changes permanently.
          </label>
        </fieldset>
      )}
      {permanent && (
        <label className="confirm-loss">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => consent(e.currentTarget.checked)}
          />
          {remove
            ? 'I understand this checkpoint cannot be recovered after deletion.'
            : 'I understand the current generation will be lost without a safety checkpoint.'}
        </label>
      )}
      {!(remove || create || action === 'checkpoint verify' || action === 'checkpoint compare') && (
        <p data-warning="true">
          The new generation keeps a plaintext database volume on this machine. Memory, open
          connections and uncommitted changes are excluded.
        </p>
      )}
      <p className="checkpoint-note">
        <Glyph name="info" /> Only the paired terminal can approve this plan. Original evidence
        stays unchanged.
      </p>
      <div className="restore-footer">
        <Button className="quiet-action" onPress={close}>
          Back to checkpoints
        </Button>
        <Button className="action" isDisabled={!valid} onPress={proceed}>
          Request terminal approval
        </Button>
      </div>
    </section>
  );
}

export function Checkpoints({ history, copy, expires, blocked, request, back }: Props) {
  const { items } = history;
  const [selected, select] = useState(items[0]?.handle);
  const item = items.find((row) => row.handle === selected);
  const [review, open] = useState<{
    action: Action;
    checkpoint: string | null;
    peer: string | null;
    copy: string | null;
  }>();
  const [peer, compare] = useState<string>();
  const other = items.find((row) => row.handle === peer && row.handle !== selected);
  const [tree, expand] = useState(false);
  const origin = useRef<Action | 'reset-original' | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!review) {
      const trigger =
        origin.current &&
        title.current
          ?.closest('section')
          ?.querySelector<HTMLButtonElement>(`button[data-review="${origin.current}"]:enabled`);
      origin.current = null;
      (trigger || title.current)?.focus();
    }
  }, [review]);
  const running = copy?.phase === 'running' && copy.recovery === 'none' ? copy : undefined;
  const identity =
    running && [running.handle, running.generation, running.revision, running.mode].join(':');
  const stale =
    !!review &&
    ((review.checkpoint !== null && review.checkpoint !== item?.handle) ||
      (review.peer !== null && review.peer !== other?.handle) ||
      (review.copy !== null && review.copy !== identity) ||
      (review.action === 'env reset' &&
        review.checkpoint !== null &&
        item?.mode !== running?.mode) ||
      (review.action === 'checkpoint remove' && item?.dependents !== 0));
  useLayoutEffect(() => {
    if (stale) open(undefined);
  }, [stale]);
  function start(action: Action, original = false) {
    if (blocked || performance.now() >= expires) return;
    const fromCopy = action === 'checkpoint create' || action === 'env duplicate';
    const needsCopy = fromCopy || action === 'env reset';
    const fromCheckpoint = !original && !fromCopy;
    if (
      (fromCheckpoint && !item) ||
      (needsCopy && !identity) ||
      (action === 'checkpoint compare' && !other)
    )
      return;
    open({
      action,
      checkpoint: fromCheckpoint ? item!.handle : null,
      peer: action === 'checkpoint compare' ? other!.handle : null,
      copy: needsCopy ? identity! : null,
    });
  }
  if (review && !stale)
    return (
      <Review
        history={history}
        action={review.action}
        item={review.checkpoint === null ? undefined : item}
        other={review.action === 'checkpoint compare' ? other : undefined}
        copy={running}
        expires={expires}
        blocked={blocked}
        request={request}
        close={() => {
          origin.current =
            review.action === 'env reset' && !review.checkpoint ? 'reset-original' : review.action;
          open(undefined);
        }}
      />
    );
  return (
    <section className="checkpoint-page">
      <div className="record-line">
        <h2 tabIndex={-1} ref={title}>
          Checkpoints
        </h2>
        <Button className="quiet-action" onPress={back}>
          Back to copies
        </Button>
      </div>
      <p>
        {copy ? 'Current · ' + source(copy) : 'Paired capture'} · History as of{' '}
        {stamp(history.checkedAt)}
      </p>
      {running ? (
        <div className="action-rail">
          <Button
            className="quiet-action"
            isDisabled={blocked}
            data-review="checkpoint create"
            onPress={() => start('checkpoint create')}
          >
            Save checkpoint
          </Button>
          <Button
            className="quiet-action"
            isDisabled={blocked}
            data-review="env duplicate"
            onPress={() => start('env duplicate')}
          >
            Duplicate copy
          </Button>
          <div className="reset-target">
            <Button
              className="quiet-action reset-copy"
              aria-describedby="reset-destination"
              isDisabled={blocked}
              data-review="reset-original"
              onPress={() => start('env reset', true)}
            >
              Reset to original
            </Button>
            <p id="reset-destination">
              Reset replaces Copy {String(running.number).padStart(2, '0')} with the original
              capture after terminal approval.
            </p>
          </div>
        </div>
      ) : (
        <p>Select a running copy without pending recovery to save, duplicate or reset.</p>
      )}
      {history.more && (
        <p>
          Showing the latest 20 checkpoints for this capture. Older records are available in the
          terminal.
        </p>
      )}
      {!items.length ? (
        <Notice
          tone="info"
          title="No checkpoints yet"
          detail="Save committed state from a running copy to return to it later."
        />
      ) : (
        <>
          <div className="checkpoint-list" role="group" aria-label="Saved checkpoints">
            {items.map((row) => (
              <button
                type="button"
                key={row.handle}
                aria-pressed={row === item}
                onClick={() => {
                  select(row.handle);
                  compare(undefined);
                  expand(false);
                }}
              >
                {code(row)}
              </button>
            ))}
          </div>
          {item ? (
            <article aria-label="Selected checkpoint">
              <div className="record-line">
                <h3>
                  <Glyph name="receipt" />
                  {item.label}
                </h3>
                <div className="action-rail">
                  <span>Recorded</span>
                  <Button
                    className="quiet-action"
                    isDisabled={blocked}
                    data-review="checkpoint verify"
                    onPress={() => start('checkpoint verify')}
                  >
                    Verify checkpoint
                  </Button>
                </div>
              </div>
              <p>
                History spans copies of this capture. Revision numbers are local to each copy and
                generation.
              </p>
              <p>
                Recorded means saved. Verification checks the snapshot and local prerequisites
                without creating a copy.
              </p>
              <div className="checkpoint-columns">
                <dl className="copy-facts">
                  <div>
                    <dt>Source copy</dt>
                    <dd>Copy ID withheld from this tab</dd>
                  </div>
                  <div>
                    <dt>When saved</dt>
                    <dd>
                      Generation {item.generation} · Revision {item.revision}
                    </dd>
                  </div>
                  <div>
                    <dt>Created</dt>
                    <dd>{stamp(item.created)}</dd>
                  </div>
                  <div>
                    <dt>Retained</dt>
                    <dd>{item.bytes.toLocaleString('en')} bytes encrypted</dd>
                  </div>
                  <div>
                    <dt>Dependents</dt>
                    <dd>{item.dependents}</dd>
                  </div>
                </dl>
                <div>
                  <h4>What this preserves</h4>
                  <p>
                    Committed database snapshot
                    {item.mode === 'full'
                      ? item.replacement
                        ? ' with a replacement build reference.'
                        : ' with the original application reference.'
                      : '. The application is excluded.'}
                  </p>
                  <p>Memory, connections, caches and external services are excluded.</p>
                  <button
                    className="jump"
                    type="button"
                    aria-expanded={tree}
                    onClick={() => expand(!tree)}
                  >
                    {tree ? 'Hide' : 'View'} lineage
                  </button>
                  {tree && (
                    <p>
                      {lineage(item, items)}. This path shows checkpoint ancestry. It does not
                      identify the working copy.
                    </p>
                  )}
                </div>
              </div>
              <details className="checkpoint-source">
                <summary>How to identify the source copy</summary>
                <p>
                  In a private terminal for this library, run{' '}
                  <code>freezeci checkpoint list --json</code>. While <code>data.next</code> has a
                  value, repeat with <code>--cursor</code> followed by that value. Match the capture
                  ID used at launch, the label and the UTC time shown here (convert{' '}
                  <code>created</code> from epoch milliseconds to the UTC second). Only read{' '}
                  <code>source.copy</code> if exactly one record matches across all pages. Otherwise
                  stop. Keep the output private.
                </p>
              </details>
              {items.length > 1 && (
                <section className="checkpoint-pair">
                  <label>
                    Compare {code(item)} with
                    <select
                      value={other?.handle ?? ''}
                      onChange={(event) => compare(event.currentTarget.value)}
                    >
                      <option value="">Select another checkpoint</option>
                      {items
                        .filter((row) => row !== item)
                        .map((row) => (
                          <option key={row.handle} value={row.handle}>
                            {code(row)}
                          </option>
                        ))}
                    </select>
                  </label>
                  {other && (
                    <dl className="copy-facts">
                      <div>
                        <dt>Generation</dt>
                        <dd>
                          {item.generation} → {other.generation}
                        </dd>
                      </div>
                      <div>
                        <dt>Revision</dt>
                        <dd>
                          {item.revision} → {other.revision}
                        </dd>
                      </div>
                      <div>
                        <dt>Saved state</dt>
                        <dd>
                          {stamp(item.created)} → {stamp(other.created)}
                        </dd>
                      </div>
                      <div>
                        <dt>Database changes</dt>
                        <dd>Approval required to read both snapshots</dd>
                      </div>
                    </dl>
                  )}
                  <Button
                    className="quiet-action"
                    isDisabled={!other || blocked}
                    data-review="checkpoint compare"
                    onPress={() => start('checkpoint compare')}
                  >
                    Review comparison
                  </Button>
                </section>
              )}
              {item.dependents > 0 && (
                <p>
                  Deletion is blocked while a working copy or another checkpoint depends on this
                  state.
                </p>
              )}
              <div className="action-rail">
                <Button
                  className="quiet-action"
                  isDisabled={blocked}
                  data-review="checkpoint branch"
                  onPress={() => start('checkpoint branch')}
                >
                  Review branch
                </Button>
                <Button
                  className="quiet-action"
                  isDisabled={blocked}
                  data-review="checkpoint restore"
                  onPress={() => start('checkpoint restore')}
                >
                  Restore as new copy
                </Button>
                {running && running.mode === item.mode && (
                  <Button
                    className="quiet-action"
                    isDisabled={blocked}
                    data-review="env reset"
                    onPress={() => start('env reset')}
                  >
                    Reset selected copy
                  </Button>
                )}
                <Button
                  className="quiet-action"
                  isDisabled={blocked || item.dependents > 0}
                  data-review="checkpoint remove"
                  onPress={() => start('checkpoint remove')}
                >
                  Review deletion
                </Button>
              </div>
            </article>
          ) : (
            <p role="status">The selection is unavailable. Select another checkpoint.</p>
          )}
        </>
      )}
    </section>
  );
}
