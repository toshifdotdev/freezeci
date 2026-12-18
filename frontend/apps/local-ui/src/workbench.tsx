import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph, Notice } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Runner } from './runner';
import { Logs } from './logs';
import { Database } from './database';
import type { Session, ApplicationRequest } from './session';

type Props = {
  api: Session;
  template: Template | undefined;
  saveTemplate: (template: Template | undefined) => void;
  editingCopy: boolean;
  protectEditor: (active: boolean) => void;
  openOperation: (id?: string) => void;
  initial: Place | undefined;
  rememberPlace: (place: Place) => void;
  presentation: Wire['Presentation'] | undefined;
  blocked: boolean;
  project: string;
  go: (page: 'activity' | 'investigations' | 'environments') => void;
  request: (intent: NonNullable<Parameters<Session['plan']>[1]>) => void;
};
type Copy = Wire['Environments']['items'][number];
type Evidence = Awaited<ReturnType<ReturnType<Session['access']>['workbench']>>;
type Observation = Evidence & { until: number };
const tools = {
  failure: 'Test outcome',
  saved: 'Saved state',
  events: 'Timeline',
  copy: 'Working copy',
  app: 'Application',
  database: 'Database',
  changes: 'Changes',
  runner: 'Rerun summary',
};
type Tool = keyof typeof tools;
type Pair = [Tool, Tool];
export type Template = {
  panels: Pair;
  chosen: Tool;
  single: boolean;
  rail: boolean;
  share: number;
  keys: boolean;
};
const presets = {
  Debugging: ['failure', 'copy'],
  'Full Stack': ['app', 'database'],
  Application: ['app', 'copy'],
  Database: ['database', 'changes'],
  Comparison: ['saved', 'changes'],
  'Test Runner': ['runner', 'failure'],
} satisfies Record<string, Pair>;
type Layout = keyof typeof presets | 'Custom';
type Arrangement = Template & { preset: Layout };
export type Place = {
  section: 'database' | Section;
  selection?: Pick<Copy, 'handle' | 'generation' | 'revision'>;
  layout?: Arrangement;
  locked?: boolean;
};
type Section = 'workspace' | 'logs' | 'runner';
const sections = {
  workspace: 'Workbench',
  logs: 'Logs and traces',
  runner: 'Test runner',
} as const;
function time(at: number) {
  const iso = new Date(at).toISOString();
  return (
    <time dateTime={iso}>
      {iso.slice(11, 19)}
      <span className="sr-only"> {iso.slice(0, 10)} UTC</span>
    </time>
  );
}
function copyName(row: Copy) {
  return 'Copy ' + String(row.number).padStart(2, '0');
}

function Timeline({ attempt }: Pick<Evidence, 'attempt'>) {
  const { timing } = attempt;
  const events: [number | null, string, string][] = [
    [timing.detectedAt, 'Test outcome', attempt.status],
    [timing.exportStart, 'Export', 'Capture started'],
    [timing.snapshotAt, 'Database', 'Snapshot recorded'],
    [timing.exportEnd, 'Export', 'Capture finished'],
    [timing.cleanupStart, 'Cleanup', 'Started'],
    [timing.cleanupEnd, 'Cleanup', timing.cleanup],
    [attempt.finalized, 'Evidence', attempt.completeness],
  ];
  return (
    <section className="bench-events" aria-label="Original timeline">
      <div className="record-line">
        <h3>Capture events</h3>
        <span>Attempt {attempt.retry + 1} · UTC</span>
      </div>
      <ol>
        {events
          .sort((a, b) => (a[0] ?? Infinity) - (b[0] ?? Infinity))
          .map(([at, label, value]) =>
            at === null ? null : (
              <li key={label + value}>
                {time(at)}
                <strong>{label}</strong>
                <span>{value}</span>
              </li>
            ),
          )}
      </ol>
      <p>
        Recorded before cleanup ·{' '}
        {timing.order === 'proved'
          ? 'Confirmed'
          : timing.order === 'manual'
            ? 'Manual capture'
            : 'Unconfirmed'}
      </p>
    </section>
  );
}

