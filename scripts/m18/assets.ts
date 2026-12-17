import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { type Build } from '@freezeci/contracts/local-web/v1';

const types = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
} as const;
type Kind = keyof typeof types;
type Entry = { kind: Kind; size: number; sha256: string };
export type Manifest = {
  build: Build;
  entries: Record<string, Entry>;
  csp: string;
  inlineBytes: number;
  inlineRaw: number;
};
type Node = DefaultTreeAdapterMap['node'];

export function sha(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

function reject(): never {
  throw new Error('Unsafe static export');
}

export function inlinePolicy(html: Buffer, assets?: Set<string>) {
  const scripts = new Set<string>();
  const styles = new Set<string>();
  const code: string[] = [];
  function visit(node: Node) {
    if ('tagName' in node) {
      if (['base', 'object', 'embed', 'iframe', 'form'].includes(node.tagName)) reject();
      for (const attr of node.attrs) {
        if (
          assets &&
          ((node.tagName === 'script' && attr.name === 'src') ||
            (node.tagName === 'link' && attr.name === 'href'))
        ) {
          if (!/^\/_next\/static\/[a-z0-9_./~-]+\.(?:js|css|woff2?)$/i.test(attr.value)) reject();
          assets.add(attr.value);
        }
        if (/^(on|style$|srcdoc$)/i.test(attr.name)) reject();
        if (
          ['src', 'href', 'action'].includes(attr.name) &&
          !(node.tagName === 'a' && attr.name === 'href' && attr.value === '#main') &&
          !/^\/(?!\/)[a-z0-9_./%~-]+$/i.test(attr.value)
        )
          reject();
      }
      if (node.tagName === 'style' || node.tagName === 'script') {
        const external = node.attrs.find((a) => a.name === 'src');
        const source = node.childNodes
          .map((child) => ('value' in child ? child.value : reject()))
          .join('');
        if (external) {
          if (!/^\/_next\/static\/[a-z0-9_./~-]+\.js$/i.test(external.value) || source) reject();
        } else if (source) {
          const hash = "'sha256-" + createHash('sha256').update(source).digest('base64') + "'";
          if (node.tagName === 'style') styles.add(hash);
          else {
            scripts.add(hash);
            code.push(source);
          }
        }
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  }
  visit(parse(new TextDecoder('utf-8', { fatal: true }).decode(html)));
  const csp = [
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
  if (Buffer.byteLength(csp) > 8192) reject();
  return {
    csp,
    inlineRaw: Buffer.byteLength(code.join('\n')),
    inlineBytes: code.length ? gzipSync(code.join('\n'), { level: 9 }).length : 0,
  };
}

// No request value is ever resolved on disk. The harness snapshots verified
// bytes in memory and serves only the explicit application surface.
export function snapshot(root: string, build: Build, expectedDigest?: string, paired = false) {
  if (realpathSync(root) !== resolve(root)) reject();
  const files = new Map<string, Buffer>();
  const entries: Record<string, Entry> = {};
  let total = 0;
  function add(route: string, file: string, kind: Kind) {
    const stat = lstatSync(file);
    total += stat.size;
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 8 * 1024 * 1024 ||
      total > 32 * 1024 * 1024 ||
      files.size >= 512 ||
      files.has(route) ||
      realpathSync(file) !== resolve(file)
    )
      reject();
    const content = readFileSync(file);
    if (stat.size !== content.length) reject();
    if (
      kind !== 'woff2' &&
      kind !== 'woff' &&
      /(?:sourceMappingURL=|FREEZECI_PRIVATE_CANARY|MOCK_SERVICE_WORKER|__M18_DEV_ONLY__|__VITEST__|__playwright__binding__|axe\.run\(|webpackHotUpdate|react-refresh\/runtime|@freezeci\/(?:storage-local|engine|local-api|sdk))/.test(
        content.toString(),
      )
    )
      reject();
    files.set(route, content);
    entries[route] = { kind, size: content.length, sha256: sha(content) };
  }
  function visit(dir: string, depth: number) {
    if (depth > 8 || !lstatSync(join(root, dir)).isDirectory()) reject();
    for (const name of readdirSync(join(root, dir)).sort()) {
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.~-]*$/.test(name)) reject();
      const relative = dir + '/' + name;
      const path = join(root, relative);
      const stat = lstatSync(path);
      if (stat.isDirectory()) visit(relative, depth + 1);
      else if (!stat.isFile()) reject();
      else if (!name.endsWith('.LICENSE.txt')) {
        const suffix = name.split('.').at(-1);
        if (suffix !== 'woff2' && suffix !== 'woff' && suffix !== 'js' && suffix !== 'css')
          reject();
        add('/' + relative, path, suffix);
      }
    }
  }
  add('/', join(root, paired ? 'pair' : '', 'index.html'), 'html');
  if (!lstatSync(join(root, '_next')).isDirectory()) reject();
  visit('_next/static', 0);
  // The pairing route has no lazy imports. Only its initial references,
  // including preloaded fonts, may cross into the installed companion.
  const required = new Set(['/']);
  const policy = inlinePolicy(files.get('/')!, paired ? required : undefined);
  if (paired) {
    if (
      ![...required].some((r) => r.endsWith('.js')) ||
      ![...required].some((r) => r.endsWith('.css'))
    )
      reject();
    for (const path of required) {
      const bytes = files.get(path);
      if (
        !bytes ||
        /(?:Local interface check|Resize the panels|Compatibility details|\/chunks\/app\/page-)/.test(
          bytes.toString(),
        )
      )
        reject();
    }
    for (const path of files.keys())
      if (!required.has(path)) {
        files.delete(path);
        delete entries[path];
      }
  }
  const manifest: Manifest = { build, entries, ...policy };
  if (paired) manifest.csp = manifest.csp.replace("connect-src 'none'", "connect-src 'self'");
  const digest = sha(JSON.stringify(manifest));
  if (expectedDigest !== undefined && expectedDigest !== digest)
    throw new Error('Static asset integrity mismatch');
  return {
    manifest,
    digest,
    read(route: string) {
      const body = files.get(route);
      if (!body) return null;
      const entry = entries[route]!;
      if (sha(body) !== entry.sha256) reject();
      return { body: Buffer.from(body), type: types[entry.kind] };
    },
  };
}
