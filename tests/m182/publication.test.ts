import { inspectChange, exchange } from '../../packages/storage-local/src/exchange/operations.ts';
import * as incoming from '../../packages/storage-local/src/exchange/incoming.ts';
import * as outgoing from '../../packages/storage-local/src/exchange/outgoing.ts';
import * as catalog from '../../packages/storage-local/src/catalog.ts';
import * as journal from '../../packages/storage-local/src/exchange/journal.ts';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  writeFileSync,
  closeSync,
  openSync,
  writeSync,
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
import { Manifest, type Exchange } from '@freezeci/contracts/v1';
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
it('Q6 refuses stale transfer plans before file access and reclaims only the tracked synthetic stage on explicit recovery', async () => {
  await generated(async (o) => {
    const transfer = randomUUID(),
      file = sha(transfer),
      target = randomUUID();
    const stage = join(o.home, 'staging', transfer + '-' + file);
    const adopt = { command: 'exchange adopt', file: 'input.freezeci' } as const;
    const send = {
      command: 'exchange export',
      selection: 'full',
      target,
      recipient: 'age1' + 'a'.repeat(58),
      file: 'output.freezeci',
    } as const;
    const recover = { command: 'storage recover', target: transfer } as const;
    const guard = vi.fn(() => {});
    const read = vi.spyOn(incoming, 'incoming').mockRejectedValue(Error('unexpected input'));
    const prepare = vi.spyOn(outgoing, 'outgoing').mockRejectedValue(Error('unexpected output'));
    const upload = vi.spyOn(outgoing, 'send').mockRejectedValue(Error('unexpected delivery'));
    try {
      await access(o, true, async (s) => {
        const assertBlocked = async (fault: 'quota' | 'catalog' | 'incomplete') => {
          const head = s.state.hash;
          for (const a of [adopt, send]) {
            const request = randomUUID();
            await expect(inspectChange(s, a, request, guard)).rejects.toThrow(
              new RegExp('^' + fault + '$'),
            );
            await expect(exchange(s, a, request, {}, guard)).rejects.toThrow(
              fault === 'quota' ? /^quota$/ : /^incomplete$/,
            );
          }
          expect(s.state.hash).toBe(head);
          expect(
            read.mock.calls.length + prepare.mock.calls.length + upload.mock.calls.length,
          ).toBe(0);
        };
        const seq = s.state.seq;
        s.state.seq = 19981;
        try {
          await assertBlocked('quota');
        } finally {
          s.state.seq = seq;
        }
        const drift = vi.spyOn(catalog, 'drift').mockReturnValue('drift');
        try {
          await assertBlocked('catalog');
        } finally {
          drift.mockRestore();
        }
        const id = transfer;
        journal.record(s, {
          id,
          capture: target,
          direction: 'import',
          peak: 256,
          files: { [file]: 'pending' },
        });
        const fd = openSync(stage, 'wx', 0o600);
        try {
          expect(writeSync(fd, Buffer.from('owned'))).toBe(5);
          journal.track(s, id, fd, file);
        } finally {
          closeSync(fd);
        }
        await assertBlocked('incomplete');
        const review = async () => {
          const id = randomUUID();
          const { details } = await inspectChange(s, recover, id, guard);
          return { id, details };
        };
        const { id: request, details } = await review();
        expect(details).toMatchObject({ state: 'unfinished', reclaimable: 5 });
        const before = s.state.hash;
        await expect(
          exchange(s, recover, request, { ...details, reclaimable: 0 }, guard),
        ).rejects.toThrow(/^conflict$/);
        let checks = 0;
        const interrupted = await review();
        await expect(
          exchange(s, recover, interrupted.id, interrupted.details, (boundary) => {
            if (boundary && ++checks === 3) throw Error('approval lost');
          }),
        ).rejects.toThrow(/^approval lost$/);
        expect(checks).toBe(3);
        expect(readFileSync(stage, 'utf8')).toBe('owned');
        expect(s.state.transfers.size).toBe(1);
        expect(s.state.hash).toBe(before);
        const final = await review();
        expect(final.details).toEqual(details);
        expect(await exchange(s, recover, final.id, final.details, guard)).toMatchObject({
          state: 'aborted',
          reclaimed: 5,
        });
        expect(existsSync(stage)).toBe(false);
        expect((await review()).details).toMatchObject({
          state: 'settled',
          receipt: 'aborted',
          reclaimable: 0,
        });
        expect(s.state.transfers.size + s.state.captures.size).toBe(0);
        expect(catalog.drift(s.root, s.state)).toBe('ok');
      });
      expect(await storageHealth(o)).toMatchObject({ inventoryHealthy: true, transfers: [] });
      expect(read.mock.calls.length + prepare.mock.calls.length + upload.mock.calls.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

it('Q4 binds trust to the exact project and role and refuses any fixture handoff before opening output', async () => {
  await generated(async (o) => {
    const init: Exchange = { command: 'exchange init' };
    const libraryApi = library(o);
    const fixture = sample('no-transfer');
    try {
      const plan = await libraryApi.plan(fixture.input);
      await libraryApi.execute(plan, async (v) => v.digest === plan.digest, fixture.parts);
      const project = randomUUID(),
        fingerprint = sha('synthetic');
      const trust = { command: 'exchange trust', project, role: 'producer', fingerprint } as const;
      const revoke = { ...trust, command: 'exchange revoke' } as const;
      await access(o, true, async (s) => {
        const run = async (a: Exchange) => {
          const id = randomUUID();
          const review = await inspectChange(s, a, id, () => {});
          return exchange(s, a, id, review.details, () => {});
        };
        const observe = async (a: Exchange) => inspectChange(s, a, randomUUID(), () => {});
        await run(init);
        await expect(observe(init)).rejects.toThrow(/^destination$/);
        await expect(observe(revoke)).rejects.toThrow(/^untrusted$/);
        expect(await run(trust)).toEqual({
          scope: project + '/producer/' + fingerprint,
          allowed: true,
        });
        const head = s.state.hash;
        await expect(observe({ ...trust, role: 'exporter' })).rejects.toThrow(/^denied$/);
        await expect(observe({ ...revoke, fingerprint: sha('other') })).rejects.toThrow(
          /^untrusted$/,
        );
        await expect(observe({ ...revoke, project: randomUUID() })).rejects.toThrow(/^untrusted$/);
        await expect(observe({ ...revoke, role: 'exporter' })).rejects.toThrow(/^untrusted$/);
        const offer = {
          command: 'exchange export',
          selection: 'full',
          target: fixture.id,
          recipient: s.ring.exchange!.recipient,
          file: 'blocked.freezeci',
        } as const;
        await expect(observe(offer)).rejects.toThrow(/^denied$/);
        expect(readdirSync(o.home + '.exchange')).toEqual([]);
        expect(s.state.hash).toBe(head);
        expect(s.state.trusted.size).toBe(1);
        expect(await run(revoke)).toEqual({
          scope: project + '/producer/' + fingerprint,
          allowed: false,
        });
        expect(s.state.trusted.size).toBe(0);
      });
      await access(o, false, async (s) => {
        expect(s.state.trusted.size + s.state.transfers.size).toBe(0);
        expect((await verifyCapture(s, s.state.captures.get(fixture.id)!)).attempt.captureId).toBe(
          fixture.id,
        );
        expect(catalog.drift(s.root, s.state)).toBe('ok');
      });
    } finally {
      libraryApi.close();
    }
  });
});