type ToolProps = Pick<Props, 'go' | 'blocked' | 'request' | 'protectEditor'> & {
  data: Observation;
  visit: (section: Section) => void;
  copy: Copy | undefined;
};
const inspections = {
  'app inspect': ['Inspect runtime', 'Check service health, build identity and isolation.'],
  'app files': [
    'Verify entry file',
    'Check the fixed application file against the recorded digest. No file contents leave the host.',
  ],
  'app preview': [
    'Passive preview',
    'Check readiness once using isolated Chromium. No forms, customer pages or interactive access.',
  ],
  'app prepare': [
    'Prepare retry build',
    'Build the approved synthetic variant offline. Keep the local image for a separate replacement decision.',
  ],
  'app replace': [
    'Replace build',
    'Verify the candidate with the current committed rows, switch to a new generation and retire the previous volume. Connections and in-flight work will be lost.',
  ],
} satisfies Record<ApplicationRequest['action'], [string, string]>;
function Application({
  copy,
  request,
  blocked,
  until,
}: {
  copy: Copy;
  request: Props['request'];
  blocked: boolean;
  until: number;
}) {
  const [action, select] = useState<ApplicationRequest['action']>();
  const [ack, confirm] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const previous = useRef<ApplicationRequest['action'] | undefined>(undefined);
  const choices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (action) title.current?.focus();
    else if (previous.current)
      choices.current
        ?.querySelector<HTMLButtonElement>('[data-command="' + previous.current + '"]')
        ?.focus();
    previous.current = action;
  }, [action]);
  function cancel() {
    select(undefined);
    confirm(false);
  }
  if (copy.mode !== 'full')
    return (
      <p>
        Database-only copy. Restore the application and database together to inspect the runtime.
      </p>
    );
  const eligible = copy.phase === 'running' && copy.recovery === 'none';
  function submit() {
    if (!action || !eligible || blocked || performance.now() >= until) return;
    const target = { handle: copy.handle, revision: copy.revision, generation: copy.generation };
    if (action === 'app replace') {
      if (ack && copy.prepared)
        request({ kind: 'application', request: { ...target, action, build: copy.prepared } });
    } else request({ kind: 'application', request: { ...target, action } });
  }
  return (
    <div
      className="bench-application"
      onKeyDown={(e) => {
        if (action && e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          cancel();
        }
      }}
    >
      {action && (
        <h3 ref={title} tabIndex={-1}>
          {inspections[action][0]}
        </h3>
      )}
      <dl className="bench-delta">
        <div>
          <dt>Generation</dt>
          <dd>
            {copy.generation} · Revision {copy.revision}
          </dd>
        </div>
        <div>
          <dt>Runtime</dt>
          <dd>{copy.verified ? 'Verified on record' : 'Live state unknown'}</dd>
        </div>
        <div>
          <dt>Build</dt>
          <dd>{copy.replacement ? 'Replacement' : 'Original'}</dd>
        </div>
        <div>
          <dt>Interactive access</dt>
          <dd>Unavailable</dd>
        </div>
        {copy.reviewApplication && (
          <div>
            <dt>Retry build</dt>
            <dd>{copy.prepared ? 'Recorded · Check required' : 'No other build recorded'}</dd>
          </div>
        )}
      </dl>
      {!copy.reviewApplication ? (
        <p>Application requests were not enabled in this terminal.</p>
      ) : !eligible ? (
        <p>Resume the copy and resolve pending recovery before inspection.</p>
      ) : action ? (
        <>
          <p>{inspections[action][1]}</p>
          {action === 'app replace' && (
            <>
              <dl className="bench-delta">
                <div>
                  <dt>Replacement</dt>
                  <dd>Generation {copy.generation + 1} · Retry build</dd>
                </div>
                <div>
                  <dt>Local changes</dt>
                  <dd>
                    {copy.edits} recorded {copy.edits === 1 ? 'edit' : 'edits'} · Committed rows
                    retained
                  </dd>
                </div>
              </dl>
              <label className="confirm-loss">
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => confirm(e.currentTarget.checked)}
                />
                I understand the previous volume will be retired.
              </label>
            </>
          )}
          <p>
            The host reads the approved tables and checks isolation. Review the exact source and
            effects in the terminal. Only the outcome returns here.
          </p>
          <div className="restore-footer">
            <Button className="quiet-action" onPress={cancel}>
              Back to runtime
            </Button>
            <Button
              className="action"
              isDisabled={blocked || (action === 'app replace' && (!ack || !copy.prepared))}
              onPress={submit}
            >
              Request terminal approval
            </Button>
          </div>
        </>
      ) : (
        <div className="manage-options" ref={choices}>
          {(['app inspect', 'app files', 'app preview', 'app prepare', 'app replace'] as const).map(
            (key) =>
              key === 'app replace' && !copy.prepared ? null : (
                <button
                  type="button"
                  key={key}
                  data-command={key}
                  disabled={blocked}
                  onClick={() => {
                    if (performance.now() < until) select(key);
                  }}
                >
                  <strong>{inspections[key][0]}</strong>
                  <span>{inspections[key][1]}</span>
                  <span aria-hidden="true">›</span>
                </button>
              ),
          )}
        </div>
      )}
    </div>
  );
}
function ToolPanel({
  tool,
  visit,
  copy,
  data,
  go,
  blocked,
  request,
  protectEditor,
}: ToolProps & { tool: Tool }) {
  const { attempt, parts } = data;
  const original = tool === 'failure' || tool === 'saved' || tool === 'events';
  const database = parts.items.find((part) => part.role === 'database');
  const image = parts.items.find((part) => part.role === 'image');
  const readable =
    copy?.verified && !copy.modified && !copy.replacement && copy.recovery === 'none';
  return (
    <section tabIndex={0} aria-label={tools[tool]} className="bench-tool">
      <div className="record-line">
        <h2>
          <Glyph name={original ? 'receipt' : 'environments'} />
          {tools[tool]}
        </h2>
        <span>{original ? 'Read-only' : 'Local'}</span>
      </div>
      {tool === 'events' ? (
        <Timeline attempt={attempt} />
      ) : tool === 'failure' ? (
        <>
          <div className="record-line bench-test">
            <strong data-fail={attempt.status === 'failed'}>Assertion · {attempt.assertion}</strong>
            <button type="button" className="jump" disabled={blocked} onClick={() => visit('logs')}>
              View captured events →
            </button>
          </div>
          <dl className="bench-delta">
            <div>
              <dt>Expected</dt>
              <dd>{attempt.expected}</dd>
            </div>
            <div data-fail={attempt.assertion === 'mismatch'}>
              <dt>Observed</dt>
              <dd>{attempt.status}</dd>
            </div>
          </dl>
          {attempt.assertion === 'mismatch' && (
            <p className="bench-scope">
              These are test outcomes. Assertion values are unavailable in this view.
            </p>
          )}
          <div className="bench-foot">
            <Glyph name="clock" />
            Detected at {time(attempt.timing.detectedAt)} UTC
          </div>
          <p>
            Database {database?.state ?? 'unavailable'} · Image {image?.state ?? 'unavailable'}
          </p>
          <button
            type="button"
            className="jump"
            disabled={blocked}
            onClick={() => go('investigations')}
          >
            Inspect investigations →
          </button>
        </>
      ) : tool === 'saved' ? (
        <>
          <p>
            {attempt.origin} · {attempt.completeness} · {attempt.selection}
          </p>
          <dl className="bench-delta">
            {parts.items.map((part) => (
              <div key={part.component}>
                <dt>{part.role}</dt>
                <dd>
                  {part.state}
                  {part.reason && ' · ' + part.reason}
                </dd>
              </div>
            ))}
          </dl>
          <p>
            Manifest <code>{attempt.manifest.slice(0, 12)}</code> · Signed by{' '}
            <code>{attempt.signer.slice(0, 12)}</code>
          </p>
        </>
      ) : !copy ? (
        <Notice
          tone="info"
          title="No working copy selected"
          detail="Choose a recorded copy or review a restore from Investigations."
          action={{ label: 'View investigations', run: () => go('investigations') }}
        />
      ) : (
        <>
          <div className={tool === 'database' ? 'record-line db-context' : 'record-line'}>
            <strong>{copyName(copy)}</strong>
            <span>{copy.phase} · recorded</span>
          </div>
          {copy.recovery !== 'none' && (
            <p data-fail="true">Recovery needed before further changes.</p>
          )}
          {tool === 'database' && copy.reviewDatabase ? (
            <Database
              protectEditor={protectEditor}
              key={[copy.handle, copy.generation, copy.revision, copy.phase, copy.recovery].join(
                ':',
              )}
              project={data.copies.project}
              copy={copy}
              blocked={blocked}
              until={data.until}
              request={request}
            />
          ) : tool === 'database' ? (
            <>
              <p>PostgreSQL · {data.copies.project === 'checkout' ? 'Orders' : 'Inventory'}</p>
              <p>
                {copy.reviewFacts && readable
                  ? 'The host reads approved synthetic tables and checks local services. Request one masked record for this tab.'
                  : !copy.reviewFacts
                    ? 'Database access was not enabled in this terminal.'
                    : 'Requires a verified running copy without local changes.'}
              </p>
              {copy.reviewFacts && readable && (
                <Button
                  className="action"
                  isDisabled={blocked}
                  onPress={() => {
                    if (performance.now() < data.until)
                      request({
                        kind: 'facts',
                        handle: copy.handle,
                        generation: copy.generation,
                        revision: copy.revision,
                      });
                  }}
                >
                  Review database read
                </Button>
              )}
            </>
          ) : tool === 'app' ? (
            <Application
              key={[copy.handle, copy.phase, copy.recovery, copy.prepared].join(':')}
              copy={copy}
              request={request}
              blocked={blocked}
              until={data.until}
            />
          ) : tool === 'runner' ? (
            <>
              <p>Original case</p>
              <code>{attempt.test}</code>
              <dl className="bench-delta">
                <div>
                  <dt>Attempt</dt>
                  <dd>{attempt.retry + 1}</dd>
                </div>
                <div>
                  <dt>Input</dt>
                  <dd>{copy.mode === 'full' ? 'Application and database' : 'No application'}</dd>
                </div>
                <div>
                  <dt>Original outcome</dt>
                  <dd>{attempt.status}</dd>
                </div>
              </dl>
              <p>Review the source, seed and build before requesting a disposable rerun.</p>
              <Button className="quiet-action" isDisabled={blocked} onPress={() => visit('runner')}>
                Open test runner
              </Button>
            </>
          ) : (
            <>
              <dl className="bench-delta">
                <div>
                  <dt>Generation</dt>
                  <dd>
                    {copy.generation} · Revision {copy.revision}
                  </dd>
                </div>
                <div data-edited={copy.modified}>
                  <dt>Local changes</dt>
                  <dd>
                    {copy.modified ? 'Modified' : 'Unchanged'} · {copy.edits} recorded{' '}
                    {copy.edits === 1 ? 'edit' : 'edits'}
                  </dd>
                </div>
                <div>
                  <dt>Application</dt>
                  <dd>
                    {copy.mode !== 'full' ? 'Excluded' : copy.replacement ? 'Replaced' : 'Original'}
                  </dd>
                </div>
                <div>
                  <dt>Volume</dt>
                  <dd>
                    {copy.diskBytes ? copy.diskBytes.toLocaleString('en') + ' bytes' : 'Unknown'}
                  </dd>
                </div>
              </dl>
              <p>
                Last activity {time(copy.lastActive)} UTC ·{' '}
                {copy.verified ? 'Verification recorded' : 'Unverified'}
              </p>
              {tool === 'changes' && (
                <p>
                  {data.copies.checkpoints
                    ? 'Open Checkpoints in Environments to compare saved states.'
                    : 'Checkpoint history was not enabled in this terminal.'}
                </p>
              )}
            </>
          )}
          <div className="bench-foot">
            <button
              className="jump"
              type="button"
              disabled={blocked}
              onClick={() => go('environments')}
            >
              Manage copies →
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function Layout({
  data,
  visit,
  resume,
  snapshot,
  copy,
  request,
  blocked,
  go,
  presentation,
  template,
  saveTemplate,
  editingCopy,
  protectEditor,
}: ToolProps &
  Pick<Props, 'presentation' | 'template' | 'saveTemplate' | 'editingCopy'> & {
    resume: Arrangement | undefined;
    snapshot: { current: (() => Arrangement) | null };
  }) {
  const opening =
    location.pathname === '/database/'
      ? 'Database'
      : presentation?.layout === 'comparison'
        ? 'Comparison'
        : 'Debugging';
  const initialWidth =
    presentation?.layout === 'comparison'
      ? 50
      : Math.max(32, Math.min(68, presentation?.split ?? 52));
  const [share, resize] = useState(resume?.share ?? initialWidth);
  const [keys, shortcuts] = useState(resume?.keys ?? false);
  const [preset, setPreset] = useState<Layout>(() => resume?.preset ?? opening);
  const [custom, setCustom] = useState<Pair>(() => resume?.panels ?? ['failure', 'copy']);
  const [chosen, pick] = useState<Tool>(() => resume?.chosen ?? presets[opening][0]);
  const [single, focus] = useState(resume?.single ?? presentation?.layout === 'single');
  const [rail, show] = useState(resume?.rail ?? true);
  const [narrow, stack] = useState(true);
  const [revision, reset] = useState(0);
  const boundary = useRef<HTMLDivElement>(null);
  const measuredShare = useRef<number | undefined>(undefined);
  const panels = preset === 'Custom' ? custom : presets[preset];
  const [first, second] = panels;
  const context = { copy, data, blocked, go, request, protectEditor, visit };
  function ratio() {
    const slots = boundary.current?.querySelectorAll('.bench-slot');
    const widths = slots && Array.from(slots, (el) => el.getBoundingClientRect().width);
    const a = widths?.[0] ?? 0,
      b = widths?.[1] ?? 0;
    return a && b ? Math.max(32, Math.min(68, Math.round((100 * a) / (a + b)))) : share;
  }
  function arrangement(): Template {
    return { panels: [first, second], chosen, single, rail, share: ratio(), keys };
  }
  // Retain layout choices across tools, never the panel instances, queries or results.
  useLayoutEffect(() => {
    snapshot.current = () => ({ ...arrangement(), preset });
    return () => {
      snapshot.current = null;
    };
  });
  function save() {
    if (!editingCopy) saveTemplate(arrangement());
  }
  function place(tool: Tool, side: 0 | 1) {
    if (editingCopy) return;
    const other = side === 0 ? second : first;
    const swap = other === tool;
    const keep = swap ? panels[side] : other;
    setCustom(side === 0 ? [tool, keep] : [keep, tool]);
    setPreset('Custom');
    pick(tool);
    if (location.pathname !== '/workbench/') window.history.replaceState(null, '', '/workbench/');
  }
  function restore() {
    if (!template || editingCopy) return;
    window.history.replaceState(null, '', '/workbench/');
    setCustom(template.panels);
    setPreset('Custom');
    pick(template.chosen);
    focus(template.single);
    show(template.rail);
    resize(template.share);
    shortcuts(template.keys);
    reset((n) => n + 1);
  }
  useLayoutEffect(() => {
    const element = boundary.current;
    if (!element || !window.ResizeObserver || editingCopy) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width === undefined) return;
      const compact = width < parseFloat(getComputedStyle(element).fontSize) * 56;
      if (compact && measuredShare.current !== undefined) resize(measuredShare.current);
      stack(compact);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [editingCopy]);
  function choose(tool: Tool) {
    if (!panels.includes(tool)) {
      place(tool, chosen === second ? 1 : 0);
      return;
    }
    pick(tool);
  }
  const solo = narrow || single;
  const [actualSplit, measureSplit] = useState<number>();
  useLayoutEffect(() => {
    const root = boundary.current;
    if (!root || solo || !window.ResizeObserver) return;
    const slot = root.querySelector('.bench-slot');
    if (!slot) return;
    const observer = new ResizeObserver(() => {
      const widths = Array.from(
        root.querySelectorAll('.bench-slot'),
        (el) => el.getBoundingClientRect().width,
      );
      const a = widths[0],
        b = widths[1];
      if (a && b) {
        const percent = Math.min(68, Math.max(32, Math.round((100 * a) / (a + b))));
        measuredShare.current = percent;
        measureSplit(percent);
      }
    });
    observer.observe(slot);
    return () => {
      observer.disconnect();
      measuredShare.current = undefined;
    };
  }, [solo, revision]);
  const split = solo ? share : (actualSplit ?? share);
  function layout(next: Layout) {
    const path = next === 'Database' ? '/database/' : '/workbench/';
    if (location.pathname !== path) window.history.replaceState(null, '', path);
    setPreset(next);
    pick((next === 'Custom' ? custom : presets[next])[0]);
    focus(false);
  }
  const panelSelector = (
    <label className="bench-switch">
      <span className="panel-label">Panel</span>
      <select
        aria-label="Panel"
        disabled={editingCopy}
        value={chosen}
        onChange={(e) => choose(e.currentTarget.value as Tool)}
      >
        {Object.entries(tools).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  const layoutSelector = (
    <label>
      Layout{' '}
      <select
        disabled={editingCopy}
        value={preset}
        onChange={(e) => layout(e.currentTarget.value as Layout)}
      >
        {[...Object.keys(presets), 'Custom'].map((name) => (
          <option key={name}>{name}</option>
        ))}
      </select>
    </label>
  );
  const savedControls = (
    <>
      {' '}
      <details className="bench-template bench-saved">
        <summary>Layout template</summary>
        <p>
          One template for this paired tab. Only panels, proportions and panel shortcuts are saved.
          No selection or evidence.
        </p>
        <label>
          <input
            type="checkbox"
            checked={keys}
            disabled={editingCopy}
            onChange={(e) => shortcuts(e.currentTarget.checked)}
          />
          Switch panels with Alt + Shift + 1–8
        </label>
        <p aria-live="polite">
          {template
            ? tools[template.panels[0]] +
              ' / ' +
              tools[template.panels[1]] +
              ' · ' +
              template.share +
              '%'
            : 'No template saved.'}
        </p>
        <button type="button" disabled={editingCopy} onClick={save}>
          {template ? 'Replace template' : 'Save template'}
        </button>
        <button type="button" disabled={!template || editingCopy} onClick={restore}>
          Apply template
        </button>
        <button
          type="button"
          disabled={!template || editingCopy}
          onClick={() => saveTemplate(undefined)}
        >
          Forget template
        </button>
      </details>
      <button
        type="button"
        disabled={editingCopy}
        onClick={() => {
          resize(initialWidth);
          setCustom(['failure', 'copy']);
          layout('Debugging');
          show(true);
          reset((n) => n + 1);
        }}
      >
        Reset layout
      </button>
    </>
  );
  return (
    <div
      ref={boundary}
      className="bench-layout"
      data-editing={editingCopy}
      onKeyDown={(event) => {
        if (
          !keys ||
          editingCopy ||
          event.repeat ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          !event.altKey ||
          !event.shiftKey ||
          event.ctrlKey ||
          event.metaKey ||
          !(event.target instanceof HTMLElement) ||
          event.target.isContentEditable ||
          event.target.closest('dialog,input,textarea,select,[role=textbox]')
        )
          return;
        const index = Number(event.code.match(/^Digit([1-8])$/)?.[1]) - 1;
        const tool = (Object.keys(tools) as Tool[])[index];
        if (tool) {
          event.preventDefault();
          choose(tool);
          requestAnimationFrame(() =>
            boundary.current
              ?.querySelector<HTMLElement>('.bench-tool[aria-label="' + tools[tool] + '"]')
              ?.focus(),
          );
        }
      }}
    >
      <div className="bench-bar">
        {narrow ? panelSelector : layoutSelector}
        {!narrow && (
          <>
            <button
              disabled={editingCopy}
              type="button"
              aria-pressed={rail}
              onClick={() => show(!rail)}
            >
              <Glyph name="rail" />
              Panels
            </button>
            {!single && (
              <button
                type="button"
                disabled={editingCopy}
                onClick={() => {
                  place(chosen, chosen === first ? 1 : 0);
                }}
              >
                Swap panels
              </button>
            )}
            <button
              disabled={editingCopy}
              type="button"
              aria-pressed={single}
              onClick={() => {
                if (!single) resize(ratio());
                focus(!single);
              }}
            >
              {single ? 'Show split' : 'Focus panel'}
            </button>
          </>
        )}
        <details
          className="bench-template bench-arrange"
          onToggle={(event) => {
            const item = event.currentTarget;
            if (item.open && narrow && item.querySelector('summary') === document.activeElement) {
              const bounds = item.getBoundingClientRect();
              if (bounds.bottom > window.innerHeight || bounds.top < 0)
                item.scrollIntoView({ block: 'start', behavior: 'instant' });
            }
          }}
        >
          <summary aria-label="Arrange panels">
            Arrange<span className="arrange-label"> panels</span>
          </summary>
          {narrow && layoutSelector}
          {([0, 1] as const).map((side) => (
            <label key={side}>
              {side ? 'Second panel' : 'First panel'}
              <select
                disabled={editingCopy}
                value={panels[side]}
                onChange={(e) => place(e.currentTarget.value as Tool, side)}
              >
                {Object.entries(tools).map(([tool, label]) => (
                  <option value={tool} key={tool}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <p>
            {solo ? 'Saved split' : 'Current split'} · {split} / {100 - split}. Choosing the other
            panel swaps their positions.
          </p>
          <div role="group" aria-label="Split proportions">
            {([35, 50, 65] as const).map((width) => (
              <button
                key={width}
                type="button"
                aria-pressed={split === width}
                disabled={editingCopy}
                onClick={() => {
                  resize(width);
                  focus(false);
                  reset((n) => n + 1);
                }}
              >
                {width} / {100 - width}
              </button>
            ))}
          </div>
          {narrow && <p>Showing one panel. The split applies when there is room for both.</p>}
          {narrow && savedControls}
        </details>
        {!narrow && savedControls}
      </div>
      <div className="bench-body" data-rail={rail && !narrow}>
        {rail && !narrow ? (
          <div className="bench-picker" role="group" aria-label="Select a panel">
            {(
              [
                'failure',
                'saved',
                'events',
                'copy',
                'app',
                'database',
                'changes',
                'runner',
              ] as const
            ).map((id, i) => (
              <button
                type="button"
                key={id}
                disabled={editingCopy}
                aria-keyshortcuts={keys ? 'Alt+Shift+' + (i + 1) : undefined}
                aria-pressed={chosen === id}
                onClick={() => choose(id)}
              >
                {keys && <kbd>{i + 1}</kbd>}
                {tools[id]}
              </button>
            ))}
          </div>
        ) : !narrow ? (
          panelSelector
        ) : null}
        <div className="bench-area">
          {solo ? (
            <ToolPanel {...context} tool={chosen} />
          ) : (
            <div className="bench-split">
              <Group key={revision} orientation="horizontal" disableCursor>
                <Panel id="source" minSize="32%" defaultSize={share + '%'}>
                  <div
                    className="bench-slot"
                    data-active={first === chosen}
                    onFocusCapture={() => pick(first)}
                    onPointerDown={() => pick(first)}
                  >
                    <ToolPanel
                      {...context}
                      blocked={blocked || (editingCopy && first !== 'database')}
                      tool={first}
                    />
                  </div>
                </Panel>
                <Separator className="bench-divider" aria-label="Resize workbench panels">
                  <span aria-hidden="true">⋮</span>
                </Separator>
                <Panel id="target" minSize="32%">
                  <div
                    className="bench-slot"
                    data-active={second === chosen}
                    onFocusCapture={() => pick(second)}
                    onPointerDown={() => pick(second)}
                  >
                    <ToolPanel
                      {...context}
                      blocked={blocked || (editingCopy && second !== 'database')}
                      tool={second}
                    />
                  </div>
                </Panel>
              </Group>
            </div>
          )}
          {!solo && !panels.includes('events') && <Timeline attempt={data.attempt} />}
        </div>
      </div>
    </div>
  );
}
export function Workbench({
  api,
  initial,
  openOperation,
  rememberPlace,
  project,
  blocked,
  go,
  request: openReview,
  presentation,
  template,
  saveTemplate,
  editingCopy,
  protectEditor,
}: Props) {
  const [pinned, pin] = useState(!!initial?.locked);
  const [section, navigate] = useState<Section>(() =>
    location.pathname === '/runner/'
      ? 'runner'
      : location.pathname === '/logs/'
        ? 'logs'
        : 'workspace',
  );
  const runner = section === 'runner';
  const logs = section === 'logs';
  const snapshot = useRef<(() => Arrangement) | null>(null);
  const [resume, remember] = useState<Arrangement | undefined>(initial?.layout);
  const [data, update] = useState<Observation>();
  const [selection, select] = useState(initial?.selection);
  const [failed, fail] = useState(false);
  const [tick, retry] = useState(0);
  const root = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    let live = true;
    let expiry: ReturnType<typeof setTimeout>;
    let next: ReturnType<typeof setTimeout>;
    let until = performance.now() + 14500;
    const stop = () => {
      live = false;
      clearTimeout(expiry);
      clearTimeout(next);
    };
    const purge = () => {
      if (!live) return;
      stop();
      if (root.current?.contains(document.activeElement)) title.current?.focus();
      update(undefined);
      fail(true);
    };
    async function refresh() {
      if (!live) return;
      const start = performance.now();
      if (start >= until || document.hidden) return purge();
      try {
        const observation = await api.access().workbench(logs || runner);
        if (!live) return;
        const now = performance.now();
        if (
          now >= until ||
          now >= start + 14500 ||
          project.toLowerCase() !== observation.attempt.project ||
          document.hidden
        )
          return purge();
        until = start + 14500;
        clearTimeout(expiry);
        expiry = setTimeout(purge, until - now);
        update({ ...observation, until });
        next = setTimeout(() => void refresh(), Math.max(0, start + 10000 - now));
      } catch {
        purge();
      }
    }
    document.addEventListener('visibilitychange', purge);
    window.addEventListener('offline', purge);
    expiry = setTimeout(purge, 14500);
    fail(false);
    void refresh();
    return () => {
      stop();
      document.removeEventListener('visibilitychange', purge);
      window.removeEventListener('offline', purge);
    };
  }, [api, project, tick, logs, runner]);
  function visit(destination: Section) {
    if (
      blocked ||
      editingCopy ||
      !data ||
      destination === section ||
      performance.now() >= data.until
    )
      return;
    if (section === 'workspace') remember(snapshot.current?.());
    const path =
      destination === 'workspace'
        ? resume?.preset === 'Database'
          ? '/database/'
          : '/workbench/'
        : destination === 'logs'
          ? '/logs/'
          : '/runner/';
    window.history.replaceState(null, '', path);
    title.current?.focus();
    update(undefined);
    navigate(destination);
  }
  const selected = data?.copies.items.find(
    (c) =>
      selection &&
      c.handle === selection.handle &&
      c.generation === selection.generation &&
      c.revision === selection.revision,
  );
  function rememberLocation() {
    // Only tab-local arrangement and the exact opaque selection may cross a receipt.
    const layout = section === 'workspace' ? snapshot.current?.() : resume;
    rememberPlace({
      section: section === 'workspace' && layout?.preset === 'Database' ? 'database' : section,
      ...(layout ? { layout } : {}),
      ...(selection && selected ? { selection, locked: pinned } : {}),
    });
  }
  function receipt(operation?: string) {
    if (!data || blocked || editingCopy || document.hidden || performance.now() >= data.until)
      return;
    if (operation && !data.activity?.items.some((row) => row.operation === operation)) return;
    rememberLocation();
    openOperation(operation);
  }
  function request(intent: Parameters<Props['request']>[0]) {
    if (!data || blocked || document.hidden || performance.now() >= data.until) return;
    rememberLocation();
    openReview(intent);
  }
  return (
    <section ref={root} className="workbench">
      <h1 tabIndex={-1} ref={title}>
        {runner ? 'Test runner' : logs ? 'Logs and traces' : (data?.attempt.test ?? 'Workbench')}
      </h1>
      {data ? (
        <>
          <div className="bench-context">
            {(logs || runner) && <span>{data.attempt.test}</span>}
            <span>
              Attempt {data.attempt.retry + 1} ·{' '}
              <strong data-fail={data.attempt.status === 'failed'}>
                {data.attempt.status === 'timedOut' ? 'timed out' : data.attempt.status}
              </strong>
            </span>
            <span>{data.attempt.pinned ? 'Capture pinned' : 'Capture not pinned'}</span>
            <div className="bench-selection">
              <label htmlFor="bench-copy" className="bench-copy-label">
                Working copy
              </label>
              <select
                id="bench-copy"
                aria-label="Working copy"
                disabled={pinned || editingCopy || blocked}
                value={selected?.handle ?? ''}
                onChange={(e) => {
                  const next = data.copies.items.find((c) => c.handle === e.currentTarget.value);
                  select(
                    next
                      ? {
                          handle: next.handle,
                          generation: next.generation,
                          revision: next.revision,
                        }
                      : undefined,
                  );
                }}
              >
                <option value="">Select a copy</option>
                {data.copies.items.map((copy) => (
                  <option key={copy.handle} value={copy.handle}>
                    {copyName(copy)} · Gen {copy.generation} · Recorded {copy.phase}
                  </option>
                ))}
              </select>
              <span>{selected ? 'Revision ' + selected.revision : 'Original only'}</span>

              <button
                type="button"
                className="jump"
                disabled={editingCopy || (!pinned && !selected)}
                data-locked={pinned}
                onClick={() => pin(!pinned)}
              >
                {pinned ? 'Unlock copy' : 'Lock copy'}
              </button>
            </div>
            {runner && selected && <span>Reruns exclude copy edits</span>}
          </div>
          <nav className="bench-sections" aria-label="Investigation tools">
            {(Object.keys(sections) as Section[]).map((item) => (
              <button
                type="button"
                key={item}
                disabled={editingCopy || blocked}
                aria-current={section === item ? 'page' : undefined}
                onClick={() => visit(item)}
              >
                {sections[item]}
              </button>
            ))}
          </nav>
          {selection && !selected && (
            <p role="status">
              The selected copy changed or is no longer available.{' '}
              {pinned
                ? 'Unlock the selection, then choose a current copy.'
                : 'Choose a current copy to continue.'}
            </p>
          )}
          {runner && data.activity ? (
            <Runner
              key={[
                data.copies.epoch,
                data.attempt.attempt,
                selected?.handle,
                selected?.generation,
                selected?.revision,
              ].join(':')}
              attempt={data.attempt}
              activity={data.activity}
              copy={selected}
              blocked={blocked}
              plan={(intent) => {
                if (performance.now() < data.until) request({ kind: 'runner', request: intent });
              }}
              open={receipt}
            />
          ) : logs && data.activity ? (
            <Logs
              key={[data.copies.epoch, data.attempt.attempt].join(':')}
              copy={selected}
              attempt={data.attempt}
              parts={data.parts}
              activity={data.activity}
              checks={
                selected?.reviewLogs &&
                selected.mode === 'full' &&
                selected.phase === 'running' &&
                selected.recovery === 'none' &&
                !blocked
                  ? () => {
                      if (performance.now() < data.until)
                        request({
                          kind: 'logs',
                          request: {
                            action: 'app logs',
                            handle: selected.handle,
                            generation: selected.generation,
                            revision: selected.revision,
                          },
                        });
                    }
                  : undefined
              }
              open={receipt}
            />
          ) : (
            <Layout
              key={data.copies.epoch}
              visit={visit}
              resume={resume}
              snapshot={snapshot}
              presentation={presentation}
              template={template}
              saveTemplate={saveTemplate}
              editingCopy={editingCopy}
              protectEditor={protectEditor}
              copy={selected}
              data={data}
              go={go}
              request={request}
              blocked={blocked}
            />
          )}
        </>
      ) : failed ? (
        <Notice
          tone="warning"
          title="Workbench cleared"
          detail="The records expired, the tab was hidden or the local session changed."
          action={{ label: 'Check again', run: () => retry((n) => n + 1) }}
        />
      ) : (
        <p role="status">Checking the paired attempt and copies…</p>
      )}
    </section>
  );
}
