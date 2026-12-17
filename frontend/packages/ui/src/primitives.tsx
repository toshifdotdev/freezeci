import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import {
  CircleCheck,
  Info,
  TriangleAlert,
  Clock,
  House,
  ListChecks,
  Layers,
  Activity,
  SlidersHorizontal,
  HardDrive,
  SquareTerminal,
  LogOut,
  PanelLeft,
  Pin,
  ReceiptText,
  RotateCcw,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { spring } from 'motion';

const icons = {
  info: Info,
  warning: TriangleAlert,
  overview: House,
  activity: ListChecks,
  environments: Layers,
  settings: SlidersHorizontal,
  diagnostics: Activity,
  storage: HardDrive,
  workbench: SquareTerminal,
  preferences: Sun,
  pin: Pin,
  cancel: X,
  reconcile: RotateCcw,
  search: Search,
  check: CircleCheck,
  clock: Clock,
  rail: PanelLeft,
  exit: LogOut,
  receipt: ReceiptText,
};
export function Glyph({ name }: { name: keyof typeof icons }) {
  const Icon = icons[name];
  return <Icon aria-hidden="true" focusable="false" size={17} strokeWidth={1.75} />;
}

export function ProductMark({ size = 27 }: { size?: 16 | 24 | 27 | 48 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      <path d="M1 6 12 .3 23 6 12 11.7ZM1 8.25 11 13.48V23.7L1 18.38ZM13 13.48 23 8.25V12.3L13 17.5ZM13 19.72 23 14.5V18.35L13 23.7Z" />
    </svg>
  );
}

// Decorative artwork for empty surfaces only. The enclosing notice always
// supplies the actual reason and a text alternative for the next step.
function IndexArt({ kind }: { kind: 'empty' | 'filtered' | 'disconnected' }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="index-art"
      data-art={kind}
      width="136"
      height="92"
      viewBox="0 0 160 108"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {kind === 'filtered' ? (
        <>
          <path
            fill="var(--surface)"
            d="M10 63 68 39l61 25-58 25zM10 63v5l61 26 58-25v-5M71 89v5"
          />
          <path fill="var(--tint)" d="M16 49 74 25l61 25-58 25zM16 49v5l61 26 58-25v-5M77 75v5" />
          <path
            fill="var(--surface)"
            d="M22 35 80 11l61 25-58 25zM22 35v5l61 26 58-25v-5M83 61v5"
          />
          <path d="m48 33 6 2.5m6-7.5 6 2.5m6-7.5 6 2.5M60 38l19 8m-7-13 14 6" />
          <path strokeWidth="7" d="m123 68 24 25" />
          <path stroke="var(--accent)" strokeWidth="7" d="m124 69 4 4" />
          <circle cx="106" cy="51" r="25" fill="var(--surface)" />
          <circle cx="106" cy="51" r="21" fill="var(--tint)" />
          <path strokeDasharray="4 4" d="M96 44h20M96 51h20M96 58h20" />
        </>
      ) : kind === 'empty' ? (
        <>
          <path d="M16 51 80 24l64 27-64 27z" fill="var(--tint)" />
          <path d="M80 24v22l-35 15m35-15 35 15M16 51v23l64 27 64-27V51M80 78v23" />
          <path d="M24 29 80 6l56 23-56 23zM24 29v24m112-24v24" strokeDasharray="3 4" />
          <path d="m37 23-13 6 12 5m88-10 12 5-12 5M48 45l45 19M61 41l44 19M117 70v9m5-11v9m5-11v9" />
          <path d="m26 66 16 7" stroke="var(--accent)" strokeWidth="2.5" />
        </>
      ) : (
        <>
          <path d="M8 95Q10 78 36 73M124 35Q149 28 152 10" strokeWidth="7" />
          <path
            d="M34 66 61 54l12 6v13L46 85l-12-5zM34 66l12 6v13m0-13 27-12M126 42 99 54l-12-6V35l27-12 12 5zM126 42l-12-6V23m0 13L87 48"
            fill="var(--tint)"
          />
          <path stroke="var(--accent)" d="M74 36v-8m-6 11-5-6m23 39v8m6-11 5 6" />
        </>
      )}
    </svg>
  );
}

