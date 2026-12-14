# Local evidence library

See [exchange and retention](exchange.md) for adoption, scoped key trust, reference inspection, owner-only recovery and age-based review. Use `storage health` for inventory and `storage check` for content verification. An expired unpinned capture is only a candidate for explicit cleanup.

[Working environments](restore.md) share the protected authority and signed history. Live copies prevent removal of the original. Remove the exact working generation separately. Original library quotas and backups exclude Docker volumes and images.

M1.4 provides encrypted local storage and trust operations. The caller-supplied publication port accepts **generated, synthetic fixtures only**. The separate [M1.3 sample supervisor](capture.md) binds its own scoped producer, signed receipt and live application evidence to the approved attempt. Streamed objects authenticate the role, scope, file and frame sequence. The key envelope binds the final length and digest. Existing fixture objects retain their original format. A verified record means the approved format, signature, policy, ownership and available bytes agree. Nothing in this package runs a captured application. The legacy proof has separate keys and storage. Never point these commands at a legacy store.

## Start with a private home

Use the pinned Node and pnpm versions in the repository. Build once on a supported Linux machine. Choose a new absolute directory with an existing trusted parent, outside the checkout and any sync folder. A dedicated local secondary volume is fine. Keep the project and library in separate directory trees. The owner must control the account, filesystem, trusted command binaries, credential agent and process environment.

```sh
FZ_HOME="$HOME/.local/share/freezeci-private"
fz() { node apps/cli/dist/main.js "$@" --home "$FZ_HOME" --provider secret-service; }
fz storage init
fz storage init --apply
fz storage check --json
fz storage usage
fz trust list
fz list
```

Review the displayed target before typing the requested action. Mutation commands preview by default. `--apply` requires interactive input and a terminal for the prompt. Machine-readable output cannot consent. No default provider is chosen. Ordinary inspection and planning issue no application writes. SQLite may roll back its own interrupted transaction before a consistent read.

```sh
fz inspect "$ID"
fz verify "$ID"
fz compare "$ID" "$OTHER_ID"
fz pin "$ID"
fz unpin "$ID"
fz cleanup --capture "$ID"
fz storage operations
fz storage limits 10000000000 536870912 7 80 95
fz storage reconcile
fz storage migrate
fz storage rebuild
```

These are examples using IDs obtained from the library. A pin blocks removal. Eligibility is a suggestion for review. Explicit targeted deletion is permanent and can be requested before the suggested date. No age-based or unattended deletion runs. Shared image bytes remain until the last reference goes away. Review the exact resource and reclaim lists. The operation log and tombstone retain minimal identifiers after physical removal. File unlink does not guarantee erasure on SSDs or in external backups.

## Custody and key loss

- Prefer `secret-service` with Linux D-Bus, an unlocked trusted collection and `/usr/bin/secret-tool` from libsecret. The library creates a random vault key and reads back the entry identified by its library UUID. Unlock the collection or resolve service availability before retrying. No automatic fallback. An interactive prompt or inaccessible session may be reported as unavailable.
- Explicit `protected-file` keeps the encrypted keyring in the owner-only receipt database file. Explicit `headless` uses the same sealed vault with externally managed custody. Neither stores the unlocking input. Supply an independent high-entropy 32-byte binary key on inherited descriptor 3, followed by EOF. Use a trusted launcher or credential manager outside the project. Never supply text passwords, environment values, shell arguments or project files. Retain the same input across processes. The caller controls input quality and persistence.
- SDK-only `disposable` uses process memory. It is appropriate only for throwaway synthetic tests. No backup or durable recovery claim applies. Unlocking one session never establishes recovery readiness.

Use an independent random 32-byte binary recovery key supplied by your trusted launcher on descriptor 4 followed by EOF for each backup operation. Keep these inputs apart. Never put either beside the store. These examples assume the launcher has already connected the necessary descriptors.

```sh
fz trust backup --apply
fz trust verify-backup "$BACKUP_OPERATION_ID"
fz trust rotate-signing
fz trust rotate-encryption
fz trust rewrap
fz trust revoke "$FINGERPRINT"
fz trust recover "$BACKUP_OPERATION_ID"
```

Backup writes a metadata snapshot and an independently encrypted `recovery/<operation>.sealed` keyring, reopens and decrypts it, validates the keys and compares the protected generation. Record the operation ID. Verification also requires the active provider. Back up again after changing the keyring. Stale backups cannot silently restore earlier trust. A local test cannot prove an independent copy exists. Keep private offline copies of the sealed file and a consistent, quiescent complete library separately from recovery material. A key backup alone contains no payload, receipt history or usable catalog. Test recovery on a private isolated copy with the same ownership and original provider before relying on it.

