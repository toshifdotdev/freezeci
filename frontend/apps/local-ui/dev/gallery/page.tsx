// Disposable static entry. Keep all examples in memory and outside the application graph.
'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Button,
  FilterBar,
  Glyph,
  Hierarchy,
  Notice,
  ProductMark,
  Stepper,
  useDeviceMotionLimit,
} from '@freezeci/ui';

const stories = [
  ['Pin request', 'Denied', 'The reviewer declined the pin.', 'Retention stayed unchanged.'],
  [
    'Saved evidence',
    'Verified',
    'All three restoration checks passed.',
    'Order confirmation · Checkout',
  ],
  [
    'Saved evidence',
    'Interrupted',
    'Verification status unknown.',
    'One of three checks confirmed.',
  ],
  ['Product symbols', 'Static', 'Event and action icons', 'Examples show independent stages.'],
  [
    'Operation history',
    'Filtered',
    'No matching operations on this page.',
    'Try a different reference or clear your filters.',
  ],
  [
    'Local service',
    'Disconnected',
    'Connection lost.',
    'Reconnect to this machine to check the latest capture status.',
  ],
  ['Machine overview', 'Empty', 'No operations yet.', 'Choose another example to see a receipt.'],
  ['Operation history', 'Loading', 'Reading the latest operations…', 'Total unknown.'],
  ['Receipt', 'Unavailable', 'The receipt could not load.', 'Check the operation before retrying.'],
  ['Pin request', 'Success', 'Pin confirmed.', 'The capture is protected from routine cleanup.'],
  ['Pin request', 'Expired', 'The review window closed.', 'Review a fresh request to continue.'],
  ['Pin request', 'Unknown', 'Review approved. Pin status unknown.', 'Check its receipt first.'],
  ['Receipt', 'Recovery', 'Connection restored.', 'Last confirmed step 2 of 4. Check the result.'],
  [
    'Operation history',
    'Stale',
    'Verify the inventory reservation after the final item was claimed',
    'Review the most recent receipt.',
    'Reconcile reservation',
    'Check history',
    'Read receipt',
  ],
  ['Appearance', 'Conflict', 'Settings changed in another tab.', 'Reload before editing again.'],
  [
    'PR 184 · Checkout',
    'Partial',
    'Original failed · Retry passed',
    'Database saved. Trace excluded.',
    '01  Order still pending',
    '02  State saved before cleanup',
    '03  Cleanup',
    '04  Retry passed',
    'Copy 01 · Separate working copy of the original',
  ],
  ['Reservation', 'Partial', 'Original failed · Retry unknown', 'Trace missing. No copy verified.'],
  [
    'Database rows',
    'Static',
    'Order 04 · Pending',
    'Copy 01 · 2499 cents',
    'Payment test · 2599 cents · Pending',
  ],
  ['Paused logs', 'Static', 'Following paused · 2 unread', 'Last visible event · Order pending'],
  [
    'Long labels',
    'Static',
    'Überprüfung der letzten Bestandsreservierung',
    'Bestellbestätigungsbenachrichtigung',
    'Vorgang abgeschlossen · Ergebnis unbekannt',
  ],
] as const;
type Story = (typeof stories)[number];
function detailCount(story: Story) {
  const count = story.length - 3;
  return count === 1 ? '1 detail row' : count + ' detail rows';
}
const tree = [
  {
    id: 'checkout',
    label: 'PR 184 · Checkout',
    children: [
      { id: 'original', label: 'Original failed' },
      { id: 'retry', label: 'Retry passed' },
      { id: 'copy', label: 'Copy 01' },
    ],
  },
  { id: 'reservation', label: 'Reservation' },
];
const initial = {
  theme: 'System',
  density: 'Comfortable',
  large: false,
  touch: false,
  reduced: false,
};
type Settings = typeof initial;
const evidenceLayers = ['Application image', 'Database snapshot'] as const;
type ExampleState = {
  layer: (typeof evidenceLayers)[number];
  illustrated: boolean;
  size: 16 | 24 | 48;
  mono: boolean;
};
const defaults: ExampleState = {
  layer: 'Application image',
  illustrated: true,
  size: 24,
  mono: false,
};
type Sample = { settings: Settings; story: Story; state: ExampleState };
function sameValues<T extends Settings | ExampleState>(a: T, b: T) {
  return (Object.keys(a) as (keyof T)[]).every((key) => a[key] === b[key]);
}
type Interaction = {
  model: ExampleState;
  change?: (value: ExampleState) => void;
};

