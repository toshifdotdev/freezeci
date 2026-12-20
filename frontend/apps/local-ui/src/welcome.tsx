import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';
import { Button, Glyph } from '@freezeci/ui';
import { Refused } from './client';
import { Adoption } from './exchange';
import { Configuration } from './configuration';
import type { Session } from './session';

type Source = Wire['Discovery']['source'];
type Candidate = Wire['Candidate'];
const names = {
  checkout: 'Checkout',
  reservation: 'Inventory reservation',
  workspace: 'Review a local project',
};
const descriptions = {
  checkout: 'Investigate a missing order confirmation.',
  reservation: 'Compare available stock with a reservation.',
  workspace: 'Use the workspace you selected in the terminal.',
};
const config = {
  legacy: 'Legacy file',
  absent: 'No file',
  aligned: 'Structure checked',
  conflict: 'Review required',
  sample: 'Built-in sample',
};
function Item({ label, source, children }: { label: string; source: string; children: ReactNode }) {
  return (
    <div>
      <dt>
        {label}
        <small>{source}</small>
      </dt>
      <dd>{children}</dd>
    </div>
  );
}
function Review({ entry, confirmed }: { entry: Candidate; confirmed: boolean }) {
  const result = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (confirmed) result.current?.focus();
  }, [confirmed]);
  const sample = entry.source !== 'workspace';
  const policy = entry.policy;
  function origin(key: keyof NonNullable<Candidate['policy']>['sources']) {
    return policy?.sources[key] === 'project' ? 'freezeci.yaml' : 'Built-in default';
  }
  const library = sample ? 'Built-in profile' : 'package.json';
  const services = sample ? 'Built-in profile' : 'Compose';
  const found = sample ? 'Included' : 'Declared';
  return (
    <section>
      <p>Static inspection only. No tests, service connections or writes.</p>
      <h2>{sample ? 'Sample profile' : 'Project discovery'}</h2>
      <dl>
        <Item label="Playwright" source={library}>
          {entry.playwright ? found : 'Not detected'}
        </Item>
        <Item label="PostgreSQL client" source={library}>
          {entry.postgres ? found : 'Not detected'}
        </Item>
        <Item label="PostgreSQL 17" source={services}>
          {entry.database ?? 'No unique service'}
        </Item>
        <Item label="Application" source={services}>
          {entry.application ?? 'No unique service'}
        </Item>
        {!sample && (
          <Item label="Configuration" source="freezeci.yaml">
            {config[entry.config]}
          </Item>
        )}
        <Item label="Runtime isolation" source="Host">
          <span className="host-warning">
            <Glyph name="warning" /> Unverified
          </span>
        </Item>
      </dl>
      <p>Check isolation on the host before running a capture.</p>
      <h2>Data and privacy</h2>
      <p>Raw configuration and credential references stay out of this view.</p>
      {policy ? (
        <>
          <p>
            These settings describe synthetic data in a disposable environment. The resolved policy
            requires local storage and denies outbound application traffic. Runtime enforcement
            still needs separate checks.
          </p>
          {entry.config === 'conflict' && (
            <p role="alert">
              Service or project declarations conflict with this policy. Resolve them before
              proceeding.
            </p>
          )}
          <dl>
            <Item label="CI capture" source={origin('ci')}>
              {policy.ci === 'disabled' ? 'Disabled' : 'Unexpected failures'}
            </Item>
            <Item label="Retry comparison" source={origin('retry')}>
              {policy.retry ? 'Requested' : 'Off'}
            </Item>
            <Item label="Browser trace" source={origin('trace')}>
              {policy.trace === 'excluded' ? 'Excluded' : 'Requested · eligibility unverified'}
            </Item>
            <Item label="Mock services" source={origin('mocks')}>
              {policy.mocks ? `${policy.mocks} declared` : 'None'}
            </Item>
            <Item label="Capture limit" source={origin('limit')}>
              {policy.limit.toLocaleString()} bytes
            </Item>
            <Item label="Database export" source={origin('timeout')}>
              {policy.timeout / 1000} s
            </Item>
            <Item label="Capture window" source={origin('boundary')}>
              {policy.boundary / 1000} s
            </Item>
            <Item label="Unpinned retention" source={origin('days')}>
              {policy.days} {policy.days === 1 ? 'day' : 'days'} · review only
            </Item>
          </dl>
          <p>
            Local capture always requires approval. Retention never deletes a capture automatically.
          </p>
        </>
      ) : (
        <p>
          {sample
            ? 'A capture can retain a database snapshot and an application image in your private local library. No attachments or additional services are selected here.'
            : 'No current capture policy to display. Check exclusions and service access before approving any configuration.'}
        </p>
      )}
      {confirmed && (
        <div className="next-source" role="status" tabIndex={-1} ref={result}>
          <strong>
            <Glyph name="check" /> {sample ? 'Sample definition checked' : 'Declarations unchanged'}
          </strong>
          <p>
            {sample
              ? 'From a clean toolkit checkout, preview this sample with an enrolled private library. Replace SHA with the full reviewed commit ID. If you enrolled a custom library, use the same --home directory for capture, list and ui.'
              : !entry.supported
                ? 'Resolve missing declarations in the selected project before starting setup.'
                : entry.config === 'legacy'
                  ? 'Preview migration with freezeci config migrate in the terminal.'
                  : entry.config === 'absent'
                    ? 'Review a proposed configuration with freezeci init in the selected directory. Only an explicitly approved terminal action can save it.'
                    : entry.config === 'conflict'
                      ? 'Resolve the mismatch between the project, service declarations and configuration.'
                      : 'Run freezeci doctor from the selected directory to check host prerequisites. Static checks grant no runtime permission.'}
          </p>
          {sample && (
            <>
              <code>freezeci capture run --profile {entry.source} --revision SHA</code>
              <p>
                Execution requires separate approval. After capture, use the original failure ID
                from <code>freezeci list</code> to open its history. A retry has its own ID.
              </p>
              <code>freezeci ui --project {entry.source} --capture ID --project-history</code>
              <p>All paired tabs on that listener can read the selected project’s history.</p>
            </>
          )}
        </div>
      )}
      {!sample && (
        <details>
          <summary>Interrupted a configuration change?</summary>
          <p>
            Keep the private journal. Preview <code>freezeci config recover ID</code> with your
            original root and config options. Compare both hashes before approving a rollback.
            Recovery never resumes the write.
          </p>
        </details>
      )}
    </section>
  );
}

