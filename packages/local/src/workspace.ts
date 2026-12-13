import { constants as flags } from 'node:fs';
import { open, lstat, opendir, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ContractError } from '@freezeci/contracts/v1';
import { validRoot, Alias, SetupError } from '@freezeci/config';

export const unsafe = () => new ContractError('unsafe-input');
export const conflict = () => new ContractError('conflict');
export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export function fileName(name: string) {
  if (!/^freezeci(?:[.-][a-z][a-z0-9-]{0,31})?\.yaml$/.test(name)) throw unsafe();
  return name;
}
export async function info(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
function key(stat: { dev: bigint; ino: bigint }) {
  return stat.dev + '-' + stat.ino;
}

export async function snapshot(path: string, links = 1) {
  const first = await info(path);
  if (!first) return null;
  if (!first.isFile() || first.nlink !== BigInt(links)) throw unsafe();
  if (first.size > 65536n) throw new SetupError('too-large');
  const f = await open(path, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const check = async () => {
      const st = await f.stat({ bigint: true });
      if (
        !st.isFile() ||
        key(st) !== key(first) ||
        st.ctimeNs !== first.ctimeNs ||
        st.nlink !== first.nlink ||
        st.size !== first.size
      )
        throw conflict();
    };
    await check();
    const bytes = Buffer.alloc(Number(first.size) + 1);
    const result = await f.read(bytes, 0, bytes.length, 0);
    await check();
    if (BigInt(result.bytesRead) !== first.size) throw conflict();
    const raw = bytes.subarray(0, result.bytesRead);
    const text = raw.toString('utf8');
    if (!Buffer.from(text).equals(raw) || text.startsWith('\ufeff'))
      throw new SetupError('invalid-yaml');
    return {
      id: key(first),
      digest: hash(raw),
      text,
      stamp: String(first.ctimeNs),
      owner: Number(first.uid),
    };
  } finally {
    await f.close();
  }
}
export async function withRoot<T>(
  root: string,
  fn: (dir: string, id: string, handle: FileHandle) => Promise<T>,
) {
  if (process.platform !== 'linux' || !validRoot(root)) throw unsafe();
  const handles: FileHandle[] = [];
  try {
    let dir = '.';
    for (const part of root === '.' ? ['.'] : ['.', ...root.split('/')]) {
      const path = dir + '/' + part,
        first = await info(path);
      if (!first?.isDirectory()) throw unsafe();
      const h = await open(path, flags.O_DIRECTORY | flags.O_RDONLY | flags.O_NOFOLLOW);
      handles.push(h);
      const st = await h.stat({ bigint: true });
      if (key(st) !== key(first) || st.dev !== (await handles[0]!.stat({ bigint: true })).dev)
        throw unsafe();
      dir = '/proc/self/fd/' + h.fd;
      if (part !== '.' && (await info(dir + '/.git'))) throw unsafe();
    }
    const h = handles.at(-1)!;
    return await fn(dir, key(await h.stat({ bigint: true })), h);
  } catch (error) {
    if (error instanceof ContractError || error instanceof SetupError) throw error;
    throw new ContractError('unavailable-input');
  } finally {
    await Promise.all(handles.map((h) => h.close()));
  }
}
export function discoveryIO() {
  const seen = new Map<string, string>();
  return {
    seen,
    async read(root: string, file: string) {
      if (
        ![
          'package.json',
          'pnpm-workspace.yaml',
          'compose.yaml',
          'compose.yml',
          'docker-compose.yml',
          'docker-compose.yaml',
        ].includes(file)
      )
        throw unsafe();
      return withRoot(root, async (dir, id) => {
        const fileData = await snapshot(dir + '/' + file);
        seen.set(root + '/' + file, id + ':' + (fileData?.digest ?? 'absent'));
        return fileData?.text ?? null;
      });
    },
    async children(root: string) {
      return withRoot(root, async (dir) => {
        const matches: string[] = [];
        let count = 0;
        for await (const child of await opendir(dir)) {
          if (++count > 64) throw new SetupError('too-large');
          if (child.isSymbolicLink()) throw unsafe();
          if (child.isDirectory()) {
            if (!Alias.safeParse(child.name).success) throw new SetupError('invalid-workspace');
            matches.push(child.name);
          }
        }
        return matches.sort();
      });
    },
  };
}
