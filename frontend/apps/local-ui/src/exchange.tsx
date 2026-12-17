import { useState } from 'react';
import type { Wire } from '@freezeci/contracts/descriptor';

type Selection = 'database-only' | 'full';
type Choice = Selection | 'diagnostic' | 'table' | 'log';
const reports = {
  diagnostic: 'Capture completeness, timing order, verification and component count',
  table: 'Component roles and recorded byte counts',
  log: 'Capture and cleanup outcomes',
};
const outcomes = {
  adopt:
    'A new investigation enters the recipient library. Check peak storage, the component list and the original manifest before approval.',
  existing:
    'The recipient already has these components. Check the original receipt. Do not create a second investigation.',
  supplement:
    'A matching full archive can supply a missing application image to a database-only adoption. Compare the original witness and manifest first.',
  interrupted:
    'Check storage health and the interrupted operation. Never retry an uncertain adoption or delete staged files by hand.',
  mismatch:
    'Leave the archive unopened. A bad signature, different producer, wrong recipient or conflicting manifest requires investigation. Do not add trust to clear an error.',
};
function Custody({ incoming }: { incoming: boolean }) {
  return (
    <section>
      <h3>{incoming ? 'Recipient library' : 'One verified recipient'}</h3>
      <p>
        Use separate local homes on the same machine. Check each library in its own trusted
        terminal.
      </p>
      <code>freezeci exchange identity</code>
      <p>
        Compare the recipient’s public key fingerprint through a separate trusted channel. Check the
        producer and exporter independently for this project. Keep private keys out of the browser.
      </p>
      <p>
        Replace uppercase placeholders in the terminal only. If the library has no identity, review{' '}
        <code>freezeci exchange init</code> and the backup requirements before proceeding.
      </p>
    </section>
  );
}

export function Adoption() {
  const [step, choose] = useState<'Identity' | 'Review' | 'Outcome'>('Identity');
  const [outcome, pick] = useState<keyof typeof outcomes>('adopt');
  return (
    <details
      className="exchange-panel"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          choose('Identity');
          pick('adopt');
        }
      }}
    >
      <summary>Import a local archive</summary>
      <div className="exchange-body">
        <p>
          Review the steps here. Only the recipient terminal can open a sealed archive or approve
          adoption.
        </p>
        <div className="exchange-choices" role="group" aria-label="Adoption steps">
          {(['Identity', 'Review', 'Outcome'] as const).map((name, i) => (
            <button
              type="button"
              key={name}
              aria-pressed={step === name}
              onClick={() => choose(name)}
            >
              {i + 1} · {name}
            </button>
          ))}
        </div>
        {step === 'Identity' ? (
          <>
            <Custody incoming />
            <h3>Project trust</h3>
            <p>
              Only after independent confirmation, review any missing role bindings separately.
              Never trust keys supplied solely by the archive.
            </p>
            {(['producer', 'exporter'] as const).map((role) => (
              <code key={role}>
                freezeci exchange trust PROJECT --role {role} --fingerprint {role.toUpperCase()}
                _FINGERPRINT
              </code>
            ))}
          </>
        ) : step === 'Review' ? (
          <>
            <h3>Inspect without adopting</h3>
            <p>
              Use the simple filename inside the recipient’s protected exchange directory. Signed
              standalone reports cannot be adopted as evidence.
            </p>
            <code>freezeci exchange adopt handoff.freezeci</code>
            <p>
              In a bare <code>freezeci ui</code> session, type{' '}
              <code>review import handoff.freezeci</code> in the paired terminal instead to close
              all tabs and inspect the archive in the default library. For another library, use the
              standalone command with its explicit home.
            </p>
            <p>
              Compare the project, manifest, recipient, both signers, the action and peak bytes with
              the intended handoff. Database-only archives omit application image bytes.
            </p>
            <p>
              Only after reviewing the plan, repeat with <code>--apply</code> and compare the new
              terminal prompt before deciding. Adoption grants no permission to launch an
              application or restore a database.
            </p>
          </>
        ) : (
          <>
            <h3>Read the terminal result</h3>
            <label>
              Observed action or issue
              <select
                value={outcome}
                onChange={(e) => {
                  const key = e.currentTarget.value;
                  if (Object.hasOwn(outcomes, key)) pick(key as keyof typeof outcomes);
                }}
              >
                {Object.keys(outcomes).map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </label>
            <p aria-live="polite">{outcomes[outcome]}</p>
            {outcome === 'interrupted' && (
              <>
                <code>freezeci storage health</code>
                <code>freezeci storage recover OPERATION</code>
                <p>Check exact ownership before any approved recovery.</p>
              </>
            )}
            <p>
              This guide never reads terminal output. Use the signed receipt in the recipient
              library to establish the actual outcome.
            </p>
          </>
        )}
      </div>
    </details>
  );
}

