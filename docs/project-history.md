# Project history in the local dashboard

On a prepared synthetic host, add `--project-history` to the usual `freezeci ui --project checkout --capture UUID` invocation only to allow read-only history for that enrolled project. Reservation uses its own anchor. Every paired tab on this foreground listener gets this permission. Stop the listener to withdraw it for all tabs. Omitting the option retains the original single-capture boundary. Private project history is unavailable by default.

This opt-in does not authorize execution, evidence retrieval, cross-project reads or pinning another capture. Every change to a pin still needs a separate exact terminal decision. There is no durable permission or index migration. Existing setups do not need a new lock or a library rewrite. Update the matched CLI and companion together.

## Working copies

Add `--working-copies` alongside `--project-history` to show **Environments** for the one terminal-selected capture. This opt-in is separate from project-wide counts. It exposes up to 20 active copy receipts, ordered by last activity. Copy numbers are display positions. Only the current tab can use its handles, and a new generation or revision invalidates the selection.

Inspect shows recorded restore mode, edit count, last verification and possible recovery needs. The dashboard does not contact Docker or PostgreSQL for these records. Recheck before using a copy. Enabling this list cannot authorize a query or a change.

Pairing a history-enabled project opens Overview when the capture is ready or pinned. A cold visit to `/investigation/` or `/evidence/` requires a new pairing and fresh selection. Private identifiers and criteria never travel in the address.

## Search

`POST /local/v1/investigations/search` uses the same signed, single-use requests as preferences. Send the current scope header and strict InvestigationSearch body. Use null for unused filters. Exact repository and run identifiers, branch, revision, pull request, test, status, trust, completeness, availability, pin state and retention may be combined with inclusive UTC millisecond bounds. Never put private filters in URLs. Return at most 50 results, newest signed creation time first with capture identity as the stable tie breaker. Unverified rows use the local recording time and omit untrusted fields. Each attempt has its own row even after a passing retry.

A trust result describes only the signed manifest and its authenticated library bindings. Availability describes selection and presence of the expected encrypted files at the observation time. Neither is a successful integrity check of every component. Full verification and restore continue to authenticate every required byte. An unavailable payload cannot rewrite a recorded outcome.

The host uses a disposable, per-session index with encrypted records and keyed equality tags. Ordering keys stay in private process memory. No plaintext search file or new credentials. Each opaque continuation is valid for up to five minutes, tied to the same library, project, trust and authorization epoch, authenticated head, observed inventory, filter and limit. Old continuations can expire earlier under bounded eviction or retention changes. Restart at the first page on conflict. Recheck availability within 15 seconds. Opaque attempt handles confer no authority and expire with the session or scope change.

## Inspect an attempt

When project history is enabled, choose **Investigations** in the paired workspace. Start with failed attempts or clear that filter. Find accepts one label or ID fragment and matches tests, repositories, PR numbers, branches, commits and runs without regard to case. Structured filters are exact. Group by PR groups this page by repository and PR only. Select a row for a quick preview, then open the investigation. A passing retry is displayed separately only when the signed metadata links the captures. An unknown or ambiguous relationship never proves that no retry ran.

The API resolves the selected handle through `GET /local/v1/investigations/{id}` and `GET /local/v1/captures/{id}/components`. An item handle selects `GET /local/v1/components/{id}`. All three reads require the same session, project scope and current revision. Handles are short-lived, bounded and specific to the issuing tab. Restart the search if they expire. Each request checks the signed manifest again. Recorded outcome, cleanup order, current presence and retention are separate observations. An import omission differs from a failed capture, an excluded component or a missing file. This metadata view grants no access to payload bytes or working copies.

## Starting without a capture

Run `freezeci ui` from a trusted foreground terminal and pair a fresh tab. This starts a separate setup session that can inspect the two built-in sample definitions. It cannot access a library, write preferences, pin a capture or start an operation. To review the current project, use `freezeci ui --root .` in its directory. A safe relative directory may also be selected at launch. Every paired tab can request that selected project's public aliases and redacted settings. Stop and restart to select another root.

