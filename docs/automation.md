# Protected local automation

[CLI](cli.md) · [SDK](sdk.md) · [Trust and recovery](library.md)

Use only the trusted local owner on a protected host. An owner with arbitrary process access can act as the owner. This is not a sandbox against a compromised host or rollback of the entire library and its protected state. Signed local row history detects individual substitutions. There is no remote witness.

## Reviewed handoff

1. Select the exact library and provider, checked-out commit, project and target. Use an owner-only runtime directory outside any repository. Generate a fresh lowercase UUIDv4. A preview such as `freezeci restore CAPTURE_ID --mode database --request-id REQUEST_ID --dry-run --json` returns a `freezeci.local/1` response. Store the complete preview or its `data` in an exclusively created, owner-readable regular file. Do not put the plan in logs or source control.
2. Verify the exact effects independently. The signed `freezeci.local-plan/1` envelope binds action, ID, principal, library head, machine, project, scope, original selection, generation, time and reviewed details. Compare the expected digest from a protected review channel. A later process may use `freezeci operation apply --plan-file FILE --approve-plan DIGEST --apply` with fresh terminal consent. Supplying only the digest never authorizes execution.
3. For restricted automation, the operator or provider must first prepare a unique 32-byte cryptographically random secret in a private protected handle. Pass the already open regular file as **descriptor 5** at offset zero. It must be owned by the current UID with no group or other access and no extra hard links. An unlinked handle is acceptable. Never put the value in a shell variable, argument, configuration, stdin or history. Keep it separate from the library unlock key on descriptor 3 and any recovery input on descriptor 4.
4. With that handle open, review `freezeci automation enroll --plan-file FILE --apply` in a terminal. Confirm one exact plan. Retain the grant ID and protected handle separately. Only `capture run`, `ci run` and `restore` are eligible. A full restore and database-only restore have distinct approvals. The deadline is five minutes from plan creation, including review and enrollment. A grant never extends it.
5. Supply the same protected bytes again from offset zero in a fresh process. Use the command below with exact public references and the original protected plan supplied via a private pipe. Substitute the reviewed project name for checkout where appropriate. Use `--plan-file FILE` instead of `--plan-stdin` for private files. Standard input is consumed only for explicit plan transport. The limit is 256 KiB with a five-second streaming deadline. Duplicate keys, modified content and mismatched IDs are rejected.

```sh
freezeci operation apply --non-interactive --apply --json \
  --profile checkout --request-id REQUEST_ID --grant GRANT_ID \
  --approve-plan DIGEST --plan-stdin
```

A trusted Node host can call `automation.enroll(plan, {confirm})` and `operations.execute(plan, {grant, requestId: plan.id})` with the same handle protections. `automation revoke ID --apply` withdraws an active grant. Enrollment, cancellation, destructive changes, trust administration, key recovery, promotion, live environment inspection and expanded permissions require separate owner decisions. Never use a blanket approval callback or log an envelope.

## Receipts and interruption

Revalidation reconstructs the authoritative selection, compares its digest, checks current trust, ownership, policy, lifetime and resource constraints, and reserves the operation before any business effect. A transaction consumes the one-use grant with the request. A lost output pipe, failed execution or interrupted process never makes the grant reusable. Inspect `operation show REQUEST_ID` and `env list`. Use `operation recover REQUEST_ID` to preview exact owned cleanup or storage reconciliation when supported. Review effects again before `--apply`. A missing terminal receipt is an unknown outcome. Recovery has its own receipt and never rewrites the original. Remove private plan and handle files according to the provider's retention policy. The local activity index is bounded to 4,096 records.

## Output contract

`--json` writes one terminal response. `--events` is mutually exclusive and writes newline-delimited `freezeci.progress/1` notices. Human progress and reviews go to stderr. Preview and rejection streams have separate stream IDs. Durable execution uses the operation ID as stream ID. Sequence starts at one and increases by one. The final notice carries a full result. Watch replays the recorded stream with signed per-event cursors. If a snapshot ends without a terminal operation event, a separate watch response closes the read. This does not establish completion of the watched operation. `--follow` stops after five minutes or an unknown outcome. Resume from the last processed cursor, keeping the matching sequence. Cursors expire after five minutes and bind scope and position. Refresh on expiry or drift.

The following examples illustrate the format. They are not run evidence.

```json
{
  "schema": "freezeci.progress/1",
  "stream": "f8ee6730-8da2-4687-9722-2809ce453aca",
  "operation": "f8ee6730-8da2-4687-9722-2809ce453aca",
  "sequence": 1,
  "elapsedMs": 0,
  "stage": "authorized",
  "terminal": false,
  "result": null
}
```

```json
{
  "schema": "freezeci.local/1",
  "command": "operation list",
  "requestId": "4def85e1-6b71-474b-b403-f861aa3d009e",
  "ok": true,
  "status": "ok",
  "exit": 0,
  "problem": null,
  "replayed": false,
  "data": { "items": [], "total": 0, "next": null }
}
```

Branch on schema, status, problem code and reason. Standalone exits are 0 for success, 2 for usage or unsupported configuration, 3 for authorization, 4 for missing evidence or capacity, 5 for runtime or uncertain completion, 6 for conflicts and 130 for interruption. Wrappers preserve the observed child exit, including nonzero test failures and zero with partial capture. A child signal is reported explicitly and mapped to 128 plus its number. An unknown child outcome uses 5. Never infer a test result from a capture diagnostic.
