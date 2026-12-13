import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize, library } from '@freezeci/local';
import { session, append } from '../packages/storage-local/dist/ledger.js';
import { propose, claimFor } from '../packages/storage-local/dist/authorization.js';
import { unlock } from '../packages/storage-local/dist/keys.js';
import { sample } from './fixtures/library-sample.ts';

it('rolls back a failed receipt without phantom consumption during a long-running session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fz13-ledger-'));
  const options = { home: join(root, 'vault'), provider: 'disposable' as const };
  const yes = async () => true;
  try {
    await initialize(options, yes);
    await session(
      options.home,
      options.provider,
      true,
      async (s) => {
        const proposal = await propose(s, sample().input);
        const consume = await claimFor(proposal, yes, new AbortController().signal);
        const claim = consume();
        s.db.exec(
          "CREATE TEMP TRIGGER refuse BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'control'); END",
        );
        expect(() => append(s, { type: 'claim', claim })).toThrow('control');
        expect(s.state.ops.size).toBe(0);
        expect(s.state.seq).toBe(0);
        s.db.exec('DROP TRIGGER refuse');
        append(s, { type: 'claim', claim });
        s.db.exec(
          "CREATE TEMP TRIGGER refuse BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'control'); END",
        );
        expect(() => append(s, { type: 'finish', nonce: claim.nonce })).toThrow('control');
        expect(s.state.ops.get(claim.nonce)?.status).toBe('claimed');
        expect(s.state.seq).toBe(1);
      },
      (id) => unlock(options.provider, id),
    );
    const api = library(options);
    expect((await api.check()).repair[0]?.status).toBe('claimed');
    await api.execute(await api.plan({ action: 'reconcile' }), yes);
    expect((await api.check()).healthy).toBe(true);
    expect(await api.list()).toHaveLength(0);
    api.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
