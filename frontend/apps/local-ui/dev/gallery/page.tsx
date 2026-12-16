// Disposable static entry. Keep all examples in memory and outside the application graph.
'use client';

import { useRef, useState } from 'react';
import { Button, FilterBar, Glyph, Hierarchy, Stepper } from '@freezeci/ui';

const stories = [
  ['Pin request', 'Denied', 'The reviewer declined the pin.', 'Retention stayed unchanged.'],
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
type Sample = { settings: Settings; story: Story };

function Preview({ sample, pinned }: { sample: Sample; pinned: boolean }) {
  const { settings, story } = sample;
  const [title, state, message, ...lines] = story;
  return (
    <section className="paired g-sample" data-palette={settings.theme}>
      <div
        className="workspace"
        data-text={settings.large ? 125 : 100}
        data-density={settings.density}
        data-touch={settings.touch}
        data-motion={settings.reduced ? 'Reduced' : 'System'}
      >
        <p>
          {pinned ? 'Reference' : 'Preview'} · {settings.theme} · {settings.density}
        </p>
        <h2>{title}</h2>
        <strong data-state={state === 'Denied' ? 'failed' : state === 'Success' ? 'complete' : ''}>
          <Glyph name={state === 'Success' ? 'check' : state === 'Denied' ? 'cancel' : 'receipt'} />
          {state}
        </strong>
        <div lang={title === 'Long labels' ? 'de' : 'en'}>
          <p aria-busy={state === 'Loading'}>{message}</p>
          <ol>
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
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

export default function Gallery() {
  const [settings, configure] = useState(initial);
  const [count, press] = useState(0);
  const [expanded, expand] = useState(false);
  const [width, resize] = useState(1120);
  const [reference, pin] = useState<Sample | null>(null);
  const [query, search] = useState('');
  const [searching, showSearch] = useState(false);
  const [filter, filterBy] = useState('All states');
  const [selection, select] = useState<Story>(stories[0]);
  const [node, pick] = useState('');
  const [frame, replay] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const matches = stories.filter(
    (story) =>
      (filter === 'All states' || filter === story[1]) &&
      story.join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const story = matches.includes(selection) ? selection : matches[0];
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
        <div className="brand">FreezeCI</div>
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
          <Button
            className="quiet-action"
            aria-expanded={expanded}
            onPress={() => expand(!expanded)}
          >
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
                replay(0);
              }}
            >
              Reset display
            </Button>
          </div>
        )}
        <div className="g-columns">
          <section>
            <h2>Buttons</h2>
            <div className="g-inline">
              <Button className="action" onPress={() => press((n) => n + 1)}>
                Count press
              </Button>
              <Button className="quiet-action" onPress={() => press(0)}>
                Clear count
              </Button>
              <p role="status">Presses {count}</p>
            </div>
            <Button className="quiet-action" isDisabled aria-describedby="g-reason">
              <Glyph name="pin" />
              Disabled
            </Button>
            <p id="g-reason">A pin already awaits review.</p>
            {expanded && <NameField />}
          </section>
          <section>
            <h2>Find an example</h2>
            <Button
              className="quiet-action"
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
            {searching && (
              <FilterBar
                query={query}
                filter={filter}
                onQuery={search}
                onFilter={filterBy}
                options={['All states', ...new Set(stories.map((item) => item[1]))]}
              />
            )}
            <label htmlFor="g-results">Matching examples</label>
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
            <p aria-live="polite">
              {matches.length} of {stories.length} examples
            </p>
          </section>
          <section>
            <h2>Attempt hierarchy</h2>
            <Hierarchy label="Attempts and copies" items={tree} onPick={pick} />
            <p aria-live="polite">{selected ? 'Selected · ' + selected.label : 'No selection'}</p>
          </section>
        </div>
        <div className="g-inline">
          <Button
            className="quiet-action"
            isDisabled={!story && !reference}
            onPress={() => pin(reference || !story ? null : { settings, story })}
          >
            <Glyph name="pin" />
            {reference ? 'Remove reference' : 'Pin reference'}
          </Button>
          <Button
            className="quiet-action"
            isDisabled={!story}
            aria-haspopup="dialog"
            onPress={() => dialog.current?.showModal()}
          >
            Inspect example
          </Button>
          <Button
            className="quiet-action"
            isDisabled={!story || settings.reduced}
            onPress={() => replay((n) => n + 1)}
          >
            Replay entrance
          </Button>
          <Button className="quiet-action" onPress={() => replay(0)}>
            Final frame
          </Button>
          {settings.reduced && <p>Reduced motion keeps the final frame visible.</p>}
        </div>
        <div className="g-previews" data-width={width} data-compare={!!reference}>
          {reference && <Preview sample={reference} pinned />}
          <div
            className="g-live"
            data-replay={!!frame && !settings.reduced}
            key={frame}
            onAnimationEnd={() => replay(0)}
          >
            {story ? (
              <Preview sample={{ settings, story }} pinned={false} />
            ) : (
              <p>Clear the search or choose another state to see a preview.</p>
            )}
          </div>
        </div>
        <dialog ref={dialog} aria-labelledby="g-inspector">
          <h2 id="g-inspector">Example inspector</h2>
          <p>
            {story?.[0]} · {story?.[1]} · {settings.theme} · {settings.density}
          </p>
          <p>Geist Sans · {settings.large ? '125%' : '100%'} · line height 1.55</p>
          <p>
            Preview uses <code>--text</code> on <code>--paper</code>. Focus uses{' '}
            <code>--key-focus</code>.
          </p>
          <p>
            Tab through display, buttons, filters, hierarchy and comparison. Escape closes this
            window.
          </p>
          <p>
            Examples are static. Device settings take priority for reduced motion and forced colors.
          </p>
          <Button className="quiet-action" onPress={() => dialog.current?.close()}>
            Close inspector
          </Button>
        </dialog>
      </div>
    </main>
  );
}