const motionQuery = '(prefers-reduced-motion: reduce)';
const colorQuery = '(forced-colors: active)';

function motionLimit() {
  if (document.hidden) return 'hidden';
  if (matchMedia(colorQuery).matches) return 'forced';
  if (matchMedia(motionQuery).matches) return 'device';
  return 'none';
}

function listenMotion(update: () => void) {
  const queries = [matchMedia(motionQuery), matchMedia(colorQuery)];
  queries.forEach((query) => query.addEventListener('change', update));
  document.addEventListener('visibilitychange', update);
  return () => {
    queries.forEach((query) => query.removeEventListener('change', update));
    document.removeEventListener('visibilitychange', update);
  };
}

export function useDeviceMotionLimit() {
  return useSyncExternalStore(listenMotion, motionLimit, () => 'hidden' as const);
}

// Sample one short curve for the selected rail glyph and the incoming pane.
// Native effects leave no inline styles or timers on completion or interruption.
export function usePaneMotion(
  ref: RefObject<HTMLElement | null>,
  section: string,
  reduced: boolean,
) {
  const previous = useRef(section);
  useLayoutEffect(() => {
    const changed = previous.current !== section;
    previous.current = section;
    const pane = ref.current;
    if (!changed || !pane || reduced || document.hidden) return;
    const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
    if (quiet.matches || !pane.animate) return;
    const curve = spring({ keyframes: [0, 1], duration: 180, bounce: 0 });
    const frames = Array.from({ length: 13 }, (_, i) => 1 - curve.next(i * 15).value);
    const surface = pane.animate(
      frames.map((v) => ({ transform: 'translateY(' + v * 3 + 'px)' })),
      180,
    );
    const symbol = pane
      .closest('.workspace')
      ?.querySelector('nav [aria-current="page"] svg')
      ?.animate(
        frames.map((v) => ({ transform: 'scale(' + (1 - v * 0.14) + ')' })),
        180,
      );
    function stop() {
      surface.cancel();
      symbol?.cancel();
      quiet.removeEventListener('change', stop);
      document.removeEventListener('visibilitychange', stop);
    }
    quiet.addEventListener('change', stop);
    document.addEventListener('visibilitychange', stop);
    surface.onfinish = stop;
    return stop;
  }, [ref, section, reduced]);
}