function Layers({ verified, model, change }: Interaction & { verified: boolean }) {
  const { layer, illustrated } = model;
  return (
    <section className="g-layers" aria-label="Evidence layers">
      <button
        className="jump"
        type="button"
        aria-pressed={!illustrated}
        disabled={!change}
        onClick={() => change?.({ ...model, illustrated: !illustrated })}
      >
        Text only
      </button>
      {illustrated && (
        <svg
          aria-hidden="true"
          viewBox="0 0 304 220"
          stroke="currentColor"
          strokeLinejoin="round"
          fill="var(--surface)"
        >
          <g data-selected={layer === 'Database snapshot'}>
            <path d="M30 155 150 103 270 155 150 207Z M30 155v7l120 52 120-52v-7M150 207v7" />
            <path d="M116 119v40a34 12 0 0 0 68 0v-40" />
            <path fill="none" d="M116 132a34 12 0 0 0 68 0M116 146a34 12 0 0 0 68 0" />
            <ellipse cx="150" cy="119" rx="34" ry="12" />
            <circle cx="174" cy="156" r="1.5" fill="currentColor" />
          </g>
          <path strokeDasharray="2 5" d="M30 62v93m240-93v93" />
          <g data-selected={layer === 'Application image'}>
            <path d="M30 62 150 10 270 62 150 114Z M30 62v7l120 52 120-52v-7M150 114v7" />
            <path d="M86 38 150 10 214 38 150 66Z M86 38v28l64 28 64-28V38L150 66Z M150 66v28" />
            <path strokeWidth="2" d="m136 31-9 8 9 8m28-16 9 8-9 8m-10-18-8 20" />
            <path d="m95 49 0 13m4-11v13m4-11v13m4-12v13" />
          </g>
        </svg>
      )}
      <div className="g-inline">
        {evidenceLayers.map((name) => (
          <button
            type="button"
            key={name}
            className="quiet-action"
            aria-pressed={layer === name}
            disabled={!change}
            onClick={() => change?.({ ...model, layer: name })}
          >
            {name}
          </button>
        ))}
      </div>
      <p>
        {layer === 'Application image'
          ? '76.6 MiB · original image'
          : '3.9 MiB · original snapshot'}
      </p>
      <div className="g-source">
        <strong>Original evidence</strong>
        <p>Read-only · Attempt 1</p>
      </div>
      {verified ? (
        <div className="g-copy">
          <strong>Working copy</strong>
          <p>Separate copy · All three checks passed</p>
        </div>
      ) : (
        <p>Verification interrupted after one check. Copy status unknown.</p>
      )}
    </section>
  );
}
const symbols = [
  ['Capturing state', 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5'],
  ['State saved', 'M12 2 21 7v10l-9 5-9-5V7Z'],
  ['Review restore', 'M3 8h12v13H3zM7 5V3h13v12h-2m-7-4-4 3 4 3m-4-3h6'],
  ['Investigate', 'M2 5h6M2 10h3M2 15h6M15 5a5.5 5.5 0 1 0 .01 0M19 15l3 4'],
  ['Read-only original', 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3'],
] as const;

function SymbolKey({ model, change }: Interaction) {
  const { size, mono } = model;
  return (
    <div className="g-symbols" data-mono={mono}>
      <div className="g-inline" role="group" aria-label="Symbol size">
        {([16, 24, 48] as const).map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={size === n}
            className="quiet-action"
            disabled={!change}
            onClick={() => change?.({ ...model, size: n })}
          >
            {n} px
          </button>
        ))}
      </div>
      <label>
        <input
          type="checkbox"
          checked={mono}
          disabled={!change}
          onChange={(event) => change?.({ ...model, mono: event.target.checked })}
        />{' '}
        Monochrome
      </label>
      <div className="g-brand-sample">
        <ProductMark size={size} />
        FreezeCI
      </div>
      {symbols.map(([name, outline]) => (
        <div key={name}>
          <svg
            aria-hidden="true"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={size === 16 ? 2 : 1.65}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={outline} />
            {(name === 'Capturing state' || name === 'State saved') && (
              <path stroke="none" fill="currentColor" d="M3 12l9-4 9 4-9 4z" />
            )}
          </svg>
          {name}
        </div>
      ))}
    </div>
  );
}

