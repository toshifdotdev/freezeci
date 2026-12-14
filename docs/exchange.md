# Controlled local exchange

M1.9-A covers two private libraries on a single prepared Linux machine. The supported producers are the reviewed checkout and reservation profiles. This gate authorizes no remote transfer. Keep captured objects, reports, archives and keys outside Git, public logs, job artifacts and shared caches.

## Prepare each library

Use separate protected homes and Secret Service sessions. Keep the host storage private, including swap and any backups. Install the distribution's signed `age` package providing `/usr/bin/age` and `/usr/bin/age-keygen`. See the [reference implementation](https://github.com/FiloSottile/age) and [age v1 specification](https://age-encryption.org/v1). The qualified profile uses one native X25519 recipient. Passphrases, SSH identities, plugins, multiple stanzas, armor and remote key discovery are unsupported.

Use `--home` consistently. In the examples, each terminal already selects its own library. Run changes without `--apply` to preview. With `--apply`, check the newly bound review, then type the exact requested identifier. A plan digest alone cannot authorize changes. There is no unattended exchange grant.

```sh
freezeci storage init --apply
freezeci exchange init --apply
freezeci exchange identity
```

Enrollment creates an adjacent owner-only `<library>.exchange` directory and stores a dedicated recipient identity and a distinct Ed25519 export key inside the existing encrypted vault. Refresh the protected key backup. Without a surviving recipient key the toolkit cannot recover an archive. No private identity goes into argv, environment variables, the archive or an unencrypted key file. Trust the operating system, same-account processes and installed binaries. This design does not defend against a compromised host or a malicious library owner.

1. Authenticate the receiver's public age address and SHA-256 fingerprint through an independent channel. The fingerprint covers its lowercase ASCII address without a newline.
2. On the receiving side, verify the project UUID and the two signing fingerprints independently. They hash DER SPKI public keys. Use the producer and exporter scopes separately, even if the same owner controls both. An archive is never a directory of trusted signers.
3. On the sending side, inspect the exact failed capture or its separate retry. Review the intended selection, exclusions, size, filename and recipient. A recipient can retain, copy or redistribute the result indefinitely.

```sh
freezeci exchange trust PROJECT --role producer --fingerprint PRODUCER_SHA256 --apply
freezeci exchange trust PROJECT --role exporter --fingerprint EXPORTER_SHA256 --apply
freezeci exchange export CAPTURE --mode full --recipient AGE_PUBLIC_KEY --file checkout.freezeci
freezeci exchange export CAPTURE --mode database-only --recipient AGE_PUBLIC_KEY --file snapshot.freezeci
```

Use lowercase basenames beginning with a letter followed by at most 47 lowercase letters, digits or hyphens and the `.freezeci` extension. No paths. The private sibling directory and new mode-0600 file must match the recorded owner. Creation uses exclusive staging, readback, fsync and no-replace linking. The sender's receipt verifies framing, encrypted length, SHA-256 and publication. Delivery and decryption remain unverified.

Only the original approved manifest, original signature, signed proof of provenance and selected saved database and image objects can travel. A database-only selection withholds the image bytes. Its digest and metadata stay visible in the unchanged signed original. The manifest includes synthetic test identifiers, build identities, revision and the symbolic credential reference. Never include actual credentials, authorization material, local paths, environment values, raw logs, traces, SQL history, writable volumes, checkpoints, patches, replacement builds or other attachments. Sanitized trace qualification remains open. Re-export of imports, generated fixture archives and new certification with retired producer keys are blocked.

## Inspect without execution

For the same-host rehearsal, place only the selected encrypted regular file in the receiver's private sibling directory. Keep it owner-only. The receiver first verifies an inert preview. Review the authenticated project, manifest, selection, identity, receipt and storage impact.

```sh
freezeci exchange adopt snapshot.freezeci
freezeci exchange adopt snapshot.freezeci --apply
freezeci inspect CAPTURE --section components
freezeci restore CAPTURE --mode database
```

Adoption rechecks the approved file, custody, trust and capacity. Only verified private library objects survive commit. Restoration requires its own exact approval and the existing isolated restore checks. No archive dispatches a process from evidence, loads an image or imports a live database. Preview and adoption invoke trusted cryptographic tools only. The producer and receiver should compare original digests independently.

A repeated original returns its established receipt. An explicitly approved matching full supplement can supply an omitted image. Original capture identity, producer proof and manifest must agree. A different authenticated original under the same capture ID conflicts. Deleted IDs remain reserved. A subset cannot downgrade a full capture or reset retention. Only verified immutable images with matching scope, wrapping epoch, digest and length are shared. Other objects stay separate. A new approval for `exchange revoke PROJECT --role exporter --fingerprint EXPORTER_SHA256` withdraws future trust in that scope. Existing copies and already running environments cannot be remotely recalled or stopped by changing a pin.

## Format and limits

All integer lengths below are byte counts. The outer envelope is binary age v1. Before invoking age, require one fixed 168-byte native X25519 header. Age authenticates the header and payload, including finality. Wire length for positive plaintext length N is `184 + N + 16 × ceil(N / 65536)`. The worker feeds the private key to age on stdin and opens encrypted input on a checked regular descriptor. Early plaintext from a streaming decryptor is provisional.

