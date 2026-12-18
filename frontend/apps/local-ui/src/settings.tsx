import { useLayoutEffect, useRef, useState } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';
import type { Session } from './session';
type Target =
  | 'preferences'
  | 'workbench'
  | 'environments'
  | 'investigations'
  | 'diagnostics'
  | 'storage'
  | 'activity';
const sections = [
  [
    'General',
    'Quick links',
    'Pair each tab separately. The terminal selects the project and capture. Ending the session clears this tab’s access.',
  ],
  [
    'Appearance',
    'Theme, typography and density',
    'Compare Carbon and Frost, adjust text and code size, and preview the changes before saving.',
  ],
  [
    'Workbench',
    'Panels and layout',
    'Use inspection, single or comparison layouts. Resize or rearrange the selected tools inside Workbench.',
  ],
  [
    'Capture',
    'Policy and exclusions',
    'Manual capture runs before owned cleanup. Failed retries remain distinct. Use project setup for CI eligibility and passing comparisons.',
  ],
  [
    'Restoration',
    'Copies and verification',
    'Review full or database-only restoration for an eligible capture. Each operation needs its own approval.',
  ],
  [
    'Storage',
    'Capacity and retention',
    'Review age does not schedule deletion. Check pins, checkpoints and retained resources before removal.',
  ],
  [
    'Performance',
    'Reduce motion',
    'Minimize decorative transitions for this session. System reduced motion continues to take priority.',
  ],
  [
    'Notifications',
    'Local activity',
    'Follow operations in Activity. Optional device alerts use generic text and turn off when this session ends.',
  ],
  [
    'Keyboard shortcuts',
    'Command palette and settings',
    'These choices apply only to this tab. Keyboard shortcuts do not run in the text editor.',
  ],
  [
    'Accessibility',
    'Reading and navigation',
    'Use Tab and Shift+Tab between controls, arrow keys in tabs and Escape to close dialogs. Change text size and motion in Appearance.',
  ],
  [
    'Privacy',
    'Evidence and disclosure',
    'Private results are temporary. Disclosure and export require their own approval. No automatic upload.',
  ],
  [
    'Security',
    'Pairing and approvals',
    'Each review names a target and effect. Only the foreground terminal can approve a change. Never paste a pairing code into a report.',
  ],
  [
    'Integrations',
    'Local exchange',
    'Verify recipient and signer identities outside the archive. Declaring CI eligibility never connects a provider.',
  ],
  [
    'Advanced',
    'Recovery and diagnostics',
    'Inspect the original operation before attempting recovery. No automatic retries for writes.',
  ],
  [
    'About',
    'FreezeCI local dashboard',
    'Protected loopback session. Local evidence, working copies and test observations have separate lifecycles.',
  ],
] as const;
type Topic = (typeof sections)[number][0];
const links: Partial<Record<Topic, [Target, string]>> = {
  Appearance: ['preferences', 'Edit appearance'],
  Workbench: ['workbench', 'Open Workbench'],
  Capture: ['investigations', 'Browse investigations'],
  Restoration: ['environments', 'Open environments'],
  Storage: ['storage', 'Check storage'],
  Notifications: ['activity', 'Open operations'],
  Accessibility: ['preferences', 'Adjust reading preferences'],
  Advanced: ['diagnostics', 'Open diagnostics'],
  Security: ['activity', 'Review operations'],
};
export type Binding = 'off' | 'comma' | 'shift';
export function Settings({
  alerts,
  api,
  values,
  shortcut,
  enable,
  binding,
  bind,
  saver,
  reduce,
  go,
  blocked,
}: {
  alerts: ReturnType<typeof useDesktopAlerts>;
  api: Session;
  values: Wire['Presentation'] | undefined;
  shortcut: boolean;
  enable: (value: boolean) => void;
  binding: Binding;
  bind: (key: Binding) => void;
  saver: boolean;
  reduce: (value: boolean) => void;
  go: (id: Target) => void;
  blocked: boolean;
}) {
  const [selected, choose] = useState<Topic>('General');
  const [expanded, expand] = useState(false);
  const [term, type] = useState('');
  const query = term.trim().toLowerCase();
  const results = sections.filter((parts) => parts.join(' ').toLowerCase().includes(query));
  const entry = results.find(([title]) => title === selected) ?? results[0];
  const link = entry && links[entry[0]];
  const heading = useRef<HTMLHeadingElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const jumpToHeading = useRef(false);
  const current = entry?.[0];
  useLayoutEffect(() => {
    const list = navigation.current;
    const item = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list && item && list.scrollWidth > list.clientWidth) {
      const bounds = list.getBoundingClientRect(),
        active = item.getBoundingClientRect();
      if (active.left < bounds.left) list.scrollLeft += active.left - bounds.left - 6;
      else if (active.right > bounds.right) list.scrollLeft += active.right - bounds.right + 6;
    }
    if (jumpToHeading.current) {
      jumpToHeading.current = false;
      heading.current?.focus();
    }
  }, [current, term, selected, expanded]);
  const select = (topic: Topic) => {
    expand(false);
    if (!term && topic === selected) {
      heading.current?.focus();
      return;
    }
    jumpToHeading.current = true;
    choose(topic);
    type('');
  };
  return (
    <section className="settings-index">
      <div className="record-line">
        <h1 tabIndex={-1}>Settings</h1>
        <label>
          Search settings{' '}
          <input
            type="search"
            autoComplete="off"
            value={term}
            maxLength={80}
            onChange={(event) => {
              expand(false);
              type(event.currentTarget.value);
            }}
          />
        </label>
      </div>
      <div className="settings-grid">
        <div className="settings-categories" data-expanded={expanded}>
          {results.length > 1 && (
            <button
              type="button"
              className="settings-all"
              aria-controls="settings-sections"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? 'Collapse' : 'All ' + results.length + ' sections'}
            </button>
          )}
          <nav id="settings-sections" ref={navigation} aria-label="Settings sections">
            {results.map(([title]) => (
              <button
                type="button"
                key={title}
                data-divider={
                  !query && ['Workbench', 'Performance', 'Privacy', 'About'].includes(title)
                }
                aria-current={entry?.[0] === title ? 'true' : undefined}
                onClick={() => select(title)}
              >
                {title}
              </button>
            ))}
          </nav>
        </div>
        {entry ? (
          <div>
            <h2 ref={heading} tabIndex={-1}>
              {entry[0]}
            </h2>
            {entry[0] !== 'Security' && (
              <>
                <p>{entry[2]}</p>
                <h3>{entry[1]}</h3>
              </>
            )}
            {entry[0] === 'General' ? (
              <>
                {(
                  [
                    'Appearance',
                    'Workbench',
                    'Keyboard shortcuts',
                    'Accessibility',
                    'Security',
                    'Advanced',
                  ] as const
                ).map((key) => (
                  <button className="run-row" type="button" key={key} onClick={() => select(key)}>
                    <strong>{key}</strong>
                    <span>
                      {key === 'Appearance' && values
                        ? values.theme + ' · ' + values.density
                        : sections.find(([title]) => title === key)?.[1]}{' '}
                      →
                    </span>
                  </button>
                ))}
                <p>
                  Display preferences apply to this machine. Project policies are managed
                  separately.
                </p>
              </>
            ) : entry[0] === 'Keyboard shortcuts' ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={shortcut}
                    onChange={(e) => enable(e.currentTarget.checked)}
                  />
                  Open commands · Ctrl or ⌘ + K
                </label>
                <fieldset>
                  <legend>Open Settings</legend>
                  {(['off', 'comma', 'shift'] as const).map((value) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="open-settings"
                        checked={binding === value}
                        onChange={() => bind(value)}
                      />
                      {value === 'off'
                        ? 'Off'
                        : value === 'comma'
                          ? 'Ctrl or ⌘ + ,'
                          : 'Ctrl or ⌘ + Shift + ,'}
                    </label>
                  ))}
                </fieldset>
                <p>
                  Browser and operating system shortcuts can take precedence. Settings always
                  remains available in navigation.
                </p>
              </>
            ) : entry[0] === 'Notifications' ? (
              <>
                <dl className="bench-delta">
                  <div>
                    <dt>In-app status</dt>
                    <dd>Available</dd>
                  </div>
                  <div>
                    <dt>Desktop alerts</dt>
                    <dd>{alerts.enabled ? 'On for this tab' : 'Off'}</dd>
                  </div>
                  <div>
                    <dt>Notification contents</dt>
                    <dd>Generic status only</dd>
                  </div>
                  <div>
                    <dt>Remote push</dt>
                    <dd>Unavailable</dd>
                  </div>
                </dl>
                <p>
                  When an operation you are watching finishes, this device may display “Local
                  activity updated” on its lock screen. No test names, outcomes or logs appear.
                  Browser permissions are separate and can persist.
                </p>
                <button
                  type="button"
                  className="jump"
                  disabled={alerts.pending}
                  onClick={() => void alerts.toggle()}
                >
                  {alerts.enabled ? 'Turn off desktop alerts' : 'Allow desktop alerts for this tab'}
                </button>
                <p role="status">{alerts.message}</p>
              </>
            ) : entry[0] === 'Performance' ? (
              <label>
                <input
                  type="checkbox"
                  checked={saver}
                  onChange={(e) => reduce(e.currentTarget.checked)}
                />
                Minimize motion in this tab
              </label>
            ) : entry[0] === 'Appearance' ||
              entry[0] === 'Accessibility' ||
              entry[0] === 'Workbench' ? (
              values ? (
                <dl className="bench-delta">
                  <div>
                    <dt>Theme</dt>
                    <dd>{values.theme}</dd>
                  </div>
                  <div>
                    <dt>Density</dt>
                    <dd>{values.density}</dd>
                  </div>
                  <div>
                    <dt>Layout</dt>
                    <dd>{values.layout}</dd>
                  </div>
                  <div>
                    <dt>Motion</dt>
                    <dd>{saver ? 'Reduced for this tab' : values.motion}</dd>
                  </div>
                </dl>
              ) : (
                <p>Preferences unavailable. Reopen Appearance to check the latest saved values.</p>
              )
            ) : entry[0] === 'Security' ? (
              <Security api={api} title={entry[1]} detail={entry[2]} />
            ) : entry[0] === 'Privacy' || entry[0] === 'Integrations' ? (
              <>
                <p>
                  Use separate local homes. Choose a full or database-only export in the terminal.
                  Review the selection, recipient and omissions before approval. Adoption never runs
                  the application.
                </p>
                <p>
                  Verify fingerprints independently and treat the encryption key and signing key as
                  separate identities. Revocation cannot recall a copy already disclosed.
                </p>
              </>
            ) : entry[0] === 'Capture' ? (
              <p>
                Start setup with <code>freezeci ui --root .</code> from the intended project
                directory. No project code runs during discovery.
              </p>
            ) : entry[0] === 'About' ? (
              <p>Local API v1 · paired tab only. No account required.</p>
            ) : link ? (
              <p>Use the scoped tools below. A navigation choice cannot authorize a write.</p>
            ) : null}
            {link &&
              (api.menu().some((item) => item.id === link[0]) ? (
                <button
                  className="jump"
                  type="button"
                  disabled={blocked}
                  onClick={() => go(link[0])}
                >
                  {link[1]} →
                </button>
              ) : (
                <p>This tool is unavailable in the current session.</p>
              ))}
          </div>
        ) : (
          <div>
            <p role="status">No matching settings.</p>
            <button className="jump" type="button" onClick={() => type('')}>
              Clear search
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function Security({ api, title, detail }: { api: Session; title: string; detail: string }) {
  const [info, show] = useState<Wire['Diagnostics']>();
  const [message, tell] = useState('');
  const [refresh, request] = useState(0);
  useLayoutEffect(() => {
    if (!refresh) return;
    let current = true;
    const clear = () => {
      if (!current) return;
      current = false;
      show(undefined);
      tell('Check expired. Review access again for current information.');
    };
    const hidden = () => {
      if (document.hidden) clear();
    };
    document.addEventListener('visibilitychange', hidden);
    const timer = setTimeout(clear, 14500);
    async function read() {
      if (!current || document.hidden) return clear();
      try {
        const result = await api.access().diagnostics();
        if (!current || document.hidden || !api.alive(result.epoch)) return clear();
        show(result);
        tell('Access checked. This snapshot clears after 15 seconds.');
      } catch {
        if (current) tell('Could not verify access. Check sessions in your paired terminal.');
      }
    }
    void Promise.resolve().then(read);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', hidden);
      clearTimeout(timer);
    };
  }, [api, refresh]);
  return (
    <>
      <button
        type="button"
        className="jump"
        onClick={() => {
          show(undefined);
          tell('Checking with the local service…');
          request((n) => n + 1);
        }}
      >
        Check current access
      </button>
      <p role="status">{message}</p>
      {info && (
        <dl className="bench-delta">
          <div>
            <dt>Paired tabs</dt>
            <dd>{info.access.sessions} of 4</dd>
          </div>
          <div>
            <dt>Trust checked</dt>
            <dd>{new Date(info.checkedAt).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Idle cutoff at check</dt>
            <dd>{new Date(info.access.idleUntil).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Must pair again by</dt>
            <dd>{new Date(info.access.expires).toLocaleString()}</dd>
          </div>
          <div>
            <dt>Investigation history</dt>
            <dd>Selected project</dd>
          </div>
          <div>
            <dt>Working copy receipts</dt>
            <dd>{info.access.workingCopies ? 'Selected capture' : 'Off'}</dd>
          </div>
        </dl>
      )}
      <h3>{title}</h3>
      <p>{detail}</p>
      <p>
        Paired tabs have separate access. An idle tab expires after 15 minutes and all tabs must
        pair again within four hours.
      </p>
      <p>
        Signing and decryption keys stay on the host. If another tab looks unfamiliar, type{' '}
        <code>sessions</code> in the paired terminal, then <code>revoke all</code> to disconnect
        every tab. Use <code>stop</code> to close the service.
      </p>
      <div className="end-tab">
        <p id="disconnect-note">
          Disconnecting ends access in this tab, just like End session. Other tabs stay paired.
          Neither action can recall disclosed data or undo operations that already started. Check
          receipts after pairing again.
        </p>
        <button type="button" aria-describedby="disconnect-note" onClick={() => void api.close()}>
          Disconnect this tab
        </button>
      </div>
    </>
  );
}

export function useDesktopAlerts(api: Session, epoch: string, selected: Wire['Status'] | null) {
  const [enabled, enable] = useState(false);
  const [pending, wait] = useState(false);
  const [message, tell] = useState('');
  const ticket = useRef(0);
  const active = useRef<Notification | null>(null);
  const watched = useRef<string | null>(null);
  function dismiss() {
    const notification = active.current;
    active.current = null;
    notification?.close();
  }
  useLayoutEffect(() => {
    const stop = () => {
      ticket.current++;
      watched.current = null;
      dismiss();
    };
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [api, epoch]);
  useLayoutEffect(() => {
    if (!enabled || !selected || !api.alive(epoch)) {
      watched.current = null;
      return;
    }
    if (selected.state === 'queued' || selected.state === 'started') {
      watched.current = selected.operation;
      return;
    }
    if (watched.current !== selected.operation || !selected.receipt) {
      watched.current = null;
      return;
    }
    watched.current = null;
    try {
      if (Notification.permission !== 'granted') throw new Error();
      dismiss();
      active.current = new Notification('Local activity updated', { silent: true });
    } catch {
      enable(false);
      tell('Desktop alerts are unavailable. Activity still shows operation results.');
    }
  }, [api, epoch, enabled, selected]);
  async function toggle() {
    if (pending || !api.alive(epoch)) return;
    if (enabled) {
      dismiss();
      enable(false);
      tell('Alerts off for this tab. Manage device permission in your browser.');
      return;
    }
    const owner = ++ticket.current;
    wait(true);
    try {
      const permission =
        Notification.permission === 'default'
          ? await Notification.requestPermission()
          : Notification.permission;
      if (owner !== ticket.current || !api.alive(epoch)) return;
      enable(permission === 'granted');
      tell(
        permission === 'granted'
          ? 'Alerts on for this tab only.'
          : 'No permission granted. Alerts remain off.',
      );
    } catch {
      if (owner === ticket.current) tell('Desktop alerts are unavailable in this browser.');
    } finally {
      if (owner === ticket.current) wait(false);
    }
  }
  return { enabled, pending, message, toggle };
}
