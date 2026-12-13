import { constants as flags } from 'node:fs';
import { open, lstat, type FileHandle } from 'node:fs/promises';
import { ContractError, maxDocumentBytes } from '@freezeci/contracts/v1';

// Linux only. Walk relative to held directory handles, including during
// concurrent renames. The caller selects a trusted, local current directory.
export async function readDocument(path: string): Promise<Uint8Array> {
  const segments = path.split('/');
  if (
    process.platform !== 'linux' ||
    path.length > 512 ||
    segments.length > 16 ||
    segments.some((s) => !/^[-A-Za-z0-9_][.A-Za-z0-9_-]{0,95}$/.test(s)) ||
    !path.endsWith('.json')
  )
    throw new ContractError('unsafe-input');
  const handles: FileHandle[] = [];
  try {
    let dir = '.';
    for (const segment of segments.slice(0, -1)) {
      const name = dir + '/' + segment;
      const before = await lstat(name, { bigint: true });
      if (!before.isDirectory()) throw new ContractError('unsafe-input');
      const handle = await open(name, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
      handles.push(handle);
      const current = await handle.stat({ bigint: true });
      if (current.dev !== before.dev || current.ino !== before.ino || !current.isDirectory())
        throw new ContractError('unsafe-input');
      dir = '/proc/self/fd/' + handle.fd;
    }
    const name = dir + '/' + segments.at(-1);
    const prior = await lstat(name, { bigint: true });
    if (!prior.isFile() || prior.nlink !== 1n) throw new ContractError('unsafe-input');
    if (prior.size > maxDocumentBytes) throw new ContractError('limit-exceeded');
    const handle = await open(name, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
    handles.push(handle);
    const check = async () => {
      const stat = await handle.stat({ bigint: true });
      if (
        !stat.isFile() ||
        stat.nlink !== 1n ||
        stat.dev !== prior.dev ||
        stat.ino !== prior.ino ||
        stat.size !== prior.size ||
        stat.ctimeNs !== prior.ctimeNs ||
        stat.mtimeNs !== prior.mtimeNs
      )
        throw new ContractError('unsafe-input');
    };
    await check();
    const size = Number(prior.size);
    const out = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < out.length) {
      const { bytesRead } = await handle.read(out, offset, out.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    await check();
    if (offset !== size) throw new ContractError('unsafe-input');
    return out.subarray(0, size);
  } catch (e) {
    if (e instanceof ContractError) throw e;
    throw new ContractError('unavailable-input');
  } finally {
    await Promise.all(handles.map((h) => h.close())).catch(() => {
      throw new ContractError('unavailable-input');
    });
  }
}
