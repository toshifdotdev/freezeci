import express from 'express';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { Dashboard } from '@freezeci/local/dashboard';
import { dto, type Wire } from '@freezeci/contracts/local-web/v1/protected';
import {
  boundary,
  pairingPage,
  endpoints,
  message,
  metadata,
  prefix,
  privacy,
  problem,
  type Route,
} from './routes.js';
import { sessions, deny, Boundary } from './sessions.js';
import { handle } from './controller.js';

type Asset = { data: string; sha: string; type: string; uncompressedSize?: number };
export type Assets = { build: Wire['Build']; csp: string; files: Record<string, Asset> };
// Only the sealed companion supplies these entries. Never decompress a request.
export function assetBytes(entry: Asset) {
  let bytes: Buffer = Buffer.from(entry.data, 'base64');
  const size = entry.uncompressedSize;
  if (size !== undefined) {
    if (!Number.isSafeInteger(size) || size <= 0 || size > 8 * 1024 * 1024) deny(503, 'integrity');
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: size, chunkSize: Math.max(64, size + 1) });
    } catch {
      deny(503, 'integrity');
    }
    if (bytes.length !== size) deny(503, 'integrity');
  }
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha) deny(503, 'integrity');
  return bytes;
}
export function serve(assets: Assets, path: string, res: ServerResponse) {
  if (!Object.hasOwn(assets.files, path)) deny(404, 'asset');
  const entry = assets.files[path]!;
  const bytes = assetBytes(entry);
  res.setHeader('Content-Security-Policy', assets.csp);
  res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': bytes.length });
  res.end(bytes);
}

// Parse exact wire boundaries before Express sees a request. Never delegate
// file selection, body parsing, authority or error serialization to middleware.
export async function start(api: Dashboard, assets: Assets, port: 0 | 4747) {
  if (port !== 0 && port !== 4747) deny(403, 'port');
  const build = dto.Build.parse(assets.build);
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.disable('trust proxy');
  app.disable('query parser');
  app.enable('strict routing');
  app.enable('case sensitive routing');
  const routing = new WeakMap<
    IncomingMessage,
    { name: Route; id: string; arrival: number; timingWindow: symbol | undefined }
  >();
  // Foreground diagnostics only. Retain one numeric sample and never a request identifier.
  let timingWindow: symbol | undefined;
  let last: number[] = [];
  function record(key: symbol, total: number, activity: number, scope: number, projection: number) {
    if (key !== timingWindow) return;
    last = [
      last[0]! + 1,
      ...[total, activity, scope, projection].map((ms) => Math.ceil(ms * 1000)),
    ];
  }
  let origin = '',
    stopping = false;
  for (const [name, method, path] of endpoints) {
    const router = app.route(prefix + path);
    const controller = async (req: express.Request, res: express.Response) => {
      try {
        const choice = routing.get(req);
        if (!choice || name !== choice.name || req.method !== method || stopping)
          deny(403, 'route');
        const headers = metadata(req, build, name);
        privacy(res, headers.request);
        const m = await message(req, name, headers);
        if (stopping || res.destroyed) deny(503, 'shutdown');
        const key = choice.timingWindow;
        await handle(
          api,
          auth,
          build,
          res,
          name,
          choice.id,
          m,
          name === 'overview' && key
            ? { arrival: choice.arrival, record: record.bind(null, key) }
            : undefined,
        );
      } catch (error) {
        problem(res, error);
      }
    };
    if (method === 'POST') router.post(controller);
    else if (method === 'DELETE') router.delete(controller);
    else if (method === 'GET') router.get(controller);
    else if (method === 'PUT') router.put(controller);
    else {
      const unsupported: never = method;
      throw Error(unsupported);
    }
  }
  app.use((_req, res) => problem(res, new Boundary(404, 'route')));
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      void _next;
      problem(res, error);
    },
  );
  const server = createServer(
    {
      maxHeaderSize: 8192,
      requestTimeout: 8000,
      headersTimeout: 5000,
      keepAliveTimeout: 3000,
      connectionsCheckingInterval: 1000,
      requireHostHeader: true,
    },
    (req, res) => {
      const arrival = timingWindow ? performance.now() : 0;
      try {
        privacy(res);
        if (stopping || !origin) deny(503, 'shutdown');
        const choice = boundary(req, origin);
        if (!choice) return serve(assets, pairingPage(req.url!) ? '/' : req.url!, res);
        routing.set(req, { ...choice, arrival, timingWindow });
        app(req, res);
      } catch (error) {
        problem(res, error);
      }
    },
  );
  server.maxHeadersCount = 0;
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 128;
  server.setTimeout(15000);
  for (const name of ['checkContinue', 'checkExpectation'] as const)
    server.on(name, (_req: IncomingMessage, res: ServerResponse) => {
      privacy(res);
      problem(res, new Boundary(403, 'transport'));
    });
  server.on('clientError', (_err, socket) => socket.destroy());
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (
    !address ||
    typeof address === 'string' ||
    address.address !== '127.0.0.1' ||
    !address.port ||
    (port && port !== address.port)
  ) {
    server.close();
    deny(503, 'address');
  }
  origin = 'http://127.0.0.1:' + address.port;
  const auth = sessions(build, origin, api.revoke);
  const timer = setInterval(() => {
    try {
      auth.sweep();
      api.tick();
    } catch {
      auth.all();
    }
  }, 250);
  timer.unref();
  let result: Promise<void> | undefined;
  function close() {
    if (!result) {
      stopping = true;
      timingWindow = undefined;
      last = [];
      clearInterval(timer);
      auth.all();
      result = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }).finally(() => api.close());
    }
    return result;
  }
  server.on('error', () => {
    void close().catch(() => {});
  });
  return {
    origin,
    issue: auth.issue,
    ids: auth.ids,
    revoke: auth.revoke,
    all: auth.all,
    close,
    timing: (enable?: boolean) => {
      if (enable !== undefined && !stopping) {
        timingWindow = enable ? Symbol() : undefined;
        last = enable ? [0, 0, 0, 0, 0] : [];
      }
      return last.slice();
    },
  };
}
