# Project history in the local dashboard

On a prepared synthetic host, add `--project-history` to the usual `freezeci ui --project checkout --capture UUID` invocation only to allow read-only history for that enrolled project. Reservation uses its own anchor. Every paired tab on this foreground listener gets this permission. Stop the listener to withdraw it for all tabs. Omitting the option retains the original single-capture boundary. Private project history is unavailable by default.

This opt-in does not authorize execution, evidence retrieval, cross-project reads or pinning another capture. Every change to a pin still needs a separate exact terminal decision. There is no durable permission or index migration. Existing setups do not need a new lock or a library rewrite. Update the matched CLI and companion together.

## Search

`POST /local/v1/investigations/search` uses the same signed, single-use requests as preferences. Send the current scope header and strict InvestigationSearch body. Use null for unused filters. Exact repository and run identifiers, branch, revision, pull request, test, status, trust, completeness, availability, pin state and retention may be combined with inclusive UTC millisecond bounds. Never put private filters in URLs. Return at most 50 results, newest signed creation time first with capture identity as the stable tie breaker. Unverified rows use the local recording time and omit untrusted fields. Each attempt has its own row even after a passing retry.

A trust result describes only the signed manifest and its authenticated library bindings. Availability describes selection and presence of the expected encrypted files at the observation time. Neither is a successful integrity check of every component. Full verification and restore continue to authenticate every required byte. An unavailable payload cannot rewrite a recorded outcome.

The host uses a disposable, per-session index with encrypted records and keyed equality tags. Ordering keys stay in private process memory. No plaintext search file or new credentials. Each opaque continuation is valid for up to five minutes, tied to the same library, project, trust and authorization epoch, authenticated head, observed inventory, filter and limit. Old continuations can expire earlier under bounded eviction or retention changes. Restart at the first page on conflict. Recheck availability within 15 seconds. Opaque attempt handles confer no authority and expire with the session or scope change.
