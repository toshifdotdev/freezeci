import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  writeFileSync,
  closeSync,
  readFileSync,
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { Manifest } from '@freezeci/contracts/v1';
import { sample } from '../fixtures/library-sample.ts';
import { initialize, library } from '../../packages/storage-local/src/index.ts';
import { openInput, bytes, sameVolume } from '../../packages/storage-local/src/files.ts';
import {
  access,
  storageHealth,
  type Store,
} from '../../packages/storage-local/src/developer/plans.ts';
import { claimFor, propose } from '../../packages/storage-local/src/authorization.ts';
import { execute } from '../../packages/storage-local/src/mutations.ts';
import { drift } from '../../packages/storage-local/src/catalog.ts';
import { describe, verifyCapture } from '../../packages/storage-local/src/evidence.ts';
import { block } from '../../packages/storage-local/src/objects.ts';
import { session, projectSnapshot } from '../../packages/storage-local/src/ledger.ts';
import { sql } from '../../packages/storage-local/src/database.ts';
import { sha, unlock } from '../../packages/storage-local/src/keys.ts';

async function generated(check: (o: Store) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'fz-custody-'));
  try {
    const o = { home: join(dir, 'vault'), provider: 'disposable' as const };
    await initialize(o, async (r) => r.provider === o.provider && r.home === o.home);
    await check(o);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
it('Q4 refuses invalid manifest bytes and mismatched publication authority before recording a claim', async () => {
  await generated(async (o) =>
    access(o, true, async (s) => {
      const { input, parts } = sample('approval');
      const plan = await propose(s, input);
      const before = s.state.hash;
      for (const [bad, reason] of [
        [Buffer.alloc(262145), 'unsupported'],
        [Buffer.from('{'), 'corrupt'],
        [Buffer.from(JSON.stringify({ schema: 'freezeci.capture/999' })), 'unsupported'],
      ] as const) {
        await expect(describe(bad, true, s.id, s.ring.signer.id)).rejects.toThrow(
          new RegExp('^' + reason + '$'),
        );
      }
      const guard = vi.fn(() => {
        throw Error('unexpected approval');
      });
      for (const patch of [{ principal: randomUUID() }, { library: randomUUID() }]) {
        await expect(execute(s, { ...plan, ...patch }, input, guard, parts)).rejects.toThrow(
          /^denied$/,
        );
      }
      await expect(execute(s, plan, sample('second').input, guard, parts)).rejects.toThrow(
        /^conflict$/,
      );
      expect(guard).not.toHaveBeenCalled();
      for (const altered of [
        undefined,
        {},
        { ...parts, [randomUUID()]: Object.values(parts)[0]! },
      ]) {
        const current = await propose(s, input);
        const claim = await claimFor(
          current,
          async (p) => p.digest === current.digest,
          new AbortController().signal,
        );
        await expect(execute(s, current, input, claim, altered)).rejects.toThrow(/^incomplete$/);
        expect(claim).toThrow(/^expired$/);
      }
      expect(s.state.hash).toBe(before);
      expect(s.state.ops.size + s.state.captures.size).toBe(0);
      expect(readdirSync(join(s.root, 'staging'))).toEqual([]);
      expect(readdirSync(join(s.root, 'objects'))).toEqual([]);
      expect(drift(s.root, s.state)).toBe('ok');
    }),
  );
});
it('Q6 authenticates repeated image streams before deduplication and preserves the first signed capture on failures', async () => {
  await generated(async (o) => {
    const vault = library(o);
    try {
      const first = sample('base', block);
      const plan = await vault.plan(first.input);
      await vault.execute(plan, async (p) => p.digest === plan.digest, first.parts);
      const original = await access(o, false, async (s) => {
        const c = s.state.captures.get(first.id)!;
        await verifyCapture(s, c);
        return structuredClone(c);
      });
      for (const fault of ['bad-type', 'empty', 'oversized', 'excess', 'short', 'corrupt']) {
        const next = sample(fault, block);
        const key = Manifest.parse(JSON.parse(next.input.manifest.toString())).components.find(
          (p) => p.role === 'image',
        )!.id;
        async function* broken() {
          if (fault === 'bad-type') yield null as unknown as Uint8Array;
          else if (fault === 'empty') yield Buffer.alloc(0);
          else if (fault === 'oversized') yield Buffer.alloc(block + 1, 93);
          else if (fault === 'short') yield Buffer.alloc(block - 1, 93);
          else if (fault === 'corrupt') yield Buffer.alloc(block, 94);
          else {
            yield Buffer.alloc(block, 93);
            yield Buffer.alloc(1);
          }
        }
        next.parts[key] = broken();
        const ticket = await vault.plan(next.input);
        expect(ticket.details.resources).toContain(key);
        expect(ticket.details.destinations).toHaveLength(ticket.details.resources.length - 1);
        await expect(
          vault.execute(ticket, async (p) => p.digest === ticket.digest, next.parts),
        ).rejects.toThrow(/^corrupt$/);
        await access(o, false, async (s) => {
          expect(s.state.ops.get(ticket.nonce)?.status).toBe('claimed');
          expect(s.state.captures.size).toBe(1);
          expect(s.state.captures.get(first.id)).toEqual(original);
          await verifyCapture(s, original);
        });
        expect(await storageHealth(o)).toMatchObject({
          inventoryHealthy: false,
          advice: 'Review storage reconcile.',
          operations: [{ id: ticket.nonce, state: 'claimed' }],
        });
        const repair = await vault.plan({ action: 'reconcile' });
        await vault.execute(repair, async (p) => p.digest === repair.digest);
        await access(o, false, async (s) => {
          expect(s.state.ops.get(ticket.nonce)?.status).toBe('aborted');
          expect(drift(s.root, s.state)).toBe('ok');
          expect(s.state.captures.size).toBe(1);
          expect(s.state.captures.get(first.id)).toEqual(original);
          await verifyCapture(s, original);
        });
      }
      expect(original.parts.find((p) => p.role === 'image')!.hash).toBe(
        sha(Buffer.alloc(block, 93)),
      );
    } finally {
      vault.close();
    }
  });
});

it('Q4 checks the byte ceiling before reading and rejects growth while an input handle is live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fz-input-')),
    path = join(dir, 'source');
  const exact = Buffer.alloc(262144, 1);
  try {
    writeFileSync(path, exact, { mode: 0o600, flag: 'wx' });
    expect(bytes(path, exact.length).equals(exact)).toBe(true);
    expect(() => bytes(path, exact.length - 1)).toThrow(/^corrupt$/);
    const opened = openInput(path, exact.length);
    try {
      opened.check();
      appendFileSync(path, 'x');
      expect(opened.check).toThrow(/^unsafe$/);
    } finally {
      closeSync(opened.fd);
    }
    expect(() => bytes(path, exact.length)).toThrow(/^corrupt$/);
    expect(readFileSync(path).equals(Buffer.concat([exact, Buffer.from('x')]))).toBe(true);
    expect(() => sameVolume(path)).toThrow(/^unsafe$/);
    chmodSync(dir, 0o750);
    expect(() => sameVolume(dir)).toThrow(/^unsafe$/);
    chmodSync(dir, 0o700);
    expect(sameVolume(dir)).toBeGreaterThan(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
});

