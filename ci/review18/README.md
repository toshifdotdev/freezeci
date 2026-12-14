# Offline review rehearsal

The dedicated manual workflow is a validation job. It has no upload, external
recipient, public preview, operator download, or local browser entrypoint.
A successful run is not a blind review, a distribution clearance, a human
accessibility check or an interactive owner walkthrough.

## Operator checks

- Independently review the complete tooling commit, workflow SHA-256, pins and
  sole parent on the public repository. Confirm exact main, owner and repository
  identities, no pending runs, hosted quota, storage and zero paid overages.
  Require specific owner authorization. Never dispatch from a fork or rerun.
- Supply that tooling revision and digest and explicitly enable validation.
  The job separately checks out the pinned source commit. Only the workflow
  and this directory may differ. No edits to the production application,
  contract, lock, historical profile or original qualification workflow.
- Use one fresh standard Ubuntu runner. Inspect every step including cleanup.
  A skipped or failed step, missing summary, changed checkout or unexpected
  artifact invalidates the rehearsal. Confirm the repository artifact and
  cache baselines independently after completion. Do not retry uncertain work.

## What is exercised

The validation driver stages enumerated tools in a fresh reserved directory.
The source identity goes into the build manifest independently of the actual
workflow SHA. A clean webpack export, immutable snapshot, restricted viewer,
Chromium and age round trip run in a loopback-only network namespace without
runner credentials. The driver checks the snapshot again at the end. Only
bounded diagnostic labels, tracked source coordinates and counts may leave
the private process log.

The viewer accepts exact routes from a memory snapshot only. It never serves
a version probe, API, control route, arbitrary path, notice or image packet.
The browser checks four viewports, responsive changes, themes, keyboard focus,
the native dialog, delayed loading and a one-shot unavailable lazy asset with
reload recovery. It captures ordered PNG states in memory. The fixed scene
count is a regression check. It does not establish timing, motion quality,
screen-reader behavior, manual zoom or complete state coverage.

The validator uses a disposable runner-only age recipient. It validates a
bounded framed packet against a separate in-process receipt, tests denials,
and removes the identity and temporary files. This is not an independent
custody proof. A receiver must get its trust anchors independently and
authenticate the entire envelope before exposing any bytes. The sidecar
inventory is incomplete for redistribution until embedded code, font license,
package notices and the final permitted asset list have been audited.

## Extension boundary

Keep new page scenes separate from transport. Map every affected page and
state, provide only neutral authorized synthetic views to two isolated fresh
reviewers per page, and seal both first impressions before revealing context.
Document the live contextual and personal checks separately. Never use
recorded frames to declare interaction verified. Any future release path
requires qualified isolation, integrity, lifecycle and distribution controls.
Stateful or protected screens require their own approved host and real service
checks. Do not add pairing, execution or credentials to this viewer.
