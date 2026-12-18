import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';
import { QueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { createStore, useStore } from 'zustand';
import { Button, Glyph, ProductMark, usePaneMotion } from '@freezeci/ui';
import { Investigations, Recent } from './investigations';
import { Settings, useDesktopAlerts, type Binding } from './settings';
import { Diagnostics } from './diagnostics';
import { Storage } from './storage';
import { Workbench, type Place, type Template } from './workbench';
import { Environments } from './environments';
import { Appearance } from './appearance';
import { CommandDrawer, labels, type Destination } from './controls';
import { connection, destinations, detailPath, problem } from './foundation';
import type { Session, View } from './session';

type Display = Wire['Presentation'];
type Section =
  | 'settings'
  | 'diagnostics'
  | 'storage'
  | 'workbench'
  | 'investigations'
  | 'environments'
  | 'activity'
  | 'overview'
  | 'preferences';
type Summary = Pick<
  Wire['Overview'],
  'health' | 'reason' | 'activity' | 'checkedAt' | 'copies' | 'disk'
> & { started: number };
const sections: Section[] = [
  'overview',
  'investigations',
  'environments',
  'workbench',
  'storage',
  'diagnostics',
  'settings',
  'activity',
  'preferences',
];
const pinState = {
  setup: 'Setup only',
  ready: 'Eligible for a pin request',
  pinned: 'Pinned',
  pending: 'Pin pending',
  hold: 'Review required',
};
// Browser hints never attest to local authority or remote reachability.
function subscribeNetwork(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}
function NetworkStatus() {
  const hint = useSyncExternalStore(
    subscribeNetwork,
    () => navigator.onLine,
    () => undefined,
  );
  const { internet } = connection('paired', hint);
  return (
    <div className="connection-strip" aria-live="polite" aria-atomic="true">
      <span>
        <Glyph name="check" />
        Local host paired
      </span>
      <span>
        {internet === 'reported-online'
          ? 'Network hint · online'
          : internet === 'reported-offline'
            ? 'Network hint · offline'
            : 'Network status unknown'}
      </span>
    </div>
  );
}
const healthLabel = {
  ready: 'Ready',
  unsupported: 'Unsupported',
  unknown: 'Unknown',
  stale: 'Out of date',
  unavailable: 'Unavailable',
  denied: 'Access denied',
} satisfies Record<Summary['health'], string>;
const healthGuide = {
  ready: 'Local library check passed.',
  unsupported: 'This library cannot report its status.',
  unknown: 'The service could not establish library health.',
  stale: 'Refresh before relying on this result.',
  unavailable: 'Check operation records before requesting changes.',
  denied: 'This tab cannot inspect the library.',
} satisfies Record<Summary['health'], string>;

function Overview({
  project,
  summary,
  refresh,
  blocked,
}: {
  project: string;
  summary: Summary;
  refresh: () => void;
  blocked: boolean;
}) {
  const stamp = new Date(summary.checkedAt).toISOString();
  const [aged, age] = useState(false);
  useEffect(() => {
    age(false);
    const timer = setTimeout(
      () => age(true),
      Math.max(0, 20000 - (performance.now() - summary.started)),
    );
    return () => clearTimeout(timer);
  }, [summary.started]);
  const { disk, copies } = summary;
  return (
    <>
      <div className="host-check">
        <p role="status">
          <Glyph name="clock" />{' '}
          {aged ? 'Last observation · refresh for current status' : 'Checked'}{' '}
          <time dateTime={stamp}>{stamp.replace('T', ' ').slice(0, 19)} UTC</time>
        </p>
        <button type="button" className="jump" disabled={blocked} onClick={refresh}>
          <Glyph name="reconcile" /> Refresh overview
        </button>
      </div>
      <section className="host" aria-label="Project status">
        <div className="record-line">
          <h2>{project}</h2>
          <span>Paired project</span>
        </div>
        <dl>
          <div>
            <dt>
              <Glyph name="overview" /> Library health
            </dt>
            <dd>
              <strong data-ready={!aged && summary.health === 'ready'}>
                <Glyph name={summary.health === 'ready' ? 'check' : 'info'} />
                {aged ? 'Out of date' : healthLabel[summary.health]}
              </strong>
              <span>{aged ? healthGuide.stale : healthGuide[summary.health]}</span>
            </dd>
          </div>
          <div>
            <dt>
              <Glyph name="pin" /> Capture
            </dt>
            <dd>
              <strong>{pinState[summary.reason]}</strong>
              <span>
                {summary.reason === 'ready'
                  ? 'In Operations, choose New pin request. Approval happens in your terminal.'
                  : 'Reported by the paired host.'}
              </span>
            </dd>
          </div>
          <div>
            <dt>
              <Glyph name="activity" /> Recent activity
            </dt>
            <dd>
              <strong>
                {summary.activity.more ? 'More than ' : ''}
                {summary.activity.observed} operation
                {summary.activity.observed === 1 && !summary.activity.more ? '' : 's'}
              </strong>
              <span>
                From local operation records at{' '}
                <time dateTime={new Date(summary.activity.checkedAt).toISOString()}>
                  {new Date(summary.activity.checkedAt).toISOString().slice(11, 19)} UTC
                </time>
                .
              </span>
            </dd>
          </div>
          <div>
            <dt>
              <Glyph name="info" /> Disk capacity
            </dt>
            <dd>
              <strong>
                {disk.status === 'observed'
                  ? (aged ? 'Last check · ' : '') + disk.availableMiB.toLocaleString() + ' MiB free'
                  : disk.reason === 'unavailable'
                    ? 'Unknown · unavailable'
                    : 'Unknown · not inspected'}
              </strong>
              <span>
                {disk.status === 'observed'
                  ? 'Library volume · rounded down'
                  : disk.reason === 'unavailable'
                    ? 'Free space could not be read.'
                    : 'No disk scan requested.'}
              </span>
            </dd>
          </div>
        </dl>
      </section>
      {copies && (
        <div className="copy-observation">
          <Glyph name="receipt" />
          <span>
            {copies.retained} retained · {copies.lastRunning} running at last receipt ·{' '}
            {copies.attention} need attention
          </span>
          <span>Docker status unknown · no live check</span>
        </div>
      )}
      <p>Only the project paired with this tab is visible. Review requests need your terminal.</p>
    </>
  );
}

// A compact rail still needs names on focus and hover. Keep the hint
// outside the button so moving onto it can never invoke the action.
function RailItem({
  compact,
  name,
  children,
}: {
  compact: boolean;
  name: string;
  children: ReactNode;
}) {
  const [anchor, show] = useState<'focus' | 'hover'>();
  useEffect(() => {
    if (!compact || !anchor) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) show(undefined);
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [anchor, compact]);
  return (
    <div
      className="rail-item"
      onFocus={(event) => {
        if (compact && event.target.matches(':focus-visible')) show('focus');
      }}
      onBlur={() => show(undefined)}
      onPointerEnter={(event) => {
        if (compact && event.pointerType !== 'touch') show('hover');
      }}
      onPointerLeave={(event) => {
        if (anchor === 'hover' && !event.currentTarget.querySelector(':focus-visible'))
          show(undefined);
      }}
      onPointerDown={() => show(undefined)}
    >
      {children}
      {compact && anchor && (
        <div className="rail-hint" role="tooltip">
          {name}
        </div>
      )}
    </div>
  );
}

type DashboardProps = {
  shortcutEnabled: boolean;
  enableShortcut: (value: boolean) => void;
  view: View;
  api: Session;
  children: (split: number) => ReactNode;
};
// Pending → ready replaces the authority-bound controls. Layout and the
// opaque return location live only for this pairing epoch, never in history.
export function Dashboard(props: DashboardProps) {
  const [previousTool, rememberTool] = useState<Place>();
  const [template, saveTemplate] = useState<Template>();
  return (
    <Workspace
      key={props.view.reason}
      {...props}
      previousTool={previousTool}
      rememberTool={rememberTool}
      template={template}
      saveTemplate={saveTemplate}
    />
  );
}
function Workspace({
  view,
  api,
  children,
  shortcutEnabled,
  enableShortcut,
  previousTool,
  rememberTool,
  template,
  saveTemplate,
}: DashboardProps & {
  previousTool: Place | undefined;
  rememberTool: (place: Place | undefined) => void;
  template: Template | undefined;
  saveTemplate: (template: Template | undefined) => void;
}) {
  const [binding, bind] = useState<Binding>('off');
  const alerts = useDesktopAlerts(api, view.epoch, view.selected);
  const [work, selectCopy] = useState<Place>();
  const [editingCopy, protectEditor] = useState(false);
  const [entry] = useState<
    | 'diagnostics'
    | 'settings'
    | 'storage'
    | 'workbench'
    | 'activity'
    | 'overview'
    | 'investigations'
    | 'environments'
  >(() =>
    location.pathname === destinations.C14
      ? 'diagnostics'
      : location.pathname === destinations.C15
        ? 'settings'
        : location.pathname === destinations.C13
          ? 'storage'
          : location.pathname === destinations.C08 ||
              location.pathname === destinations.C09 ||
              location.pathname === destinations.C11 ||
              location.pathname === destinations.C10
            ? 'workbench'
            : location.pathname === destinations.C07
              ? 'environments'
              : location.pathname === destinations.C02 ||
                  (location.pathname === '/' &&
                    !view.activityPending &&
                    !view.working &&
                    !view.plan &&
                    !view.selected &&
                    !view.unresolved &&
                    api.menu().some((c) => c.id === 'investigations') &&
                    (view.reason === 'ready' || view.reason === 'pinned'))
                ? 'overview'
                : location.pathname === destinations.C03 || detailPath(location.pathname)
                  ? 'investigations'
                  : 'activity',
  );
  const [reading, selectReading] = useState(0);
  const [pane, show] = useState<Section>('activity');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  function dismissMenu() {
    if (!menuOpen) return;
    setMenuOpen(false);
    menuTrigger.current?.focus({ preventScroll: true });
  }
  const [arriving, arrive] = useState(entry !== 'activity');
  const [host, report] = useState<Summary>();
  const [saved, baseline] = useState<Display>();
  const { control, reset, setValue } = useForm<{ draft: Display }>();
  const values = useWatch({ control, name: 'draft' });
  const [source, origin] = useState<'defaults' | 'saved'>();
  const [validated, validate] = useState(false);
  const [stale, conflict] = useState(false);
  const [message, tell] = useState('');
  const [busy, wait] = useState(true);
  const [display] = useState(() => createStore(() => ({ saver: false, collapsed: false })));
  const { saver, collapsed } = useStore(display);
  const collapse = (next: boolean) => display.setState({ collapsed: next });
  // Explicit reads only. Localhost remains available even with no Internet.
  const [queries] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            networkMode: 'always',
            staleTime: 0,
            gcTime: 0,
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
            refetchOnMount: false,
          },
        },
      }),
  );
  const content = useRef<HTMLDivElement>(null);
  usePaneMotion(content, pane, saver || values?.motion === 'Reduced');
  const initial = useRef(true);
  const mounted = useRef(false);
  const active = useRef(false);
  const history = api.menu().some((c) => c.id === 'investigations');
  const historyView =
    pane === 'settings' ||
    pane === 'diagnostics' ||
    pane === 'storage' ||
    pane === 'workbench' ||
    pane === 'environments' ||
    pane === 'investigations' ||
    (pane === 'overview' && history);
  const project = view.project === 'checkout' ? 'Checkout' : 'Reservation';
  const dirty =
    !!values &&
    !!saved &&
    Object.keys(values).some((k) => values[k as keyof Display] !== saved[k as keyof Display]);
  const blocked =
    busy || view.working
      ? 'Wait for the current check.'
      : dirty || stale
        ? 'Review or discard changes to continue.'
        : view.unresolved
          ? 'Check the pending outcome first.'
          : view.plan?.decision === 'waiting' || view.plan?.decision === 'approved'
            ? 'Finish the terminal review first.'
            : '';
  const openCopies =
    api.menu().some((item) => item.id === 'environments') && !blocked
      ? () => go('environments')
      : undefined;
  const action = view.selected?.action;
  const relatedTool = action?.startsWith('db ')
    ? 'database'
    : action === 'app logs'
      ? 'logs'
      : action === 'rerun' || action?.startsWith('finding ')
        ? 'runner'
        : undefined;
  const resume: Place | undefined =
    relatedTool &&
    relatedTool !== previousTool?.section &&
    !(relatedTool === 'database' && previousTool?.layout?.panels.includes('database'))
      ? { section: relatedTool }
      : previousTool;
  function unavailable(id: Destination) {
    if (editingCopy) return 'Finish the temporary edit or discard its draft.';
    return id === 'activity' && view.unresolved && !busy && !view.working && !dirty && !stale
      ? ''
      : blocked;
  }
  function current() {
    return mounted.current && api.alive(view.epoch);
  }
  function apply(record: Wire['Preferences']) {
    baseline(record.values);
    reset({ draft: record.values });
    origin(record.source);
    validate(false);
    conflict(false);
    collapse(!record.values.rail);
  }
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    async function load() {
      try {
        const { record } = await api.access().preferences();
        if (!cancelled && current()) apply(record);
      } catch {
        if (!cancelled && current())
          tell('Appearance could not load. Open Appearance to try again.');
      } finally {
        if (!cancelled) {
          wait(false);
          if (entry !== 'activity' && !current()) {
            api.end('Navigation interrupted. Pair again from the terminal.');
          } else if (entry !== 'activity') {
            try {
              api.access().select(entry);
              // A reload can restore only the public destination, never a selection.
              if (entry === 'overview' && location.pathname === '/')
                window.history.replaceState(null, '', destinations.C02);
              if (entry === 'investigations' && detailPath(location.pathname)) {
                window.history.replaceState(null, '', destinations.C03);
                tell(
                  'Choose an investigation again. Private selections are cleared when the page closes.',
                );
              }
              arrive(false);
              show(entry);
              if (entry === 'overview') void request(entry);
            } catch {
              api.end('Page unavailable. Pair again from the address in your terminal.');
            }
          }
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
      mounted.current = false;
      queries.clear();
    };
  }, [api, view.epoch, queries]);
  useLayoutEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    const target = content.current;
    const heading = target?.querySelector('h1') ?? target;
    heading?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (heading && heading.getBoundingClientRect().bottom > window.innerHeight)
      heading.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [pane, reading]);
  async function request(task: 'overview' | 'preferences' | 'discard' | 'validate' | 'save') {
    if (active.current || !current()) return;
    active.current = true;
    wait(true);
    tell('');
    try {
      const scope = api.access();
      if (task === 'overview') {
        const summary = await queries.fetchQuery({
          queryKey: ['overview'],
          queryFn: async (): Promise<Summary> => {
            const started = performance.now();
            const { health, reason, activity, checkedAt, copies, disk } = await scope.overview();
            return { health, reason, activity, checkedAt, copies, disk, started };
          },
        });
        if (current() && summary.reason === view.reason) report(summary);
        else if (current()) tell('The capture changed. Check the project again.');
      } else if (task === 'validate') {
        await scope.validate();
        if (current()) {
          validate(true);
          tell('Changes validated. Review them before saving.');
        }
      } else if (task === 'save') {
        const record = await scope.save();
        if (current()) {
          apply(record);
          tell('Appearance saved on this machine.');
        }
      } else {
        if (task === 'discard') scope.discard();
        const { record } = await scope.preferences();
        if (current()) {
          apply(record);
          if (task === 'discard') {
            tell('Draft discarded. Current settings loaded.');
          }
        }
      }
    } catch (error) {
      if (!mounted.current) return;
      if (task === 'save' && problem(error, true) === 'unknown-write') {
        try {
          const { outcome, record } = await api.reconcileAppearance();
          if (!current()) throw error;
          apply(record);
          conflict(true);
          tell(
            outcome === 'matches'
              ? 'Save reply lost. Current values match. Reload before editing.'
              : 'Save reply lost. Current values differ. Reload before editing.',
          );
        } catch {
          api.end('Save outcome unknown. Pair again and check Appearance before editing.');
        }
      } else {
        validate(false);
        if (task === 'validate' || task === 'save' || task === 'discard') conflict(true);
        tell(
          task === 'overview'
            ? 'Project check unavailable. Try again.'
            : 'Display settings could not be confirmed. Reload before editing.',
        );
      }
    } finally {
      active.current = false;
      if (mounted.current) wait(false);
    }
  }
  function change(next: Display) {
    if (!current() || busy || stale) return;
    try {
      const draft = api.access().preview(next);
      setValue('draft', draft, { shouldDirty: true });
      collapse(!draft.rail);
      validate(false);
      tell('');
    } catch {
      conflict(true);
      validate(false);
      tell('Display settings changed. Reload before editing.');
    }
  }
  function requestReview(change: NonNullable<Parameters<Session['plan']>[1]>) {
    if (blocked || active.current || !current() || (editingCopy && change.kind !== 'mutation'))
      return;
    try {
      address('activity');
      api.access().select('activity');
    } catch {
      api.end('Navigation unavailable. Pair again from the terminal.');
      return;
    }
    show('activity');
    void api.plan(null, change);
  }
  function address(id: Destination, tool?: Place) {
    // Only fixed read destinations can enter history. Ordinary single-capture
    // sessions stay on the root unless opened directly on Overview.
    if (!history && location.pathname === '/') return;
    const path =
      id === 'settings'
        ? destinations.C15
        : id === 'diagnostics'
          ? destinations.C14
          : id === 'storage'
            ? destinations.C13
            : id === 'overview'
              ? destinations.C02
              : id === 'investigations'
                ? destinations.C03
                : id === 'environments'
                  ? destinations.C07
                  : id === 'workbench'
                    ? tool?.section === 'database'
                      ? destinations.C09
                      : tool?.section === 'runner'
                        ? destinations.C11
                        : tool?.section === 'logs'
                          ? destinations.C10
                          : destinations.C08
                    : '/';
    if (path !== location.pathname) window.history.pushState(null, '', path);
  }
  function openOperation(operation?: string) {
    if (!document.hidden) go('activity', undefined, operation);
  }
  function go(id: Destination, tool?: Place, operation?: string) {
    if (unavailable(id) || active.current || !current()) return;
    if (historyView && !api.menu().some((item) => item.id === id && item.purpose === 'read'))
      return;
    if (
      pane === id &&
      (id === 'workbench' ||
        id === 'diagnostics' ||
        id === 'settings' ||
        id === 'storage' ||
        id === 'environments' ||
        (id === 'investigations' && !detailPath(location.pathname)))
    ) {
      content.current?.querySelector('h1')?.focus();
      return;
    }
    try {
      const scope = api.access();
      if (pane === 'preferences') scope.discard();
      scope.select(id, view.selected ?? undefined);
      try {
        if (pane === id && detailPath(location.pathname)) {
          window.history.replaceState(
            null,
            '',
            id === 'overview' ? destinations.C02 : destinations.C03,
          );
          selectReading((v) => v + 1);
        } else address(id, tool);
      } catch {
        api.end('Navigation unavailable. Pair again from the terminal.');
        return;
      }
      tell('');
      if (id === 'overview') {
        report(undefined);
        show(id);
        void request(id);
      } else if (
        id === 'diagnostics' ||
        id === 'settings' ||
        id === 'storage' ||
        id === 'investigations' ||
        id === 'environments' ||
        id === 'workbench'
      ) {
        if (id === 'workbench' && pane !== id) {
          selectCopy(tool);
          rememberTool(undefined);
        }
        show(id);
      } else if (id === 'preferences') {
        baseline(undefined);
        show(id);
        void request(id);
      } else {
        show('activity');
        if (id === 'activity' && operation) void api.select(operation);
        else if (id === 'pin') void api.plan(null);
        else if (id === 'cancel' || id === 'reconcile') {
          if (view.selected) void api.plan(view.selected);
        } else if (pane === 'activity') content.current?.querySelector('h1')?.focus();
      }
    } catch {
      tell('Selection unavailable. Check the current project and try again.');
    }
  }
  return (
    <div
      onKeyDown={(event) => {
        if (
          !history ||
          binding === 'off' ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.ctrlKey === event.metaKey ||
          event.shiftKey !== (binding === 'shift') ||
          event.code !== 'Comma' ||
          !(event.target instanceof HTMLElement) ||
          event.target.isContentEditable ||
          event.target.closest('dialog,input,textarea,select,[role=textbox]')
        )
          return;
        event.preventDefault();
        go('settings');
      }}
      className="workspace"
      data-theme={pane === 'preferences' || source === 'saved' ? values?.theme : undefined}
      data-collapse={collapsed}
      data-density={values?.density}
      data-motion={saver ? 'Reduced' : values?.motion}
      data-text={values?.text}
      data-code={values?.code}
      data-log={values?.log}
      data-layout={values?.layout}
      data-split={values?.split}
    >
      <div
        className="rail"
        data-disclosure={history}
        data-open={menuOpen}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            event.stopPropagation();
            event.preventDefault();
            dismissMenu();
          }
        }}
      >
        {history && (
          <span className="rail-mark">
            <ProductMark />
            <span className="sr-only">FreezeCI</span>
          </span>
        )}
        {history && (
          <button
            type="button"
            className="workspace-menu"
            aria-expanded={menuOpen}
            aria-controls="destinations"
            ref={menuTrigger}
            aria-label={'Workspace menu · ' + labels[pane]}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            >
              <path d={menuOpen ? 'M5 5l10 10M15 5L5 15' : 'M3 5h14M3 10h14M3 15h14'} />
            </svg>
            <span>{labels[pane]}</span>
          </button>
        )}
        <div className="rail-title">
          <span>Local</span>
          <RailItem
            compact={collapsed}
            name={collapsed ? 'Expand navigation' : 'Collapse navigation'}
          >
            <button
              type="button"
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-expanded={!collapsed}
              onClick={() => collapse(!collapsed)}
            >
              <Glyph name="rail" />
            </button>
          </RailItem>
        </div>
        <nav id="destinations" aria-label="Local workspace">
          {sections
            .filter((id) => api.menu().some((c) => c.id === id))
            .map((id) => (
              <RailItem compact={collapsed} name={labels[id]} key={id}>
                <button
                  type="button"
                  aria-describedby={unavailable(id) ? 'navigation-paused' : undefined}
                  aria-label={labels[id]}
                  aria-current={pane === id ? 'page' : undefined}
                  aria-disabled={!!unavailable(id)}
                  onClick={() => {
                    if (!unavailable(id)) dismissMenu();
                    go(id);
                  }}
                >
                  <Glyph name={id === 'investigations' ? 'search' : id} />
                  <span>{labels[id]}</span>
                </button>
              </RailItem>
            ))}
        </nav>
        <RailItem compact={collapsed} name="End session">
          <Button
            className="quiet-action"
            aria-label="End session"
            onPress={() => {
              void api.close();
            }}
          >
            <Glyph name="exit" />
            <span>End session</span>
          </Button>
        </RailItem>
      </div>
      <div className="desk">
        <div className="work-line">
          <span className="project">
            <i aria-hidden="true" />
            {project} <span> / {labels[pane]}</span>
          </span>
          <div className="workspace-tools">
            <button
              className="save-resources"
              type="button"
              aria-pressed={saver}
              title="Reduce decorative motion in this tab"
              onClick={() => display.setState({ saver: !saver })}
            >
              <span className="motion-switch" aria-hidden="true" />
              Minimize motion
            </button>
            <CommandDrawer
              entries={api.menu().filter((entry) => !historyView || entry.purpose === 'read')}
              go={go}
              blocked={editingCopy ? 'Finish the temporary edit or discard its draft.' : blocked}
              project={project}
              location={labels[pane]}
              shortcutEnabled={shortcutEnabled}
              enableShortcut={enableShortcut}
            />
          </div>
        </div>
        <NetworkStatus />
        {(blocked || editingCopy) && (
          <p
            id="navigation-paused"
            className={dirty && !stale && !busy && !view.working ? 'sr-only' : undefined}
          >
            {blocked ||
              'Temporary edit in progress. Submit for review or discard the draft to switch views.'}
          </p>
        )}
        <div ref={content} tabIndex={-1} className="view">
          {pane === 'overview' && (
            <div className="record-line">
              <h1 tabIndex={-1}>This machine</h1>
              {host && (
                <button
                  type="button"
                  className="jump"
                  disabled={!!blocked}
                  onClick={() => go('activity')}
                >
                  View operations <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          )}
          {pane === 'activity' && !arriving && history && (
            <div className="action-rail">
              {resume && api.menu().some((item) => item.id === 'workbench' && item.enabled) && (
                <button
                  type="button"
                  className="jump"
                  disabled={!!blocked}
                  onClick={() => go('workbench', resume)}
                >
                  {resume === previousTool ? '← Resume ' : 'Open '}
                  {resume.section === 'runner'
                    ? 'Test runner'
                    : resume.section === 'logs'
                      ? 'Logs and traces'
                      : resume.section === 'database'
                        ? 'Database'
                        : 'Workbench'}
                </button>
              )}
              {openCopies && view.selected && (
                <button type="button" className="jump" onClick={openCopies}>
                  Inspect working copies
                </button>
              )}
              {(view.reason === 'hold' || view.selected?.state === 'uncertain') && (
                <button
                  type="button"
                  className="jump"
                  disabled={!!blocked}
                  onClick={() => go('diagnostics')}
                >
                  Review recovery steps
                </button>
              )}
            </div>
          )}
          {arriving ? (
            <p role="status">Checking the local service…</p>
          ) : pane === 'diagnostics' ? (
            <Diagnostics openOperation={openOperation} api={api} go={go} blocked={!!blocked} />
          ) : pane === 'settings' ? (
            <Settings
              alerts={alerts}
              api={api}
              go={go}
              blocked={!!blocked}
              values={saved}
              shortcut={shortcutEnabled}
              enable={enableShortcut}
              binding={binding}
              bind={bind}
              saver={saver}
              reduce={(value) => display.setState({ saver: value })}
            />
          ) : pane === 'storage' ? (
            <Storage api={api} blocked={!!blocked} open={() => go('investigations')} />
          ) : pane === 'workbench' ? (
            <Workbench
              openOperation={openOperation}
              api={api}
              initial={work}
              rememberPlace={rememberTool}
              template={template}
              saveTemplate={saveTemplate}
              editingCopy={editingCopy}
              protectEditor={protectEditor}
              presentation={source === 'saved' ? saved : undefined}
              project={project}
              blocked={!!blocked}
              go={go}
              request={requestReview}
            />
          ) : pane === 'environments' ? (
            <Environments
              openWorkbench={(selection, database) =>
                go('workbench', { selection, section: database ? 'database' : 'workspace' })
              }
              api={api}
              project={project}
              blocked={!!blocked}
              checkpoint={(request) => requestReview({ kind: 'checkpoint', request })}
              request={(item, action) =>
                requestReview(
                  action ? { kind: 'control', action, ...item } : { kind: 'facts', ...item },
                )
              }
            />
          ) : pane === 'investigations' ? (
            <Investigations
              openOperation={openOperation}
              key={reading}
              openCopies={openCopies}
              api={api}
              request={requestReview}
            />
          ) : pane === 'activity' ? (
            children(values?.layout === 'comparison' ? 50 : (values?.split ?? 65))
          ) : pane === 'overview' && host ? (
            <div className={history ? 'with-history' : undefined}>
              <Overview
                project={project}
                summary={host}
                blocked={!!blocked}
                refresh={() => {
                  content.current?.querySelector('h1')?.focus();
                  go('overview');
                }}
              />
              {history && (
                <Recent
                  openOperation={openOperation}
                  request={requestReview}
                  key={reading}
                  openCopies={openCopies}
                  api={api}
                  project={project}
                  all={() => go('investigations')}
                />
              )}
              {api.menu().some((item) => item.id === 'environments') && (
                <div className="record-line originals">
                  <h2>Working copies</h2>
                  <button
                    type="button"
                    className="jump"
                    disabled={!!blocked}
                    onClick={() => go('environments')}
                  >
                    View copies for the paired capture →
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              {pane === 'preferences' && <h1 tabIndex={-1}>Appearance</h1>}
              {pane === 'preferences' && saved && values ? (
                <>
                  <p className="settings-scope">
                    {dirty
                      ? 'Unsaved preview.'
                      : source === 'saved'
                        ? 'Saved on this machine.'
                        : 'Using defaults.'}{' '}
                    Project access stays unchanged.
                    {saver && ' Motion is reduced in this tab.'}
                  </p>
                  <Appearance
                    saved={saved}
                    saver={saver}
                    values={values}
                    onChange={change}
                    onValidate={() => {
                      void request('validate');
                    }}
                    onSave={() => {
                      void request('save');
                    }}
                    onDiscard={() => {
                      void request('discard');
                    }}
                    validated={validated}
                    busy={busy}
                    stale={stale}
                    message={message}
                  />
                </>
              ) : (
                <>
                  <p role="status">{busy ? 'Checking the local service…' : message}</p>
                  {!busy && (
                    <button
                      type="button"
                      className="jump"
                      onClick={() => {
                        void request(pane);
                      }}
                    >
                      Try again
                    </button>
                  )}
                </>
              )}
            </>
          )}
          {message &&
            (pane === 'activity' || pane === 'investigations' || (pane === 'overview' && host)) && (
              <p role="alert">{message}</p>
            )}
        </div>
      </div>
    </div>
  );
}
