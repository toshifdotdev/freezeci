import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Glyph } from '@freezeci/ui';
import type { Wire } from '@freezeci/contracts/descriptor';
import type { Session } from './session';
import { Refused } from './client';

type Draft = Wire['Configuration'];
type Review = Wire['ConfigurationReview'];
const sections = [
  'General',
  'Application',
  'Testing',
  'Database',
  'Capture',
  'Environment',
  'Storage',
  'Privacy',
  'Integrations',
  'Advanced',
] as const;
const tabs = ['Builder', 'YAML', 'Review'] as const;
type Section = (typeof sections)[number];
type Tab = (typeof tabs)[number];
const defaults = {
  days: 7,
  timeout: 10000,
  limit: 240000000,
  trace: 'excluded',
  retry: false,
  ci: 'disabled',
  boundary: 30000,
} as const;
function projection(data: Draft) {
  return [
    ['capture.ci', data.ci],
    ['capture.retryComparison', String(data.retry)],
    ['capture.trace', data.trace],
    ['storage.unpinnedDays', String(data.days)],
    ['limits.captureBytes', String(data.limit)],
    ['limits.exportMs', String(data.timeout)],
  ] as const;
}
function cli(review: Review) {
  const args = ['freezeci init --root .'];
  if (review.selector) args.push('--selector ' + review.selector);
  if (review.ci === 'disabled') args.push('--no-ci');
  else if (review.selector) args.push('--ci');
  if (review.trace === 'excluded') args.push('--no-trace');
  else if (review.selector) args.push('--trace');
  if (review.retry && review.selector) args.push('--comparison');
  return [
    ...args,
    '--days ' + review.days,
    '--capture-bytes ' + review.limit,
    '--export-ms ' + review.timeout,
  ].join(' ');
}
function snippet(d: Draft) {
  return [
    'capture:',
    ...(d.selector ? ['  selector: "' + d.selector + '"'] : []),
    '  ci: ' + d.ci,
    '  retryComparison: ' + d.retry,
    '  trace: ' + d.trace,
    'storage:',
    '  unpinnedDays: ' + d.days,
    'limits:',
    '  captureBytes: ' + d.limit,
    '  exportMs: ' + d.timeout,
  ].join('\n');
}
function Diff({ review, base }: { review: Review; base: Draft }) {
  const rows = projection(base);
  return (
    <div className="policy-diff">
      <h2>
        {review.effect === 'patch'
          ? 'Preserve the existing file'
          : review.effect === 'create'
            ? 'New configuration'
            : review.effect === 'unchanged'
              ? 'No policy changes'
              : 'Review changes'}
      </h2>
      <p>
        Effective values ·{' '}
        {review.selector
          ? 'new file compared with defaults'
          : 'current file compared with the draft'}
      </p>
      {review.selector && (
        <p>
          New local test alias · <code>{review.selector}</code>
        </p>
      )}
      {projection(review).map(([name, value], index) => {
        const before = rows[index]![1];
        if (value === before) return null;
        return (
          <div key={name}>
            <strong>{name}</strong>
            <div>
              <del>− {before}</del>
              <ins>+ {value}</ins>
            </div>
          </div>
        );
      })}
      <h3>Privacy and ownership</h3>
      <p>
        Local user · this machine only. Original evidence, existing pins and live services stay
        unchanged. No project is enrolled.
      </p>
      <p>
        {review.trace === 'approved'
          ? 'Trace requested. Captures still need explicit approval and trace qualification.'
          : 'Traces excluded.'}{' '}
        {review.retry
          ? 'Passing retries may be requested for comparison only.'
          : 'Passing comparisons off.'}
      </p>
      {review.effect === 'patch' ? (
        <>
          <h3>Manual patch only</h3>
          <p>
            A full rewrite could discard custom formatting, or a switch cannot represent this
            change. Merge only the fields above into the corresponding YAML sections, preserving
            comments. Validate from the selected project folder.
          </p>
          <code>freezeci config validate --root .</code>
        </>
      ) : review.effect !== 'unchanged' ? (
        <>
          <h3>Terminal review</h3>
          <p>
            In the selected project directory, preview the full configuration. Compare the policy
            digest and exact diff. If anything changed, stop and rediscover the project.
          </p>
          <pre>{cli(review)}</pre>
          <p>
            Only a separate invocation with <code>--apply</code> and your exact terminal approval
            can save the change. Keep the resulting operation ID for recovery.
          </p>
        </>
      ) : (
        <p>No write is needed.</p>
      )}
      <h3>Policy SHA-256</h3>
      <code>{review.policy}</code>
    </div>
  );
}
export function Configuration({
  entry,
  api,
  back,
}: {
  entry: Wire['Candidate'];
  api: Session;
  back: () => void;
}) {
  const policy = entry.policy ?? defaults;
  const base: Draft = {
    handle: entry.handle,
    selector: entry.policy ? null : '',
    days: policy.days,
    limit: policy.limit,
    timeout: policy.timeout,
    ci: policy.ci,
    retry: policy.retry,
    trace: policy.trace,
  };
  const [draft, setDraft] = useState(base);
  const [tab, select] = useState<Tab>('Builder');
  const [section, choose] = useState<Section>('General');
  const [allSections, showAllSections] = useState(false);
  const [review, show] = useState<Review>();
  const [error, tell] = useState('');
  const [pending, wait] = useState(false);
  const [discard, confirm] = useState(false);
  const [stale, block] = useState(false);
  const current = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeSection = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    activeSection.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    heading.current?.focus();
  }, [tab, section]);
  const dirty =
    projection(draft).some(([, v], i) => v !== projection(base)[i]![1]) ||
    base.selector !== draft.selector;
  const valid =
    (draft.selector === null || /^[a-z][a-z0-9-]{0,31}$/.test(draft.selector)) &&
    [draft.days, draft.limit, draft.timeout].every(
      (value) => Number.isSafeInteger(value) && value >= 1,
    ) &&
    draft.days <= base.days &&
    draft.timeout <= Math.min(base.timeout, policy.boundary) &&
    draft.limit <= base.limit;
  function change(update: Partial<Draft>) {
    if (pending || stale) return;
    setDraft({ ...draft, ...update });
    confirm(false);
    show(undefined);
    tell('');
  }
  async function preview() {
    if (!valid || pending || stale) return;
    if (review) {
      select('Review');
      return;
    }
    wait(true);
    tell('');
    try {
      const result = await api.access().configuration(draft);
      if (!current.current || !api.alive(result.epoch)) return;
      show(result);
      select('Review');
    } catch (e) {
      if (current.current) {
        block(true);
        tell(
          e instanceof Refused && e.status === 422
            ? 'The host rejected these settings. Review the limits and current policy before rediscovery.'
            : 'The source changed or the review expired. Return to discovery and verify it again.',
        );
      }
    } finally {
      if (current.current) wait(false);
    }
  }
  function limit(title: string, key: 'days' | 'limit' | 'timeout') {
    const max = key === 'timeout' ? Math.min(base.timeout, policy.boundary) : base[key];
    const value = draft[key];
    return (
      <label>
        {title}
        <input
          type="number"
          min={1}
          max={max}
          step={1}
          value={Number.isNaN(value) ? '' : value}
          aria-invalid={!Number.isSafeInteger(value) || value < 1 || value > max}
          onChange={(e) => change({ [key]: e.currentTarget.valueAsNumber })}
        />
        <small>1 – {max.toLocaleString('en')}</small>
      </label>
    );
  }
  const retryLocked = !!entry.policy && !policy.retry;
  const ciLocked = !!entry.policy && policy.ci === 'disabled';
  const traceLocked = !!entry.policy && policy.trace === 'excluded';
  return (
    <section className="policy-studio" aria-label="Project configuration">
      <div className="policy-tabs">
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (dirty) confirm(true);
            else back();
          }}
        >
          ← Discovery
        </button>
        {tabs.map((t) => (
          <button
            type="button"
            key={t}
            disabled={pending || (t === 'Review' && (!valid || stale))}
            aria-pressed={tab === t}
            onClick={() => {
              if (t === 'Review') void preview();
              else select(t);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {discard && (
        <div role="alert">
          <p>Discard the unsaved draft and return to discovery?</p>
          <Button className="quiet-action" onPress={() => confirm(false)}>
            Keep editing
          </Button>
          <Button className="quiet-action" onPress={back}>
            Discard draft
          </Button>
        </div>
      )}
      <div className="policy-grid" data-mode={tab}>
        {tab === 'Builder' && (
          <nav aria-label="Configuration settings" data-expanded={allSections}>
            <button
              type="button"
              className="section-disclosure"
              aria-expanded={allSections}
              onClick={() => showAllSections(!allSections)}
            >
              {allSections ? 'Fewer sections' : 'More sections'}
            </button>
            {sections.map((name) => (
              <button
                type="button"
                key={name}
                data-shortcut={name === 'General' || name === 'Application'}
                ref={section === name ? activeSection : undefined}
                aria-current={section === name ? 'true' : undefined}
                onClick={() => {
                  choose(name);
                  showAllSections(false);
                }}
              >
                {name}
              </button>
            ))}
          </nav>
        )}
        <div>
          <h2 ref={heading} tabIndex={-1}>
            {tab === 'Builder' ? section : tab === 'YAML' ? 'YAML projection' : 'Policy review'}
          </h2>
          {tab === 'YAML' ? (
            <>
              <p>
                Only editable settings are shown. This excerpt omits host-managed fields. Do not
                replace your file with it.
              </p>
              {valid ? (
                <pre>{snippet(draft)}</pre>
              ) : (
                <p role="status">Complete the alias and numeric limits in Builder first.</p>
              )}
            </>
          ) : tab === 'Review' && review ? (
            <Diff review={review} base={base} />
          ) : (
            <fieldset disabled={pending || stale}>
              {section === 'General' && (
                <>
                  <p>
                    {entry.name} · Schema v1 · {entry.policy ? 'Existing file' : 'New local policy'}
                  </p>
                  <p>
                    This draft uses the detected Playwright and PostgreSQL 17 template. Review each
                    service before running an investigation.
                  </p>
                  {draft.selector !== null ? (
                    <label>
                      Public test alias
                      <input
                        type="text"
                        autoComplete="off"
                        maxLength={32}
                        placeholder="submit-order"
                        value={draft.selector}
                        onChange={(e) => change({ selector: e.currentTarget.value })}
                      />
                      <small>
                        Lowercase letters, numbers and hyphens. Start with a letter. No paths or
                        secrets.
                      </small>
                    </label>
                  ) : (
                    <p>Existing test and profile aliases are preserved on the host.</p>
                  )}
                </>
              )}
              {section === 'Application' && (
                <>
                  <p className="host-warning">
                    <Glyph name="warning" />
                    Image identity is unverified. Before capture, compare the local image digest for{' '}
                    {entry.application} with the digest from your trusted build.
                  </p>
                  <dl className="service-profile">
                    <div>
                      <dt>Project</dt>
                      <dd>{entry.name}</dd>
                    </div>
                    <div>
                      <dt>Service</dt>
                      <dd>{entry.application}</dd>
                    </div>
                    <div>
                      <dt>Outbound traffic</dt>
                      <dd>Denied by policy</dd>
                    </div>
                    <div>
                      <dt>Mock declarations</dt>
                      <dd>{entry.policy?.mocks ?? 0}</dd>
                    </div>
                  </dl>
                </>
              )}
              {section === 'Testing' && (
                <>
                  <p>
                    Playwright · One selected test per attempt. Failed retries always remain
                    distinct.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      disabled={retryLocked}
                      checked={draft.retry}
                      onChange={(e) => change({ retry: e.currentTarget.checked })}
                    />
                    Include passing retry comparisons
                  </label>
                  {retryLocked && <p>The project excludes passing attempts.</p>}
                </>
              )}
              {section === 'Database' && (
                <>
                  <p>PostgreSQL 17 · {entry.database}</p>
                  <p>
                    Only synthetic data in a disposable database. A committed snapshot excludes open
                    transactions. No credentials or records were read.
                  </p>
                </>
              )}
              {section === 'Capture' && (
                <>
                  <p>
                    Local capture is manual and runs before owned cleanup. Failed attempts keep
                    their own evidence.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      disabled={ciLocked}
                      checked={draft.ci === 'unexpected-failures'}
                      onChange={(e) =>
                        change({ ci: e.currentTarget.checked ? 'unexpected-failures' : 'disabled' })
                      }
                    />
                    Request CI capture for unexpected failures
                  </label>
                  <p>
                    {ciLocked
                      ? 'This file disables CI capture. A switch cannot widen access.'
                      : 'Declaring a policy does not install a CI integration.'}
                  </p>
                </>
              )}
              {section === 'Environment' && (
                <p>
                  Disposable attempt · Runtime, filesystem isolation and service boundaries remain
                  unverified. This preview starts no services.
                </p>
              )}
              {section === 'Storage' && (
                <>
                  {limit('Unpinned review age in days', 'days')}
                  {limit('Maximum capture bytes', 'limit')}
                  <p>
                    Review eligibility does not delete data. Pins and active references remain
                    protected.
                  </p>
                </>
              )}
              {section === 'Privacy' && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      disabled={traceLocked}
                      checked={draft.trace === 'approved'}
                      onChange={(e) =>
                        change({ trace: e.currentTarget.checked ? 'approved' : 'excluded' })
                      }
                    />
                    Request trace eligibility
                  </label>
                  <p>
                    Traces may contain sensitive information. Qualification and explicit approval
                    are still required. No trace leaves this machine.
                  </p>
                </>
              )}
              {section === 'Integrations' && (
                <p>
                  Local storage only. No repository connection, workflow, external recipient or
                  provider credential is configured by this policy.
                </p>
              )}
              {section === 'Advanced' && (
                <>
                  {limit('Export timeout in milliseconds', 'timeout')}
                  <p>
                    Capture boundary · {policy.boundary} ms. Changes may only reduce the existing
                    limits.
                  </p>
                </>
              )}
            </fieldset>
          )}
        </div>
        <aside>
          <h2>Policy preview</h2>
          <p>
            <Glyph name={review ? 'check' : 'clock'} />{' '}
            {stale
              ? 'Review unavailable'
              : review
                ? 'Host validated'
                : dirty
                  ? 'Unsaved changes'
                  : 'Draft'}
          </p>
          <dl>
            <div>
              <dt>Destination</dt>
              <dd>This machine</dd>
            </div>
            <div>
              <dt>Owner</dt>
              <dd>Local user</dd>
            </div>
            <div>
              <dt>Capture limit</dt>
              <dd>
                {Number.isSafeInteger(draft.limit)
                  ? draft.limit.toLocaleString('en') + ' B'
                  : 'Check limit'}
              </dd>
            </div>
            <div>
              <dt>CI</dt>
              <dd>{draft.ci === 'disabled' ? 'Off' : 'Unexpected failures'}</dd>
            </div>
          </dl>
          <h3>Review unpinned captures after</h3>
          <p className="policy-days">
            {draft.days === base.days ? (
              <>
                {base.days} days <span>Unchanged</span>
              </>
            ) : (
              <>
                {base.days} days <span>→</span>{' '}
                {Number.isSafeInteger(draft.days) ? draft.days : '—'} days
              </>
            )}
          </p>
          <p>Nothing is deleted automatically.</p>
          {!valid && (
            <p role="status">
              Check the public alias in General and limits in Storage and Advanced.
            </p>
          )}
          {tab !== 'Review' && (
            <Button
              className={dirty ? 'action' : 'quiet-action'}
              isDisabled={!valid || pending || stale}
              onPress={() => void preview()}
            >
              {pending ? 'Checking policy…' : 'Review changes'}
            </Button>
          )}
          {error && <p role="alert">{error}</p>}
        </aside>
      </div>
    </section>
  );
}
