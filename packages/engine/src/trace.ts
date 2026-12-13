import { crc32 } from 'node:zlib';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { Marker } from '@freezeci/contracts';
import { zipSync } from 'fflate';
import { fromBuffer } from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { fail } from './errors.js';
import { readBounded, safeDir } from './files.js';

function refused(): never {
  fail(
    'PERM',
    'Trace did not meet synthetic evidence policy',
    'Keep the trace local and inspect the fixture settings.',
  );
}
const sensitive =
  /["'](?:authorization|proxy-authorization|cookie|set-cookie|password|access_token|api[_-]?key|client[_-]?secret)["']\s*(?:,|:)[^\n]{0,512}/i;
const credential =
  /Bearer [\w.-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:postgres(?:ql)?|mysql):\/\/|\b(?:ghp_|github_pat_|AKIA)[\w-]{8,}|(?:^|[\\/])\.env\b/i;

function openZip(bytes: Buffer) {
  return new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, file) => {
        if (error || !file) reject(error ?? new Error('missing zip'));
        else resolve(file);
      },
    );
  });
}
function openEntry(zip: ZipFile, entry: Entry) {
  return new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error('missing entry'));
      else resolve(stream);
    });
  });
}
export async function checkTrace(bytes: Buffer, origin: string, marker: string) {
  if (!Marker.safeParse(marker).success || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin))
    refused();
  const expected = origin + '/checkout/' + marker;
  // Only the reviewed Playwright fixture can reach this path. Never treat this
  // structural/field screen as a sanitizer for arbitrary browser sessions.
  const zip = await openZip(bytes);
  try {
    if (zip.entryCount > 128) refused();
    let total = 0;
    let localRequest = false;
    const seen = new Set<string>();
    const cleaned: Record<string, Uint8Array> = Object.create(null);
    const processEntry = async (entry: Entry) => {
      const name = entry.fileName;
      if (
        !/^(?:(?:\d+-)?(?:test|trace)\.(?:trace|network|stacks)|resources\/[a-f0-9]{32,64}(?:\.(?:html|css|jpeg|jpg|png|json|txt|dat))?|(?:resources|screencast)\/page@[a-f0-9]+-\d+\.jpeg)$/.test(
          name,
        ) ||
        seen.has(name) ||
        entry.isEncrypted() ||
        ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000 ||
        ![0, 8].includes(entry.compressionMethod) ||
        entry.uncompressedSize > 4 * 1024 ** 2
      )
        refused();
      seen.add(name);
      const chunks: Buffer[] = [];
      for await (const chunk of await openEntry(zip, entry)) {
        total += chunk.length;
        if (total > 16 * 1024 ** 2) refused();
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks);
      if (body.length !== entry.uncompressedSize || crc32(body) !== entry.crc32) refused();
      if (/\.jpe?g$/.test(name)) {
        if (body[0] !== 255 || body[1] !== 216 || body.at(-2) !== 255 || body.at(-1) !== 217)
          refused();
        cleaned[name] = body;
        return;
      }
      const text = body.toString();
      if (sensitive.test(text) || credential.test(text)) refused();
      if (name.endsWith('.trace') || name.endsWith('.stacks')) {
        // Strip host checkout prefixes in Playwright's stack frames and assertion messages.
        const redacted = text
          .split('\n')
          .map((line) => {
            if (!line) return line;
            return JSON.stringify(
              JSON.parse(line, (_key, v: unknown) => {
                if (typeof v !== 'string') return v;
                const root = resolve(process.cwd());
                return v
                  .replaceAll(root + '\\', '')
                  .replaceAll(root.replaceAll('\\', '/') + '/', '');
              }),
            );
          })
          .join('\n');
        if (/(?:[a-zA-Z]:\\\\|\/Users\/|\/home\/|\/runner\/|\/mnt\/)/.test(redacted)) refused();
        cleaned[name] = Buffer.from(redacted);
      } else cleaned[name] = body;
      if (name.endsWith('.network')) {
        for (const line of text.split('\n').filter(Boolean)) {
          const data = JSON.parse(line) as {
            snapshot?: {
              request?: { url?: string; cookies?: unknown[] };
              response?: { cookies?: unknown[] };
            };
          };
          if (data.snapshot?.request?.cookies?.length || data.snapshot?.response?.cookies?.length)
            refused();
          const url = data.snapshot?.request?.url;
          if (url !== expected) refused();
          localRequest = true;
        }
      }
    };
    await new Promise<void>((resolve, reject) => {
      zip.on('error', reject);
      zip.on('entry', (entry: Entry) => {
        void processEntry(entry).then(() => zip.readEntry(), reject);
      });
      zip.once('end', resolve);
      zip.readEntry();
    });
    if (!localRequest || ![...seen].some((n) => n.endsWith('.trace'))) refused();
    return Buffer.from(zipSync(cleaned, { level: 3 }));
  } finally {
    zip.close();
  }
}
export async function approvedTrace(
  dir: string,
  path: string,
  origin: string,
  marker: string,
  limit: number,
) {
  const root = resolve(join(dir, 'browser'));
  const rel = relative(root, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || basename(path) !== 'trace.zip') refused();
  await safeDir(dirname(path));
  const bytes = await readBounded(path, limit);
  const approved = await checkTrace(bytes, origin, marker);
  if (approved.length > limit) refused();
  return approved;
}
