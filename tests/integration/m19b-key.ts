// Test custodian only. Node generates both X25519 coordinates. Encode the native age
// Bech32 forms so the operator needs no binary installation or secret file.
import { generateKeyPairSync, createHash } from 'node:crypto';
function encode(prefix: string, raw: string) {
  const alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const words: number[] = [];
  let bits = 0,
    acc = 0;
  const bytes = Buffer.from(raw, 'base64url');
  if (bytes.length !== 32) throw Error('invalid coordinate');
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >>> bits) & 31);
    }
  }
  bytes.fill(0);
  if (bits) words.push((acc << (5 - bits)) & 31);
  const codes = [...prefix].map((c) => c.charCodeAt(0));
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let mod = 1;
  for (const v of [
    ...codes.map((c) => c >>> 5),
    0,
    ...codes.map((c) => c & 31),
    ...words,
    0,
    0,
    0,
    0,
    0,
    0,
  ]) {
    const high = mod >>> 25;
    mod = ((mod & 0x1ffffff) << 5) ^ v;
    generators.forEach((g, i) => {
      if ((high >>> i) & 1) mod ^= g;
    });
  }
  for (let i = 5; i >= 0; i--) words.push(((mod ^ 1) >>> (5 * i)) & 31);
  const result = prefix + '1' + words.map((x) => alphabet[x]).join('');
  words.fill(0);
  return result;
}
export function fresh() {
  const { privateKey } = generateKeyPairSync('x25519');
  const { x, d } = privateKey.export({ format: 'jwk' });
  if (!x || !d) throw Error('key generation');
  const publicKey = encode('age', x);
  return {
    publicKey,
    pin: createHash('sha256').update(publicKey).digest('hex'),
    secret: Buffer.from(encode('age-secret-key-', d).toUpperCase() + '\n'),
  };
}