it('Q4 authenticates a consistent owner and key source across the unlock boundary and clears the transient copy on rejection', async () => {
  for (const fault of ['id', 'owner', 'provider', 'sealed', 'version'] as const) {
    await generated(async (o) => {
      const work = vi.fn(async () => {
        throw Error('unexpected work');
      });
      const open = vi.fn(() => {
        throw Error('unexpected unlock');
      });
      await expect(session(o.home, 'disposable', false, work, open, randomUUID())).rejects.toThrow(
        /^denied$/,
      );
      await expect(session(o.home, 'disposable', true, work, open, randomUUID())).rejects.toThrow(
        /^denied$/,
      );
      expect(open).not.toHaveBeenCalled();
      const original = await projectSnapshot(o.home, 'disposable', (s) => ({
        id: s.id,
        hash: s.state.hash,
        principal: s.principal,
      }));
      const location = join(o.home, 'receipts.sqlite');
      const copies: Buffer[] = [];
      // Use only this test's empty disposable vault. Mutate between identity
      // discovery and the authenticated read transaction via a second writer.
      const accessDuringChange = (id: string) => {
        const db = sql(location, 'write');
        try {
          if (fault === 'version') db.exec('PRAGMA user_version=2');
          else if (fault === 'id') db.prepare('UPDATE vault SET id=?').run(randomUUID());
          else if (fault === 'provider') db.exec("UPDATE vault SET provider='foreign'");
          else if (fault === 'owner') db.exec('UPDATE vault SET owner=owner+1');
          else db.exec('UPDATE vault SET sealed=NULL');
        } finally {
          db.close();
        }
        const key = unlock('disposable', id);
        copies.push(key);
        return key;
      };
      await expect(session(o.home, 'disposable', false, work, accessDuringChange)).rejects.toThrow(
        fault === 'version' ? /^unsupported$/ : /^denied$/,
      );
      expect(copies).toHaveLength(1);
      expect(copies[0]!.every((byte) => byte === 0)).toBe(true);
      const row = sql(location, 'read');
      try {
        expect(row.prepare('SELECT principal,head FROM vault').get()).toMatchObject({
          principal: original.principal,
          head: original.hash,
        });
        expect(row.prepare('SELECT count(*) AS count FROM ledger').get()?.count).toBe(0);
      } finally {
        row.close();
      }
      if (fault === 'owner' || fault === 'provider') {
        await expect(session(o.home, 'disposable', false, work, open)).rejects.toThrow(/^denied$/);
        expect(open).not.toHaveBeenCalled();
      }
      expect(work).not.toHaveBeenCalled();
    });
  }
});
