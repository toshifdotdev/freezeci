# FreezeCI

[Frontend workspace and checks](ci/m183.md) describes the separate frozen installations and generated browser contract. Use `pnpm run setup:workspace` from the repository root when preparing both workspaces. Keep generated output and the sealed companion out of source control.

[M1.8.2 protected local pairing](docs/m1-8-2.md) is an unpublished synthetic qualification target. The optional companion can request a reviewed pin, cancellation or reconciliation for one eligible capture. The CLI retains foreground authority. The ordinary CLI and SDK remain usable separately.

[M1.8.1 static compatibility](docs/m1-8-1.md) is a data-free qualification target. Run its checks only on an authorized, disposable standard hosted runner. The test page cannot read an investigation, approve work or start a service.

[Local exchange and retention](docs/exchange.md) · [Developer CLI](docs/cli.md) · [Local TypeScript SDK](docs/sdk.md) · [Protected automation](docs/automation.md)

M1.6 and [M1.7 working-copy operations](docs/workspaces.md) are accepted within scope. M1.9-A covers private, same-host exchange between separate libraries. The [one-pair experiment](ci/m19b.md) is separate from ordinary offline use. Changes preview by default. Encrypted originals and plaintext PostgreSQL working volumes require protected private storage. `env stop` retains the volume. Review `env remove` to delete an exact working generation.

[Capture a synthetic failure](docs/capture.md) with Playwright, isolated PostgreSQL 17 and a pinned Compose application. M1.3 scopes this to two reviewed examples. Compare the signed original with a retry. [Restore the matching app and database](docs/restore.md) or explicitly select database-only mode. M1.5 creates private persistent copies on a trusted Linux Docker host. Review disk and cleanup implications first.

[Local evidence library](docs/library.md) covers M1.4 storage, trust, approval, recovery and generated-only verification.

[Start with one synthetic project](docs/getting-started.md) · [Configuration and editor guide](docs/configuration.md). M1.2 adds offline proposals, diagnostics and terminal-only configuration writes with private recovery. Setup never starts a live workload.

[Workspace and contracts](docs/m1-1.md) documents the M1.1 offline preview, inert plans, package boundaries and verification. The new CLI never invokes the historical engine. No packages have been published.

## Historical M0 · PR 184

The instructions below describe the isolated M0 harness. Use the recorded revision and lockfile for historical comparisons. No experiment is authorized by these instructions.

This local feasibility test saves the application build, a committed PostgreSQL snapshot and an approved browser trace from a failed checkout. The original runner is disposable. A passing retry cannot replace the first attempt. A restore verifies a new copy of the application and database. It does not rerun the test or establish why it failed.

The checkout uses order 184 from a fictional stationery shop. The first request leaves the receipt at **Payment pending**. A separate retry confirms its own order.

**Receiving a handoff?** Use the [receiver guide](docs/receiver.md). The [protocol](docs/protocol.md) contains the evaluator's answer key and measurement rules.

On the implementation machine, see the [Windows rehearsal notes](docs/windows.md) for the workspace-local toolchain.

**Contributing?** Use the [manual GitHub Actions workflow](ci/README.md) for Docker, integration and performance tests. The commands below describe the controlled fixture and are also used for approved independent evaluation.

[M0-B.1](ci/m0b.md) documents the separate, one-time encrypted cross-runner experiment. [M0-B.2](ci/m0b2.md) covers failure recovery. [M0-B.3](ci/m0b3.md) records the completed 20-pair series and all workflow references. [M0-C.1](ci/m0c1.md) records the restricted provider experiment, cleanup and limits of the AI rehearsal. The local CLI has no upload command.

## Prepare the synthetic source

Use Node 22.23.2, pnpm 10.34.10, Docker Engine 28+ with BuildKit and a compatible image store, Compose 2.24+, x64, and Linux containers. The target host is Linux AMD64. A Windows controller with Docker Desktop is a separate rehearsal. Only a trusted local daemon is allowed. Do not point Docker to a remote context. Keep the workspace private. Allow space for dependencies, the browser, Docker images and evidence. Use an isolated toolkit checkout and operating system account.

