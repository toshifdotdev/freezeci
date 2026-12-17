# Project history in the local dashboard

On a prepared synthetic host, add `--project-history` to the usual `freezeci ui --project checkout --capture UUID` invocation only to allow read-only history for that enrolled project. Reservation uses its own anchor. Every paired tab on this foreground listener gets this permission. Stop the listener to withdraw it for all tabs. Omitting the option retains the original single-capture boundary. Private project history is unavailable by default.

This opt-in does not authorize execution, evidence retrieval, cross-project reads or pinning another capture. Every change to a pin still needs a separate exact terminal decision. There is no durable permission or index migration. Existing setups do not need a new lock or a library rewrite. Update the matched CLI and companion together.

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