If the original unlock input is lost, restore the matching sealed file to its original private location if necessary. Review `trust recover` and apply it with the recovery input and a replacement provider input. Then check health and verify every required capture. No escrow exists. Loss of all authorized unwrapping paths makes encrypted data permanently unreadable. Preserve originals while investigating a locked provider, missing key, lost signing authority or damaged vault. A destroyed receipt ledger requires a consistent external copy. Never merge histories or overwrite newer tombstones from a stale snapshot.

## Security model

The private home uses owner-only directories and regular single-link files. The implementation checks absolute canonical paths, parent permissions, filesystem type, device identity and available space. Linux ext-family, XFS and btrfs are the implementation allowlist. Qualification is narrower than this list. Do not use network, overlay or shared storage. Same-UID hostile processes, privileged attackers, live mount changes, disk rollback, backups, memory inspection and compromised providers are outside this boundary. Control the entire path throughout an operation. JavaScript cannot guarantee erasure of every secret copy.

Each object has an independent random 256-bit key. AES-256-GCM protects 64 KiB frames with fresh random 96-bit nonces, 128-bit tags, ordered indices and a mandatory authenticated empty final frame. Authentication binds object ID, role, deduplication scope, plaintext digest and length. A separate epoch key wraps each object key. The fixture signature covers domain-separated exact original manifest bytes, including component identities, lengths and hashes. A different Ed25519 key signs the chained operation history and its head. SHA-256 checks the stored and original bytes independently. See [Node cryptography](https://nodejs.org/docs/latest-v22.x/api/crypto.html).

The vault contains separate signing, receipt and wrapping keys. Rotation replaces the original signing authority while retaining historical public verification identities. Revocation blocks verification under that identity. Encryption rotation affects new writes. Rewrap verifies existing objects and changes protected key references while leaving original ciphertext intact. Older wrapping epochs are retained. Rotation cannot recall leaked backups or guarantee erasure. One compromised vault can expose all of its keys.

Catalog and receipt metadata are private but visible to the local account. They include opaque IDs, hashes, sizes, timestamps, roles, operation states and relationships. Equality can be inferred. The manifest, database, image and saved attachments are encrypted. The library has no browser endpoint. Never post a library, diagnostic dump or recovery file publicly.

## Storage and repair

`gate.sqlite` fences shared readers and one writer across cooperating processes. `receipts.sqlite` contains the sealed vault, consumed authorizations, reservations, signed events, tombstones and authenticated head. `catalog.sqlite` is a rebuildable relational projection. The control database uses SQLite rollback journaling with EXTRA synchronous writes. See [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html). The filesystem and database commit separately. Encrypted staging and final objects stay on one filesystem. A receipt commit is the authoritative publication boundary.

Check `storage check` before repair. Stop on unsupported versions. Use `storage migrate` for the supported v1 catalog transition. Use `storage rebuild` to reconstruct a damaged or missing projection. Use `storage reconcile` to close abandoned reservations and finish witnessed deletions. Inspect quarantined files separately. Never promote an orphan or automatically delete ambiguous material. Unknown files and interrupted staging count against capacity. Validate the result with another check and targeted verification. A broken trust chain prevents reconstruction.

The initial capacity is 10 decimal GB of evidence with a 512 MiB free-space reserve, 80% and 95% warnings and seven-day unpinned review eligibility. The last two arguments are optional warning percentages. A further 4 MiB admission margin is reserved for recovery. Change local limits with an approved plan independently of any subscription. Logical payload sums references. Savings count repeated image plaintext only within a library, project, policy, signer, fixture class and encryption epoch. Physical evidence sums file lengths including framing and residual bytes. Total library bytes also include metadata and recovery snapshots. Filesystem allocation and actual free space can differ. A reserve failure or quota refusal requires more headroom, a separately approved limit change or deliberate removal.

## Trusted Node integration

```ts
import { library } from '@freezeci/local';

const store = library({ home, provider: 'secret-service' });
try {
  const health = await store.check();
  if (health.healthy) {
    const plan = await store.plan({ action: 'pin', target: captureId });
    await store.execute(plan, askOwnerToReviewExactPlan);
  }
} finally {
  store.close();
}
```

The caller provides an interactive confirmation function and trusted session. A caller holding the local authority can consent. No independent identity or project enrollment is established by this callback. Plans expire after five minutes. A changed head or scope requires another preview. Replaying an identical accepted plan returns the known receipt. After restart consult `operations()` by request ID before issuing any new operation. Interrupted claims are never rerun automatically. Generated publication requires the exact manifest bytes, `fixture: true` and a map of saved component IDs to bounded async byte streams. See the [disposable fixture](../tests/fixtures/library-sample.ts) and [library tests](../tests/m14-library.test.ts).
