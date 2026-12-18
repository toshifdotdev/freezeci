import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shortcut, type commands } from './foundation';

import { Glyph } from '@freezeci/ui';
type Choice = ReturnType<typeof commands>[number];
export const labels = {
  overview: 'Overview',
  environments: 'Environments',
  diagnostics: 'Diagnostics',
  settings: 'Settings',
  storage: 'Storage',
  workbench: 'Workbench',
  investigations: 'Investigations',
  activity: 'Operations',
  preferences: 'Appearance',
  pin: 'New pin request',
  cancel: 'Review cancellation',
  reconcile: 'Review reconciliation',
};
export type Destination = Choice['id'];
const terms: Record<Destination, string> = {
  diagnostics: 'health report recovery local offline help support',
  settings: 'keyboard shortcuts privacy general security integrations settings',
  storage: 'disk space retention usage cleanup dependencies library location',
  workbench: 'inspect compare debugging application panels layouts',
  environments: 'copy copies database generation services inspection',
  overview: 'machine project summary health',
  investigations: 'search attempts evidence failure tests repository commit',
  activity: 'activity receipt result history records outcome',
  preferences: 'settings theme color density layout text motion',
  pin: 'review pin keep retain capture',
  cancel: 'stop queued',
  reconcile: 'recover uncertain',
};
const disabledReasons = {
  ready: '',
  setup: 'Complete setup first.',
  hold: 'Resolve the previous operation first.',
  pending: 'A pin is already pending.',
  pinned: 'This capture is pinned.',
  unavailable: 'Select an eligible operation first.',
};

const section = (choice: Choice) => (choice.purpose === 'review' ? 'Review requests' : 'Go to');

