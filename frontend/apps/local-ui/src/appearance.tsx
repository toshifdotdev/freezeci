import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph, Stepper, useDeviceMotionLimit } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';

type Display = Wire['Presentation'];
type Setting = keyof Display;
const defaults: Display = {
  theme: 'System',
  density: 'Comfortable',
  text: '100',
  code: '100',
  log: '100',
  motion: 'System',
  layout: 'inspection',
  split: 65,
  rail: true,
};
const scales = ['100', '112.5', '125'] as const;
const options = {
  theme: ['System', 'Carbon', 'Frost'],
  density: ['Compact', 'Comfortable', 'Spacious'],
  text: scales,
  code: scales,
  log: scales,
  motion: ['System', 'Standard', 'Reduced'],
  layout: ['inspection', 'comparison', 'single'],
  rail: [true, false],
} as const satisfies { [K in Exclude<Setting, 'split'>]: readonly Display[K][] };
const labels = {
  theme: 'Theme',
  density: 'Density',
  text: 'Text size',
  motion: 'Motion',
  code: 'Code size',
  log: 'Log size',
  layout: 'Layout',
  split: 'First pane width',
  rail: 'Navigation rail',
} satisfies Record<Setting, string>;
const settings = Object.keys(labels) as Setting[];
const synonyms = {
  theme: 'color colour light dark contrast palette',
  density: 'spacing row height room',
  text: 'font scale zoom reading',
  code: 'font scale zoom monospace reference',
  log: 'font scale zoom monospace output',
  motion: 'animations transitions movement minimize',
  layout: 'panels panes side by side',
  split: 'resize divider layout panels panes percentage',
  rail: 'sidebar collapse expand menu show hide',
} satisfies Record<Setting, string>;
const findTerms = (key: Setting) =>
  [
    labels[key],
    synonyms[key],
    ...(key === 'split' ? [] : options[key].map((item) => displayValue(key, item))),
  ]
    .join(' ')
    .toLowerCase();

function displayValue(key: Setting, value: Display[Setting]) {
  if (typeof value === 'boolean') return value ? 'Shown' : 'Hidden';
  if (key === 'layout') return String(value).replace(/^./, (letter) => letter.toUpperCase());
  if (key === 'theme' || key === 'density' || key === 'motion') return String(value);
  return value + '%';
}

function ThemeSample({ theme }: { theme: string }) {
  return (
    <b className="theme-sample" data-sample={theme} aria-hidden="true">
      <svg viewBox="0 0 224 68" fill="currentColor" preserveAspectRatio="none">
        <rect x="9" y="10" width="15" height="9" rx="2" fill="var(--action)" />
        <rect x="174" y="9" width="40" height="11" rx="2" fill="var(--action)" />
        <path d="M41 10h56v5H41zM41 36h173v12H41z" />
        <path
          d="M12 30h9m-9 10h9m-9 10h9M48 29h74M48 42h50M48 55h66M188 29h18m-18 13h18m-18 13h18"
          stroke="currentColor"
          strokeWidth="3"
        />
      </svg>
    </b>
  );
}

const sampleRows = [
  'Order confirmation',
  'Guest checkout',
  'Payment method',
  'Apply discount',
  'Update address',
  'Shipping details',
  'Reserve stock',
  'Collect order',
];

function ReadingSample({ title, display }: { title: string; display: Display }) {
  const rows = useRef<HTMLOListElement>(null);
  const [fit, count] = useState<number>();
  useLayoutEffect(() => {
    const list = rows.current;
    if (!list || !window.ResizeObserver) return;
    const children = Array.from(list.children);
    const update = () => {
      const top = children[0]!.getBoundingClientRect().top;
      const limit = top + list.clientHeight + 0.5;
      count(children.filter((child) => child.getBoundingClientRect().bottom <= limit).length);
    };
    const observer = new ResizeObserver(update);
    observer.observe(list);
    children.forEach((child) => observer.observe(child));
    update();
    return () => observer.disconnect();
  }, []);
  return (
    <section
      className="reading-sample"
      aria-label={title}
      data-scheme={display.theme}
      data-density={display.density}
      data-text={display.text}
      data-code={display.code}
      data-log={display.log}
    >
      <h3>{title}</h3>
      <small>
        {display.theme} · {display.density} · {display.text}%
      </small>
      <ol ref={rows} tabIndex={0} aria-label={title + ' sample rows'}>
        {sampleRows.map((label) => (
          <li key={label}>
            <Glyph name="receipt" />
            {label}
          </li>
        ))}
      </ol>
      <small className="sample-summary">
        {fit === undefined ? 'Sample rows' : fit + ' of ' + sampleRows.length + ' rows fit'} ·{' '}
        {display.motion} motion
      </small>
      <code>reference · 0123456789</code>
      <samp>10:42:09 UTC · Sample log</samp>
    </section>
  );
}

