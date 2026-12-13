import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { privateHome } from './privacy.js';
import { fail } from './errors.js';
import { privateDir, readBounded, sha256, writeNew } from './files.js';

export const signerFile = 'producer.pub';
export const signatureFile = 'manifest.sig';
export const publicPath = (home: string) => join(home, 'authority', signerFile);
const secretPath = (home: string) => join(home, 'authority', 'producer.key');
export function keyFingerprint(key: KeyObject) {
  return sha256(key.export({ type: 'spki', format: 'der' }));
}
export async function initKeys(home: string) {
  await privateHome(home);
  await privateDir(join(home, 'authority'));
  const keys = generateKeyPairSync('ed25519');
  try {
    await writeNew(secretPath(home), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    await writeNew(publicPath(home), keys.publicKey.export({ type: 'spki', format: 'pem' }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const signer = await localSigner(home);
  return keyFingerprint(createPublicKey(signer));
}
export async function trustedKey(path: string) {
  try {
    const bytes = await readBounded(path, 1024);
    const key = createPublicKey(bytes);
    if (
      key.asymmetricKeyType === 'ed25519' &&
      bytes.equals(Buffer.from(key.export({ type: 'spki', format: 'pem' })))
    )
      return key;
  } catch {
    /* normalize missing and malformed trust inputs */
  }
  fail(
    'PERM',
    'Untrusted signing key',
    'Provide an independently authenticated M0 producer public key.',
  );
}
export async function localSigner(home: string) {
  try {
    const key = createPrivateKey(await readBounded(secretPath(home), 1024));
    const trusted = await trustedKey(publicPath(home));
    if (key.asymmetricKeyType === 'ed25519' && createPublicKey(key).equals(trusted)) return key;
  } catch {
    /* no key material in errors */
  }
  fail(
    'PERM',
    'Local authority unavailable',
    'Run prepare or initialize a new private workspace. Never import a producer private key.',
  );
}
export function attest(data: Buffer, signer: KeyObject) {
  return sign(null, data, signer);
}
export function authenticate(data: Buffer, signature: Buffer, key: KeyObject) {
  if (
    signature.length !== 64 ||
    key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, data, key, signature)
  )
    fail(
      'PERM',
      'Signature mismatch',
      'Check the independent public key and the original, approved capture.',
    );
}
