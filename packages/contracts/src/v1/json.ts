import { ContractError } from './errors.js';

// JSON.parse alone discards duplicate keys. Inspect the grammar before decoding
// the object, comparing decoded keys (including Unicode escapes) at each depth.
export const maxDocumentBytes = 262144;
export function decodeDocument(bytes: Uint8Array): unknown {
  if (bytes.byteLength > maxDocumentBytes) throw new ContractError('limit-exceeded');
  const invalid = (): never => {
    throw new ContractError('malformed-document');
  };
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return invalid();
  }
  let i = 0,
    remaining = 16000;
  const space = () => {
    while (i < source.length && /[ \n\r\t]/.test(source.charAt(i))) i++;
  };
  function string(): string {
    const start = i;
    if (source[i++] !== '"') return invalid();
    while (i < source.length) {
      const c = source[i++];
      if (c === '\\') i++;
      if (c === '"') {
        const s: string = JSON.parse(source.slice(start, i));
        if (/[\uD800-\uDFFF]/u.test(s)) invalid();
        return s;
      }
    }
    return invalid();
  }
  function value(depth: number) {
    if (depth > 24 || --remaining < 0) throw new ContractError('limit-exceeded');
    space();
    const opener = source[i];
    if (opener === '"') {
      string();
      return;
    }
    if (opener === '{' || opener === '[') {
      const end = opener === '{' ? '}' : ']',
        keys = new Set<string>();
      i++;
      space();
      if (source[i] !== end)
        for (;;) {
          if (opener === '{') {
            const key = string();
            if (keys.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) invalid();
            keys.add(key);
            space();
            if (source[i++] !== ':') invalid();
          }
          value(depth + 1);
          space();
          if (source[i] !== ',') break;
          i++;
          space();
        }
      if (source[i++] !== end) invalid();
      return;
    }
    const start = i;
    while (i < source.length && !/[,\]}\n\r\t ]/.test(source.charAt(i))) i++;
    const atom = source.slice(start, i);
    if (
      !['true', 'false', 'null'].includes(atom) &&
      (!/^(?:0|[1-9]\d{0,15})$/.test(atom) || !Number.isSafeInteger(Number(atom)))
    )
      invalid();
  }
  try {
    value(0);
    space();
    if (i !== source.length) invalid();
    return JSON.parse(source) as unknown;
  } catch (e) {
    if (e instanceof ContractError) throw e;
    return invalid();
  }
}

// Canonical encoding is used only for validated v1 policy and plan bindings.
// Legacy signatures always cover the exact input bytes.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(record)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(record[k]))
        .join(',') +
      '}'
    );
  }
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  )
    return JSON.stringify(value);
  throw new ContractError('invalid-contract');
}
export async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
