// Public, synthetic preview only. Use the same allowlist on both ends. No
// archive member becomes a filesystem path, URL override or executable input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { stored } from './m183-stored.mts';

export const limit = 16000000;
export const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const content = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
};
const routes = new Set([
  '/',
  ...'start overview investigations investigation evidence restore environments workbench database logs runner projects storage diagnostics settings'
    .split(' ')
    .map((id) => '/' + id + '/'),
]);

function policy(html: string) {
  const scripts = new Set<string>(),
    styles = new Set<string>();
  for (const match of html.matchAll(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    if (!match[2]) continue;
    const hash = "'sha256-" + createHash('sha256').update(match[2]).digest('base64') + "'";
    (match[1] === 'style' ? styles : scripts).add(hash);
  }
  assert(scripts.size);
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "script-src-attr 'none'",
    "style-src-attr 'none'",
    ["script-src 'self'", ...scripts].join(' '),
    ["style-src 'self'", ...styles].join(' '),
    "font-src 'self'",
    "img-src 'self'",
    "connect-src 'none'",
    "worker-src 'none'",
  ].join('; ');
}

export function openAssets(bytes: Buffer, expected: string, revision: string) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert(bytes.length > 0 && bytes.length <= limit && digest(bytes) === expected);
  const count = bytes.readUInt16LE(bytes.length - 12);
  assert(count >= 3 && count <= 512);
  const files = new Map<string, { body: Buffer; type: string }>();
  const members = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const size = bytes.readUInt32LE(offset + 18),
      n = bytes.readUInt16LE(offset + 26);
    const start = offset + 30 + n;
    assert(n > 0 && n <= 300 && size > 0 && start + size < bytes.length);
    const name = bytes.toString('latin1', offset + 30, start);
    assert(
      i === 0
        ? name === 'index.html'
        : /^_next\/static\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*\/){0,8}[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*\.(?:js|css|woff2?)$/.test(
            name,
          ),
    );
    const key = i === 0 ? '/' : '/' + name;
    assert(!files.has(key));
    const extension = name.split('.').at(-1)! as keyof typeof content;
    const body = bytes.subarray(start, start + size);
    if (extension === 'woff' || extension === 'woff2') {
      assert.equal(body.toString('latin1', 0, 4), extension === 'woff' ? 'wOFF' : 'wOF2');
    } else {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
      assert(
        !/sourceMappingURL=|FREEZECI_PRIVATE_CANARY|BEGIN [A-Z ]*PRIVATE KEY|X-Freezeci-Proof|\/local\/v1\/session\/exchange|Notification\.requestPermission\(|\/home\/runner\/work\/|webpackHotUpdate|@freezeci\/(?:storage-local|engine|local-api|sdk)/i.test(
          text,
        ),
      );
    }
    members.push({ name, bytes: body });
    files.set(key, { body, type: content[extension] });
    offset = start + size;
  }
  assert(stored(members, limit).equals(bytes));
  const html = files.get('/')!.body.toString();
  assert(html.includes(revision));
  const required = new Set(
    [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1]!),
  );
  assert.equal(required.size, files.size - 1);
  for (const route of required) assert(files.has(route));
  assert(
    [...required].some((name) => name.endsWith('.js')) &&
      [...required].some((name) => name.endsWith('.css')),
  );
  return { files, csp: policy(html) };
}

export async function servePreview(assets: ReturnType<typeof openAssets>) {
  let host = '';
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
    (req, res) => {
      const site = req.headers['sec-fetch-site'];
      const url = req.url ?? '';
      const file = assets.files.get(routes.has(url) ? '/' : url);
      const headers = {
        'Content-Security-Policy': assets.csp,
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Permissions-Policy':
          'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=()',
      };
      if (
        !host ||
        !file ||
        req.socket.remoteAddress !== '127.0.0.1' ||
        req.method !== 'GET' ||
        req.headers.host !== host ||
        req.headersDistinct.host?.length !== 1 ||
        (req.headersDistinct.origin &&
          (req.headersDistinct.origin.length !== 1 || req.headers.origin !== 'http://' + host)) ||
        (site !== undefined && site !== 'none' && site !== 'same-origin') ||
        Object.keys(req.headers).some((name) =>
          /^(?:authorization|proxy-authorization|cookie|x-forwarded-|forwarded|upgrade$|content-length|transfer-encoding)/.test(
            name,
          ),
        )
      ) {
        res.writeHead(403, headers).end();
        return;
      }
      res
        .writeHead(200, {
          ...headers,
          'Content-Type': file.type,
          'Content-Length': file.body.length,
        })
        .end(file.body);
    },
  );
  server.maxConnections = 24;
  server.on('upgrade', (_, socket) => socket.destroy());
  server.listen({ host: '127.0.0.1', port: 0, exclusive: true });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object' && address.address === '127.0.0.1');
  host = '127.0.0.1:' + address.port;
  return {
    origin: 'http://' + host,
    async close() {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}
