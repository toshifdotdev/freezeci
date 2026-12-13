# Restore an approved Playwright sample

Use [capture](capture.md) to generate a signed checkout or reservation failure. Keep the [library](library.md) and its independent unlock method available. This surface is experimental. Use a private, single-operator Linux amd64 host, trusted local Docker 28+ with containerd image storage, the Compose plugin, the exact preinstalled [PostgreSQL base](../packages/storage-local/src/capture/archive.ts) and the built toolkit. No account, network download, application source or browser is required during restore. The hosted verification installs its prerequisites in advance.

**Security boundary.** Use only the two trusted synthetic profiles. A local Docker administrator, a compromised kernel, a process with the operator's authority or a compromised toolkit can access the environment. Use encrypted host storage. Original records remain encrypted. A running or stopped database has a dedicated **plaintext** Docker volume. Docker may retain the verified untagged application image and shared layers after copy removal. Keep the entire machine private. There is no public port, automatic upload, arbitrary SQL interface or open web proxy.

## Select and authorize

In the examples, replace uppercase placeholders. Use the evidence home outside the repository and its original provider. The examples use Linux Secret Service. For a configured protected-file or headless library use the existing [protected input procedure](library.md). Never put key bytes on the command line.

```sh
pnpm freezeci restore CAPTURE full HOME secret-service
pnpm freezeci restore CAPTURE full HOME secret-service --idle-minutes 30 --apply
pnpm freezeci environment status HOME secret-service --json
pnpm freezeci environment inspect COPY 1 HOME secret-service --apply
pnpm freezeci environment stop COPY 1 HOME secret-service --apply
pnpm freezeci environment resume COPY 1 HOME secret-service --apply
pnpm freezeci environment remove COPY 1 HOME secret-service --apply
```

A dry run reads evidence, history, capacity and local Docker metadata. It cannot start a service. Each `--apply` creates a new plan and presents it for review in the terminal. Check the selected attempt, mode, signer and producer, services, storage, machine, exact copy and generation, effect, warnings and expiry. Type the displayed action and copy ID separated by one space. A changed library, machine, plan, operation or expired consent requires fresh review. One operation can consume each in-memory plan. JSON output and redirected input cannot authorize a CLI change. Keep identity-bearing previews and receipts private.

- `full` requires every declared service and verified archived application. It never falls back to database-only.
- `pnpm freezeci restore CAPTURE database-only HOME secret-service --apply` starts only the database. An intentional image omission is eligible with a complete approved database recipe and proven timing. Every included component must still authenticate. Missing traces produce a warning. In both modes manual snapshots, generated storage fixtures, old M0 bundles, unsupported profiles, unproved timing, unsafe graphs, altered contents and revoked trust are ineligible. Use the read-only library tools for safe metadata.
- `status` reports the last signed state and always marks current readiness false. `inspect` needs separate consent to run bounded read-only checks. It returns verification fields, never rows, credentials or a browser address. `ready` on a successful operation only describes that verification instant. A restored state does not predict a rerun. No test or write route is invoked.
- `promote` is a separate decision on the exact verified full failed sample. Review its capture, project, policy and generation. A successful comparison, incomplete sample, changed profile or failed recheck cannot promote. It grants no standing execution rights.
- A stop preserves the volume. Resume verifies the current evidence, daemon, exact resources, namespace, data and schema, refreshes the runtime password and repeats readiness checks. Never start a stopped container by hand.
- Idle shutdown defaults off. Set 1–1440 minutes when restoring, then run `pnpm freezeci environment watch COPY 1 HOME secret-service --apply` in a foreground terminal. The watcher prompts at expiry. `idle-stop` runs one due check. Active operations, fresh activity and busy database clients fence shutdown. No background service is installed.
- A failed fresh restore attempts bounded removal of its own unpublished resources. An interrupted existing copy requires review. Use `environment status`, then `pnpm freezeci environment recover COPY 1 HOME secret-service`. Check whether it would finish a discard or stop and preserve the volume. Add `--apply` after review. A committed removal is terminal. Contradictions, an unsealed allocation, lost ownership records or absent trust can require manual reconciliation. Preserve the host and history for review. Never prune by prefix or recreate names as proof.
- An unfinished or degraded result cannot authorize use. Check library health, repair catalog drift through its separate review path, then inspect the signed state before retrying. Each new restore creates a new independent copy. Never confuse an intentional second restore with retrying an old consent.

## SDK

```ts
import { environments, type Approval } from '@freezeci/local';

export async function restore(
  home: string,
  capture: string,
  approve: Approval,
  signal: AbortSignal,
) {
  const api = environments({ home, provider: 'secret-service' });
  try {
    const view = await api.preview({ action: 'restore', capture, mode: 'full' });
    if (view.result !== 'preview') return view;
    return await api.apply(view.plan, approve, signal);
  } finally {
    api.close();
  }
}
```

Use a trusted approval callback that displays the complete plan and checks actual user authority. Never default to acceptance. Use `api.status()` for history. Lifecycle previews take `{ action, copy, generation }`. The caller must distinguish blocked, failed, cancelled and degraded outcomes and verify the mode, complete receipt and readiness before presenting a live environment. Closing a client releases its pending plans and cached unlock material. It does not stop or remove a workspace.

## What verification covers

1. [Eligibility](../packages/storage-local/src/restore/eligibility.ts) checks the protected ledger, committed producer binding, signed manifest, every encrypted component, reviewed profile inputs, current tool and platform declarations, fixed service graph and capacity. Full and database-only reserve estimated peaks of 1 GiB and 512 MiB respectively for preflight, plus margins. Checks do not reserve physical space against other processes.
2. Verify the single untagged OCI archive, descriptor sizes, content digests, base layers, final bundle, platform and configuration. For full restore, verify the exact cached image or stream the authenticated archive to Docker and verify the resulting identity and layer chain. No rebuild or mutable tag fallback.
3. Allocate exact [resources](../packages/storage-local/src/restore/resources.ts) through the fixed local socket. Docker [none networking](https://docs.docker.com/engine/network/drivers/none/) gives the DB a loopback namespace. The approved app [shares only that namespace](https://docs.docker.com/engine/network/#container-networks). There is no host listener. A separate namespace per copy avoids port conflicts. Check peer membership, mounts, non-root identities, capability drops, resource limits and routes before import and after startup. Inspect via scoped Docker exec probes only.
4. In the empty isolated cluster verify actual PostgreSQL 17.11 utilities, locale and extensions. Inspect the authenticated custom dump with [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html). Never execute SQL emitted by a dump. Require the exact inventory and bounded synthetic row grammar. Create trusted tables, compare the source catalog fingerprint and import through a restricted temporary role using [COPY](https://www.postgresql.org/docs/17/sql-copy.html) inside a transaction. Verify constraints, ownership, grants and exact committed facts. The database role used by the restored application has read access only. Start the app after these checks, verify readiness, check facts again and reauthenticate the original.
5. Record signed operation history with individual timings, optional skips, checks, copy identity, disk usage and recovery state. The database-only receipt skips application startup and application smoke. Disk usage measures allocated database volume blocks. Shared images, original library bytes and daemon overhead remain separate.

See the [manual hosted verification](../.github/workflows/m1-5.yml) and [test boundary](../ci/README.md). The fresh-store rehearsal runs on the same machine. Cross-machine restoration and human debugging remain separate questions.
