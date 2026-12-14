import { expect, it } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { bootstrap, session, type Session } from '../../packages/storage-local/dist/ledger.js';
import { unlock, signature, sha } from '../../packages/storage-local/dist/keys.js';
import { transaction } from '../../packages/storage-local/dist/database.js';
import {
  put,
  get,
  history,
  brief,
  mark,
  capacity,
  type Activity,
  type Dispatch,
} from '../../packages/storage-local/dist/developer/records.js';

// Actual SQLite activity store with a new ephemeral signing identity.
// No production switch, user directory, real capture or terminal authority.
type Read = <T>(fn: (s: Session) => T) => Promise<T>;
async function vault(fn: (open: Read) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'm182-journal-'));
  try {
    bootstrap(dir, 'disposable');
    function open<T>(callback: (s: Session) => T) {
      return session<T>(
        dir,
        'disposable',
        true,
        async (s) => callback(s),
        (id) => unlock('disposable', id),
      );
    }
    await fn(open);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    expect(existsSync(dir)).toBe(false);
  }
}
function sample(s: Session): Activity & { dispatch: Dispatch } {
  const digest = sha('synthetic');
  const id = randomUUID();
  const owner = {
    principal: s.principal,
    library: s.id,
    project: 'checkout',
    machine: digest,
    home: digest,
    target: randomUUID(),
    epoch: s.ring.epoch,
    generation: s.ring.epoch,
    revision: s.state.hash,
  };
  return {
    kind: 'operation',
    id,
    digest,
    command: 'pin',
    scope: owner.target,
    owner,
    created: Date.now(),
    expires: Date.now() + 300000,
    cancel: false,
    events: [],
    result: null,
    dispatch: {
      schema: 'freezeci.dispatch/1',
      action: 'pin',
      subject: null,
      plan: randomUUID(),
      submission: randomUUID(),
      binding: digest,
      reference: digest.slice(0, 12),
      session: randomUUID(),
      scope: digest,
      digest,
      claim: null,
      native: null,
      process: process.pid,
      birth: '1',
      actor: digest,
      instant: Date.now(),
      phase: 'queued',
    },
  };
}
it('Q6 authenticates current activity independently of the evidence head and protects plan and submission identity', async () => {
  await vault(async (open) => {
    const record = await open((s) => {
      const item = sample(s);
      expect(get(s, item.id)).toBeUndefined();
      expect(() => get(s, 'not-an-id')).toThrow(/^denied$/);
      expect(history(s)).toEqual([]);
      expect(() => put(s, item)).toThrow(/^denied$/);
      transaction(s.db, () => put(s, item));
      return item;
    });
    await open((s) => {
      expect(history(s)).toEqual([record]);
      expect(s.state.hash).toBe(record.owner!.revision);
      expect(capacity(s)).toEqual({ entries: 1, outstanding: 1 });
      for (const prop of ['plan', 'submission'] as const) {
        const other = sample(s);
        other.dispatch[prop] = record.dispatch[prop];
        expect(() => capacity(s, other.dispatch)).toThrow(/^conflict$/);
      }
      const update = { ...record, dispatch: { ...record.dispatch, phase: 'started' as const } };
      transaction(s.db, () => put(s, update));
      expect(capacity(s)).toEqual({ entries: 1, outstanding: 1 });
      const closed = { ...update, dispatch: { ...record.dispatch, phase: 'abandoned' as const } };
      transaction(s.db, () => put(s, closed));
      expect(capacity(s)).toEqual({ entries: 1, outstanding: 0 });
      expect(history(s)).toEqual([closed]);
    });
    await open((s) => {
      expect(s.state.hash).toBe(record.owner!.revision);
      expect(s.state.pins.size).toBe(0);
      expect(history(s)).toHaveLength(1);
    });
  });
});
it('Q4 detects a changed row, scope, signed domain, owner, operation or dispatch schema and rolls back every fault', async () => {
  await vault(async (open) => {
    const record = await open((s) => {
      const item = sample(s);
      transaction(s.db, () => put(s, item));
      return item;
    });
    await open((s) => {
      const changed = (
        body: unknown,
        domain = 'freezeci.dispatch-activity/1/',
        principal = s.principal,
      ) => {
        const data = JSON.stringify(body);
        const proof = signature(
          s.ring.ledger.private,
          Buffer.from(domain + s.id + '/' + principal + '/' + data),
        );
        return [data, proof] as const;
      };
      const original = s.db.prepare('SELECT data,proof FROM activity WHERE id=?').get(record.id)!;
      const [data, proof] = changed(record);
      expect(original).toMatchObject({ data, proof });
      const fault: (readonly [string, string])[] = [
        [JSON.stringify({ ...record, scope: randomUUID() }), proof],
        [data, 'invalid'],
        changed(record, 'freezeci.activity/1/'),
        changed(record, 'freezeci.dispatch-activity/1/', randomUUID()),
        changed({ ...record, owner: undefined }),
        changed({ ...record, id: randomUUID() }),
        changed({ ...record, dispatch: { ...record.dispatch, schema: 'future' } }),
        changed({ ...record, dispatch: undefined }),
        ['x'.repeat(524289), 'invalid'],
      ];
      for (const [data, proof] of fault) {
        s.db.exec('BEGIN IMMEDIATE');
        try {
          s.db.prepare('UPDATE activity SET data=?,proof=? WHERE id=?').run(data, proof, record.id);
          expect(() => get(s, record.id)).toThrow(/^untrusted$/);
          expect(() => history(s)).toThrow(/^untrusted$/);
        } finally {
          s.db.exec('ROLLBACK');
        }
        expect(history(s)).toEqual([record]);
      }
    });
    await open((s) => {
      expect(s.state.hash).toBe(record.owner!.revision);
      expect(history(s)).toEqual([record]);
      expect(s.state.pins.size).toBe(0);
    });
  });
});
it('Q8 refuses a generic native cancel against a protected pin and permits a single ordinary transition', async () => {
  await vault(async (open) => {
    await open((s) => {
      const paired = sample(s);
      const legacy: Activity = { ...paired, id: randomUUID() };
      delete legacy.dispatch;
      for (const value of [paired, legacy]) transaction(s.db, () => put(s, value));
      let decisions = 0;
      const review = () => {
        decisions++;
      };
      expect(() => mark(s, paired.id, 'cancel', sha('changed'), review)).toThrow(/^conflict$/);
      expect(decisions).toBe(0);
      expect(() => mark(s, paired.id, 'cancel', paired.digest, review)).toThrow(/^conflict$/);
      expect(decisions).toBe(1);
      expect(get(s, paired.id)).toEqual(paired);
      const cancelled = mark(s, legacy.id, 'cancel', legacy.digest, review);
      expect(decisions).toBe(2);
      expect(cancelled).toMatchObject({ id: legacy.id, cancelRequested: true, status: 'pending' });
      expect(() => mark(s, legacy.id, 'cancel', legacy.digest, review)).toThrow(/^conflict$/);
      expect(decisions).toBe(3);
      expect(brief(get(s, legacy.id)!)).toEqual(cancelled);
      expect(get(s, paired.id)).toEqual(paired);
      expect(capacity(s)).toEqual({ entries: 2, outstanding: 1 });
      expect(s.state.pins.size).toBe(0);
    });
  });
});
it('Q6 rolls back at the signed row size boundary and fails closed on committed removal of a witnessed row', async () => {
  await vault(async (open) => {
    const item = await open((s) => {
      const record = sample(s);
      const length = Buffer.byteLength(JSON.stringify(record));
      const exact = { ...record, scope: record.scope + 'a'.repeat(524288 - length) };
      expect(Buffer.byteLength(JSON.stringify(exact))).toBe(524288);
      transaction(s.db, () => put(s, exact));
      expect(() => transaction(s.db, () => put(s, { ...exact, scope: exact.scope + 'a' }))).toThrow(
        /^quota$/,
      );
      expect(get(s, exact.id)).toEqual(exact);
      transaction(s.db, () => put(s, record));
      return record;
    });
    await open((s) => {
      expect(history(s)).toEqual([item]);
      expect(s.state.hash).toBe(item.owner!.revision);
      transaction(s.db, () => s.db.prepare('DELETE FROM activity WHERE id=?').run(item.id));
    });
    let admitted = false;
    await expect(
      open(() => {
        admitted = true;
      }),
    ).rejects.toMatchObject({ reason: 'untrusted' });
    expect(admitted).toBe(false);
  });
});
