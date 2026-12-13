import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { sha256 } from '@freezeci/engine';
import { cleanEnvironment, execute } from '../packages/engine/dist/process.js';
import { readBounded } from '../packages/engine/dist/files.js';
import { wireLimit, TransferError, requireTransfer, type Receipt } from './m0b-bundle.ts';

// No key on the command line. Never propagate a native exception or stderr.
export async function encryptAge(tmp: string, data: Buffer, recipient: string) {
  requireTransfer(/^age1[a-z0-9]{58}$/.test(recipient), 'recipient');
  const { output } = await execute(join(tmp, 'age', 'age'), ['-e', '-r', recipient], {
    input: data,
    maxBytes: wireLimit,
    timeout: 90000,
  });
  const header = output.subarray(0, 1024).toString('latin1');
  requireTransfer(
    output.length > data.length &&
      header.startsWith('age-encryption.org/v1\n') &&
      header.includes('\n-> X25519 '),
    'age-header',
  );
  return output;
}
export async function checkCiphertext(
  path: string,
  expected: Pick<Receipt, 'size' | 'ciphertext'>,
) {
  requireTransfer(expected.size > 0 && expected.size <= wireLimit, 'wire-limit');
  const data = await readBounded(path, expected.size).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new TransferError('ciphertext-unavailable');
    throw error;
  });
  requireTransfer(data.length === expected.size, 'ciphertext-length');
  requireTransfer(sha256(data) === expected.ciphertext, 'ciphertext-digest');
}
export async function decryptAge(tmp: string, path: string, identity: string | undefined) {
  requireTransfer(Boolean(identity), 'identity-missing');
  requireTransfer(/^AGE-SECRET-KEY-1[A-Z0-9]+$/.test(identity ?? ''), 'identity-format');
  // execFile buffers all output until exit. Never release a prefix on authentication failure.
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      join(tmp, 'age', 'age'),
      ['-d', '-i', '-', path],
      {
        encoding: 'buffer',
        env: cleanEnvironment(),
        timeout: 90000,
        maxBuffer: wireLimit,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const reason = stderr.toString('utf8');
        if (error.code === 1 && reason.includes('no identity matched any of the recipients'))
          reject(new TransferError('identity-mismatch'));
        else if (
          error.code === 1 &&
          reason.includes('failed to decrypt and authenticate payload chunk')
        )
          reject(new TransferError('age-authentication'));
        else reject(new TransferError('age-process'));
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(identity + '\n');
  });
}
