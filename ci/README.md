# Verification workflows

The [M1.8.2 manual gate](../.github/workflows/m1-8-2.yml) currently rehearses the optional companion graph only. Require the reviewed revision, workflow and projected lock digests, explicit approval, standard public runner and cost checks. The runner projects two importers onto a disposable checkout, compares exact bytes after resolution and frozen install, restores the original manifests and checks the old reader still rejects the candidate. No artifact, evidence, transfer, publication or capture authority follows.

The [M1.8.1 workflow](../.github/workflows/m1-8.yml) is for separately approved standard hosted verification only. See [qualification and holds](../docs/m1-8-1.md). The one-time lock resolver is retired. Stop before dispatch without an independently reviewed lock, exact reader decision, workflow SHA, cost check, scope and owner approval. No transfers, external caches, hosted capture provenance or delegated keys. A skipped job or partial result cannot qualify the candidate.

[M1.9-B](m19b.md) separates no-transfer rehearsal from a one-time protected checkout transfer. Its one-time live transfer authorization is consumed. No rerun or storage authority carries over.

[M1.9-A](../.github/workflows/m1-9a.yml) requires a manual owner dispatch, first attempt, reviewed main SHA, public repository and explicit approval. The live input runs [same-host library isolation](m19.sh) and the M1.7–M1.3 regression sequence. The fast gate alone does not qualify exchange. Use standard Ubuntu only. Do not upload evidence, including encrypted data. No cache, cloud access or package publication. The public log contains filtered labels, timings, byte counts and masked terminal excerpts only for the handoff. Never remove the same-host restriction without a separate decision.

The [M1.7 verification](../.github/workflows/m1-7.yml) replaces M1.6 for reviewed working-copy changes. Use the same explicit dispatch, published main revision and owner checks. The fast workspace and installed-consumer gate alone cannot qualify the live operations. Keep all database values, application outputs and private libraries on the disposable host.

Use [M1.6 workspace verification](../.github/workflows/m1-6.yml) with a reviewed main SHA, original owner dispatch and explicit approval. Standard hosted Ubuntu only. The default gate checks the workspace and nine offline tarballs. Acceptance also requires `live=true` on the exact approved revision. This adds the developer terminal, both synthetic profiles, SDK, protected one-use automation, cancellation, interruption and recovery, then the earlier live gates. Use isolated Secret Service sessions, pin the workflow origin and check cleanup. Expose only filtered synthetic terminal excerpts and sanitized counters. No artifacts, credentials, external transport or raw evidence. Verify job conclusions, individual steps and the empty artifact inventory independently.

For M1.5 use [workspace verification](../.github/workflows/m1-5.yml) on the reviewed public main SHA. Require a fresh owner dispatch and explicit approval. Read the [service boundary](../docs/restore.md). This runs the pinned build, browser capture, same-host fresh Docker store rehearsal, interruption, recovery and regression checks on disposable standard Ubuntu. Never run the daemon harness on a developer machine. Keep all credentials and evidence on the VM. Publish only sanitized results and counters. Verify all required steps and the empty Actions artifact list.

For M1.3 use [the manual sample workflow](../.github/workflows/m1-3.yml). Verify public repository, owner, full reviewed main SHA and the explicit approval before dispatch. Use a fresh attempt. The standard Ubuntu runner runs prior gates, both modes of the [sample host](../docs/capture.md), cumulative failure controls, separate concurrent homes, manual partials, interruption and paired timings. Docker image-store setup is confined to that runner. No external evidence, secrets, deployment or artifacts. Require the live step and the regression gates to pass. A pair covers one enabled and one disabled invocation, each with a separate failed attempt and passing retry.

For historical M1.4 use [library verification](../.github/workflows/m1-4.yml) on the approved main commit. It preserves prior checks, installs a disposable Linux credential service on standard Ubuntu, verifies generated fixtures and runs eight offline private package installations. No evidence upload or cloud permissions. Authorization applies only to manual verification of the reviewed revision. Use fresh disposable homes. See [storage and trust](../docs/library.md).

For historical M1.2 use [setup verification](../.github/workflows/m1-2.yml) on the exact reviewed main SHA. It includes all M1.1 checks, terminal interactions against disposable fixtures, directory and file failures, recovery and seven private package consumers. No cloud access or artifact upload.

For [M1.1](../docs/m1-1.md) use only [workspace verification](../.github/workflows/m1-1.yml). Review the full main SHA, confirm the public repository and owner, then select that revision and approve the manual check. It uses a single standard Ubuntu runner, a frozen install, strict build and tests, graph checks and a separate disposable offline consumer. No artifacts, transfer jobs, cloud identity, cache restoration or deployment. A skipped job is not verification. Use a new dispatch for a correction.

