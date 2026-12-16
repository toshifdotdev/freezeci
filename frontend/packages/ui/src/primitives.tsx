import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  CircleCheck,
  Info,
  TriangleAlert,
  Clock,
  House,
  ListChecks,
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
  title: string;
  detail: string;
  action?: { label: string; run: () => void };
};
export function Notice({ tone, title, detail, action }: NoticeProps) {
  return (
    <div className="fc-notice" data-tone={tone}>
      <Glyph name={tone} />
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
