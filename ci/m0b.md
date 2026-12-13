# M0-B.1 · Encrypted handoff on two fresh runners

This is a single, supervised synthetic experiment. The local CLI, capture destination, evidence format and [M0-A proof](README.md) stay local to their machine. Only the separate [B.1 workflow](../.github/workflows/m0b.yml) may pass one encrypted record between jobs. B.1 established one cross-runner observation. Repeatability, private provider authorization and [M0-C human evaluation](../docs/protocol.md) remain separate gates.

## Observed outcome on 13 December 2026

[Run 49093900465](https://github.com/toshifdotdev/freezeci/actions/runs/49093900465) at [6e8fecc](https://github.com/toshifdotdev/freezeci/commit/6e8fecc488a99a401cdf6eaf0db30293a9aeac7b), attempt 1, passed. This consumes the single B.1 authorization. Do not dispatch it again. Both manual gates were reviewed separately under the same owner's delegated authority.

The producer passed all 108 offline tests and completed 54 seconds before the receiver started. GitHub assigned distinct runner IDs. The receiver reported a different boot, no checkout image or source and no pre-existing owned resources. It authenticated the same signed attempt, passed 14 checks on each copy, verified isolation after mutation and reported zero remaining owned resources. Both ephemeral file cleanup steps passed.

| One observation                                     |              Result |
| --------------------------------------------------- | ------------------: |
| Original signed files                               |    80,467,685 bytes |
| Single encrypted artifact                           |    80,487,553 bytes |
| Capture process including the test and retry        |             9.436 s |
| Encryption / upload                                 |   0.116 s / 2.418 s |
| Download / decryption                               |   2.297 s / 0.138 s |
| Signature and component verification / local fetch  |   0.137 s / 0.346 s |
| First restore with image load / second warm restore |  11.632 s / 7.380 s |
| Download start to first / second verified copy      | 15.311 s / 22.693 s |
| Run wall time including approvals and queueing      |          4 min 23 s |

The operator verified deletion by ID with an authenticated 404 and zero remaining artifacts. Both one-use secrets were removed. Zero repository caches remained. No private provider denial, human outcome, repeatability, paired overhead or physical erasure claim follows from this result. Future experiments need new keys and explicit approval.

## Operator checks

1. Use only the canonical public repository and a reviewed full main SHA. Review all workflow and dependency changes, [public keys](../scripts/m0b-keys.ts), owner identity and deployment history. Check the [Actions billing rules](https://docs.github.com/en/billing/concepts/product-billing/github-actions), remaining shared storage of at least 100 MB, zero paid overage budgets with usage blocked, standard Ubuntu 24.04 x64 jobs and no outstanding transfer. Stop for a mismatch. The read-only workflow cannot inspect personal billing.
2. Require owner review and a main-only branch rule on **both** [protected environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments). The owner dispatches and reviews, so self-review must be allowed. Never bypass a review. Check for a new run ID and attempt 1. Never automatically retry. A fresh dispatch requires separate authorization.
3. Use unique experimental keys. Set only `FREEZECI_M0B_SIGNING_PRIVATE_KEY` (base64 PKCS8 DER Ed25519) in `m0b-producer` and `FREEZECI_M0B_AGE_PRIVATE_KEY` (one native X25519 identity) in `m0b-receiver`. Generate in memory using Node and the verified [age release](https://github.com/FiloSottile/age/releases/tag/v1.4.0). Supply secrets through an authenticated secret setter's stdin, never command arguments, chat or files in Git. Cross-check the public SPKI SHA-256 and age recipient with the generation record outside the artifact.
4. Manually approve A after checking commit and inputs. After A completes, verify the exact artifact ID, name, run, size, SHA-256 and expiry against the producer log and [artifact metadata](https://docs.github.com/en/rest/actions/artifacts). Approve B separately only if they agree. Keep a cleanup operator online until deletion is verified. Reject or cancel if these conditions lapse.

## Trust and data flow

- A runs the locked build and offline suite, then installs the browser and pinned image prerequisites. Only the signer initialization step receives the producer secret. The engine reads its private local authority from a mode 0600 file in a mode 0700 directory. Delete the key as soon as capture ends. A checks the failed attempt, passed retry, source disposal, exact provider identity, detached signature and all three digests.
- The [transport adapter](../scripts/m0b.ts) reads only the five checked byte sequences. The [framing](../scripts/m0b-bundle.ts) consists of ASCII `FreezeCI/M0-B.1` followed by LF, five unsigned big-endian 32-bit lengths, then manifest, 64-byte signature, database, application image and trace. It carries no paths. Enforce each contract bound, exact record length and a 100,000,000-byte ceiling on both the framed record and ciphertext. The engine never traverses the project for an upload.
- A pipes the frame to checksum-pinned age 1.4.0 for [authenticated encryption](https://age-encryption.org/v1). Only the resulting opaque UUID-named `.age` file goes to [upload-artifact](https://github.com/actions/upload-artifact/commit/cf430e030ddbb5b0abf93d22962f4752f3646cd9) in single-file mode with overwrite disabled and one-day retention. All logs and job outputs must be safe for public readers. Treat ciphertext, identifiers, hashes, sizes and timing metadata as public. No private identity, manifest, plaintext component, project tree, raw logs, browser state or environment file may be transferred.
- B depends on A's completion. B checks its run-scoped boot hash differs, the signed image ID is absent, no owned Docker resources or evidence workspace exist and the application source, recipe and built bundle are absent. No shared Actions caches, application rebuild, producer volume, source database or producer key. B installs its own toolchain and pinned PostgreSQL. Git metadata and public source remain accessible. This tests independence from producer state, not source secrecy.
- B selects the exact [artifact ID](https://github.com/actions/download-artifact/commit/9000827ccba6bdab643e8b6fd33ac0654aef8333) in this run, checks digest and size, and supplies the decryption identity on stdin only in the decrypt step. It waits for successful authenticated completion before writing five private files under fixed names. A separate process verifies the detached Ed25519 signature against the pinned key and matches the manifest digest, capture, trial, provider job, revision, attempt, image and component bytes before execution. Encryption alone cannot authenticate the sender.
- Restore twice from the unchanged evidence. Require all 14 checks in order, first image load, second warm start, independent projects, mutation of only the first database, intact signed originals and no remaining owned resources. Record process time, bytes, encryption, upload, download, decryption, verification, fetch and each restore. Transfer timers include action boundaries. Keep provisioning, approvals, queueing and end-to-end wall time separate. There is no paired baseline in B.1.

## Cleanup and recovery

Always discard private runner files, including on failures. Runner disposal is the fallback for interruption. The jobs have read-only repository permissions. The operator uses separate Actions write access to delete **only** the verified artifact ID on success, failure, rejection, cancellation or timeout. Reconcile the run inventory even if A lost its receipt. Verify an authenticated metadata lookup returns 404 and the run artifact list is empty. Remove both dedicated environment secrets and verify their absence. Preserve the review rules. Never rely on the one-day expiry as cleanup confirmation. Escalate any discrepancy and block the next transfer.

Public readers can retain ciphertext. Deletion cannot recall copies or prove physical erasure. This experiment trusts GitHub, its runners, administrators, the reviewed revision and the pinned supply chain. It provides no independent control over who can fetch ciphertext. It does not test denied-user access, natural expiry or an independent developer's ability to diagnose the checkout. Stop after B.1 for review.