function Comparison({
  saved,
  values,
  stale,
  saver,
}: {
  saved: Display;
  values: Display;
  stale: boolean;
  saver: boolean;
}) {
  const limit = useDeviceMotionLimit();
  const quiet =
    limit === 'device'
      ? 'Your device requests reduced motion.'
      : limit === 'forced'
        ? 'Forced colors are active.'
        : limit === 'hidden'
          ? 'The preview is paused.'
          : saver
            ? 'Motion is minimized in this tab.'
            : values.motion === 'Reduced'
              ? 'Reduced motion is selected.'
              : '';
  const [playing, play] = useState(false);
  useLayoutEffect(() => {
    play(false);
  }, [limit, saver, values.motion, values.theme]);
  return (
    <>
      <div
        className="reading-comparison"
        data-playing={playing && !quiet}
        onAnimationEnd={(event) => {
          if (event.animationName === 'reveal-edge') play(false);
        }}
      >
        <ReadingSample title={stale ? 'Last loaded' : 'Before editing'} display={saved} />
        <ReadingSample title="Preview" display={values} />
      </div>
      <div className="display-tools">
        <button
          className="jump"
          type="button"
          aria-describedby="motion-guide"
          aria-disabled={!!quiet}
          onClick={() => {
            if (!quiet && !document.hidden) play(!playing);
          }}
        >
          {playing && !quiet ? 'Stop preview' : 'Replay motion'}
        </button>
        <p id="motion-guide">
          {quiet
            ? quiet + ' The preview stays still.'
            : 'A short outline highlights the preview once.'}
        </p>
      </div>
    </>
  );
}