| Order | Encrypted contents                                                                                                                                                                                                                                                                                                           |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Four-byte unsigned big-endian length and canonical UTF-8 `freezeci.archive/1` index, at most 32 KiB                                                                                                                                                                                                                          |
| 2     | 64-byte Ed25519 signature over `freezeci.archive/1`, NUL, and the exact index. It binds project, capture, investigation, recipient, selection, signer keys, certificate and ordered role, UUID, digest and length descriptors                                                                                                |
| 3     | Exact original manifest. The original signature in the index covers `freezeci.capture/1`, NUL and the unchanged bytes. A separate producer certificate authenticates project, capture, signature, browser and attempt witness. The witness binds the manifest hash and a digest of the approved operation. Grants stay local |
| 4     | Exact database snapshot, then the image for full selection. No inner filenames, extraction, padding, compression or extension records                                                                                                                                                                                        |
| 5     | Literal `freezeci.end/1` followed by NUL, immediate authenticated EOF and successful age process exit                                                                                                                                                                                                                        |

Enforce 256,000,000 wire and 240,000,000 plaintext bytes. The 32-descriptor ceiling is narrowed to exactly two or three distinct frames. The manifest limit is 262,144 bytes. Keep the stricter restoration ceilings of 1,048,576 bytes for PostgreSQL and 100,000,000 for image archives. General 24 MB database, 200 MB image and 12 MB trace maxima confer no extra eligibility. JSON parsing limits depth to 24 and value count to 16,000 and rejects duplicate or dangerous keys. There is no transport expansion. Nested evidence remains opaque until the separate restore preflight applies image, schema, disk and process restrictions.

The age worker has a 120-second timeout per invocation. A signed operation plan has a five-minute approval window. Key tooling uses five-second calls. Streaming object and wire checks use 64 KiB blocks plus bounded metadata and operating system buffers. Allow time for repeated verification, including reinspection at authorization. Exact total memory and CPU depend on the host. File counts and the existing journal ceilings also bound local operations.

### Redacted reports

`exchange report CAPTURE --kind diagnostic|table|log --recipient AGE_PUBLIC_KEY --file report.freezeci` previews a separate, non-restorable projection. The diagnostic shows completeness, order and counts. The table has only component roles and byte counts. The log holds only capture and cleanup outcome categories. No raw record browsing or arbitrary log selection. Each uses a strict generated projection, a distinct `freezeci.diagnostic/1`, `freezeci.table/1` or `freezeci.log/1` label, a report-domain Ed25519 signature and the same recipient encryption. The canonical JSON payload is capped at 8 KiB. The review exposes the actual projection before approval. Never treat a decrypted report as a restore input.

## Retention and recovery

```sh
freezeci storage usage
freezeci storage health
freezeci storage check
freezeci storage retention
freezeci storage dependencies CAPTURE
freezeci storage limits 10000000000 536870912 7 80 95
freezeci pin CAPTURE
freezeci storage sweep CAPTURE
freezeci cleanup --capture CAPTURE
freezeci operation recover OPERATION
freezeci storage recover OPERATION
freezeci storage reconcile
```

Capacity is a local setting independent of any subscription. Logical totals count every live reference. Physical evidence includes unique encrypted object lengths, staged, quarantined, retained deletion and checkpoint payloads. Never add logical and physical bytes. Unwritten reservations consume headroom. Keep the free-space floor plus 4 MiB recovery allowance. Backup files, catalog and journal overhead are tracked separately. Docker volume observations are separate and may be stale. Shared daemon layers, filesystem allocation, copy-on-write snapshots and delivered files cannot be attributed exactly. Reclaimed bytes measure verified removal of owned file lengths, never guaranteed blocks returned to the OS.

Warning and critical utilization default to 80% and 95%. Policy days apply prospectively, bounded by the signed original. Seven days is a review date. Unattended deletion is disabled and there is no background sweeper. `storage sweep` selects one expired unprotected capture. `cleanup` explicitly selects one original and can retire it earlier. Inspect dependencies first. Pins, working copies in any retained phase, descendants, checkpoints and unfinished operations block removal. Stop retains private plaintext data. Only separately approved removal retires a copy. No broad Docker pruning.

The review binds current references and reclaimable objects. Under the writer fence, recheck the signed head, claims, identities and content. Tombstone before unlink. A returned file outside the approved set is retained for investigation. `storage reconcile` resumes the exact signed deletion or releases abandoned legacy claims. For interrupted exchange use `storage recover` with the exact operation ID. It removes only proven uncommitted objects or partials, preserves a published destination and reports settled receipts on repeats. Distinguish an incomplete transfer from a lost reply. Check `operation show`, `storage health` for inventory and `storage check` for authenticated contents. Preserve mismatched files for owner inspection. No silent retry or permission expansion.

## Independent machine experiment

The [M1.9-B protocol](../ci/m19b.md) wraps this exact full archive without changing the wire format or adding a network destination to the toolkit. Verify the external protected receipt, both signing pins and the original byte digests independently of artifact contents. One fresh checkout pair cannot qualify other profiles, selective transfer, database supplementation across machines or ongoing relay custody.
