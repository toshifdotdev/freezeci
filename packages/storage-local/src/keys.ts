import {
  createHash,
  randomBytes,
  generateKeyPairSync,
  createPublicKey,
  createPrivateKey,
  sign,
  verify,
  createCipheriv,
  createDecipheriv,
  timingSafeEqual,
} from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { Hash } from '@freezeci/contracts/v1';
import { fail } from './errors.js';

export const sha = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex');
export const secret = () => randomBytes(32);
export function seal(key: Buffer, data: Buffer, context: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]);
}
export function unseal(key: Buffer, data: Buffer, context: string) {
  if (data.length < 28) fail('corrupt');
  try {
    const c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
    c.setAAD(Buffer.from(context));
    c.setAuthTag(data.subarray(-16));
    // Retain one copy of the decrypted block. No plaintext may escape
    // before GCM finalization, including on an invalid terminal frame.
    const plain = c.update(data.subarray(12, -16));
    try {
      const tail = c.final();
      if (!tail.length) return plain;
      try {
        return Buffer.concat([plain, tail]);
      } finally {
        plain.fill(0);
        tail.fill(0);
      }
    } catch (error) {
      plain.fill(0);
      throw error;
    }
  } catch {
    fail('corrupt');
  }
}
export function pair() {
  const key = generateKeyPairSync('ed25519');
  const pub = key.publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  return {
    id: sha(Buffer.from(pub, 'hex')),
    pub,
    private: key.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex'),
  };
}
export function signature(pk: string, data: Buffer) {
  return sign(
    null,
    data,
    createPrivateKey({ key: Buffer.from(pk, 'hex'), format: 'der', type: 'pkcs8' }),
  ).toString('hex');
}
// A ledger replay or activity scan may reuse the parsed public key within
// that traversal only. Always verify the signature of each individual row.
export function verifier(pub: string): (bytes: Buffer, sig: string) => boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(pub, 'hex'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return () => false;
    return (bytes, sig) => {
      try {
        return /^[0-9a-f]{128}$/.test(sig) && verify(null, bytes, key, Buffer.from(sig, 'hex'));
      } catch {
        return false;
      }
    };
  } catch {
    return () => false;
  }
}
export function authenticated(pub: string, bytes: Buffer, sig: string) {
  return verifier(pub)(bytes, sig);
}
export function fresh() {
  const signer = pair();
  return {
    schema: 1,
    ledger: pair(),
    signer,
    public: { [signer.id]: signer.pub },
    revoked: [] as string[],
    epoch: 1,
    wrapping: { '1': secret().toString('hex') } as Record<string, string>,
  };
}
export type Ring = ReturnType<typeof fresh> & {
  exchange?: { exporter: ReturnType<typeof pair>; identity: string; recipient: string };
};
export function rotate(r: Ring, kind: 'signing' | 'encryption') {
  if (kind === 'signing') {
    const signer = pair();
    r.signer = signer;
    r.public[signer.id] = signer.pub;
  } else r.wrapping[String(++r.epoch)] = secret().toString('hex');
}
export function wrapping(r: Ring, epoch: number) {
  const hex = r.wrapping[String(epoch)];
  if (!Hash.safeParse(hex).success) fail('missing-key');
  return Buffer.from(hex!, 'hex');
}
export function validateRing(r: Ring) {
  if (r.schema !== 1 || !Number.isSafeInteger(r.epoch) || r.epoch < 1 || r.epoch > 1024)
    fail('unsupported');
  if (!r.signer?.private) fail('lost-signer');
  for (const [id, value] of Object.entries(r.public)) {
    if (
      !Hash.safeParse(id).success ||
      sha(Buffer.from(value, 'hex')) !== id ||
      r.ledger.id === id ||
      createPublicKey({ key: Buffer.from(value, 'hex'), format: 'der', type: 'spki' })
        .asymmetricKeyType !== 'ed25519'
    )
      fail('untrusted');
  }
  if (r.public[r.signer.id] !== r.signer.pub) fail('untrusted');
  for (const pair of [r.ledger, r.signer, ...(r.exchange ? [r.exchange.exporter] : [])]) {
    const test = secret();
    if (
      sha(Buffer.from(pair.pub, 'hex')) !== pair.id ||
      !authenticated(pair.pub, test, signature(pair.private, test))
    )
      fail('lost-signer');
  }
  for (let i = 1; i <= r.epoch; i++) wrapping(r, i).fill(0);
}
export function descriptor(fd: 3 | 4 | 5) {
  // Exactly 32 random bytes from a trusted provider. Never argv or environment.
  const key = Buffer.alloc(32);
  try {
    let offset = 0;
    while (offset < 32) {
      const n = readSync(fd, key, offset, 32 - offset, null);
      if (!n) fail('unavailable');
      offset += n;
    }
    if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0 || key.every((v) => v === key[0]))
      fail('unavailable');
    return key;
  } catch {
    key.fill(0);
    fail('unavailable');
  }
}
export type Provider = 'secret-service' | 'protected-file' | 'headless' | 'disposable';
const transient = new Map<string, Buffer>();
function native(id: string, store?: Buffer) {
  const command = store ? ['store', '--label=FreezeCI local library'] : ['lookup'];
  const result = spawnSync(
    '/usr/bin/secret-tool',
    [...command, 'application', 'freezeci', 'library', id],
    {
      input: store?.toString('hex') ?? '',
      encoding: 'utf8',
      timeout: 7000,
      maxBuffer: 1024,
      killSignal: 'SIGKILL',
      env: {
        PATH: '/usr/bin:/bin',
        LANG: 'C',
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      },
    },
  );
  if (result.error) fail('unavailable');
  if (result.status !== 0) {
    if (/locked/i.test(result.stderr)) fail('locked');
    fail(result.stderr ? 'unavailable' : 'missing-key');
  }
  if (store) return store;
  if (!Hash.safeParse(result.stdout.trim()).success) fail('missing-key');
  return Buffer.from(result.stdout.trim(), 'hex');
}
const inputKey = new AsyncLocalStorage<Buffer>();
export async function withProvider<T>(provider: Provider, run: () => Promise<T>) {
  if ((provider !== 'headless' && provider !== 'protected-file') || inputKey.getStore())
    return run();
  const data = descriptor(3);
  try {
    return await inputKey.run(data, run);
  } finally {
    data.fill(0);
  }
}
export function unlock(provider: Provider, id: string, create = false) {
  if (provider === 'disposable') {
    if (create) transient.set(id, secret());
    const k = transient.get(id);
    if (!k) fail('missing-key');
    return Buffer.from(k);
  }
  if (provider === 'headless' || provider === 'protected-file')
    return inputKey.getStore() ? Buffer.from(inputKey.getStore()!) : descriptor(3);
  if (provider !== 'secret-service') fail('unsupported');
  if (!create) return native(id);
  const master = secret();
  native(id, master);
  if (!timingSafeEqual(master, native(id))) fail('locked');
  return master;
}
export function encodeRing(master: Buffer, r: Ring, id: string, backup = false) {
  const plain = Buffer.from(JSON.stringify(r));
  try {
    return seal(master, plain, 'freezeci/' + (backup ? 'recovery' : 'vault') + '/1/' + id);
  } finally {
    plain.fill(0);
  }
}
export function decodeRing(master: Buffer, encoded: Buffer, id: string, backup = false): Ring {
  let plain: Buffer;
  try {
    plain = unseal(master, encoded, 'freezeci/' + (backup ? 'recovery' : 'vault') + '/1/' + id);
  } catch {
    fail('locked');
  }
  try {
    const r: Ring = JSON.parse(plain.toString());
    validateRing(r);
    return r;
  } finally {
    plain.fill(0);
  }
}
