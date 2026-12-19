import { useRef, useState } from 'react';
import { Button, Glyph } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
type Copy = Wire['Environments']['items'][number];
type History = Wire['RunHistory'];
type Observation = History['runs'][number];
type Lead = Omit<Extract<Wire['Intent'], { action: 'finding record' }>, 'target' | 'epoch'>;
type Request = { handle: string; generation: number; revision: number } & (
  { action: 'rerun'; from: 'captured' | 'clean' } | { action: 'finding list' }
);
const labels = { captured: 'Captured snapshot', clean: 'Clean profile seed' };
const outcomes = {
  'matching-failure': 'Matching failure',
  'different-failure': 'Different failure',
  passed: 'Passed',
  'unable-to-run': 'Unable to run',
  interrupted: 'Interrupted',
  inconclusive: 'Inconclusive',
};
function time(at: number) {
  const value = new Date(at).toISOString();
  return (
    <time dateTime={value}>
      {value.slice(0, 10)} <span className="run-clock">{value.slice(11, 19)} UTC</span>
    </time>
  );
}
function number(i: number) {
  return String(i + 1).padStart(2, '0');
}
export function Runner({
  attempt,
  copy,
  activity,
  blocked,
  plan,
  open,
}: {
  attempt: Wire['Investigation'];
  copy: Copy | undefined;
  activity: Wire['Page'];
  blocked: boolean;
  plan: (request: Request) => void;
  open: (operation?: string) => void;
}) {
  const [tab, choose] = useState<'Setup' | 'Monitor' | 'History' | 'Compare'>('Setup');
  const summary = useRef<HTMLHeadingElement>(null);
  const [seed, pick] = useState<keyof typeof labels>('captured');
  const restriction = !copy
    ? 'Choose a full working copy from the list above.'
    : copy.mode !== 'full'
      ? 'This copy has no application. Select a full copy.'
      : !copy.reviewRuns
        ? 'Start a paired session with --review-runs to request a test or history view.'
        : copy.phase !== 'running' || copy.recovery !== 'none'
          ? 'Resolve any recovery issues and start the copy in Environments.'
          : null;
  const operations = activity.items.filter(
    (row) => row.action === 'rerun' || row.action.startsWith('finding '),
  );
  function review(action: Request['action']) {
    if (!copy || restriction || blocked) return;
    const target = { handle: copy.handle, generation: copy.generation, revision: copy.revision };
    plan(action === 'rerun' ? { ...target, action, from: seed } : { ...target, action });
  }
  const build =
    copy?.mode !== 'full'
      ? 'No application selected'
      : copy.replacement
        ? 'Replacement image'
        : 'Original image';
  return (
    <section className="run-desk" aria-label="Test runner">
      <div className="run-tools">
        <span className="index">Playwright · Chromium</span>
        <div className="fact-format" role="group" aria-label="Runner view">
          {(['Setup', 'Monitor', 'History', 'Compare'] as const).map((t) => (
            <button type="button" key={t} aria-pressed={tab === t} onClick={() => choose(t)}>
              {t}
            </button>
          ))}
        </div>
      </div>
      {restriction && <p role="status">{restriction}</p>}
      {tab === 'Setup' ? (
        <div className="run-split">
          <div>
            <div className="run-selection">
              <h2>Test selection</h2>
              <button type="button" className="jump" onClick={() => summary.current?.focus()}>
                Jump to summary ↓
              </button>
            </div>
            <div className="run-case">
              <Glyph name="receipt" />
              <strong>{attempt.test}</strong>
              <span data-fail={attempt.status === 'failed'}>Original · {attempt.status}</span>
            </div>
            <details>
              <summary>Guided experiment · Is the captured seed necessary?</summary>
              <p>
                Prediction: this assertion fails with captured data and passes from a verified clean
                start. A clean run with the same failure counts against that prediction.
              </p>
              <ol>
                <li>Keep one unmodified copy, source, application build, test and browser.</li>
                <li>Review one captured run, then one clean run. Check each cleanup receipt.</li>
                <li>Repeat that pair in order. Each run needs a separate decision.</li>
                <li>
                  Open History for the four observations and review the contrast in the terminal.
                </li>
              </ol>
              <p>
                Mixed outcomes or a changed input leave the question open. Timing or application
                behavior could also explain a difference.
              </p>
            </details>
            <h2>Application build</h2>
            <p>
              {build}{' '}
              {copy?.mode === 'full' && (
                <>
                  {' '}
                  · Generation {copy.generation} · Revision {copy.revision}
                </>
              )}
            </p>
            <p>
              The test source stays pinned to attempt {attempt.retry + 1}. To change the image,
              review a replacement in Application first.
            </p>
            <fieldset>
              <legend>Starting database</legend>
              <div className="run-options">
                {(['captured', 'clean'] as const).map((value) => (
                  <label key={value} data-active={value === seed}>
                    <span>
                      <input
                        type="radio"
                        name="seed"
                        checked={value === seed}
                        onChange={() => pick(value)}
                      />
                      {labels[value]}
                    </span>
                    <small>
                      {value === 'clean'
                        ? 'Start with the profile defaults'
                        : 'Read the saved rows from this attempt'}
                    </small>
                  </label>
                ))}
              </div>
            </fieldset>
            <details>
              <summary>Why are edited rows excluded?</summary>
              <p>
                The runner creates a separate PostgreSQL database. Verification reads the working
                copy locally, but the test only uses the selected seed. A pass cannot validate a
                change to a row in this copy.
              </p>
            </details>
          </div>
          <aside>
            <h2 ref={summary} tabIndex={-1}>
              What will run
            </h2>
            <ol className="run-path">
              <li>
                Application<strong>{build}</strong>
              </li>
              <li>
                Starting data<strong>{labels[seed]}</strong>
                <small>Working-copy edits excluded</small>
              </li>
              <li>
                Execution<strong>One disposable copy</strong>
              </li>
            </ol>
            <dl className="bench-delta">
              <div>
                <dt>Profile</dt>
                <dd>{attempt.project}</dd>
              </div>
              <div>
                <dt>Browser</dt>
                <dd>Headless Chromium</dd>
              </div>
              <div>
                <dt>Repetitions</dt>
                <dd>1</dd>
              </div>
            </dl>
            <p>
              Review the temporary volume, local writes and cleanup in your terminal. Original
              evidence stays read-only.
            </p>
            <Button
              className="action"
              isDisabled={blocked || !!restriction}
              onPress={() => review('rerun')}
            >
              Review rerun
            </Button>
          </aside>
        </div>
      ) : tab === 'Monitor' ? (
        <>
          <h2>Recent operations</h2>
          <p>
            Paired attempt · all working copies. Select an operation for the latest stage,
            cancellation options and receipt. Operation exit and test exit are separate.
          </p>
          {operations.map((row) => (
            <button
              key={row.operation}
              type="button"
              className="run-row"
              disabled={blocked}
              onClick={() => open(row.operation)}
            >
              <span>{time(row.created)}</span>
              <strong>
                {row.action === 'rerun'
                  ? 'Local rerun'
                  : row.action === 'finding list'
                    ? 'Read history'
                    : 'Record finding'}
              </strong>
              <span>{row.state}</span>
            </button>
          ))}
          {!operations.length && <p>No runner operations on the current activity page.</p>}
          <button type="button" className="jump" disabled={blocked} onClick={() => open()}>
            All activity →
          </button>
        </>
      ) : (
        <>
          <h2>{tab === 'History' ? 'Run history' : 'Compare local runs'}</h2>
          <p>
            Approve in the terminal, then open the receipt once for up to 20 runs and linked
            findings.{' '}
            {tab === 'Compare'
              ? 'Choose two runs to compare inputs and outcomes.'
              : 'Opening history does not run tests.'}
          </p>
          <Button
            className="action"
            isDisabled={blocked || !!restriction}
            onPress={() => review('finding list')}
          >
            Review history access
          </Button>
          <p className="run-parent">
            Parent · Attempt {attempt.retry + 1} · {attempt.status} <br />
            {time(attempt.created)}
          </p>
        </>
      )}
    </section>
  );
}
function fields(row: Observation) {
  return {
    'Starting database': labels[row.from] + ' · ' + row.seed,
    'Application build': (row.changed ? 'Replacement' : 'Original') + ' · ' + row.build,
    'Test source': 'Source ' + row.source,
    'Test profile': 'Profile ' + row.profile,
    Parent: 'Generation ' + row.generation + ' · Rev ' + row.revision,
    'Source modified': row.dirty ? 'Yes' : 'No',
    Browser: row.browser ? 'Chromium · Headless' : 'Unreported',
    'Native status': row.status,
    'Test exit':
      row.exit.kind === 'exit'
        ? String(row.exit.code)
        : row.exit.kind === 'signal'
          ? 'Signal'
          : 'Unknown',
    'Baseline signature': row.baseline,
    'Observed signature': row.observed,
    Classifier: 'v' + row.version,
    Result: outcomes[row.classification],
  };
}
const hypotheses = {
  'seed-sensitive': 'Starting data may matter',
  'build-sensitive': 'Application build may matter',
  intermittent: 'Outcome may vary',
  unresolved: 'Cause unresolved',
};
export function RunReader({
  page,
  clear,
  record,
  busy,
}: {
  page: History;
  clear: () => void;
  record: (value: Lead) => void;
  busy: boolean;
}) {
  const runs = page.runs;
  const decision = page.contrast;
  const [selected, select] = useState(runs.length - 1);
  const [other, pair] = useState(runs.length - 2);
  const [comparing, compare] = useState(false);
  const [only, filter] = useState(false);
  const [hypothesis, suggest] = useState<Lead['hypothesis']>('unresolved');
  const [review, decide] = useState<Lead['review']>('open');
  const heading = useRef<HTMLHeadingElement>(null);
  const first = runs[selected],
    second = comparing ? runs[other] : undefined;
  const a = first ? fields(first) : null,
    b = second ? fields(second) : null;
  const shown = a
    ? (Object.keys(a) as (keyof typeof a)[]).filter((k) => !only || !b || b[k] !== a[k])
    : [];
  function revisit(left: number, right: number | null) {
    const index = left - 1;
    select(index);
    pair(right === null ? (index === 0 ? 1 : 0) : right - 1);
    compare(right !== null);
    filter(false);
    suggest('unresolved');
    decide('open');
    heading.current?.focus();
  }
  function choose(next: number, right: boolean) {
    if (right) pair(next);
    else {
      if (next === other) pair(selected);
      select(next);
    }
    suggest('unresolved');
    decide('open');
  }
  return (
    <section
      className="run-desk fact-values"
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <h4 tabIndex={-1} ref={heading}>
        {comparing ? 'Compare local runs' : 'Local runs'} · {page.more ? 'Latest ' : ''}
        {runs.length}
      </h4>
      <p>
        Recorded observations for the approved copy. Input numbers identify matching values within
        this view only. Check each operation receipt separately for cleanup.
      </p>
      {!runs.length ? (
        <p>No local test observation recorded.</p>
      ) : (
        <>
          {!comparing && (
            <div className="run-list">
              {runs.map((row, i) => (
                <button
                  className="run-row"
                  type="button"
                  key={i}
                  aria-pressed={selected === i}
                  onClick={() => choose(i, false)}
                >
                  <strong>Run {number(i)}</strong>
                  {time(row.at)}
                  <span>{outcomes[row.classification]}</span>
                </button>
              ))}
            </div>
          )}
          <div className="run-tools">
            {comparing &&
              ([false, true] as const).map((right) => (
                <label key={String(right)}>
                  {right ? 'Against' : 'Selected'}
                  <select
                    value={right ? other : selected}
                    onChange={(e) => choose(Number(e.currentTarget.value), right)}
                  >
                    {runs.map((_, i) => (
                      <option key={i} value={i} disabled={right && i === selected}>
                        Run {number(i)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            {comparing && (
              <label>
                <input
                  type="checkbox"
                  checked={only}
                  onChange={(e) => filter(e.currentTarget.checked)}
                />
                Only differences
              </label>
            )}
            {runs.length > 1 && (
              <button
                type="button"
                className="jump"
                onClick={() => {
                  compare(!comparing);
                  choose(selected, false);
                  heading.current?.focus();
                }}
              >
                {comparing ? '← History' : 'Compare runs →'}
              </button>
            )}
          </div>
          {first && a && (
            <>
              <p>
                Selected · Run {number(selected)} · {time(first.at)}
              </p>
              {second && (
                <p>
                  Against · Run {number(other)} · {time(second.at)}
                </p>
              )}
              <dl className="run-compare">
                {shown.map((key) => (
                  <div key={key} data-changed={!!b && a[key] !== b[key]}>
                    <dt>{key}</dt>
                    <dd>
                      {b && <span className="sr-only">Run {number(selected)} </span>}
                      {a[key]}
                    </dd>
                    {b && (
                      <dd>
                        <span className="sr-only">Run {number(other)} </span>
                        {b[key]}
                      </dd>
                    )}
                  </div>
                ))}
              </dl>
              {!shown.length && <p>No differences in the displayed inputs or results.</p>}
              <p>
                Each test used its own disposable copy. A matching signature is a lead. Neither run
                tests working-copy edits.
              </p>
              <details key={[selected, second ? other : 'single'].join('-')}>
                <summary>Review a provisional finding</summary>
                <p>
                  Link run {number(selected)}
                  {second ? ' and counterevidence from run ' + number(other) : ''}. A terminal
                  decision appends a new observation to local history. This cannot establish a
                  cause.
                </p>
                <label>
                  Hypothesis
                  <select
                    value={hypothesis}
                    onChange={(e) => suggest(e.currentTarget.value as Lead['hypothesis'])}
                  >
                    {Object.entries(hypotheses).map(([k, t]) => (
                      <option key={k} value={k}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Review
                  <select
                    value={review}
                    onChange={(e) => decide(e.currentTarget.value as Lead['review'])}
                  >
                    <option value="open">Open</option>
                    <option value="inconclusive">Inconclusive</option>
                  </select>
                </label>
                <Button
                  className="quiet-action"
                  isDisabled={busy}
                  onPress={() =>
                    record({
                      action: 'finding record',
                      handle: page.handle,
                      generation: page.generation,
                      revision: page.revision,
                      history: page.operation,
                      run: selected + 1,
                      other: second ? other + 1 : null,
                      hypothesis,
                      review,
                    })
                  }
                >
                  Review finding in terminal
                </Button>
              </details>
            </>
          )}
        </>
      )}
      <h4>Captured vs clean · controlled comparison</h4>
      {decision ? (
        <section>
          <p>
            Does a clean start prevent this assertion failure? Check both pairs. Only the starting
            data changes.
          </p>
          {runs.slice(-4).map((row, i) => (
            <div key={i} className="run-row">
              <span>
                Run {number(runs.length - 4 + i)} · {labels[row.from]}
              </span>
              <strong>
                {row.status} · {row.observed}
              </strong>
            </div>
          ))}
          <p>
            {decision === 'supported'
              ? 'Both captured runs reproduced the failure. Both clean runs passed.'
              : 'The same assertion also failed in both clean runs. The captured seed was not necessary in these observations.'}{' '}
            This comparison cannot establish a cause.
          </p>
          <Button
            className="quiet-action"
            isDisabled={busy}
            onPress={() =>
              record({
                action: 'finding record',
                handle: page.handle,
                generation: page.generation,
                revision: page.revision,
                history: page.operation,
                run: runs.length - 3,
                other: runs.length,
                hypothesis: 'seed-sensitive',
                review: decision,
              })
            }
          >
            Review {decision === 'supported' ? 'support' : 'counterexample'} in terminal
          </Button>
        </section>
      ) : (
        <p>
          No new controlled comparison available. Review requires the latest four approved runs in
          captured, clean, captured, clean order, unchanged controls and consistent outcomes. See
          linked findings for earlier decisions.
        </p>
      )}
      <h4>Linked findings</h4>
      {page.findings.map((f, i) => (
        <div key={i}>
          <p>
            {time(f.at)} · Run {number(f.run - 1)}
            {f.review === 'supported' || f.review === 'contradicted' ? (
              <>
                {' '}
                through {number((f.other ?? f.run) - 1)} · Clean start prevents the matching failure
                · {f.review} · Local terminal owner · Seed contrast v1
              </>
            ) : (
              <>
                {f.other !== null ? ' vs ' + number(f.other - 1) : ''} · {hypotheses[f.hypothesis]}{' '}
                · {f.review}
              </>
            )}
          </p>
          {f.review === 'supported' || f.review === 'contradicted' ? (
            <div className="run-tools">
              {[0, 2].map((step) => (
                <button
                  type="button"
                  className="jump"
                  key={step}
                  onClick={() => revisit(f.run + step, f.run + step + 1)}
                >
                  Compare {number(f.run + step - 1)} and {number(f.run + step)}
                </button>
              ))}
            </div>
          ) : (
            <button type="button" className="jump" onClick={() => revisit(f.run, f.other)}>
              {f.other ? 'Revisit comparison' : 'Inspect observation'}
            </button>
          )}
        </div>
      ))}
      {!page.findings.length && <p>No linked findings in this selection.</p>}
      {page.otherFindings && <p>Some entries are outside this limited view.</p>}
      <Button className="quiet-action" onPress={clear}>
        Clear this view
      </Button>
    </section>
  );
}