function Preview({ sample, change }: { sample: Sample; change?: (value: ExampleState) => void }) {
  const pinned = !change;
  const interaction: Interaction = change
    ? { model: sample.state, change }
    : { model: sample.state };
  const { settings, story } = sample;
  const [title, state, message, ...lines] = story;
  const outcome = state === 'Denied' ? 'failed' : state === 'Success' ? 'complete' : '';
  const symbol = state === 'Success' ? 'check' : state === 'Denied' ? 'cancel' : 'receipt';
  const feedback = ['Conflict', 'Recovery', 'Denied', 'Success'].includes(state);
  return (
    <section
      className="paired g-sample"
      aria-label={pinned ? 'Pinned reference' : 'Live example'}
      data-palette={settings.theme}
    >
      <div
        className="workspace"
        data-text={settings.large ? 125 : 100}
        data-density={settings.density}
        data-touch={settings.touch}
        data-motion={settings.reduced ? 'Reduced' : 'System'}
      >
        <p>
          <strong>{pinned ? 'Reference' : 'Preview'}</strong> · {settings.theme} ·{' '}
          {settings.density}
        </p>
        <div className="record-line">
          <h2>{title}</h2>
          <strong data-state={outcome}>
            <Glyph name={symbol} />
            {state}
          </strong>
        </div>
        {title === 'Saved evidence' && <Layers verified={state === 'Verified'} {...interaction} />}
        <div lang={title === 'Long labels' ? 'de' : 'en'}>
          {title === 'Product symbols' ? (
            <SymbolKey {...interaction} />
          ) : state === 'Empty' || state === 'Filtered' || state === 'Disconnected' ? (
            <Notice
              art={state === 'Empty' ? 'empty' : state === 'Filtered' ? 'filtered' : 'disconnected'}
              tone={state === 'Filtered' ? 'search' : 'info'}
              title={message}
              detail={story[3]}
            />
          ) : state === 'Loading' ? (
            <div aria-busy="true">
              <p>{message}</p>
              <progress aria-label="Reading operations" />
            </div>
          ) : state === 'Interrupted' ? (
            <>
              <p>{message}</p>
              <progress aria-label="Checks confirmed" value={1} max={3} />
            </>
          ) : feedback ? (
            <Notice
              tone={state === 'Success' ? 'check' : state === 'Recovery' ? 'info' : 'warning'}
              title={message}
              detail={story[3]}
            />
          ) : (
            <p>{message}</p>
          )}
          {!feedback && !['Empty', 'Filtered', 'Disconnected'].includes(state) && (
            <ol>
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}

function NameField() {
  const [value, change] = useState('checkout-pr184');
  const error = !value.trim()
    ? 'Enter a name.'
    : value.trim() === 'checkout-pr184'
      ? 'This name is in use. Choose another.'
      : '';
  return (
    <div>
      <label htmlFor="g-name">Working copy name</label>
      <input
        id="g-name"
        value={value}
        autoComplete="off"
        maxLength={48}
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby="g-validation"
        onChange={(e) => change(e.target.value)}
      />
      <p id="g-validation" aria-live="polite">
        {error || 'Name available in this example.'}
      </p>
    </div>
  );
}

const examples = [
  {
    label: 'Project overview',
    method: 'Read',
    outcome: 'Ready',
    data: {
      project: 'checkout',
      health: 'ready',
      disk: { status: 'unknown', reason: 'not-inspected' },
      activity: { observed: 2, more: false },
    },
    next: 'Show known activity. Keep disk use unknown.',
  },
  {
    label: 'Operation detail',
    method: 'Read',
    outcome: 'Complete',
    data: {
      action: 'pin',
      state: 'complete',
      receipt: { result: 'complete', exit: 0, reason: 'none' },
    },
    next: 'Show this historical receipt independently of current pin state.',
  },
  {
    label: 'Operation detail',
    method: 'Read',
    outcome: 'Uncertain',
    data: { action: 'pin', state: 'uncertain', receipt: null, recoverable: true },
    next: 'Check the record. Never retry a write automatically.',
  },
  {
    label: 'Display preferences',
    method: 'Validate',
    outcome: 'Changed',
    data: { changed: ['density'], values: { density: 'Compact' } },
    next: 'Review this change before choosing Save.',
  },
  {
    label: 'Display preferences',
    method: 'Save',
    outcome: 'Conflict',
    data: { reason: 'conflict', retryable: false, next: 'refresh' },
    next: 'Keep the draft visible and require a fresh read.',
  },
  {
    label: 'Access',
    method: 'Read',
    outcome: 'Expired',
    data: { reason: 'expired', retryable: false, next: 'pair' },
    next: 'Clear protected details and pair again.',
  },
] as const;
function Explorer() {
  const [sample, select] = useState(0);
  const example = examples[sample]!;
  return (
    <section className="g-api" aria-label="Synthetic API explorer">
      <h3>API examples</h3>
      <p>
        These samples are independent of the selected preview. No requests are sent. Excerpts omit
        identifiers, proofs and revision tokens.
      </p>
      <label htmlFor="g-endpoint">Example response</label>
      <select
        id="g-endpoint"
        value={sample}
        onChange={(e) => select(e.currentTarget.selectedIndex)}
      >
        {examples.map(({ method, label, outcome }, i) => (
          <option key={i} value={i}>
            {method} · {label} · {outcome}
          </option>
        ))}
      </select>
      <pre>
        <code>{JSON.stringify(example.data, null, 2)}</code>
      </pre>
      <p aria-live="polite">{example.next}</p>
    </section>
  );
}
// Snapshot only the two synthetic canvases when inspection is requested.
// An opaque sRGB value is required on both sides of this local contrast reading.
function luminance(value: string) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  if (!rgb) return;
  const channel = (n: number) => {
    const fraction = Number(rgb[n]) / 255;
    return fraction <= 0.04045 ? fraction / 12.92 : ((fraction + 0.055) / 1.055) ** 2.4;
  };
  return channel(1) * 0.2126 + channel(2) * 0.7152 + channel(3) * 0.0722;
}

function measure(node: HTMLElement | null) {
  if (!node) return [];
  return Array.from(node.querySelectorAll<HTMLElement>('.g-sample'), (sample) => {
    const style = getComputedStyle(sample);
    const content = getComputedStyle(sample.querySelector('.workspace')!);
    const fg = luminance(style.color),
      bg = luminance(style.backgroundColor);
    const ratio =
      fg === undefined || bg === undefined || matchMedia('(forced-colors: active)').matches
        ? null
        : (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    return {
      width: Math.round(sample.getBoundingClientRect().width),
      size: content.fontSize,
      line: content.lineHeight,
      ink: style.color,
      paper: style.backgroundColor,
      ratio,
    };
  });
}

function inspection(story: Story) {
  switch (story[0]) {
    case 'Pin request':
    case 'Receipt':
    case 'Operation history':
      return ['Operations', 'Selection, feedback and receipt'];
    case 'Appearance':
      return ['Appearance', 'Change review and stale draft'];
    case 'Machine overview':
      return ['Overview', 'Machine status and empty results'];
    case 'Saved evidence':
      return ['Gallery only', 'Layers, text equivalent and confirmation'];
    default:
      return ['Gallery only', 'Static task composition'];
  }
}

export default function Gallery() {
  const [settings, configure] = useState(initial);
  const [count, press] = useState(0);
  const [expanded, expand] = useState(false);
  const [width, resize] = useState(1120);
  const [reference, pin] = useState<Sample | null>(null);
  const [example, update] = useState(defaults);
  const [query, search] = useState('');
  const [searching, showSearch] = useState(false);
  const finder = useRef<HTMLElement>(null);
  const [filter, filterBy] = useState('All states');
  const [selection, select] = useState<Story>(stories[0]);
  const [node, pick] = useState('');
  const [frame, replay] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const referenceButton = useRef<HTMLButtonElement>(null);
  const canvases = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<ReturnType<typeof measure>>([]);
  const deviceLimit = useDeviceMotionLimit();
  const paused = settings.reduced || deviceLimit !== 'none';
  const matches = stories.filter(
    (story) =>
      (filter === 'All states' || filter === story[1]) &&
      story.join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const story = matches.includes(selection) ? selection : matches[0];
  useEffect(() => {
    replay(0);
  }, [story, paused]);
  const selected = tree
    .flatMap((item) => [item, ...(item.children ?? [])])
    .find((item) => item.id === node);

  return (
    <main
      className="compat paired g-shell"
      data-palette={settings.theme}
      data-fixture="m183-synthetic-only"
    >
      <header className="topline">
        <div className="brand">
          <ProductMark />
          FreezeCI
        </div>
        <span>Components · Synthetic only</span>
        <fieldset>
          <legend className="g-hidden">Appearance</legend>
          {['System', 'Carbon', 'Frost'].map((theme) => (
            <label key={theme}>
              <input
                type="radio"
                className="g-hidden"
                name="theme"
                checked={settings.theme === theme}
                onChange={() => configure({ ...settings, theme })}
              />
              <span>{theme}</span>
            </label>
          ))}
        </fieldset>
      </header>
      <div className="g-body">
        <div className="record-line">
          <h1>Synthetic control gallery</h1>
          <Button className="g-link" aria-expanded={expanded} onPress={() => expand(!expanded)}>
            Preview options
          </Button>
        </div>
        {expanded && (
          <div className="g-options">
            <Stepper
              label="Maximum width per preview (px)"
              min={320}
              max={1920}
              step={80}
              value={width}
              onChange={resize}
            />
            <label>
              Density
              <select
                className="g-density"
                value={settings.density}
                onChange={(e) => configure({ ...settings, density: e.target.value })}
              >
                <option>Compact</option>
                <option>Comfortable</option>
                <option>Spacious</option>
              </select>
            </label>
            {(['large', 'touch', 'reduced'] as const).map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={settings[key]}
                  onChange={() => {
                    if (key === 'reduced') replay(0);
                    configure({ ...settings, [key]: !settings[key] });
                  }}
                />
                {{ large: '125% text', touch: 'Touch rows', reduced: 'Reduce motion' }[key]}
              </label>
            ))}
            <Button
              className="quiet-action"
              onPress={() => {
                configure(initial);
                resize(1120);
                pin(null);
                update(defaults);
                replay(0);
              }}
            >
              Reset display
            </Button>
            <div className="g-inline g-motion" role="group" aria-label="Preview motion">
              <Button
                className="quiet-action"
                isDisabled={!story || paused}
                onPress={() => {
                  if (
                    !frame &&
                    !document.hidden &&
                    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
                  )
                    replay((n) => n + 1);
                }}
              >
                Replay entrance
              </Button>
              <Button className="g-link" onPress={() => replay(0)}>
                Final frame
              </Button>
              {paused && <p>Motion is paused by the device or preview settings.</p>}
            </div>
          </div>
        )}
        <section ref={finder} className="g-finder">
          <div className="record-line">
            <h2>Find an example</h2>
            <Button
              className="g-link"
              aria-expanded={searching}
              onPress={() => {
                if (searching) {
                  search('');
                  filterBy('All states');
                  if (story) select(story);
                }
                showSearch(!searching);
              }}
            >
              <Glyph name="search" />
              {searching ? 'Clear and close search' : 'Search examples'}
            </Button>
          </div>
          {searching && (
            <FilterBar
              query={query}
              filter={filter}
              onQuery={search}
              onFilter={filterBy}
              options={['All states', ...new Set(stories.map((item) => item[1]))]}
            />
          )}
          <div className="g-choices">
            <div className="record-line">
              <label htmlFor="g-results">Matching examples</label>
              <p aria-live="polite">
                {matches.length} of {stories.length} examples
              </p>
            </div>
            <select
              id="g-results"
              disabled={!story}
              value={story ? matches.indexOf(story) : ''}
              onChange={(e) => select(matches[e.target.selectedIndex] ?? stories[0])}
            >
              {!story && <option value="">No matches</option>}
              {matches.map((item, index) => (
                <option key={item[0] + item[1]} value={index}>
                  {item[0]} · {item[1]}
                </option>
              ))}
            </select>
          </div>
        </section>
        <div className="g-inline g-tools">
          <Button
            className="quiet-action g-inspect"
            isDisabled={!story}
            aria-haspopup="dialog"
            onPress={() => {
              setMetrics(measure(canvases.current));
              dialog.current?.showModal();
              dialog.current?.scrollTo(0, 0);
            }}
          >
            Inspect example
          </Button>
          <Button
            className="quiet-action"
            ref={referenceButton}
            isDisabled={!story && !reference}
            onPress={() => {
              if (reference && !story)
                finder.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
              pin(reference || !story ? null : { settings, story, state: example });
            }}
          >
            <Glyph name="rail" />
            {reference ? 'Remove reference' : 'Compare examples'}
          </Button>
          {reference && (
            <Button
              className="quiet-action"
              isDisabled={
                story === reference.story &&
                sameValues(example, reference.state) &&
                sameValues(settings, reference.settings) &&
                !query &&
                filter === 'All states'
              }
              onPress={() => {
                referenceButton.current?.focus();
                configure(reference.settings);
                update(reference.state);
                select(reference.story);
                search('');
                filterBy('All states');
                replay(0);
              }}
            >
              Match reference
            </Button>
          )}
        </div>
        {reference && (
          <p className="g-pinned" aria-live="polite">
            Reference locked · {reference.story[0]} · {reference.story[1]}. Choose another example
            or change Preview options to compare.
          </p>
        )}
        <div ref={canvases} className="g-previews" data-width={width} data-compare={!!reference}>
          {reference && <Preview sample={reference} />}
          <div
            className="g-live"
            data-replay={!!frame && !paused}
            onAnimationEnd={(event) => {
              if (
                event.animationName === 'checkpoint' ||
                (event.target === event.currentTarget && story?.[0] !== 'Saved evidence')
              )
                replay(0);
            }}
          >
            {story ? (
              <Preview sample={{ settings, story, state: example }} change={update} />
            ) : (
              <p>Clear the search or choose another state to see a preview.</p>
            )}
          </div>
        </div>
        <div className="g-columns">
          <section>
            <h2>Buttons</h2>
            <div className="g-inline">
              <Button className="action" onPress={() => press((n) => n + 1)}>
                Count press
              </Button>
              <Button className="g-link" onPress={() => press(0)}>
                Clear count
              </Button>
              <p role="status">Presses {count}</p>
            </div>
            <div className="g-inline">
              <Button className="quiet-action" isDisabled aria-describedby="g-reason">
                Edit example
              </Button>
              <p id="g-reason">This example is read-only.</p>
            </div>
            {expanded && <NameField />}
          </section>
          <section>
            <h2>Attempt hierarchy</h2>
            <Hierarchy label="Attempts and copies" items={tree} onPick={pick} />
            <p aria-live="polite">
              {selected ? 'Selected · ' + selected.label : 'No attempt selected'}
            </p>
          </section>
        </div>
        <dialog ref={dialog} aria-labelledby="g-inspector">
          <header className="g-dialog-head">
            <h2 id="g-inspector">Example inspector</h2>
            <Button
              className="quiet-action"
              aria-label="Close inspector"
              onPress={() => dialog.current?.close()}
            >
              Close
            </Button>
          </header>
          <div className="g-dialog-body">
            <p>
              <strong>
                {story?.[0]} · {story?.[1]}
              </strong>{' '}
              <span className="g-summary-theme">
                {settings.theme} · {settings.density}
              </span>
            </p>
            <div className="g-measurements">
              {metrics.map((m, i) => {
                const frozen = reference && i === 0;
                return (
                  <section key={frozen ? 'pinned' : 'current'}>
                    <h3>{frozen ? 'Reference measurements' : 'Preview measurements'}</h3>
                    <dl>
                      <div>
                        <dt>Canvas</dt>
                        <dd>{m.width} px</dd>
                      </div>
                      <div>
                        <dt>Body / line</dt>
                        <dd>
                          {m.size} / {m.line}
                        </dd>
                      </div>
                      <div>
                        <dt>Text</dt>
                        <dd>{m.ink}</dd>
                      </div>
                      <div>
                        <dt>Paper</dt>
                        <dd>{m.paper}</dd>
                      </div>
                      <div>
                        <dt>Contrast</dt>
                        <dd>{m.ratio === null ? 'Manual check' : m.ratio.toFixed(2) + ' to 1'}</dd>
                      </div>
                    </dl>
                  </section>
                );
              })}
            </div>
            <p>Contrast measures the base text and canvas colors at opening.</p>
            <details>
              <summary>Variants and keyboard order</summary>
              {story && (
                <p>
                  {inspection(story).join(' · ')} · {detailCount(story)}
                </p>
              )}
              <p>
                Preview uses <code>--text</code> on <code>--paper</code>. Focus uses{' '}
                <code>--key-focus</code>.
              </p>
              <p>
                System follows the device. Compare Carbon and Frost at Compact, Comfortable or
                Spacious density. The selected row uses <code>--tint</code> and a separate focus
                outline.
              </p>
              <p>
                Use Tab to move through display options, the finder, preview actions, buttons and
                attempts. Escape closes this window.
              </p>
              <p>
                {paused ? 'Motion paused.' : 'System motion.'} Device settings take priority for
                reduced motion and forced colors.
              </p>
            </details>
            <details>
              <summary>Explore separate API examples</summary>
              <Explorer />
            </details>
          </div>
        </dialog>
      </div>
    </main>
  );
}
