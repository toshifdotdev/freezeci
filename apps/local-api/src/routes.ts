import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  decode,
  instruction,
  responseLimit,
  type reasons,
} from '@freezeci/contracts/local-web/v1/codec';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import { Boundary, deny, type Headers, type Message } from './sessions.js';

export const prefix = '/local/v1/';
// These are exact addresses for the same public pairing document. Never
// infer an API selection, project, or authority from a document request.
export function pairingPage(path: string) {
  return (
    path === '/' ||
    path === '/projects/' ||
    path === '/start/' ||
    path === '/overview/' ||
    path === '/investigations/' ||
    path === '/investigation/' ||
    path === '/evidence/' ||
    path === '/restore/' ||
    path === '/environments/' ||
    path === '/workbench/' ||
    path === '/database/' ||
    path === '/diagnostics/' ||
    path === '/settings/' ||
    path === '/storage/' ||
    path === '/runner/' ||
    path === '/logs/'
  );
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex = /^[a-f0-9]{64}$/;
export const endpoints = [
  ['version', 'GET', 'version'],
  ['exchange', 'POST', 'session/exchange'],
  ['close', 'DELETE', 'session'],
  ['capabilities', 'GET', 'capabilities'],
  ['discover', 'POST', 'projects/discovery'],
  ['configuration', 'POST', 'configuration/preview'],
  ['config', 'GET', 'projects/:id/config'],
  ['projects', 'GET', 'projects'],
  ['diagnostics', 'GET', 'diagnostics'],
  ['report', 'POST', 'diagnostics/preview'],
  ['storage', 'GET', 'storage'],
  ['dependencies', 'POST', 'storage/dependencies'],
  ['findings', 'POST', 'findings/read'],
  ['channels', 'POST', 'channels/read'],
  ['facts', 'POST', 'queries'],
  ['comparison', 'POST', 'comparisons'],
  ['environments', 'GET', 'environments'],
  ['checkpoints', 'GET', 'checkpoints'],
  ['saved', 'GET', 'investigations/saved'],
  ['search', 'POST', 'investigations/search'],
  ['investigation', 'GET', 'investigations/:id'],
  ['components', 'GET', 'captures/:id/components'],
  ['component', 'GET', 'components/:id'],
  ['overview', 'GET', 'overview'],
  ['preferences', 'GET', 'preferences'],
  ['validate', 'POST', 'preferences/validate'],
  ['save', 'PUT', 'preferences/presentation'],
  ['preview', 'POST', 'plans'],
  ['decision', 'GET', 'plans/:id'],
  ['submit', 'POST', 'operations'],
  ['list', 'GET', 'operations'],
  ['status', 'GET', 'operations/:id'],
  ['watch', 'GET', 'operations/:id/events'],
  ['cancel', 'POST', 'operations/:id/cancel'],
] as const;
export type Route = (typeof endpoints)[number][0];
export function route(path: string, method: string) {
  const parts = path.split('/');
  let found = false;
  for (const [name, verb, pattern] of endpoints) {
    const template = (prefix + pattern).split('/');
    if (
      template.length !== parts.length ||
      !template.every((part, i) => (part === ':id' ? uuid.test(parts[i]!) : part === parts[i]))
    )
      continue;
    found = true;
    if (verb === method) return { name, id: parts[template.indexOf(':id')] ?? '' };
  }
  return found ? deny(405, 'method') : deny(404, 'path');
}
export function privacy(res: ServerResponse, requestId = randomUUID() as string) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Request-ID', requestId);
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=()',
  );
}
export function send<K extends keyof Wire>(
  res: ServerResponse,
  name: K,
  value: Wire[K],
  status = 200,
) {
  const raw = Buffer.from(JSON.stringify(dto[name].parse(value)));
  const limit = responseLimit(name);
  if (raw.length > limit) deny(503, 'projection');
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': raw.length });
  res.end(raw);
}
function reason(error: unknown): keyof typeof reasons {
  if (error instanceof Boundary) return error.status;
  if (
    error instanceof Error &&
    'status' in error &&
    [401, 404, 409, 422, 429, 503].includes(Number(error.status))
  )
    return Number(error.status) as keyof typeof reasons;
  return 503;
}
export function problem(res: ServerResponse, error: unknown) {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  res.shouldKeepAlive = false;
  const status = reason(error);
  const read = res.req.method === 'GET';
  const id = String(res.getHeader('X-Request-ID') ?? '');
  const requestId = uuid.test(id) ? id : randomUUID();
  privacy(res, requestId);
  send(
    res,
    'ResponseProblem',
    { schema: 'freezeci.local-web.problem/1', requestId, ...instruction(status, read) },
    status,
  );
}

