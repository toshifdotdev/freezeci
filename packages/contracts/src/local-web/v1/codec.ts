import { decodeDocument } from '../../v1/json.js';

export const reasons = {
  400: 'invalid',
  401: 'expired',
  403: 'boundary',
  404: 'missing',
  405: 'method',
  409: 'conflict',
  413: 'limit',
  415: 'media',
  422: 'ineligible',
  429: 'busy',
  503: 'unavailable',
} as const;
export function instruction(code: keyof typeof reasons, read: boolean) {
  const retryable = read && (code === 429 || code === 503);
  return {
    reason: reasons[code],
    retryable,
    next: code === 401 ? 'pair' : code === 409 ? 'refresh' : retryable ? 'retry-read' : 'stop',
  } as const;
}

export function transcript(input: {
  origin: string;
  challenge: string;
  contract: string;
  revision: string;
  method: string;
  path: string;
  body: string;
  session: string;
  request: string;
  nonce: string;
  cursor: string;
  views: string;
  scope?: string;
}) {
  const {
    origin,
    challenge,
    contract,
    revision,
    method,
    path,
    body,
    session,
    request,
    nonce,
    cursor,
    views,
  } = input;
  return JSON.stringify([
    'freezeci.tab/1',
    origin,
    challenge,
    contract,
    revision,
    method,
    path,
    body,
    session,
    request,
    nonce,
    cursor,
    views,
    ...(input.scope ? [input.scope] : []),
  ]);
}

export function responseLimit(key: string) {
  if (key === 'Version') return 1024;
  if (key === 'Page' || key === 'Investigations') return 262144;
  if (key === 'Capabilities') return 16384;
  if (key === 'Overview' || key === 'Projects') return 32768;
  if (key === 'Preferences' || key === 'Diff') return 8192;
  return 65536;
}
export function decode(bytes: Uint8Array, max: number) {
  if (bytes.byteLength > max) throw Error('limit');
  const value = decodeDocument(bytes);
  function depth(node: unknown, level: number) {
    if (level > 12) throw Error('depth');
    if (node && typeof node === 'object')
      for (const child of Object.values(node)) depth(child, level + 1);
  }
  depth(value, 0);
  return value;
}

// Interpret only the closed JSON Schema subset emitted by the pinned generator.
// No eval, remote references, dynamic code generation or user-provided patterns.
export type Shape = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: Shape;
  anyOf?: Shape[];
  properties?: Record<string, Shape>;
  additionalProperties?: boolean;
  required?: string[];
};
export function accepts(shape: Shape, x: unknown): boolean {
  // The pinned generator compacts the union of two bare types. Accept only
  // its exact nullable boolean form, never a general unconstrained type array.
  if (Array.isArray(shape.type))
    return (
      Object.keys(shape).length === 1 &&
      shape.type.length === 2 &&
      shape.type.includes('boolean') &&
      shape.type.includes('null') &&
      (x === null || typeof x === 'boolean')
    );
  if (shape.anyOf) return shape.anyOf.some((s) => accepts(s, x));
  if (Object.hasOwn(shape, 'const')) return shape.const === x;
  if (shape.enum) return shape.enum.includes(x);
  switch (shape.type) {
    case 'null':
      return x === null;
    case 'boolean':
      return typeof x === 'boolean';
    case 'integer':
      return (
        typeof x === 'number' &&
        Number.isSafeInteger(x) &&
        x >= (shape.minimum ?? 0) &&
        x <= (shape.maximum ?? Number.MAX_SAFE_INTEGER)
      );
    case 'string':
      return typeof x === 'string' && !!shape.pattern && new RegExp(shape.pattern, 'u').test(x);
    case 'array':
      return (
        Array.isArray(x) &&
        x.length >= (shape.minItems ?? 0) &&
        x.length <= (shape.maxItems ?? 0) &&
        !!shape.items &&
        x.every((item) => accepts(shape.items!, item))
      );
    case 'object': {
      if (
        !x ||
        typeof x !== 'object' ||
        Array.isArray(x) ||
        !shape.properties ||
        !shape.required ||
        shape.additionalProperties !== false
      )
        return false;
      const record = x as Record<string, unknown>;
      return (
        shape.required.every((k) => Object.hasOwn(record, k)) &&
        Object.keys(record).every(
          (k) => Object.hasOwn(shape.properties!, k) && accepts(shape.properties![k]!, record[k]),
        )
      );
    }
    default:
      return false;
  }
}

// A generated entry binds public schema data to this canonical implementation.
// Input is decoded before mapping so duplicate keys cannot be silently collapsed.
export function bindWire(
  descriptor: { build: Record<string, unknown>; schemas: Record<string, Shape> },
  versionLimit: number,
) {
  function checked(name: string, value: unknown) {
    if (!Object.hasOwn(descriptor.schemas, name) || !accepts(descriptor.schemas[name]!, value))
      throw Error('invalid');
  }
  function parse(name: string, bytes: Uint8Array, max: number) {
    const value = decode(bytes, max);
    checked(name, value);
    return value;
  }
  function encode(name: string, value: unknown, max: number): Uint8Array {
    checked(name, value);
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    parse(name, bytes, max);
    return bytes;
  }
  function negotiate(bytes: Uint8Array) {
    try {
      const value = parse('Version', bytes, versionLimit) as { build: Record<string, unknown> };
      return Object.entries(descriptor.build).every(([k, v]) => value.build[k] === v)
        ? value
        : null;
    } catch {
      return null;
    }
  }
  return { parse, encode, negotiate };
}
