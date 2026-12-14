import { createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import type { View } from './viewer.mts';

const MiB = 1024 * 1024;
export const limit = 64 * MiB;
export const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export type Entry = { name: string; body: Buffer };
export type Binding = {
  source: string;
  tools: string;
  tree: string;
  lock: string;
  snapshot: string;
  policy: string;
  run: string;
  nonce: string;
  recipient: string;
  expires: number;
};

function requireRule(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

// Chromium screenshots only. No text, profiles, animation, extra streams or arbitrary metadata.
export function dimensions(bytes: Buffer) {
  requireRule(
    bytes.length >= 45 &&
      bytes.length <= 4 * MiB &&
      bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    'png header',
  );
  let width = 0;
  let height = 0;
  let row = 0;
  let n = 8;
  const data: Buffer[] = [];
  let srgb = false;
  while (n + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(n);
    const end = n + 8 + size;
    requireRule(end + 4 <= bytes.length, 'png bounds');
    const tag = bytes.subarray(n + 4, n + 8).toString('latin1');
    const part = bytes.subarray(n + 8, end);
    requireRule(crc32(bytes.subarray(n + 4, end)) === bytes.readUInt32BE(end), 'png crc');
    if (n === 8) {
      requireRule(tag === 'IHDR' && size === 13, 'png ihdr');
      width = part.readUInt32BE();
      height = part.readUInt32BE(4);
      requireRule(width > 0 && height > 0 && width <= 1920 && height <= 1080, 'png size');
      requireRule(part.subarray(8).toString('hex') === '0802000000', 'png format');
      row = width * 3 + 1;
    } else if (tag === 'sRGB' && !srgb && !data.length && part.length === 1 && part[0] === 0)
      srgb = true;
    else if (tag === 'IDAT' && data.length < 1024 && size > 0) data.push(part);
    else if (tag === 'IEND' && size === 0 && end + 4 === bytes.length && data.length) {
      const stream = Buffer.concat(data);
      const result = inflateSync(stream, {
        maxOutputLength: row * height,
        info: true,
      }) as unknown as {
        buffer: Buffer;
        engine: { bytesWritten: number };
      };
      requireRule(
        result.engine.bytesWritten === stream.length && result.buffer.length === row * height,
        'png stream',
      );
      for (let i = 0; i < result.buffer.length; i += row)
        requireRule(result.buffer[i]! <= 4, 'png filter');
      return { width, height };
    } else throw new Error('png chunk');
    n = end + 4;
  }
  throw new Error('png eof');
}

const types = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  html: 'text/html; charset=utf-8',
};
function mime(name: string) {
  if (name === '/') return types.html;
  requireRule(
    name.length <= 384 &&
      /^\/_next\/static\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*\/){0,8}[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*\.(js|css|woff2?)$/.test(
        name,
      ),
    'asset route',
  );
  return types[name.split('.').at(-1) as keyof typeof types];
}

function header(binding: Binding, entries: readonly Entry[]) {
  requireRule(entries.length > 0 && entries.length <= 609, 'count');
  const names = new Set<string>();
  let raw = 0;
  let media = 0;
  let assets = 0;
  let notices = 0;
  const index = entries.map(({ name, body }) => {
    requireRule(!names.has(name.toLowerCase()), 'duplicate');
    names.add(name.toLowerCase());
    requireRule(body.length > 0 && body.length <= 8 * MiB, 'entry size');
    if (name.startsWith('/')) {
      mime(name);
      raw += body.length;
      requireRule(++assets <= 512 && raw <= 32 * MiB, 'static budget');
    } else if (name === 'notices') {
      requireRule(++notices === 1 && body.length <= 4 * MiB, 'notices');
      new TextDecoder('utf-8', { fatal: true }).decode(body);
    } else {
      requireRule(name === 'frame-' + media && ++media <= 96, 'frame inventory');
      dimensions(body);
    }
    return [name, body.length, sha(body)] as const;
  });
  requireRule(names.has('/') && media > 0 && notices === 1, 'incomplete');
  const bytes = Buffer.from(JSON.stringify({ schema: 'review/1', binding, index }));
  requireRule(bytes.length <= MiB, 'metadata size');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
}

export function pack(binding: Binding, entries: readonly Entry[]) {
  const start = header(binding, entries);
  const size = entries.reduce((n, e) => n + e.body.length, start.length);
  requireRule(size <= limit, 'packet size');
  return {
    bytes: Buffer.concat([start, ...entries.map((e) => e.body)], size),
    receipt: sha(start),
  };
}

// Receipt and policy MUST come from a separately authenticated channel.
// No material is exposed until full validation and comparison, including exact EOF.
export function receive(
  bytes: Buffer,
  expected: Binding,
  receipt: string,
  policy: string,
  now: number,
) {
  requireRule(bytes.length > 4 && bytes.length <= limit, 'packet size');
  const start = bytes.readUInt32BE() + 4;
  requireRule(start <= MiB + 4 && start < bytes.length, 'header size');
  requireRule(sha(bytes.subarray(0, start)) === receipt, 'receipt');
  requireRule(sha(policy) === expected.policy && Buffer.byteLength(policy) <= 8192, 'policy');
  requireRule(
    Number.isSafeInteger(expected.expires) &&
      now < expected.expires &&
      expected.expires - now <= 86400000,
    'expiry',
  );
  const parsed = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(4, start)),
  );
  requireRule(Array.isArray(parsed.index) && parsed.index.length <= 609, 'index');
  const entries: Entry[] = [];
  let offset = start;
  for (const record of parsed.index) {
    requireRule(Array.isArray(record) && record.length === 3, 'record');
    const [name, length, hash] = record;
    requireRule(
      typeof name === 'string' &&
        Number.isSafeInteger(length) &&
        length > 0 &&
        length <= 8 * MiB &&
        offset + length <= bytes.length,
      'length',
    );
    const body = Buffer.from(bytes.subarray(offset, offset + length));
    requireRule(sha(body) === hash, 'entry digest');
    entries.push({ name, body });
    offset += length;
  }
  requireRule(offset === bytes.length, 'trailing bytes');
  requireRule(header(expected, entries).equals(bytes.subarray(0, start)), 'binding');
  const assets = new Map<string, Buffer>();
  const frames: Buffer[] = [];
  for (const { name, body } of entries) {
    if (name.startsWith('/')) assets.set(name, body);
    else if (name.startsWith('frame-')) frames.push(body);
  }
  const view: View = {
    policy,
    read(route) {
      const body = assets.get(route);
      return body ? { type: mime(route), body: Buffer.from(body) } : null;
    },
  };
  return { view, frames };
}