Run from the toolkit root. Install and pull only during setup. The rehearsal never installs a provider client, contacts a hosted FreezeCI service or uploads evidence.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm browser:install
docker pull --platform linux/amd64 node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5
docker pull --platform linux/amd64 postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
pnpm m0 doctor
pnpm m0 prepare --dry-run
pnpm m0 prepare --approve
```

On Linux install Chromium's system prerequisites separately on the intended host. A pinned browser installation only needs the headless shell. The build takes a reviewed two-file context consisting of the [Dockerfile](examples/checkout/Dockerfile) and compiled checkout. The source build hashes, effective image and platform are recorded. Preparation checks the exported archive once and signs a local receipt. Capture verifies the running image before the browser starts and the staged bytes against that receipt after the browser exits, then retains an independent copy. With no Git revision available, the recorded checkout is null. The first preparation creates an Ed25519 identity in `.m0/authority`. The engine checks for a private directory on Linux and a restricted ACL on Windows. Use a fresh path beneath a trusted parent. Existing overly broad permissions are refused. Protect `producer.key`. Only the public key and its independently confirmed fingerprint identify the producer for a receiver.

## Capture and open

Review [freezeci.yaml](freezeci.yaml) and the [hook](playwright/checkout.spec.ts). Only the embedded PR 184 synthetic fixture is eligible. No arbitrary connection strings, application images, customer datasets, secrets or nonlocal destinations are supported. The source inserts fixture rows only through the test checkout. There is one worker, one browser project and exactly one retry. A caller can exclude the trace before running. Capture, inspect, restore and cleanup are local after prerequisites.

```sh
pnpm m0 capture --dry-run
pnpm m0 capture --baseline --approve
pnpm m0 capture --approve
```

The baseline keeps ordinary Playwright tracing with the hook export disabled. The capture command reports each attempt and the original Playwright exit code. Look for the failed first attempt, its capture ID and a separate passed retry. If startup fails after reserving a project or the process is interrupted, the runner reports a null Playwright exit with the observed phase and cleanup outcome. The CLI exits 5 when there is no test exit to return. A passing test process alone cannot verify capture. Set `id` to the printed failed-attempt capture ID. Review the plan before starting a copy.

```sh
pnpm m0 inspect "$id"
pnpm m0 restore "$id" --dry-run
pnpm m0 restore "$id" --approve
```

Set `copy` to the verified project ID. Command output containing rows is for local inspection only. The foreground viewer prints a temporary private link. Close it with Ctrl+C. The services use a dedicated RAM-backed volume and private network. No Docker socket, host files or published ports are attached. Stopping the database loses the working copy.

```sh
pnpm m0 observe "$copy" --approve
pnpm m0 view "$copy" --approve
pnpm m0 cleanup "$copy" --dry-run
pnpm m0 cleanup "$copy" --approve
```

To receive a separate local handoff, use `pnpm m0 fetch <approved-directory> --trust-key <producer-public-key>` and supply that trusted key to inspect and restore. An untrusted `inspect --metadata-only` does not grant permission to execute. The default key is the local producer. Use `--home <private-directory>` to isolate local authorities and evidence. Use `--json` for structured output. `view` requires an interactive terminal. None of these commands uses a hosted account.

## What to keep

| Path under the chosen home      | Contents and retention                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `authority/`                    | Private signing key and public verification key. Never include this folder in a handoff.                                         |
| `build/`                        | Local signed preparation receipt. Rebuild and prepare after checkout or dependency changes.                                      |
| `runs/<run-id>/`                | Private scratch, Playwright output, staged attempts and summary. Never transfer this tree.                                       |
| `evidence/<capture-id>/`        | Signed immutable-by-convention original. Only the approved manifest, signature, app image, dump and permitted trace belong here. |
| `environments/` and `restores/` | Signed local ownership records and per-restore observations, separate from original evidence.                                    |
| `series/` and `faults/`         | Local controlled trials. A measured series has its own producer and receiver homes.                                              |

The machine owner controls local deletion. There is no automatic expiry or automatic remote copy. Verify the current digests even if a historical receipt says complete. A powered-off runner cannot recover unfinalized files. If a process is killed, inspect the local environment receipt and preview cleanup using its exact project ID. Never apply a global Docker prune. An editable database, detached local copy or rerun is never authoritative for the original.

## Checks and experiments

Use [GitHub Actions](ci/README.md) for the full suite. The following commands document the individual stages for review. On the development machine, limit checks to focused offline tests.

```sh
pnpm check
FREEZECI_M0_APPROVE=1 pnpm test:integration
pnpm faults --approve
pnpm proof --approve --pairs 1
pnpm proof --approve --pairs 20
pnpm review:proof --series "$experiment"
```

Run integration, fault and paired experiments sequentially on an idle host. Set `experiment` to the UUID printed at the beginning of a completed series. The read-only [review command](scripts/review-proof.ts) checks the run and restore receipts against individual measurements and recomputes the distributions. It verifies the signatures and hashes of both stored copies. The local timing and test reports remain operator-controlled measurements, independent of the signed capture. On PowerShell use `$env:FREEZECI_M0_APPROVE='1'` only for the approved integration invocation. `check` builds, type checks, lints, checks formatting and runs offline units and contracts. Docker exercises need the prepared synthetic fixture. The integration test launches the real checkout, opens an authenticated read-only receipt in Chromium at 320 pixels wide and modifies only the first restored database. It checks anonymous access, writes and the missing retry order. The fault suite accepts `--only <name>`. The [benchmark](scripts/proof.ts) creates a uniquely labelled experiment image, checks ownership and absence of tags and users, then removes only that experiment image before each first restore. It retains the shared base cache. The second restore uses the reloaded image. Reserve at least 4.6 GB on the evidence disk for 20 pairs in addition to installed tools and images.

Follow the [CI policy and dispatch guide](ci/README.md). Run integration and all long-running checks on GitHub Actions. Keep local checks lightweight. A single job cannot establish independent authorization, survival after runner loss or time saved by a human investigator.

## Failure semantics

| Exit            | Meaning                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| 0               | Command completed. For capture, inspect the separate capture status even on a green retry.                           |
| 2               | Invalid options, configuration or versioned contract.                                                                |
| 3               | Missing approval, untrusted signature, invalid scope or denied safety check.                                         |
| 4               | Missing, incomplete or corrupt evidence. A verified app and database can coexist with a missing optional trace.      |
| 5               | Prerequisite, startup, database, runtime or verification failure.                                                    |
| Playwright code | Capture returns the test process result once it has run. Faulted capture and finalization have independent receipts. |

On missing tools, run doctor and check the pinned versions. On a failed restore, read the first failed check, project ID and cleanup status. Reject unknown schemas. Use the original reader for `freezeci.m0/1` until a reviewed migration exists. Never repair evidence by editing a manifest or rebuilding from a different image.

## Source map

- [Contracts and policy](packages/contracts/src/) define the closed M0 schema and bounds.
- [Engine](packages/engine/src/) owns local identity, snapshot capture, Playwright finalization, evidence checks, isolation and restoration.
- [CLI](apps/cli/src/) controls approval and presents reports.
- [Example](examples/checkout/src/) uses Express routes, controllers and services with a simulated provider and PostgreSQL.
- [Playwright](playwright/) drives checkout. [Tests](tests/) cover policy, contracts, fixture behavior and live handoff.