The service reads only bounded package, Compose and FreezeCI declarations on request. It never evaluates package scripts, connects to a database or accepts a browser path. Choosing a source issues a temporary, tab-specific handle. **Verify declarations** reads the source again and rejects changed inputs. The policy view marks each displayed setting as a project declaration or built-in default. An explicit value still belongs to the project when it equals a default. Only the mock count is shown. Host, command and execution restrictions can further narrow the policy. A static match confirms neither runtime isolation nor the ability to capture. Follow the [terminal setup procedure](configuration.md) to review any changes. Archive adoption still requires the existing terminal workflow. Stop the setup session and select an approved capture to open its paired workspace.

## Recent project activity

With project history enabled, Overview also shows up to four recently failed attempts and up to three pinned attempts from that project. Choose a failure to preview its related result and capture layers. Escape returns to the row. Open the investigation to inspect the component list. Select a layer to focus its metadata. The diagram distinguishes a component present by size from one missing, excluded by policy, omitted from transfer or unavailable after a failed capture. It never verifies contents, downloads an item or starts a restore.

Overview with project history and Investigations both limit the command drawer to navigation. In Investigations, **Review pin in terminal** appears only on an eligible unpinned attempt matching the capture selected at launch. The request includes a tab-specific attempt handle. The host checks that it maps to the same immutable target before asking for terminal approval. Only eligible verified local originals can be selected at launch. Imported and unverified attempts cannot become pin targets. A different eligible local attempt requires a new terminal session. Selecting a different attempt cannot retarget a pin.

## Machine summary

Optionally add `--machine-summary` alongside `--project-history` to let paired tabs see free space rounded down to MiB on the library volume and working copy counts from this project's retained records. The switch is off by default and has no effect on existing launches. Only Overview requests these observations. A failed space check reports unknown, never zero. The running count describes last recorded state. It does not query Docker or assert that a copy is available now. Refresh before relying on an old result.

Use **Find other attempts** in an investigation preview to replace current criteria with the exact revision or repository and pull request. These shortcuts include passing outcomes. PR search requires a recorded repository identifier. Related results never establish retry lineage without an explicit signed relationship.

## Saved views and collections

Add `--organize` to a project-history invocation to let paired tabs read private saved filters and collections. Leave it off for read-only browsing without that data. Each change requires a matching reference in the foreground terminal and a separate submit in Activity. Verify the operation, name, criteria or resolved capture, project and revision there. A stale revision requires a fresh selection and review. After a lost response check the original operation, never repeat an uncertain write.

A view stores applied criteria, without pagination or membership. A collection groups attempts by identity without pinning, duplicating or altering originals. Open a collection before removing an attempt. Its last removal deletes the empty collection. Only available attempts appear in results, so recorded membership can exceed visible results. Use up to twelve names of each kind and fifty members per collection. Do not use secrets in names or search terms.

Signed local operation receipts contain encrypted changes scoped to the project, library and local actor. Deletion removes the item from the active list. It does not erase the audit trail. Losing key access or restoring an older library can affect these records. Keep the library, keys and dashboard private.

## Reading an investigation

Open a result and choose **Evidence**. The inspector starts with signed metadata. Select a field and switch to JSON to find its value in the same limited projection. Properties separates signature status from file presence and size. The displayed hash is the recorded digest. This view never opens the payload or verifies its bytes.

Use Layers or the grouped list. Arrow keys move between sources. Enter opens the selected one. On wider displays, drag the separator or use Left and Right to resize and Enter to reset. Focus reader moves through components, run records and omissions. Escape returns to the split view or the narrow inventory.

Bookmark a component or timeline event to revisit it while this investigation stays open. Reopening checks the original selection again. Leaving the investigation or losing access clears these temporary bookmarks. Attempts compares explicitly linked records only. A later success cannot explain the earlier failure.

