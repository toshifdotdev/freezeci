import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shortcut, type commands } from './foundation';

import { Glyph } from '@freezeci/ui';
type Choice = ReturnType<typeof commands>[number];
export const labels = {
  overview: 'Overview',
  activity: 'Operations',
  preferences: 'Appearance',
  pin: 'Review pin',
  cancel: 'Review cancellation',
  reconcile: 'Review reconciliation',
};
export type Destination = Choice['id'];
const terms: Record<Destination, string> = {
  overview: 'machine project summary health',
  activity: 'activity receipt result history records outcome',
  preferences: 'settings theme color density layout text motion',
  pin: 'keep retain capture',
  cancel: 'stop queued',
  reconcile: 'recover uncertain',
};
const disabledReasons = {
  ready: '',
  hold: 'Resolve the previous operation first.',
  pending: 'A pin is already pending.',
  pinned: 'This capture is pinned.',
  unavailable: 'Select an eligible operation first.',
};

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
  const list = entries.filter((e) =>
    (labels[e.id] + ' ' + e.help + ' ' + terms[e.id] + ' ' + project)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const active = list[position] ?? list[0];
  const reason = (e: Choice) => blocked || (!e.enabled ? disabledReasons[e.reason] : '');
  function open() {
    if (!dialog.current || dialog.current.open || dialog.current.closest('[hidden]')) return;
    setOpen(true);
    dialog.current.showModal();
  }
  useLayoutEffect(() => {
    if (opened) input.current?.focus();
  }, [opened]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (!(e.target instanceof HTMLElement) || dialog.current?.open) return;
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
        Search commands{shortcutEnabled && <kbd>Ctrl K</kbd>}
      </button>
      <dialog
        aria-labelledby="command-title"
        className="command-drawer"
        ref={dialog}
        onClose={() => {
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
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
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
        </p>
        <div role="listbox" id="command-list" aria-label="Local commands">
          {list.map((e, i) => (
            <div
              key={e.id}
              id={'cmd-' + e.id}
              role="option"
              aria-selected={active === e}
              aria-disabled={!!reason(e)}
              aria-describedby={active === e ? 'cmd-help' : undefined}
              onPointerMove={() => {
                if (position !== i) move(i);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(e)}
            >
              <Glyph name={e.id} />
              {labels[e.id]}
              <small>
                {reason(e) ? 'Unavailable' : e.purpose === 'review' ? 'Preview' : 'Open'}
              </small>
            </div>
          ))}
        </div>
        <section className="command-detail" aria-label="Command details">
          {active && <strong>{labels[active.id]}</strong>}
          <p id="cmd-help" aria-live="polite" aria-atomic="true">
            {active
              ? reason(active) || active.help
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