export function Welcome({ api, workspace }: { api: Session; workspace: boolean }) {
  const [editing, edit] = useState(false);
  const [chosen, choose] = useState<Source>();
  const [entry, show] = useState<Candidate>();
  const [error, tell] = useState('');
  const [busy, wait] = useState(false);
  const [confirmed, checked] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef(false);
  const sequence = useRef(0);
  const back = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      sequence.current++;
    };
  }, []);
  useLayoutEffect(() => {
    if (!entry && back.current?.isConnected) back.current.focus();
    else heading.current?.focus();
  }, [!!entry, editing]);
  useEffect(() => {
    if (!entry) return;
    const timer = setTimeout(() => {
      sequence.current++;
      wait(false);
      edit(false);
      show(undefined);
      checked(false);
      tell('Review expired. Choose a source again.');
    }, 295000);
    return () => clearTimeout(timer);
  }, [entry?.handle]);
  function clear() {
    edit(false);
    sequence.current++;
    show(undefined);
    tell('');
    checked(false);
    wait(false);
  }
  async function inspect(source: Source, button?: HTMLButtonElement) {
    if (busy) return;
    if (button) back.current = button;
    choose(source);
    wait(true);
    tell('');
    const current = ++sequence.current;
    try {
      const result = await api.access().discover(entry ? { handle: entry.handle } : { source });
      if (!active.current || current !== sequence.current) return;
      if (result.source !== source) throw new Refused(409);
      show(result);
      checked(!!entry);
    } catch (e) {
      if (!active.current || current !== sequence.current) return;
      show(undefined);
      checked(false);
      tell(
        e instanceof Refused && [404, 409].includes(e.status)
          ? 'Selection changed or expired. Review the source again.'
          : e instanceof Refused && e.status === 422
            ? 'The selected files could not be read safely. Check the project and its configuration in the terminal.'
            : 'Discovery unavailable. Check the paired terminal and try again.',
      );
    } finally {
      if (active.current && current === sequence.current) wait(false);
    }
  }
  function option(source: Source) {
    const blocked = source === 'workspace' && !workspace;
    return (
      <button
        className="source-option"
        type="button"
        disabled={blocked}
        aria-disabled={blocked || busy}
        key={source}
        aria-pressed={source === chosen}
        ref={(el) => {
          if (el && source === chosen) back.current = el;
        }}
        onClick={(event) => {
          void inspect(source, event.currentTarget);
        }}
      >
        <Glyph name={source === 'workspace' ? 'overview' : 'receipt'} />
        <span>
          <strong>{names[source]}</strong>
          <small>
            {blocked
              ? 'Choose a root in the terminal with freezeci ui --root .'
              : descriptions[source]}
          </small>
        </span>
        {source !== 'workspace' && <small>Synthetic</small>}
        <span aria-hidden="true">›</span>
      </button>
    );
  }
  return (
    <div className="welcome" data-builder={editing}>
      <div className="record-line">
        <span className="setup-count">
          <span>Paired · Step {entry ? '3' : '2'} of 3</span>{' '}
          {editing ? 'Configure' : entry ? 'Review' : 'Choose a source'}
        </span>
        <ol aria-label="Setup steps">
          <li>
            <Glyph name="check" />
            Pair this tab
          </li>
          <li aria-current={!entry ? 'step' : undefined}>
            {entry ? <Glyph name="check" /> : <span>2</span>} Choose a source
          </li>
          <li aria-current={entry ? 'step' : undefined}>
            <span>3</span> {editing ? 'Configure' : 'Review'}
          </li>
        </ol>
        <button
          type="button"
          className="jump"
          onClick={() => {
            void api.close();
          }}
        >
          End session
        </button>
      </div>
      {entry && !editing && (
        <button type="button" className="jump" onClick={clear}>
          ← Choose a source
        </button>
      )}
      <h1 tabIndex={-1} ref={heading}>
        {editing
          ? 'Project configuration'
          : entry
            ? entry.source === 'workspace'
              ? (entry.name ?? 'Selected project')
              : names[entry.source]
            : 'Where would you like to start?'}
      </h1>
      {entry && editing ? (
        <Configuration
          key={entry.handle}
          entry={entry}
          api={api}
          back={() => {
            edit(false);
            clear();
            window.history.replaceState(null, '', '/start/');
          }}
        />
      ) : entry ? (
        <>
          {confirmed &&
            entry.source === 'workspace' &&
            entry.supported &&
            (entry.config === 'absent' || entry.config === 'aligned') && (
              <Button
                className="action"
                onPress={() => {
                  window.history.replaceState(null, '', '/projects/');
                  edit(true);
                }}
              >
                Open configuration
              </Button>
            )}
          <Review entry={entry} confirmed={confirmed} />
          {!confirmed && (
            <Button
              className="action"
              type="button"
              isDisabled={busy}
              onPress={() => {
                void inspect(entry.source);
              }}
            >
              Verify declarations
            </Button>
          )}
        </>
      ) : (
        <>
          <p>Choose a source to review. Nothing runs when you select it.</p>
          {option('workspace')}
          <Adoption />
          <h2>Explore a synthetic sample</h2>
          {option('checkout')}
          {option('reservation')}
        </>
      )}
      {busy && <p role="status">Checking the selected source…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
