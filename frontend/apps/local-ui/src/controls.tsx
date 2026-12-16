import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shortcut, type commands } from './foundation';

const paths = {
  overview: 'M3 10 12 3l9 7v10H15v-6H9v6H3Z',
  activity: 'M3 6l1 1 2-3M3 13l1 1 2-3M3 20l1 1 2-3M10 6h11M10 13h11M10 20h11',
  preferences:
    'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M17 12a5 5 0 1 0-10 0 5 5 0 1 0 10 0',
  pin: 'm4 15 5-5-1-4 2-2 10 10-2 2-4-1-5 5Zm3 2-5 5',
  cancel: 'm6 6 12 12M18 6 6 18',
  reconcile: 'M4 5v6h6M4 11a8 8 0 1 1 2 7',
  search: 'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0m-2 5 6 6',
  check: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M7 12l3 3 7-7',
  clock: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 6v6l4 2',
  rail: 'M3 4h18v16H3ZM10 4v16',
  exit: 'M11 4H4v16h7m-1-8h11m-5-5 5 5-5 5',
  receipt: 'M5 3h14v18l-4-2-3 2-3-2-4 2ZM9 8h6m-6 4h4',
};
export function Glyph({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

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
}: {
  entries: Choice[];
  go: (id: Destination) => void;
  blocked: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, search] = useState('');
  const [position, move] = useState(0);
  const list = entries.filter((e) =>
    (labels[e.id] + ' ' + e.help).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const active = list[position] ?? list[0];
  const reason = (e: Choice) => blocked || (!e.enabled ? disabledReasons[e.reason] : '');
  function open() {
    if (!dialog.current || dialog.current.open || dialog.current.closest('[hidden]')) return;
    dialog.current.showModal();
    input.current?.focus();
  }
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (!(e.target instanceof HTMLElement) || dialog.current?.open) return;
      if (
        shortcut(
          e,
          e.target.isContentEditable || !!e.target.closest('input,textarea,select,[role=textbox]'),
          'k',
        )
      ) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, []);
  useLayoutEffect(() => {
    if (dialog.current?.open)
      dialog.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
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
        aria-keyshortcuts="Control+k Meta+k"
        onClick={open}
      >
        <Glyph name="search" />
        Search commands<kbd>Ctrl K</kbd>
      </button>
      <dialog
        aria-labelledby="command-title"
        className="command-drawer"
        ref={dialog}
        onClose={() => {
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
        <input
          type="text"
          role="combobox"
          aria-label="Search commands"
          placeholder="Search commands"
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
        <div role="listbox" id="command-list" aria-label="Local commands">
          {list.map((e, i) => (
            <div
              key={e.id}
              id={'cmd-' + e.id}
              role="option"
              aria-selected={active === e}
              aria-disabled={!!reason(e)}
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
        <p>
          {active
            ? reason(active) || active.help
            : 'No matching commands. Try “activity” or “pin”.'}
        </p>
        <p>Review requests still need a separate decision in your terminal.</p>
        <footer>↑ ↓ Move · Enter Choose · Esc Close</footer>
      </dialog>
    </>
  );
}
