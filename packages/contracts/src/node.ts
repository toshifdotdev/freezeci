import { createHash, verify, type KeyObject } from 'node:crypto';
import { Manifest, MAX, kinds, type Kind } from './m0/index.js';
import { ContractError } from './v1/errors.js';
import { decodeDocument } from './v1/json.js';
export * from './v1/index.js';

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

// The caller obtains this public key independently. Never accept an embedded key.
// Verify a private byte snapshot before interpreting the historical wire format.
export function inspectLegacy(
  input: Uint8Array,
  signature: Uint8Array,
  key: KeyObject,
  parts: Partial<Record<Kind, Uint8Array>> = {},
) {
  if (input.length > MAX.manifestBytes) throw new ContractError('limit-exceeded');
  const bytes = Buffer.from(input);
  if (
    key.type !== 'public' ||
    key.asymmetricKeyType !== 'ed25519' ||
    signature.length !== 64 ||
    !verify(null, bytes, key, signature)
  )
    throw new ContractError('untrusted-signature');
  const parsed = Manifest.safeParse(decodeDocument(bytes));
  if (!parsed.success) throw new ContractError('invalid-contract');
  const manifest = parsed.data;
  if (
    manifest.policySha256 !== hash(JSON.stringify(manifest.policy, null, 2) + '\n') ||
    Object.keys(parts).some((k) => !kinds.some((v) => v === k))
  )
    throw new ContractError('integrity-mismatch');
  const checked: Kind[] = [];
  for (const kind of kinds) {
    const data = parts[kind];
    if (data === undefined) continue;
    const item = manifest.evidence[kind].result;
    if (item.status !== 'saved' || item.bytes !== data.byteLength || hash(data) !== item.sha256)
      throw new ContractError('integrity-mismatch');
    checked.push(kind);
  }
  return { manifest, manifestSha256: hash(bytes), checked, executable: false as const };
}
