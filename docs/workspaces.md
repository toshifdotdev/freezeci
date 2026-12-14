# Investigate a synthetic failure

Use the [local CLI](cli.md) and [TypeScript client](sdk.md) with the reviewed checkout or reservation example. Start with [a verified restore](restore.md) on a trusted, private Linux host. The database working volume contains plaintext. It survives a stop and uses disk until removed. Keep the encrypted library, working host, terminal, editor and machine-readable responses private. Do not paste real data, identifiers or secrets into labels, command arguments or findings.

## Choose a copy and keep your changes

Use `freezeci env list` and `freezeci env resources`. Substitute actual identifiers for the uppercase arguments below. Commands requiring live access or a change show a plan by default. Add `--apply` for a fresh interactive decision. Check the exact target, generation, revision, image, scope and consequences. Type the displayed challenge only if it matches. The five-minute window, library revision and single-use checks still apply. A selection in an interactive terminal cannot grant execution. Press Ctrl+C to cancel. Plan again after any change.

```text
freezeci restore INVESTIGATION
freezeci env duplicate COPY
freezeci checkpoint create COPY --label before-trial
freezeci checkpoint list
freezeci checkpoint show CHECKPOINT
freezeci checkpoint verify CHECKPOINT
freezeci checkpoint branch CHECKPOINT
freezeci checkpoint restore CHECKPOINT
freezeci checkpoint compare CHECKPOINT --other SECOND
freezeci env compare COPY --other original
freezeci env compare COPY --other SECOND
freezeci env reset COPY --source CHECKPOINT --loss safety
freezeci env stop COPY
freezeci env resume COPY
```

A restore of an original, a duplicate of the current rows or either checkpoint creation path (`branch` and `restore`) produces an independent ID and writable volume. Immutable image layers can be shared. A reset instead keeps the ID, prepares a new physical generation and verifies it before switching. Original is the default source. Safety saves a checkpoint first. A refused or failed save stops the reset. Explicit `--loss discard` and the discard challenge abandon the old working state. Cancel to leave it untouched. Stop retains edits. Remove deletes the reviewed working volume.

The signed checkpoint binds encrypted logical rows, capture and schema digests, image references, source generation, revision, lineage and size. It omits process memory, caches, uncommitted data, external services, credentials and transaction witnesses. Authenticate the original and the checkpoint locally. Keep the original and required images available. The checkpoint contains no standalone replacement image. Branching requires the approved build to remain present. Remove descendants before `freezeci checkpoint remove CHECKPOINT`. Removal releases the logical payload. SQLite can retain allocated pages. The ledger retains provenance.

## Inspect before editing

```text
freezeci db schema COPY
freezeci db rows COPY --table orders --limit 5 --sort asc
freezeci db query COPY --table orders --filter status --equals pending
freezeci db edit COPY --change update --before 2400 --after 2402
freezeci db edit COPY --change insert --key 3 --after 40
freezeci db edit COPY --change delete --key 3 --before 40 --confirm delete-one
freezeci db history COPY
```

The reader uses fixed profile projections and one read-only snapshot. Choose a permitted table, an optional unmasked equality filter, ascending or descending stable key order and up to 20 rows. Repeat the same request with `--cursor` for the next page. Refresh after a change or expiry. Marker, reference, event ID and reference-link values are masked. Comparison aligns existing stable keys for the same supported source and reports at most 20 changed records per table. Independent captures with no safe alignment stay separate.

A one-time edit can update the original order amount in cents or the inventory quantity available. It can insert or delete a scratch row using key 3 through 99. Integer values range from 0 through 10000. Review the expected current value, proposed value and exact count of one. Deletion needs an additional confirmation. The application stays read-only. No arbitrary SQL, schema changes or primary record deletion are available.

An attempt advances the revision and invalidates prior checks before writing. A transaction witness records the outcome. On interruption, use `freezeci operation show REQUEST`, then `freezeci operation recover REQUEST`. Review `freezeci db reconcile COPY` for an unresolved transaction. It fences the ticket and compares facts without replaying the edit. Conflicting witnesses, ownership or contents require investigation. To clean an inactive generation check `freezeci env resources`, then preview `freezeci env reconcile ID` using that exact ID. Preserve the active volume and any uncertain resources. Never run global Docker cleanup.

## Explore the application and run the selected test

```text
freezeci app inspect COPY
freezeci app files COPY
freezeci app logs COPY
freezeci trace status COPY
freezeci app preview COPY
freezeci app interact COPY
freezeci app prepare COPY
freezeci app replace COPY --build BUILD
freezeci rerun COPY --from captured
freezeci rerun COPY --from clean
freezeci rerun compare COPY --run RUN
freezeci finding record COPY --observation different-outcome --hypothesis retry-variant --experiment RUN --counterevidence OTHER --review inconclusive
freezeci finding list COPY
```

Full mode is required for application work. Files returns a digest of the fixed entry point. Logs returns bounded check history. Raw daemon logs and trace viewing are disabled. Preview checks a synthetic readiness view. Interact permits a scripted submit on a temporary copy of current rows. Headless Chromium uses a fresh context, an isolated service and a bounded protocol. There is no general browser or HTTP proxy, headed session, debugger or personal profile.

Prepare selects the pinned offline retry variant in the reviewed source tree. Replacement requires a separate plan, the matching local build and a newly verified generation. No directory mount, registry tag or arbitrary source is accepted. Both reruns use the selected image and a new disposable volume. Captured uses the original signed database state, even after edits. Clean uses the profile seed with the consistency probe. Neither mode replays working edits. Resolve missing prerequisites explicitly.

A result can match the original failure signature, differ, pass, be inconclusive, be interrupted or be unable to run. Check child exit, original and experiment together. A matching symptom alone cannot establish deterministic reproduction. A later pass cannot prove causality. Record local observations, hypotheses, linked experiments, optional counterevidence and review status separately from the original. Use short lowercase labels and hyphens.

## SDK and migration

```ts
import { openLocal, unwrap, type Decision } from '@freezeci/sdk';

export async function previewSchema(target: string, decide: Decision, signal: AbortSignal) {
  const client = openLocal();
  try {
    const plan = unwrap(await client.study.plan({ command: 'db schema', target }));
    return await client.study.execute(plan, { decide, signal });
  } finally {
    client.close();
  }
}
```

Supply a trusted owner decision that displays and checks the entire plan. Use `study.checkpoints()` and `study.resources()` for local inventories. Use the same command strings and the exported `Study`, `Browse` and `Edit` schemas for typed plans. Review `problem`, `exit` and `data` together. A successful operation can observe a failed child. Use `onEvent` or the existing CLI events interface for progress. Treat live responses as private even when masked. Study operations do not accept automation grants.

Keep the original library, machine key and private provider. Stop old clients first. The new records are additive. Missing older mutation revisions begin at zero. Older tools need not recognize new signed events or stages. Do not downgrade a changed library, rewrite an original, migrate plaintext volumes manually or treat an old capture as implicitly eligible. The original checkout, integration and manifest must pass current checks. Capture a separate sample if inputs are unavailable.