## Review one database record

Add `--working-copies --review-facts` to a paired `--project-history` launch to allow read requests for its selected synthetic capture. In **Environments**, inspect a running, verified, unchanged copy. **Review database read** asks the terminal about the exact copy, generation, revision, columns and recipient. Compare the reference before approving. Submit that approved read in Operations.

The host verifies live services, including the app on a full copy, and reads all approved synthetic tables locally. Only one projected row reaches the requesting tab. Checkout exposes order status and cents. Reservation exposes SKU and available units. The result is a point-in-time observation. It does not establish what caused a failure. Neither raw keys nor cursors are delivered. Use **View approved record** once in that tab within a minute of the read and before the approval expires. The display clears after a minute, on leaving the record or on losing the session. Receipts omit values. If interrupted, check the existing operation before considering another review. A fresh review is always required for another read.

## Review a new environment

With `--project-history --working-copies --review-restore`, the terminal allows the paired browser to request local restore preflight for the selected capture. This includes local authentication and decryption, Docker readiness checks and capacity checks. No original bytes are returned to the browser.

Open that investigation, select **Review restore** and choose either the application with its database or the database alone. A full restore runs the authenticated application image. Both modes retain a dedicated plaintext database volume on this machine. Use only a trusted local Docker daemon and protected storage.

Check the source, destination, services, retention and reference in the terminal. Each new copy requires a separate decision and an explicit submission. Cancellation needs a separate terminal decision while queued or while the importer still accepts interruption. A successful cancellation request is not proof of rollback. Verify the original receipt and resulting resources. Closing the tab is not cancellation. If updates stop, check Operations and the latest working copy receipts before doing anything else. Never resubmit an uncertain restore. Removing or recovering a copy requires its own review.

## Manage a working copy

Add `--manage-copies` to `--project-history --working-copies` to enable management previews. The eligible actions depend on signed copy state. The host repeats ownership, generation, revision and runtime checks. The terminal can decline any action. Stopping retains the database volume and loses active connections. Restart by reviewing a stop and then a separate resume. Idle checks require a configured interval and a fresh connection check.

Review removal only after stopping the copy. Recovery may discard incomplete working data, so compare the exact terminal effect. Neither action edits the saved capture. If a receipt is missing, trust only verified reconciliation against the same operation, copy and plan. Never repeat an uncertain operation.

### Resume an interrupted investigation

Open a local event from Investigation activity, Logs, Test runner or Diagnostics to read that operation. **Check this operation** requests its latest state. **Check original operation** follows a cancellation or reconciliation back to its subject. A pending outcome blocks new requests until a protected read succeeds. Check the paired terminal if the record stays unavailable.

For an interrupted restore, keep both `--review-restore` and `--manage-copies` enabled alongside the history and copy flags. Check the original record first. If the exact generation needs repair, review **Recover** in Environments. Confirm the predecessor and proposed volume action in the terminal. If a repair is interrupted, inspect its own record first. Reconcile the latest confirmed outcome, then recheck the original. A retained volume can be stopped and still need verification. A conflicting owner, different generation or unrelated hold requires investigation.

Returning from Activity can reopen the last tool with its panel arrangement within the same pairing epoch. A changed copy, generation or revision requires a fresh selection. One-use results and edit drafts are never restored from history. Closing an interrupted read records no result and grants no new access.

## Checkpoint history and duplication

Add `--review-checkpoints` to `--project-history --working-copies` to show the last 20 checkpoint labels, sizes, parent links and dependency counts for the selected capture. Keep labels nonsensitive. Use **Environments → Checkpoints** even when the original copy has been removed. The list reflects recorded metadata. Use a separate verification request to authenticate the saved bytes.