export function boundary(req: IncomingMessage, origin: string) {
  const socket = req.socket;
  if (
    socket.remoteAddress !== '127.0.0.1' ||
    socket.localAddress !== '127.0.0.1' ||
    'http://127.0.0.1:' + socket.localPort !== origin
  )
    deny(403, 'peer');
  if (req.httpVersion !== '1.1') deny(400, 'protocol');
  const seen = new Set<string>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i]!.toLowerCase();
    if (seen.has(key)) deny(400, 'duplicate');
    seen.add(key);
    if (
      /^(?:forwarded|x-forwarded.*|x-real-ip|x-original.*|x-rewrite.*|proxy-.*|via|x-http-method.*|x-method.*|cookie|expect|upgrade|te|trailer|transfer-encoding|content-encoding|range|access-control-.*|service-worker|purpose|sec-purpose|next-router-.*|rsc)$/.test(
        key,
      )
    )
      deny(403, 'transport');
  }
  const path = req.url ?? '',
    method = req.method ?? '';
  const h = req.headers;
  if (
    'http://' + h.host !== origin ||
    !seen.has('host') ||
    (h.origin !== undefined && h.origin !== origin)
  )
    deny(403, 'origin');
  if (h.connection && !/^(keep-alive|close)$/i.test(h.connection)) deny(403, 'connection');
  if (
    !/^\/(?!\/)[a-zA-Z0-9._~/-]*$/.test(path) ||
    path.includes('//') ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)
  )
    deny(400, 'alias');
  if (
    method !== 'POST' &&
    method !== 'PUT' &&
    (h['content-type'] !== undefined ||
      (h['content-length'] !== undefined && (method !== 'DELETE' || h['content-length'] !== '0')))
  )
    deny(400, 'body');
  if (!path.startsWith(prefix)) {
    if (method !== 'GET') deny(405, 'method');
    const nav = pairingPage(path);
    if (
      nav
        ? h['sec-fetch-dest'] !== 'document' ||
          h['sec-fetch-mode'] !== 'navigate' ||
          !['none', 'same-origin'].includes(String(h['sec-fetch-site']))
        : h['sec-fetch-site'] !== 'same-origin' ||
          !['font', 'script', 'style', 'image'].includes(String(h['sec-fetch-dest']))
    )
      deny(403, 'navigation');
    if (
      h['upgrade-insecure-requests'] !== undefined &&
      (!nav || h['upgrade-insecure-requests'] !== '1')
    )
      deny(403, 'navigation');
    if (h.authorization || [...seen].some((k) => k.startsWith('x-freezeci-')))
      deny(403, 'credential');
    return null;
  }
  if (
    h['sec-fetch-site'] !== 'same-origin' ||
    h['sec-fetch-dest'] !== 'empty' ||
    !['cors', 'same-origin'].includes(String(h['sec-fetch-mode'])) ||
    h['upgrade-insecure-requests'] !== undefined ||
    (method !== 'GET' && h.origin !== origin)
  )
    deny(403, 'metadata');
  return route(path, method);
}
export function metadata(req: IncomingMessage, build: Wire['Build'], name: Route): Headers {
  const get = (k: string) => String(req.headers['x-freezeci-' + k] ?? '');
  const request = get('request'),
    proof = get('proof'),
    nonce = get('nonce'),
    cursor = get('cursor'),
    views = get('views');
  if (get('contract') !== build.contract || get('revision') !== build.revision) deny(409, 'build');
  if (!uuid.test(request)) deny(400, 'request');
  const scope = get('scope');
  if (
    [
      'projects',
      'discover',
      'configuration',
      'config',
      'overview',
      'facts',
      'diagnostics',
      'report',
      'storage',
      'dependencies',
      'findings',
      'channels',
      'comparison',
      'environments',
      'checkpoints',
      'saved',
      'search',
      'investigation',
      'components',
      'component',
      'preferences',
      'validate',
      'save',
    ].includes(name)
      ? !hex.test(scope)
      : req.headers['x-freezeci-scope'] !== undefined
  )
    deny(400, 'scope');
  const paired = name !== 'version' && name !== 'exchange';
  const write = paired && req.method !== 'GET';
  const auth = req.headers.authorization;
  if (paired ? !auth || !/^Bearer [0-9a-f]{64}$/.test(auth) : auth !== undefined)
    deny(401, 'bearer');
  if (name === 'version' ? proof !== '' : !/^([0-9a-f]{128})$/.test(proof)) deny(401, 'proof');
  if (write ? !hex.test(nonce) : !!nonce) deny(403, 'nonce');
  if (cursor && (!['watch', 'list'].includes(name) || !hex.test(cursor))) deny(400, 'cursor');
  if (views) {
    const ids = views.split(',');
    if (
      name !== 'capabilities' ||
      ids.length > 8 ||
      new Set(ids).size !== ids.length ||
      ids.some((v) => !uuid.test(v))
    )
      deny(400, 'views');
  }
  for (const key of Object.keys(req.headers))
    if (
      key.startsWith('x-freezeci-') &&
      !['contract', 'revision', 'request', 'proof', 'nonce', 'cursor', 'views', 'scope'].includes(
        key.slice(11),
      )
    )
      deny(400, 'header');
  return { request, scope, proof, nonce, cursor, views, bearer: auth?.slice(7) ?? '' };
}
export async function message(
  req: IncomingMessage,
  name: Route,
  headers: Headers,
): Promise<Message> {
  const method = req.method!,
    path = req.url!;
  const chunks: Buffer[] = [];
  if (method === 'POST' || method === 'PUT') {
    const size = req.headers['content-length'];
    if (!size || !/^([1-9][0-9]{0,8})$/.test(size)) deny(400, 'length');
    if (
      Number(size) >
      (name === 'exchange'
        ? 1024
        : name === 'submit'
          ? 2048
          : name === 'validate' || name === 'save'
            ? 8192
            : 16384)
    )
      deny(413, 'length');
    if (req.headers['content-type'] !== 'application/json') deny(415, 'type');
    let total = 0;
    for await (const part of req) {
      if (!Buffer.isBuffer(part) || (total += part.length) > Number(size)) deny(400, 'length');
      chunks.push(part);
    }
    if (!req.complete || total !== Number(size)) deny(400, 'short');
  }
  return { ...headers, method, path, bytes: Buffer.concat(chunks) };
}
export function payload<
  K extends
    | 'FactRequest'
    | 'Configuration'
    | 'DiagnosticSelection'
    | 'StorageSelection'
    | 'Discovery'
    | 'InvestigationSearch'
    | 'Exchange'
    | 'Intent'
    | 'Cancellation'
    | 'Submit'
    | 'Save'
    | 'Draft',
>(m: Message, key: K): Wire[K] {
  try {
    return dto[key].parse(
      decode(m.bytes, key === 'Save' || key === 'Draft' ? 8192 : 16384),
    ) as Wire[K];
  } catch {
    return deny(400, 'payload');
  }
}
