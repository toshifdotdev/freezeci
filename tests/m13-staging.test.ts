import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, renameSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '@freezeci/local';
import { session } from '../packages/storage-local/dist/ledger.js';
import { unlock } from '../packages/storage-local/dist/keys.js';
import { store } from '../packages/storage-local/dist/objects.js';

it('discards only an open failed staging stream and preserves a replacement for review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fz13-stage-'));
  const home = join(root, 'private');
  const provider = 'disposable' as const;
  try {
    await initialize({ home, provider }, async () => true);
    await session(
      home,
      provider,
      true,
      async (s) => {
        const stage = join(home, 'staging');
        const run = async (substitute: boolean) => {
          async function* source() {
            yield Buffer.alloc(65536);
            if (substitute) {
              const file = join(stage, readdirSync(stage)[0]!);
              renameSync(file, join(stage, 'old'));
              writeFileSync(file, 'untouched', { mode: 0o600 });
            }
            throw Error('interrupted');
          }
          await expect(
            store(
              home,
              s.ring,
              {
                role: 'image',
                size: 67000,
                component: randomUUID(),
                scope: '1'.repeat(64),
                hash: '',
              },
              source(),
              randomUUID(),
              true,
            ),
          ).rejects.toThrow('interrupted');
        };
        await run(false);
        expect(readdirSync(stage)).toEqual([]);
        await run(true);
        const kept = readdirSync(stage);
        expect(kept).toHaveLength(2);
        expect(
          readFileSync(
            join(
              stage,
              kept.find((x) => x !== 'old')!,
            ),
            'utf8',
          ),
        ).toBe('untouched');
      },
      (id) => unlock(provider, id),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