export function Exposure({
  review,
  record,
  items,
}: {
  review: ((mode: Selection) => void) | undefined;
  record: Wire['Investigation'];
  items: Wire['Components']['items'];
}) {
  const [choice, select] = useState<Choice>(record.reviewExport ?? 'database-only');
  const [guide, reveal] = useState(false);
  const archive = choice === 'full' || choice === 'database-only';
  const db = items.find((part) => part.role === 'database');
  const image = items.find((part) => part.role === 'image');
  const parts = choice === 'full' ? [db, image] : [db];
  const blocked =
    record.selection !== 'original'
      ? 'An adopted capture cannot be re-exported. Ask the original producer.'
      : record.timing.order !== 'proved'
        ? 'Capture order was not proved. A protected export requires verified ordering.'
        : archive && parts.some((x) => x?.state !== 'present' || x.bytes === null)
          ? 'The selected evidence is not present. Check the component list before continuing.'
          : null;
  const total = parts.reduce(
    (sum, item) => sum + (item?.state === 'present' ? (item.bytes ?? 0) : 0),
    0,
  );
  return (
    <details
      className="exchange-panel"
      onToggle={(e) => {
        if (!e.currentTarget.open) {
          select(record.reviewExport ?? 'database-only');
          reveal(false);
        }
      }}
    >
      <summary>Review local export</summary>
      <div className="exchange-body">
        <p>
          Exposure preview · {record.project} · Attempt {record.retry + 1}
        </p>
        <fieldset>
          <legend>What should leave this library?</legend>
          {(
            [
              ['database-only', 'Database only'],
              ['full', 'Application + database'],
              ['diagnostic', 'Diagnostic summary'],
              ['table', 'Component inventory'],
              ['log', 'Outcome log'],
            ] as const
          ).map(([key, name]) => (
            <label key={key}>
              <input
                type="radio"
                name="local-output"
                checked={choice === key}
                onChange={() => {
                  select(key);
                  reveal(false);
                }}
              />
              {name}
            </label>
          ))}
        </fieldset>
        <div aria-live="polite">
          <h3>{archive ? 'Encrypted archive' : 'Encrypted standalone report'}</h3>
          {archive ? (
            <>
              <p>
                Signed manifest, producer proof, project and attempt metadata, database snapshot
                {choice === 'full'
                  ? ' and application image.'
                  : '. Application image bytes stay behind.'}
              </p>
              {parts.every((part) => part?.state === 'present' && part.bytes !== null) && (
                <strong>{total.toLocaleString()} bytes · selected objects only</strong>
              )}
            </>
          ) : (
            <p>{reports[choice]}. No original objects. Cannot restore from a report.</p>
          )}
          <p>
            No working copies, checkpoints, edits, trace, raw logs, attachments, grants, credentials
            or private keys are selected. Treat included content as private.
          </p>
          {blocked ? (
            <p role="alert">{blocked}</p>
          ) : (
            <p>
              The terminal must verify all evidence, recipient and exact encrypted size. Presence
              checks alone cannot establish eligibility.
            </p>
          )}
        </div>
        {!blocked &&
          archive &&
          (record.reviewExport === choice && !review ? (
            <p>Open this attempt directly from Investigations to request an export review.</p>
          ) : record.reviewExport === choice && review ? (
            <section>
              <h3>Terminal-selected destination</h3>
              <p>
                Check the exact recipient fingerprint, filename and encrypted size in the terminal.
                Only approve after independent verification. The recipient can keep a copy
                indefinitely. This does not send it.
              </p>
              <button type="button" className="jump" onClick={() => review(choice)}>
                Request encrypted export review
              </button>
            </section>
          ) : (
            <p>
              {record.reviewExport
                ? 'The terminal selected another export mode.'
                : 'This session has no export destination.'}{' '}
              A fresh terminal selection is required.
            </p>
          ))}
        {!blocked && (
          <>
            {record.reviewExport !== choice && (
              <button
                type="button"
                className="jump"
                aria-expanded={guide}
                onClick={() => reveal(!guide)}
              >
                {guide ? 'Hide terminal steps' : 'Review terminal steps'}
              </button>
            )}
            {guide && record.reviewExport !== choice && (
              <>
                <Custody incoming={false} />
                <h3>Producer terminal · plan only</h3>
                <p>
                  Match the intended capture to this attempt in the terminal. Use a new filename in
                  the library owner’s protected exchange directory.
                </p>
                <code>
                  freezeci exchange {archive ? 'export' : 'report'} CAPTURE --
                  {archive ? 'mode' : 'kind'} {choice} --recipient PUBLIC_KEY --file
                  handoff.freezeci
                </code>
                <p>
                  Check included fields, exact bytes, destination and fingerprint. Only then repeat
                  with <code>--apply</code> for a separate decision. Keep the encrypted output under
                  local custody until separately retired. No automatic delivery or recall.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </details>
  );
}