type NoticeProps = {
  tone: 'info' | 'warning' | 'search' | 'check' | 'clock';
  art?: 'empty' | 'filtered' | 'disconnected';
  title: string;
  detail: string;
  action?: { label: string; run: () => void };
};
export function Notice({ tone, art, title, detail, action }: NoticeProps) {
  return (
    <div className="fc-notice" data-tone={tone}>
      {art ? <IndexArt kind={art} /> : <Glyph name={tone} />}
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
        {action && (
          <button type="button" className="jump" onClick={action.run}>
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

type StepProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
  disabled?: boolean;
};
export function Stepper({ label, value, min, max, step, onChange, disabled }: StepProps) {
  const error = useId();
  const [partial, edit] = useState<string | null>(null);
  const commit = (v: number, text: string | null = null) => {
    if (disabled) return;
    if (!Number.isSafeInteger(v) || v < min || v > max || (v - min) % step !== 0) {
      edit(text);
      return;
    }
    edit(null);
    onChange(v);
  };
  return (
    <div className="fc-step" role="group" aria-label={label}>
      <button
        type="button"
        aria-label={'Decrease ' + label}
        disabled={disabled || value <= min}
        onClick={() => commit(value - step)}
      >
        −
      </button>
      <input
        aria-label={label}
        type="number"
        disabled={disabled}
        min={min}
        max={max}
        step={step}
        value={partial ?? value}
        aria-invalid={partial !== null}
        aria-describedby={partial !== null ? error : undefined}
        onChange={(event) => commit(event.currentTarget.valueAsNumber, event.currentTarget.value)}
        onBlur={() => edit(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') edit(null);
        }}
      />
      <button
        type="button"
        aria-label={'Increase ' + label}
        disabled={disabled || value >= max}
        onClick={() => commit(value + step)}
      >
        +
      </button>
      {partial !== null && (
        <span id={error} role="status" className="step-feedback">
          Use {min}–{max} in steps of {step}.
        </span>
      )}
    </div>
  );
}

type Filters = {
  query: string;
  filter: string;
  options: readonly string[];
  onQuery: (value: string) => void;
  onFilter: (value: string) => void;
};
export function FilterBar({ query, filter, options, onQuery, onFilter }: Filters) {
  return (
    <div className="fc-filter">
      <label>
        <Glyph name="search" />
        <input
          type="search"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={80}
          aria-label="Find an operation on this page"
          placeholder="Find an operation"
          value={query}
          onChange={(event) => onQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) onQuery('');
          }}
        />
      </label>
      <select
        aria-label="Filter by outcome"
        value={filter}
        onChange={(event) => onFilter(event.currentTarget.value)}
      >
        {options.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
    </div>
  );
}

type Leaf = { id: string; label: string };
type Branch = Leaf & { children?: Leaf[] };
export function Hierarchy({
  label,
  items,
  onPick,
}: {
  label: string;
  items: Branch[];
  onPick: (id: string) => void;
}) {
  const base = useId();
  const [open, expand] = useState<string[]>([]);
  const [cursor, select] = useState('');
  const [chosen, pick] = useState('');
  const [prefix, match] = useState({ time: 0, text: '' });
  const tree = useRef<HTMLDivElement>(null);
  const flat = items.flatMap((item, index) => [
    {
      item,
      parent: '',
      expandable: !!item.children?.length,
      position: index + 1,
      count: items.length,
    },
    ...(open.includes(item.id)
      ? (item.children ?? []).map((child, i, all) => ({
          item: child,
          parent: item.id,
          expandable: false,
          position: i + 1,
          count: all.length,
        }))
      : []),
  ]);
  const index = Math.max(
    0,
    flat.findIndex((row) => row.item.id === cursor),
  );
  function go(at: number) {
    const row = flat[at];
    if (!row) return;
    select(row.item.id);
    tree.current?.querySelectorAll<HTMLElement>('[role=treeitem]')[at]?.focus();
  }
  function toggle(id: string) {
    expand((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }
  function choose(id: string) {
    pick(id);
    onPick(id);
  }
  return (
    <div aria-label={label} role="tree" className="fc-tree" ref={tree}>
      {flat.map(({ item, parent, expandable, position, count }, i) => {
        const expanded = open.includes(item.id);
        return (
          <div
            key={item.id}
            id={base + '-' + i}
            tabIndex={i === index ? 0 : -1}
            role="treeitem"
            aria-level={parent ? 2 : 1}
            aria-setsize={count}
            aria-posinset={position}
            aria-expanded={expandable ? expanded : undefined}
            aria-selected={chosen === item.id}
            onFocus={() => select(item.id)}
            onClick={() => {
              go(i);
              if (expandable) toggle(item.id);
              choose(item.id);
            }}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing)
                return;
              switch (event.key) {
                case 'ArrowDown':
                  go(i + 1);
                  break;
                case 'ArrowUp':
                  go(i - 1);
                  break;
                case 'Home':
                  go(0);
                  break;
                case 'End':
                  go(flat.length - 1);
                  break;
                case 'ArrowRight':
                  if (expandable) {
                    if (expanded) go(i + 1);
                    else toggle(item.id);
                  }
                  break;
                case 'ArrowLeft':
                  if (expanded) toggle(item.id);
                  else if (parent) go(flat.findIndex((row) => row.item.id === parent));
                  break;
                case 'Enter':
                case ' ':
                  if (!event.repeat) choose(item.id);
                  break;
                default: {
                  if (event.key.length !== 1) return;
                  const text =
                    (event.timeStamp - prefix.time < 650 ? prefix.text : '') +
                    event.key.toLowerCase();
                  match({ text, time: event.timeStamp });
                  for (let n = 1; n <= flat.length; n++) {
                    const at = (i + n) % flat.length;
                    if (flat[at]?.item.label.toLowerCase().startsWith(text)) {
                      go(at);
                      break;
                    }
                  }
                }
              }
              event.preventDefault();
            }}
          >
            <span aria-hidden="true">{expandable ? (expanded ? '▾' : '▸') : '·'}</span>
            {item.label}
          </div>
        );
      })}
    </div>
  );
}
