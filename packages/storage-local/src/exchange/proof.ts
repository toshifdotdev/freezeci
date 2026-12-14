import {
  ArchiveIndex,
  archiveLimits as limits,
  canonical,
  decodeDocument,
  type Adoption,
} from '@freezeci/contracts/v1';
import { authenticated, sha } from '../keys.js';
import { fail } from '../errors.js';

export const keyId = (pub: string) => sha(Buffer.from(pub, 'hex'));
export const scope = (project: string, role: string, id: string) => [project, role, id].join('/');
export const exportMessage = (index: ArchiveIndex) =>
  Buffer.from('freezeci.archive/1\0' + canonical(index));
export function certificate(
  index: Pick<ArchiveIndex, 'project' | 'capture' | 'witness' | 'signature' | 'browser'>,
) {
  const { project, capture, witness, signature, browser } = index;
  return Buffer.from(
    'freezeci.producer-certificate/1\0' +
      canonical({ project, capture, witness, signature, browser }),
  );
}
export function decodeIndex(raw: Buffer) {
  let value;
  try {
    value = decodeDocument(raw);
  } catch {
    fail('archive-format');
  }
  const parsed = ArchiveIndex.safeParse(value);
  if (!parsed.success || !Buffer.from(canonical(parsed.data)).equals(raw)) fail('archive-format');
  return parsed.data;
}
export function verifyIndex(
  trusted: Set<string>,
  index: ArchiveIndex,
  sig: string,
  recipient: string,
) {
  if (index.recipient !== sha(recipient)) fail('recipient');
  if (
    !trusted.has(scope(index.project, 'exporter', keyId(index.exporter))) ||
    !authenticated(index.exporter, exportMessage(index), sig)
  )
    fail('exporter');
  if (
    new Set([index.signer, index.witness.key, index.exporter]).size !== 3 ||
    !trusted.has(scope(index.project, 'producer', keyId(index.signer))) ||
    !authenticated(index.signer, certificate(index), index.certificate)
  )
    fail('producer');
  const roles = new Set<string>(),
    ids = new Set<string>();
  for (const p of index.parts) {
    if (roles.has(p.role) || ids.has(p.component)) fail('archive-duplicate');
    if (p.size > limits[p.role]) fail('archive-limit');
    roles.add(p.role);
    ids.add(p.component);
  }
  if (
    [...roles].join(',') !==
      (index.selection === 'full' ? 'manifest,database,image' : 'manifest,database') ||
    index.parts[0]?.component !== index.capture
  )
    fail('archive-component');
}
export function witness(index: ArchiveIndex, bytes: Buffer) {
  const w = index.witness;
  if (sha(bytes) !== index.parts[0]?.hash) fail('archive-digest');
  if (
    !authenticated(
      index.signer,
      Buffer.concat([Buffer.from('freezeci.capture/1\0'), bytes]),
      index.signature,
    ) ||
    !authenticated(
      w.key,
      Buffer.from('freezeci.producer/1/' + w.digest + '/' + sha(bytes)),
      w.signature,
    )
  )
    fail('producer');
}
export function bind(
  index: ArchiveIndex,
  specs: { role: string; component: string; hash: string; size: number }[],
) {
  const selected = specs.filter((p) => index.selection === 'full' || p.role !== 'image');
  if (
    specs.some((p) => !['database', 'image', 'manifest'].includes(p.role)) ||
    selected.length !== index.parts.length ||
    !index.parts.every((item) =>
      selected.some(
        (p) =>
          p.role === item.role &&
          p.component === item.component &&
          p.size === item.size &&
          p.hash === item.hash,
      ),
    )
  )
    fail('archive-component');
}
export function original(trusted: Set<string>, receipt: Adoption, recipient: string) {
  verifyIndex(trusted, receipt.index, receipt.signature, recipient);
  return receipt.index.signer;
}
