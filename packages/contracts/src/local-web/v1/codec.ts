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
  ]);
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
  type?: string;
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