Duplicate starts a separate working copy from the selected running generation. Branch and restore start separate copies from saved state. Reset replaces a generation in place. Select either a safety checkpoint or explicit discard and review the exact target, changes at risk and resources in the terminal. Memory, connections and uncommitted changes are excluded. A safety checkpoint may remain after a failed reset. Deletion is blocked while dependents exist. Every operation requires its own approval. For an unconfirmed switch, stop and inspect the original operation, working generations and residual resources from the terminal. Never replay a reset to resolve an uncertain result.

## Workbench

Open Workbench from an enrolled copy or the local workspace. Select a working copy to inspect its recorded state alongside the paired attempt. Switching layouts or opening panels never runs code. Checkpoint comparison requires two different saved states and one terminal decision. The host compares both authenticated snapshots by stable keys. By default only table counts and change totals are available once to the requesting tab. The signed operation history excludes the row data.

### Database Explorer

Add `--review-database` to `--project-history --working-copies` for read requests in Workbench → Database. The sample schema lists only permitted fields. Compose a query in the visual builder or enter a single SELECT with explicit fields, an optional equality filter on one of them, ORDER BY stable_key ASC or DESC and LIMIT 1–20. The editor converts this to a typed request in memory. SQL text never reaches PostgreSQL. The host checks live services and snapshots the approved sample relations locally, up to 101 rows per relation. Review the exact selection in the terminal. Open the resulting page once from its receipt within a minute. A continuation needs another decision. Page contents and native cursors stay out of activity history.

With `--review-checkpoints` and `--review-database`, choose a table and page in the checkpoint comparison review to request up to 20 matched pairs or differences alongside totals. The terminal lists the projected columns. Incompatible snapshots cannot establish row identity. The app never pairs rows by their position or a shortened digest.

Add `--edit-database` only for a temporary change in the enrolled synthetic working copy. Save a safety checkpoint first if you need to return to this state. Review the expected and replacement values, generation, revision and effect in the terminal. The approval window is at most 60 seconds including queue and lock wait. A transaction attempt advances the revision and clears verification even on rollback. If the result is unclear, reopen the same copy. Use ticket recovery for a pending transaction and reconcile the original activity after the signed outcome is available. Never submit the edit again to recover a missing acknowledgement.

Add `--review-application` to `--project-history --working-copies` for the Application panel. Each runtime check, fixed entry-file verification, passive Chromium readiness check, offline retry build and generation replacement needs a fresh plan. Only running full copies without unresolved changes to ownership are eligible. Review the source, destination and retained image in the terminal. Preparing the fixed synthetic variant never installs it into a running copy. Replacement keeps committed rows but retires the previous volume and connections after verification. No customer application document, interactive browser session or unrestricted command input is available.

### Panel controls and related records

Lock the current copy in Workbench to prevent accidental selection changes. A replacement generation or expired handle requires a current selection. Layout templates retain only tools, panel choices, proportions and shortcuts in this paired session. Discard a temporary edit before switching views. If the copy changes or authorization expires, the draft clears.

For reservation, include SKU in an inventory or reservations page to review a related lookup. This starts a separate filtered query with its own approval. The server checks the target revision and permitted fields again. No hidden key is carried into another query.

### Logs and experiments

With working copy access and `--review-application`, add `--review-logs` for a single reviewed service check projection. Trace playback and raw application logs are excluded. Add `--review-runs` for one headless test at a time, a separate history request and linked findings. Each decision applies to one operation. A completed experiment can report a failed browser test. Check the browser exit, classification and cleanup separately.

For a controlled comparison, alternate captured and clean starts twice on the same unmodified generation. The service checks all four signed observations and their operation receipts. A consistent clean pass supports the specific prediction that the failure depends on the starting data in these runs. A matching failure on both clean starts contradicts it. An incomplete pair, different build, unresolved operation or mixed result cannot support either decision. The owner reviews the exact comparison in the terminal. This does not establish a general cause. Reruns never test edits to the working database.

## Local archive review

