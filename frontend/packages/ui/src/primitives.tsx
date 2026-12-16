import { useId, useRef, useState } from 'react';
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