## Historical M0 proof

On 13 December 2026 the owner chose GitHub Actions for integration, browser, Docker, live fault, benchmark and other long-running checks. Keep local work to editing and quick focused checks. This keeps the development machine responsive and records Linux measurements separately from earlier Windows rehearsals.

For the separate cross-runner experiment see [M0-B.1](m0b.md). The single-runner rules below still apply to M0-A.

[M0-B.2](m0b2.md) records the protected failure controls. They are separate from both the single-host proof and the B.1 cross-runner experiment.

[M0-B.3](m0b3.md) defines a separate frozen series with 20 serial cross-runner pairs and a non-measurement preflight.

## M0-A dispatch

The [active workflow](../.github/workflows/m0.yml) runs only by manual dispatch. The owner reviews the full commit on `main`, confirms the synthetic execution and passes that exact revision. For an already reviewed, clean checkout synced with the public repository, run the following as the owner.

```sh
gh workflow run m0.yml --repo toshifdotdev/freezeci --ref main -f approve=true -f revision="$(git rev-parse HEAD)"
gh run list --repo toshifdotdev/freezeci --workflow m0.yml --limit 3
```

Check the run's revision, attempt number, individual step outcomes and summary. A skipped job supplies no proof. The job checks the canonical public repository and owner IDs, [original and triggering actors](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts), branch and exact revision. It does not rely on branch protection for this owner-reviewed dispatch. The toolkit checks the provider identity again before preparing the build. Keep repository write access restricted. The runner trusts the reviewed workflow and code, including dependency pins. Local environment variables cannot authenticate an unknown producer.

Use the [standard public Ubuntu runner](https://docs.github.com/en/billing/concepts/product-billing/github-actions). Do not enable larger runners, repository secrets, automatic PR runs, cache uploads or evidence uploads. The job enables the [containerd image store](https://docs.docker.com/engine/storage/containerd/) on its disposable VM if needed, then pulls only pinned images. Repository access is read-only. No checkout credentials persist. Logs and summaries are public. Keep manifests, keys, captured files, dumps, traces, viewing links and row contents off those surfaces.

The workflow runs the locked build and offline suite, checks one signed capture against its Actions identity, then runs integration and negative controls, one warm-up pair and a separate 20-pair distribution. The main summary excludes mock runs and injected failures. Review the dedicated fault step for those outcomes. For each measured pair it verifies both signed copies and both reports, including the ordered list of 14 restore checks. The final step matches the series to the actual job, revision, run ID and workflow attempt. Read threshold misses even on a green run. A test exit and its capture review have separate steps. This measures a local transfer within one VM. When the job ends, no evidence is available for independent retrieval.

## Portable reference

The [manual workflow template](m0.github-actions.yml.example) is inert. It expects the toolkit alone at repository root, an approved protected branch, a freshly provisioned Linux AMD64 runner, the exact allowlisted repository in `FREEZECI_APPROVED_REPOSITORY` and deliberate consent. It pins [checkout](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1) and [setup-node](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce). The test step returns the Playwright exit code. The local verification step is separately reported and allowed to fail. The source uses the real checked-out commit and [workflow run and attempt identifiers](https://docs.github.com/en/actions/reference/workflows-and-actions/variables). PR 184 is a scenario label.

The protected-branch example is separate from the active owner workflow. Before any future external evidence handoff, review these additional requirements.

1. Confirm the repository, protected workflow, spending limit, private storage owner, readers and retention. [Repository readers can access GitHub artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts). If that set exceeds the approved recipients, stop. Never silently choose a different destination.
2. Approve a transfer policy for that single run. Independently authenticate the producer fingerprint through a trusted record. Limit the transfer to the verified flat attempt directory. Do not transfer runner scratch files, private keys, customer credentials, unrelated attachments or caches. Use approved encryption for sensitive material. Validate that a denied user cannot retrieve it. A provider error must stay separate from the original test result.
3. Record the exact provider receipt, available components, actual expiry, bytes and job delta. Confirm the runner has terminated. Arrange a separate participant and clean machine, following the [receiver guide](../docs/receiver.md). Use the [controlled protocol](../docs/protocol.md) for the blinded comparison. Record failures as well as successes.

M0-A covers a single host. [M0-C.1](m0c1.md) separately verified restricted retrieval, role denial, revocation and manual cleanup. Automatic expiration remains untested. This milestone has no hosted identity service.
