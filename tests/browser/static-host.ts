import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { Version } from '@freezeci/contracts/local-web/v1';
import type { snapshot } from '../../scripts/m18/assets.ts';

// Test fixture only. No host adapter, project handles, cookies or pairing.
export async function serve(assets: ReturnType<typeof snapshot>, version = true) {
  let host = '';
  const server = createServer({ maxHeaderSize: 8192 }, (req, res) => {
    const headers = {
      'Content-Security-Policy': assets.manifest.csp,
      'Cache-Control': 'no-store',
      'X-Request-ID': randomUUID(),
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy':
        'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()',
    };
    function refuse(status: number) {
      res.writeHead(status, headers).end();
    }
    const site = req.headers['sec-fetch-site'];
    // Chromium's HTTPS navigation preference does not request a protocol switch.
    const preference = req.headersDistinct['upgrade-insecure-requests'];
    if (
      !host ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.headers.host !== host ||
      req.headersDistinct.host?.length !== 1 ||
      (req.headersDistinct.origin &&
        (req.headersDistinct.origin.length !== 1 || req.headers.origin !== 'http://' + host)) ||
      (preference !== undefined && (preference.length !== 1 || preference[0] !== '1')) ||
      Object.keys(req.headers).some(
        (name) =>
          name !== 'upgrade-insecure-requests' &&
          /^(forwarded|x-forwarded-|authorization|cookie|upgrade)/.test(name),
      ) ||
      req.headers.connection
        ?.split(',')
        .some((token) => token.trim().toLowerCase() === 'upgrade') ||
      (site !== undefined && site !== 'none' && site !== 'same-origin')
    )
      return refuse(403);
    if (req.method !== 'GET') return refuse(405);
    if (
      req.headers['transfer-encoding'] !== undefined ||
      req.headers['content-length'] !== undefined
    )
      return refuse(403);
    if (version && req.url === '/local/v1/version') {
      const body = Version.parse({
        schema: 'freezeci.local-web.version/1',
        build: assets.manifest.build,
        challenge: randomBytes(32).toString('hex'),
      });
      res
        .writeHead(200, { ...headers, 'Content-Type': 'application/json' })
        .end(JSON.stringify(body));
      return;
    }
    const file = assets.read(req.url ?? '');
    if (!file) return refuse(404);
    res.writeHead(200, { ...headers, 'Content-Type': file.type }).end(file.body);
  });
  server.on('upgrade', (_, socket) => {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string' || addr.address !== '127.0.0.1') {
    server.close();
    throw new Error('Invalid loopback listener');
  }
  host = '127.0.0.1:' + addr.port;
  return {
    origin: 'http://' + host,
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
