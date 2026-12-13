import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { z } from 'zod';
import { Id, Marker, markerFor } from '@freezeci/contracts';
import { fail, FreezeError } from './errors.js';
import { HexId } from './docker.js';
import { docker } from './process.js';
import { json, validated } from './files.js';

// Internal-only Compose networks do not consistently publish ports across engines.
// An approved host relays fixed synthetic requests instead. It forwards no headers,
// cookies, user input, credentials or response redirects from the container.
const REQUEST = `
  const [method,path]=process.argv.slice(1);
  const stop=()=>process.exit(1);
  const request=require('node:http').request({
    host:'127.0.0.1',port:3000,path,method,agent:false,signal:AbortSignal.timeout(20000)
  },response=>{
    const chunks=[];
    let length=0;
    response.on('error',stop).on('data',chunk=>{
      length+=chunk.length;
      if(length>32000)stop();
      chunks.push(chunk);
    }).on('end',()=>process.stdout.write(JSON.stringify({
      status:response.statusCode,body:Buffer.concat(chunks).toString('utf8')
    })));
  });
  request.on('error',stop).end();`;
export async function requestApp(container: string, method: 'GET' | 'POST', path: string) {
  if (
    !(path === '/health' && method === 'GET') &&
    !(path.startsWith('/checkout/') && Marker.safeParse(path.slice('/checkout/'.length)).success)
  )
    fail('PERM', 'Unexpected app route', 'Use a fixture path.');
  const bytes = await docker(
    ['exec', HexId.parse(container), 'node', '-e', REQUEST, method, path],
    { timeout: 45_000, maxBytes: 65536 },
  );
  return validated(
    z.strictObject({ status: z.int().min(100).max(599), body: z.string().max(32000) }),
    json(bytes),
    'checkout response',
  );
}
export async function verifyReady(container: string, mode: 'source' | 'restored') {
  return checkReadiness(mode, () => requestApp(container, 'GET', '/health'));
}

// Only the side-effect-free readiness read may be repeated. Never replay the
// purchase, a browser assertion or an invalid mock/provider response.
export async function checkReadiness(
  mode: 'source' | 'restored',
  read: () => Promise<{ status: number; body: string }>,
) {
  let response;
  try {
    response = await read();
  } catch (error) {
    if (!(error instanceof FreezeError) || error.family !== 'ENV') throw error;
  }
  if (!response || response.status === 503) response = await read();
  if (response.status !== 200)
    fail('RST', 'Health check failed', 'Check the database and matching image.');
  validated(
    z.strictObject({
      ready: z.literal(true),
      mode: z.literal(mode),
      payments: z.literal('in-process-fake'),
      jobs: z.literal(false),
      migrations: z.literal(false),
      webhooks: z.literal(false),
    }),
    json(response.body),
    'mock settings',
  );
}

export async function openBridge(container: string, runId: string, mode: 'source' | 'restored') {
  HexId.parse(container);
  Id.parse(runId);
  const allowed = new Set([0, 1].map((i) => '/checkout/' + markerFor(runId, i === 1 ? 1 : 0)));
  const session = mode === 'restored' ? randomBytes(24).toString('hex') : '';
  let host = '';
  let busy = 0;
  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url ?? '';
    const method = req.method;
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', mode === 'source' ? 'same-origin' : 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site' ||
      busy >= 4 ||
      (req.headers['content-length'] && req.headers['content-length'] !== '0') ||
      req.headers['transfer-encoding']
    ) {
      res.writeHead(403).end();
      return;
    }
    if (session && method === 'GET' && path === '/open/' + session) {
      res.setHeader('Set-Cookie', 'fz=' + session + '; HttpOnly; SameSite=Strict; Path=/checkout/');
      res.writeHead(303, { Location: '/checkout/' + markerFor(runId, 0) }).end();
      return;
    }
    if (
      (session && req.headers.cookie !== 'fz=' + session) ||
      !allowed.has(path) ||
      (method !== 'GET' &&
        !(method === 'POST' && mode === 'source' && req.headers.origin === 'http://' + host))
    ) {
      res.writeHead(403).end();
      return;
    }
    busy++;
    try {
      const response = await requestApp(container, method, path);
      if (response.status === 303 && method === 'POST') {
        res.writeHead(303, { Location: path }).end();
        return;
      }
      if (response.status !== 200) {
        res.writeHead(response.status === 404 ? 404 : 502).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(response.body);
    } finally {
      busy--;
    }
  };
  const server = createServer(
    { maxHeaderSize: 4096, requestTimeout: 12_000, headersTimeout: 5000 },
    (req, res) => {
      void serve(req, res).catch(() => {
        res.writeHead(502).end();
      });
    },
  );
  server.maxConnections = 10;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    fail('ENV', 'Loopback unavailable', 'Allow a local ephemeral port.');
  host = '127.0.0.1:' + address.port;
  return {
    origin: 'http://' + host,
    launchUrl: 'http://' + host + (session ? '/open/' + session : ''),
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}