export function Appearance({
  saved,
  saver,
  values,
  onChange,
  onValidate,
  onSave,
  onDiscard,
  validated,
  busy,
  stale,
  message,
}: {
  saved: Display;
  saver: boolean;
  values: Display;
  onChange: (next: Display) => void;
  onValidate: () => void;
  onSave: () => void;
  onDiscard: () => void;
  validated: boolean;
  busy: boolean;
  stale: boolean;
  message: string;
}) {
  const review = useRef<HTMLHeadingElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const system = useRef<HTMLInputElement>(null);
  const [compare, compareWithSaved] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/);
  const visible = settings.filter((key) => {
    const text = findTerms(key);
    return terms.every((term) => text.includes(term));
  });
  function find(value: string) {
    setQuery(value);
    search.current?.focus();
  }
  const changes = settings.filter((key) => saved[key] !== values[key]);
  const count =
    changes.length === 1 ? '1 unsaved change' : (changes.length || 'No') + ' unsaved changes';
  const locked = busy || stale;
  const inactive = locked || !changes.length;
  useLayoutEffect(() => {
    if (busy) return;
    if (stale || validated) review.current?.focus();
    else if (message && document.activeElement === document.body) feedback.current?.focus();
  }, [busy, stale, validated, message]);

  return (
    <div className="appearance">
      <p>Only you on this machine. Your project and access rules stay unchanged.</p>
      <div className="display-summary">
        <div className="fc-filter">
          <label>
            <Glyph name="search" />
            <input
              ref={search}
              type="search"
              aria-label="Find a setting"
              autoComplete="off"
              spellCheck={false}
              placeholder="Find a setting"
              maxLength={64}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  find('');
                }
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && visible.length) {
                  event.preventDefault();
                  event.currentTarget
                    .closest('.appearance')
                    ?.querySelector<HTMLInputElement>(
                      '.display-row input[type=radio]:checked, .display-row input[type=range]',
                    )
                    ?.focus();
                }
              }}
            />
          </label>
          {query && (
            <button type="button" className="jump" onClick={() => find('')}>
              Clear search
            </button>
          )}
        </div>
        <div className="review-links">
          <Button
            className="quiet-action"
            isDisabled={!changes.length && !stale}
            onPress={() => review.current?.focus()}
          >
            {stale ? 'Review conflict' : changes.length ? 'Review · ' + count : count}
          </Button>
          {(stale || !!changes.length) && (
            <button type="button" className="jump" disabled={busy} onClick={onDiscard}>
              Discard
            </button>
          )}
        </div>
      </div>
      <div className="display-tools">
        <details>
          <summary>Where settings come from</summary>
          <p>
            Pairing loads your saved appearance or the defaults. This preview stays in this tab
            until you validate and save it. System follows your device. Minimizing motion in this
            tab takes priority over your saved choice.
          </p>
        </details>
        <button
          type="button"
          className="jump"
          aria-expanded={compare}
          onClick={() => compareWithSaved(!compare)}
        >
          <Glyph name="rail" />
          Compare appearance
        </button>
      </div>
      {compare && <Comparison saved={saved} values={values} stale={stale} saver={saver} />}
      <p className="setting-count" aria-live="polite" aria-atomic="true">
        {query &&
          (visible.length
            ? visible.length + ' of ' + settings.length + ' settings'
            : 'No matching settings')}
      </p>
      {!visible.length && (
        <div className="display-tools">
          <p>Try a shorter phrase or a suggested search.</p>
          {['Theme', 'Density', 'Motion'].map((label) => (
            <button key={label} type="button" className="jump" onClick={() => find(label)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {visible.map((key) => (
        <div className="display-row" data-setting={key} key={key}>
          <div>
            <strong id={'setting-' + key}>{labels[key]}</strong>
            {saved[key] !== values[key] && (
              <div className="saved-value">
                {stale ? 'Last loaded' : 'Saved as'} {displayValue(key, saved[key])}
                {!stale && (
                  <button
                    type="button"
                    className="jump"
                    aria-label={'Undo ' + labels[key]}
                    disabled={locked}
                    onClick={(event) => {
                      const row = event.currentTarget.closest('.display-row');
                      const controls = row?.querySelectorAll<HTMLInputElement>('input');
                      const control = Array.from(controls ?? []).find((el) =>
                        key === 'split' ? el.type === 'range' : el.value === String(saved[key]),
                      );
                      onChange({ ...values, [key]: saved[key] });
                      control?.focus();
                    }}
                  >
                    Undo
                  </button>
                )}
              </div>
            )}
            {key === 'theme' && <p className="theme-key">Carbon is dark. Frost is light.</p>}
            {key === 'density' && <p>Changes the space between rows.</p>}
            {key === 'motion' && <p>Reduced motion on this device takes priority.</p>}
            {key === 'split' && <p>Applies when two panes fit side by side.</p>}
          </div>
          {key === 'split' ? (
            <div className="display-split">
              <input
                type="range"
                aria-labelledby="setting-split"
                aria-valuetext={values.split + '%'}
                disabled={locked}
                min={25}
                max={75}
                step={1}
                value={values.split}
                onChange={(event) => onChange({ ...values, split: event.target.valueAsNumber })}
              />
              <Stepper
                label="First pane percentage"
                value={values.split}
                min={25}
                max={75}
                step={1}
                disabled={locked}
                onChange={(split) => onChange({ ...values, split })}
              />
              <strong>{values.split}%</strong>
            </div>
          ) : (
            <fieldset disabled={locked} aria-labelledby={'setting-' + key}>
              {options[key].map((value) => (
                <label key={String(value)}>
                  <input
                    ref={key === 'theme' && value === 'System' ? system : null}
                    type="radio"
                    className="sr-only"
                    name={'display-' + key}
                    value={String(value)}
                    checked={values[key] === value}
                    onChange={() => onChange({ ...values, [key]: value })}
                  />
                  <span>
                    {key === 'theme' && <ThemeSample theme={String(value)} />}
                    {displayValue(key, value)}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
      ))}
      {!query.trim() && (
        <Button
          className="quiet-action"
          isDisabled={locked || settings.every((key) => defaults[key] === values[key])}
          onPress={() => {
            onChange({ ...defaults });
            system.current?.focus();
          }}
        >
          Reset appearance
        </Button>
      )}
      {(stale || !!changes.length) && (
        <section className="display-review" aria-labelledby="display-review">
          <h2 id="display-review" tabIndex={-1} ref={review}>
            {stale ? 'Review a display conflict' : 'Review display changes'}
          </h2>
          {stale && (
            <p role="alert">
              Saving is paused. Discard changes to load the latest settings, then edit again.
            </p>
          )}
          {changes.map((key) => (
            <div key={key}>
              <strong>{labels[key]}</strong>
              <span>
                {stale ? 'Last loaded' : 'Saved'}
                <br />
                {displayValue(key, saved[key])}
              </span>
              <span>
                Proposed
                <br />
                {displayValue(key, values[key])}
              </span>
            </div>
          ))}
        </section>
      )}
      <p role="status" aria-atomic="true" tabIndex={-1} ref={feedback}>
        {message || (busy ? 'Checking display settings…' : '')}
      </p>
      <div className="display-actions">
        <Button
          className="quiet-action"
          isDisabled={busy || (!stale && !changes.length)}
          onPress={onDiscard}
        >
          Discard changes
        </Button>
        <Button
          className={validated ? 'quiet-action' : 'action'}
          isDisabled={inactive || validated}
          onPress={onValidate}
        >
          Validate changes
        </Button>
        <Button className="action" isDisabled={inactive || !validated} onPress={onSave}>
          Save appearance
        </Button>
      </div>
    </div>
  );
}