export function CommandDrawer({
  entries,
  go,
  blocked,
  project,
  location,
  shortcutEnabled,
  enableShortcut,
}: {
  project: string;
  location: string;
  shortcutEnabled: boolean;
  enableShortcut: (value: boolean) => void;
  entries: Choice[];
  go: (id: Destination) => void;
  blocked: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpen] = useState(false);
  const [query, search] = useState('');
  const [position, move] = useState(0);
  const words = query.toLowerCase().trim().split(/\s+/);
  const list = entries.filter((e) => {
    const haystack = [labels[e.id], e.help, terms[e.id], section(e), project]
      .join(' ')
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const active = list[position] ?? list[0];
  const reason = (e: Choice) =>
    blocked ||
    (e.enabled
      ? ''
      : e.id === 'cancel'
        ? 'Open a queued pin in Operations to review cancellation.'
        : e.id === 'reconcile'
          ? 'Open an uncertain outcome in Operations to review reconciliation.'
          : disabledReasons[e.reason]);
  function open() {
    if (!dialog.current || dialog.current.open || dialog.current.closest('[hidden]')) return;
    // A native close event may still be queued after a rapid reopen.
    search('');
    move(0);
    setOpen(true);
    dialog.current.showModal();
    input.current?.focus();
  }
  useLayoutEffect(() => {
    if (opened) input.current?.focus();
  }, [opened]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        !(e.target instanceof HTMLElement) ||
        dialog.current?.open ||
        e.target.closest('dialog[open]')
      )
        return;
      if (
        shortcut(
          e,
          e.target.isContentEditable || !!e.target.closest('input,textarea,select,[role=textbox]'),
          shortcutEnabled ? 'k' : null,
        )
      ) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [shortcutEnabled]);
  useLayoutEffect(() => {
    if (dialog.current?.open && document.activeElement === input.current)
      dialog.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id, query, opened]);
  function choose(entry: Choice) {
    if (reason(entry)) return;
    dialog.current?.close();
    go(entry.id);
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="open-commands"
        aria-haspopup="dialog"
        aria-keyshortcuts={shortcutEnabled ? 'Control+k Meta+k' : undefined}
        onClick={open}
      >
        <Glyph name="search" />
        <span className="search-label">
          <span>Search </span>commands
        </span>
        {shortcutEnabled && <kbd>Ctrl K</kbd>}
      </button>
      <dialog
        aria-labelledby="command-title"
        className="command-drawer"
        ref={dialog}
        onClose={(e) => {
          if (e.currentTarget.open) return;
          setOpen(false);
          search('');
          move(0);
          if (document.activeElement === document.body && !trigger.current?.closest('[hidden]'))
            trigger.current?.focus();
        }}
      >
        <div className="record-line">
          <h2 id="command-title">Commands</h2>
          <button type="button" aria-label="Close commands" onClick={() => dialog.current?.close()}>
            <Glyph name="cancel" />
          </button>
        </div>
        <div className="command-search">
          <Glyph name="search" />
          {opened && (
            <input
              type="text"
              role="combobox"
              aria-label="Search commands"
              placeholder="Search commands"
              aria-describedby="cmd-help"
              aria-expanded="true"
              aria-controls="command-list"
              aria-activedescendant={active ? 'cmd-' + active.id : undefined}
              ref={input}
              value={query}
              maxLength={80}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                search(e.target.value);
                move(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || !active) return;
                if (!query && (e.key === 'Home' || e.key === 'End')) {
                  e.preventDefault();
                  move(e.key === 'Home' ? 0 : list.length - 1);
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  move(
                    (list.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1) + list.length) %
                      list.length,
                  );
                } else if (e.key === 'Enter' && !e.repeat) {
                  e.preventDefault();
                  choose(active);
                }
              }}
            />
          )}
          <kbd aria-hidden="true">Esc</kbd>
        </div>
        <p className="command-scope">
          <span>{project}</span>
          <span aria-hidden="true"> / </span>
          {location}
          {active && (
            <span className="command-count" aria-hidden="true">
              {' '}
              · {list.indexOf(active) + 1} of {list.length} {list.length > 1 && '↕'}
            </span>
          )}
        </p>
        <div role="listbox" id="command-list" aria-label="Local commands">
          {(['Go to', 'Review requests'] as const).map((label) => {
            const group = list.filter((e) => section(e) === label);
            if (!group.length) return null;
            return (
              <div role="group" key={label} aria-label={label}>
                <div aria-hidden="true" className="command-category">
                  {label}
                </div>
                {group.map((e) => (
                  <div
                    key={e.id}
                    id={'cmd-' + e.id}
                    role="option"
                    aria-selected={active === e}
                    aria-disabled={!!reason(e)}
                    aria-describedby={active === e ? 'cmd-help' : undefined}
                    onPointerMove={() => {
                      const index = list.indexOf(e);
                      if (position !== index) move(index);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(e)}
                  >
                    <Glyph name={e.id === 'investigations' ? 'search' : e.id} />
                    {labels[e.id]}
                    <small>
                      {reason(e)
                        ? 'Unavailable'
                        : e.purpose === 'review'
                          ? 'Preview'
                          : labels[e.id] === location
                            ? 'Current'
                            : 'Open'}
                    </small>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
        <section className="command-detail" aria-label="Command details">
          {active && <strong>{labels[active.id]}</strong>}
          <p id="cmd-help" aria-live="polite" aria-atomic="true">
            {active
              ? reason(active) ||
                (active.id === 'activity'
                  ? 'Inspect capture activity and local receipts.'
                  : active.help)
              : 'No matching commands. Try “history” or “pin”.'}
          </p>
          {active?.purpose === 'review' && (
            <p>Review requests still need a separate decision in your terminal.</p>
          )}
        </section>
        <footer>
          <p>
            {active && (
              <>
                <kbd>↑ ↓</kbd> Move{' '}
              </>
            )}
            {active && !reason(active) && (
              <>
                <kbd>Enter</kbd> {active.purpose === 'review' ? 'Preview' : 'Open'}{' '}
              </>
            )}
            <kbd>Esc</kbd> Close
          </p>
          <label>
            <input
              type="checkbox"
              checked={shortcutEnabled}
              onChange={(event) => enableShortcut(event.currentTarget.checked)}
            />
            Enable Ctrl or Cmd + K in this tab
          </label>
        </footer>
      </dialog>
    </>
  );
}