An original synthetic capture can be reviewed for local export. The terminal selects one exact project, capture, archive mode, public recipient and unused filename when opening the listener. Start from the normal paired history command and supply all three options together.

```text
--export-mode database-only --export-recipient PUBLIC_KEY --export-file handoff.freezeci
```

Use `full` only when the recipient should also receive application image bytes. Every paired tab may request a review of the fixed selection. In the original investigation, expand Review local export. Independently check the recipient fingerprint and compare the confirmation reference, included components, omissions, destination and encrypted size in the trusted terminal before deciding. The browser cannot supply a file path or key. One approval permits only the named local output. Published files cannot be recalled. Delivery and recipient decryption are separate steps.

On the recipient side, follow Import a local archive from setup. The recipient terminal owns trust enrollment, verification and adoption. Review the action before approving. An existing archive can yield a duplicate receipt or supplement an earlier database-only adoption. No automatic launch or restoration follows. If a transfer is interrupted, check `freezeci storage health` and review `freezeci storage recover OPERATION` before deciding on any repair. Never retry an uncertain write.

For a lost export receipt, start the dashboard with the same capture, destination, mode and public recipient. Reconciliation checks the signed journal after the original process exits. Only a recorded publication or a confirmed abort can close a started request. A missing file alone cannot establish either result. The terminal reviews the disposition without repeating the export. A publication record does not guarantee that the file is still present.

## Hand back to the terminal

The following commands are typed in the foreground pairing terminal. They close every paired tab. Neither a tab nor an archive can choose a command.

- In bare `freezeci ui` setup, `review import handoff.freezeci` inspects a protected file in the default library. Replace the example with a simple filename. For a different library, use the standalone CLI with its explicit home.
- With `--project-history --storage-summary`, `review cleanup` previews a retention sweep for the capture and library selected at startup. Pins, unresolved operations, remaining references and unknown custody must be resolved first.
- With the same storage option, Limits and location builds a `review limits` command for capacity and free reserve in bytes, review days and warning and critical percentages. This changes no retention dates on existing captures. No limit change approves deletion.

The default is preview only. To request the ordinary CLI approval prompt, append `--apply` to the terminal command during pairing. A clean shutdown and a fresh native plan are required. Check the new digest, scope and effects before typing the exact confirmation. Keep the operation receipt for reconciliation. Reopen and pair again to inspect retained records, choosing an existing original if the old one was retired.

## Health and settings

Add `--storage-summary` to enable library totals and dependency checks for the paired capture. Review eligibility separately from physical space reclaimed. Deletion still requires a fresh terminal decision. Diagnostics shows a temporary local health snapshot and selected report fields. A report preview writes no file.

For an encrypted support summary, choose `--export-mode support` with a dedicated public recipient and unused file name. This mode cannot export an evidence archive. In Diagnostics, select the counters, preview them and use the displayed reference in the paired terminal within one minute. The terminal closes pairing and checks the original signed selection. Confirm the recipient fingerprint independently. Require a fresh review if the library changes or the preview expires. Only selected non-null aggregate fields and the signed report envelope leave library custody in the local encrypted file. Counts describe the check time. No delivery, restoration rights, browser download or automatic deletion follow.

To review one synthetic database value, combine `--review-database` and its prerequisites with `--export-mode field`, a public recipient and an unused filename. Select a single non-key field and a row limit of one. The read and the optional export require separate approvals. The terminal may retain this observation for one minute for the separate review. The report contains the table name, field name and approved value, with no filter, cursor, identifier or adjacent fields. Clipboard access stays disabled. A sealed file remains in protected local storage until its owner manages it.

In Settings, Security shows the paired tab count and expiry times. Use End session for this tab or `revoke all` in the paired terminal for every tab. Desktop notifications are optional, generic and off by default. Appearance can preview an FC1 display code containing only saved theme, density, text size and motion. Validate changes and explicitly save to apply them.
