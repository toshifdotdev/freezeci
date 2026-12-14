// The caller owns expiry, profile isolation and verified in-memory custody.
// No filesystem routes, pairing, service adapter or control endpoint.
import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';

export type View = {
  policy: string;
  read(route: string): { type: string; body: Buffer } | null;
};

export type Scenario = 'normal' | 'delay' | 'fail-once';

function permitted(req: IncomingMessage, host: string) {
  if (!host || req.socket.remoteAddress !== '127.0.0.1' || req.httpVersion !== '1.1') return false;
  const h = req.headers;
  const distinct = req.headersDistinct;
  if (
    h.host !== host ||
    (h.origin !== undefined && h.origin !== 'http://' + host) ||
    (h.connection !== undefined && !/^(close|keep-alive)$/i.test(h.connection)) ||
    (h['upgrade-insecure-requests'] !== undefined && h['upgrade-insecure-requests'] !== '1')
  )
    return false;
  for (const [key, values] of Object.entries(distinct)) {
    if (
      values?.length !== 1 ||
      (key !== 'upgrade-insecure-requests' &&
        /^(forwarded|x-forwarded|proxy-|authorization|cookie|upgrade|transfer-encoding|content-length|expect|te$|trailer|range|x-http-method)/.test(
          key,
        ))
    )
      return false;
  }
  const site = h['sec-fetch-site'];
  const dest = h['sec-fetch-dest'];
  const mode = h['sec-fetch-mode'];
  if (req.url === '/')
    return (
      (site === 'none' || site === 'same-origin') &&
      dest === 'document' &&
      mode === 'navigate' &&
      (site !== 'none' || h['sec-fetch-user'] === '?1')
    );
  return (
    site === 'same-origin' &&
    (mode === 'cors' || mode === 'no-cors') &&
    ((dest === 'script' && req.url?.endsWith('.js')) ||
      (dest === 'style' && req.url?.endsWith('.css')) ||
      (dest === 'font' && /\.woff2?$/.test(req.url ?? '')))
  );
}

export async function listen(view: View, scenario: Scenario, chunk: string) {
  if (scenario !== 'normal' && (!chunk.endsWith('.js') || !view.read(chunk)))
    throw new Error('Invalid detail route');
  let host = '';
  let faulted = false;
  let count = 0;
  let sent = 0;
  let closing = false;
  const timers = new Set<NodeJS.Timeout>();
  const headers = {
    'Content-Security-Policy': view.policy,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()',
  };
  const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
    const deny = (status: number) => {
      res.writeHead(status, { ...headers, Connection: 'close' }).end();
    };
    if (closing || ++count > 2048) return deny(429);
    if (req.method !== 'GET') return deny(405);
    if (!permitted(req, host)) return deny(403);
    const path = req.url ?? '';
    const asset = view.read(path);
    if (!asset) return deny(404);
    sent += asset.body.length;
    if (sent > 128 * 1024 * 1024) return deny(429);
    const send = () => {
      if (!closing && !res.destroyed)
        res.writeHead(200, { ...headers, 'Content-Type': asset.type }).end(asset.body);
    };
    if (scenario !== 'normal' && !faulted && path === chunk) {
      faulted = true;
      if (scenario === 'fail-once') {
        // A transport fault must not introduce a separate MIME-type refusal.
        res.writeHead(503, { ...headers, 'Content-Type': asset.type, 'Content-Length': '0' }).end();
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        send();
      }, 1800);
      timers.add(timer);
      return;
    }
    send();
  });
  server.maxConnections = 16;
  server.maxHeadersCount = 0; // Reject oversize header blocks, never silently truncate.
  server.maxRequestsPerSocket = 128;
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.setTimeout(10000);
  server.on('upgrade', (_, socket) => socket.destroy());
  server.on('connect', (_, socket) => socket.destroy());
  server.on('checkContinue', (_, res) => res.writeHead(403, { Connection: 'close' }).end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    server.close();
    throw new Error('Invalid listener');
  }
  host = '127.0.0.1:' + address.port;
  function stop() {
    if (closing) return;
    closing = true;
    clearTimeout(deadline);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    server.close();
    server.closeAllConnections();
  }
  const closed = once(server, 'close');
  const deadline = setTimeout(stop, 15 * 60 * 1000);
  return {
    origin: 'http://' + host,
    faulted: () => faulted,
    close: async () => {
      stop();
      await closed;
    },
  };
}
