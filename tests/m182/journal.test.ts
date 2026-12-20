import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  openSync,
  closeSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import {
  backup,
  verifyBackup,
  protect,
  bootstrap,
  session,
  projectSnapshot,
  journalBytes,
  append,
  type Session,
} from '../../packages/storage-local/dist/ledger.js';
import { unlock, signature, sha, verifier } from '../../packages/storage-local/dist/keys.js';
import { transaction } from '../../packages/storage-local/dist/database.js';
import {
  put,
  get,
  history,
  scan,
  brief,
  push,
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

it('Q6 preserves the original witness for mixed history and authenticates each domain even with ambiguous text', async () => {
  await vault(async (open) => {
    const records = await open((s) => {
      const paired = sample(s);
      const ordinary: Activity = { ...sample(s), command: 'finding list', scope: 'π'.repeat(8193) };
      delete ordinary.dispatch;
      const grant = {
        kind: 'grant' as const,
        id: randomUUID(),
        digest: sha('seed'),
        command: 'restore',
        project: 'checkout',
        principal: s.principal,
        scope: 'π',
        created: Date.now(),
        expires: Date.now() + 300000,
        proof: sha('grant'),
        state: 'active' as const,
      };
      const rows = [paired, ordinary, grant];
      for (const item of rows) transaction(s.db, () => put(s, item));
      const prior = s.db.prepare('SELECT id,proof FROM activity ORDER BY id').all();
      const head = s.db
        .prepare('SELECT owner,expected,head,proof FROM vault WHERE id=?')
        .get(s.id)!;
      const message = Buffer.from(
        'freezeci.head/1/' +
          JSON.stringify([
            s.id,
            s.principal,
            head.owner,
            s.provider,
            head.expected,
            head.head,
            sha(JSON.stringify(prior)),
          ]),
      );
      expect(verifier(s.ring.ledger.pub)(message, String(head.proof))).toBe(true);
      expect(capacity(s)).toEqual({ entries: 3, outstanding: 1 });
      expect(history(s)).toEqual([...rows].reverse());
      for (const [item, domain] of [
        [paired, 'freezeci.dispatch-activity/1/'],
        [ordinary, 'freezeci.activity/1/'],
      ] as const) {
        const data = JSON.stringify(
          item === paired ? item : { ...item, dispatch: null },
          null,
          2,
        ).replace('"dispatch": {', '"dispatch" : {');
        const sign = (prefix: string) =>
          signature(
            s.ring.ledger.private,
            Buffer.from(prefix + s.id + '/' + s.principal + '/' + data),
          );
        s.db.exec('BEGIN IMMEDIATE');
        try {
          const replace = s.db.prepare('UPDATE activity SET data=?,proof=? WHERE id=?');
          replace.run(data, sign(domain), item.id);
          expect(get(s, item.id)).toEqual(JSON.parse(data));
          expect(history(s).find((r) => r.id === item.id)).toEqual(JSON.parse(data));
          replace.run(
            data,
            sign(item === paired ? 'freezeci.activity/1/' : 'freezeci.dispatch-activity/1/'),
            item.id,
          );
          expect(() => get(s, item.id)).toThrow(/^untrusted$/);
          expect(() => capacity(s)).toThrow(/^untrusted$/);
        } finally {
          s.db.exec('ROLLBACK');
        }
      }
      return rows;
    });
    await open((s) => {
      expect(history(s)).toEqual([...records].reverse());
      expect(s.state.pins.size).toBe(0);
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
it('Q6 keeps the activity witness and ledger head stable until a status projection returns', async () => {
  await vault(async (open) => {
    await open(async (writer) => {
      const row = sample(writer);
      transaction(writer.db, () => put(writer, row));
      writer.db.exec('PRAGMA busy_timeout=0');
      const next = { ...row, dispatch: { ...row.dispatch, phase: 'started' as const } };
      const root = writer.root;
      const old = writer.state.hash;
      const read = () =>
        projectSnapshot(root, 'disposable', (reader) => ({
          head: reader.state.hash,
          items: history(reader),
        }));
      await projectSnapshot(root, 'disposable', (reader) => {
        expect(reader.db.isTransaction).toBe(true);
        expect(reader.db.prepare('PRAGMA query_only').get()?.query_only).toBe(1);
        writer.db.exec('BEGIN IMMEDIATE');
        put(writer, next);
        let failure: unknown;
        try {
          writer.db.exec('COMMIT');
        } catch (e) {
          failure = e;
        }
        expect(failure).toMatchObject({ errcode: 5 });
        expect(writer.db.isTransaction).toBe(true);
        expect(history(reader)).toEqual([row]);
        expect(reader.state.hash).toBe(old);
      });
      // SQLITE_BUSY above leaves the exact open SQLite transaction intact.
      // Finish only that transaction, never issue a second put or native request.
      expect(writer.db.isTransaction).toBe(true);
      writer.db.exec('COMMIT');
      expect(await read()).toEqual({ head: old, items: [next] });
      const effect = {
        type: 'exchange' as const,
        trust: { scope: sha('isolated-scope'), allowed: true },
      };
      await projectSnapshot(root, 'disposable', (reader) => {
        let failure: unknown;
        try {
          append(writer, effect);
        } catch (e) {
          failure = e;
        }
        expect(failure).toMatchObject({ errcode: 5 });
        expect(writer.db.isTransaction).toBe(false);
        expect(writer.state.hash).toBe(old);
        expect(reader.state.hash).toBe(old);
        expect(reader.state.trusted.size).toBe(0);
      });
      expect(await read()).toEqual({ head: old, items: [next] });
      // The earlier transaction rolled back. A distinct event now advances
      // the authenticated head. No browser submission or evidence is involved.
      const scope = sha('second-scope');
      append(writer, { type: 'exchange', trust: { scope, allowed: true } });
      expect(writer.state.hash).not.toBe(old);
      expect(await read()).toEqual({ head: writer.state.hash, items: [next] });
      expect(writer.state.seq).toBe(1);
      expect([...writer.state.trusted]).toEqual([scope]);
      transaction(writer.db, () => writer.db.exec("UPDATE ledger SET sig='invalid' WHERE seq=1"));
      await expect(read()).rejects.toMatchObject({ reason: 'untrusted' });
      expect(writer.state.pins.size).toBe(0);
    });
  });
});

it('Q6 keeps only the current signed byte range and wipes it before yielding or throwing', () => {
  const use = journalBytes();
  const prefix = 'freezeci.dispatch-activity/1/library/principal/';
  let backing: ArrayBufferLike | undefined;
  for (const value of ['π🧊'.repeat(8192), 'a', '日本語', '']) {
    const data = JSON.stringify({ value });
    const expected = Buffer.from(prefix + data);
    const digest = use(prefix, data, (record) => {
      expect(record.equals(expected)).toBe(true);
      if (backing) expect(record.buffer).toBe(backing);
      backing = record.buffer;
      return sha(record);
    });
    expect(digest).toBe(sha(expected));
    expect(new Uint8Array(backing!).every((n) => n === 0)).toBe(true);
  }
  expect(() =>
    use(prefix, 'discard', (record) => {
      expect(record.buffer).toBe(backing);
      throw Error('rejected');
    }),
  ).toThrow(/^rejected$/);
  expect(new Uint8Array(backing!).every((n) => n === 0)).toBe(true);
});

it('Q6 keeps verification specific to the ledger key, bytes and signature across rows', async () => {
  await vault(async (open) => {
    await open((s) => {
      const a = sample(s),
        b = sample(s);
      transaction(s.db, () => put(s, a));
      transaction(s.db, () => put(s, b));
      const first = Buffer.from('first'),
        second = Buffer.from('second');
      const check = verifier(s.ring.ledger.pub);
      const sig = signature(s.ring.ledger.private, first);
      expect(check(first, sig)).toBe(true);
      expect(check(first, sig.slice(1))).toBe(false);
      expect(check(second, sig)).toBe(false);
      expect(check(first, signature(s.ring.signer.private, first))).toBe(false);
      expect(verifier('bad')(first, sig)).toBe(false);
      expect(check(second, signature(s.ring.ledger.private, second))).toBe(true);
      const saved = s.ring.ledger.pub;
      const iterator = scan(s);
      try {
        expect(iterator.next().value).toEqual(b);
        s.ring.ledger.pub = s.ring.signer.pub;
        expect(() => iterator.next()).toThrow(/^untrusted$/);
      } finally {
        s.ring.ledger.pub = saved;
        iterator.return(undefined);
      }
      // Keep the key fixed. A valid signature over other bytes cannot
      // authorize the second row after the first row passed.
      s.db.exec('BEGIN IMMEDIATE');
      try {
        const changed = s.db.prepare('UPDATE activity SET proof=? WHERE id=?').run(sig, a.id);
        expect(changed.changes).toBe(1);
        const corrupt = scan(s);
        try {
          expect(corrupt.next().value).toEqual(b);
          expect(() => corrupt.next()).toThrow(/^untrusted$/);
        } finally {
          corrupt.return(undefined);
        }
      } finally {
        s.db.exec('ROLLBACK');
      }
      expect(history(s)).toEqual([b, a]);
    });
  });
});

it('Q4 refuses mismatched vault identities, ledger holes and corrupt rows before any projection is observed', async () => {
  await vault(async (open) => {
    await open(async (s) => {
      const effect = { type: 'exchange' as const, trust: { scope: sha('scoped'), allowed: true } };
      append(s, effect);
      const head = s.state.hash;
      let seen = 0;
      const read = () =>
        projectSnapshot(s.root, 'disposable', (view) => {
          seen++;
          return { hash: view.state.hash, trusted: [...view.state.trusted] };
        });
      const expected = { hash: head, trusted: [effect.trust.scope] };
      expect(await read()).toEqual(expected);
      const fault = async (change: () => void, restore: () => void, reason: string) => {
        const n = seen;
        try {
          change();
          await expect(read()).rejects.toMatchObject({ reason });
          expect(seen).toBe(n);
        } finally {
          restore();
        }
        expect(await read()).toEqual(expected);
      };
      const row = s.db.prepare('SELECT * FROM vault').get()!;
      for (const [field, value, reason] of [
        ['owner', -1, 'denied'],
        ['provider', 'invalid', 'denied'],
        ['sealed', null, 'denied'],
        ['expected', sha('other'), 'backup-stale'],
        ['proof', 'invalid', 'untrusted'],
      ] as const) {
        const update = s.db.prepare('UPDATE vault SET ' + field + '=?');
        await fault(
          () => update.run(value),
          () => update.run(row[field]!),
          reason,
        );
      }
      await fault(
        () => s.db.exec('PRAGMA user_version=2'),
        () => s.db.exec('PRAGMA user_version=1'),
        'unsupported',
      );
      const signed = s.db.prepare('SELECT * FROM ledger WHERE seq=1').get()!;
      const reset = () =>
        s.db.prepare('INSERT INTO ledger VALUES(?,?,?)').run(1, signed.data!, signed.sig!);
      await fault(() => s.db.exec('DELETE FROM ledger WHERE seq=1'), reset, 'corrupt');
      await fault(
        () => s.db.exec('UPDATE ledger SET seq=2'),
        () => s.db.exec('UPDATE ledger SET seq=1'),
        'corrupt',
      );
      const data = s.db.prepare('UPDATE ledger SET data=? WHERE seq=1');
      for (const value of [null, 'x'.repeat(1048577), '{}'])
        await fault(
          () => data.run(value),
          () => data.run(signed.data!),
          value === '{}' ? 'untrusted' : 'corrupt',
        );
      await expect(projectSnapshot(s.root, 'disposable', async () => true)).rejects.toMatchObject({
        reason: 'denied',
      });
      expect(await read()).toEqual(expected);
      expect(() => backup(s, randomUUID())).toThrow(/^denied$/);
      expect(() => verifyBackup(s, '../untrusted')).toThrow(/^unsafe$/);
      expect(() => verifyBackup(s, randomUUID())).toThrow(/^missing-key$/);
      expect(s.db.isTransaction).toBe(false);
    });
  });
});
it('Q6 detects missing or raced vault proofs inside activity transactions and rolls back without resealing', async () => {
  await vault(async (open) => {
    await open((s) => {
      const item = sample(s);
      transaction(s.db, () => put(s, item));
      const original = s.db.prepare('SELECT proof FROM vault').get();
      for (const query of ['DELETE FROM vault', "UPDATE vault SET proof='tampered'"]) {
        expect(() =>
          transaction(s.db, () => {
            s.db.exec(query);
            protect(s);
          }),
        ).toThrow(/^untrusted$/);
      }
      expect(() =>
        transaction(s.db, () => {
          const seal = protect(s);
          s.db.exec("UPDATE vault SET proof='tampered'");
          seal();
        }),
      ).toThrow(/^conflict$/);
      expect(() =>
        transaction(s.db, () => {
          s.db.exec(
            "WITH RECURSIVE batch(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM batch WHERE v<4096) INSERT INTO activity SELECT 'test-'||v,'{}','placeholder' FROM batch",
          );
          protect(s);
        }),
      ).toThrow(/^quota$/);
      expect(s.db.prepare('SELECT proof FROM vault').get()).toEqual(original);
      expect(history(s)).toEqual([item]);
      expect(s.db.isTransaction).toBe(false);
    });
    expect(await open((s) => capacity(s))).toEqual({ entries: 1, outstanding: 1 });
  });
});

it('Q8 exercises installation, interrupted links, rollback and unsafe workspaces in an isolated project and home', () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-setup-'));
  try {
    const home = join(root, 'home'),
      cwd = join(root, 'project');
    for (const dir of [home, cwd]) mkdirSync(dir, { mode: 0o700 });
    const child = spawnSync(
      process.execPath,
      ['--experimental-strip-types', resolve('tests/m182/journal-child.ts')],
      {
        cwd,
        env: { HOME: home },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 16384,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    expect(child.stdout).toBe('recovered');
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}, 20000);

it('Q4 authenticates independent protected handles, denies unsafe descriptors and consumes the scoped grant once', () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-handles-'));
  try {
    const create = (name: string, length = 32) => {
      const key = randomBytes(length);
      try {
        writeFileSync(join(root, name), key, { mode: 0o600, flag: 'wx' });
      } finally {
        key.fill(0);
      }
      return join(root, name);
    };
    const master = create('master'),
      recovery = create('backup'),
      grant = create('grant'),
      other = create('other');
    const unsafe = create('unsafe'),
      short = create('short', 31),
      linked = create('linked');
    chmodSync(unsafe, 0o640);
    linkSync(linked, join(root, 'second'));
    const run = (op: string, fifth = grant, fourth = recovery) => {
      const fds: number[] = [];
      try {
        for (const name of [master, fourth, fifth]) fds.push(openSync(name, 'r'));
        const result = spawnSync(
          process.execPath,
          ['--experimental-strip-types', resolve('tests/m182/handles-child.ts'), op],
          {
            env: { HOME: root },
            stdio: ['ignore', 'pipe', 'pipe', ...fds],
            encoding: 'utf8',
            timeout: 8000,
            maxBuffer: 16384,
          },
        );
        expect(result.error, op).toBeUndefined();
        expect(result.signal, op).toBeNull();
        if (result.status !== 0) {
          // Supply only an allowlisted source coordinate, never the exception, key material or payload.
          const frame = /\/(tests\/m182\/(?:handles|route)-child\.ts:[0-9]{1,6}):/.exec(
            String(result.stderr),
          );
          if (frame) throw Error('isolated check failed ' + frame[1]);
        }
        expect(result.status, op).toBe(0);
        expect(result.stdout, op).toBe('verified');
      } finally {
        for (const fd of fds) closeSync(fd);
      }
    };
    run('init');
    run('routes');
    run('deny-backup', grant, master);
    run('backup');
    run('wrong-backup', grant, other);
    run('verify');
    run('recover');
    for (const invalid of [unsafe, short, master, linked, root]) run('deny', invalid);
    run('enroll');
    run('duplicate');
    run('repeat-plan');
    run('mismatch', other);
    run('consume');
    run('replay');
    run('watch');
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}, 60000);

it('Q5 binds SDK setup, rollback and migration to a separate synthetic config and an exact owner decision', () => {
  const root = mkdtempSync(join(tmpdir(), 'm182-project-'));
  try {
    const project = join(root, 'checkout');
    const home = join(root, 'home');
    for (const directory of [project, home]) mkdirSync(directory, { mode: 0o700 });
    for (const file of ['package.json', 'compose.yaml'])
      copyFileSync(join('tests/config/checkout', file), join(project, file));
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', resolve('tests/m182/project-child.ts')],
      {
        env: { HOME: home },
        cwd: project,
        timeout: 10000,
        encoding: 'utf8',
        maxBuffer: 16384,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    if (result.status !== 0) {
      const coordinate = /\/(tests\/m182\/project-child\.ts:[0-9]{1,6}):/.exec(result.stderr);
      if (coordinate) throw Error('setup check failed ' + coordinate[1]);
    }
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('verified');
    expect(existsSync(join(home, 'unused'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    expect(existsSync(root)).toBe(false);
  }
}, 15000);
it('Q4 rejects a well signed oversized activity and out-of-order or unsolicited notifications without committing them', async () => {
  await vault(async (open) => {
    const record = await open((s) => {
      const row = sample(s);
      transaction(s.db, () => put(s, row));
      const extended = JSON.stringify({ ...row, scope: 'x'.repeat(524289) });
      const seal = signature(
        s.ring.ledger.private,
        Buffer.from('freezeci.dispatch-activity/1/' + s.id + '/' + s.principal + '/' + extended),
      );
      s.db.exec('BEGIN IMMEDIATE');
      try {
        s.db.prepare('UPDATE activity SET data=?, proof=? WHERE id=?').run(extended, seal, row.id);
        expect(() => get(s, row.id)).toThrow(/^untrusted$/);
        expect(() => history(s)).toThrow(/^untrusted$/);
      } finally {
        s.db.exec('ROLLBACK');
      }
      const absent = randomUUID();
      const notify = (operation: string, sequence: number) =>
        push(s, {
          schema: 'freezeci.progress/1',
          stage: 'authorized',
          operation,
          stream: operation,
          elapsedMs: 0,
          sequence,
          terminal: false,
          result: null,
        });
      expect(() => notify(absent, 1)).toThrow(/^conflict$/);
      expect(() => notify(row.id, 2)).toThrow(/^conflict$/);
      const decision = () => {
        throw Error('unexpected review');
      };
      expect(() => mark(s, absent, 'cancel', row.digest, decision)).toThrow(/^conflict$/);
      const seq = s.state.seq;
      s.state.seq = 20000;
      try {
        expect(() =>
          append(s, { type: 'exchange', trust: { scope: row.scope, allowed: true } }),
        ).toThrow(/^quota$/);
      } finally {
        s.state.seq = seq;
      }
      expect(history(s)).toEqual([row]);
      return row;
    });
    await open((s) => {
      expect(history(s)).toEqual([record]);
      expect(s.state.hash).toBe(record.owner!.revision);
      expect(s.state.seq).toBe(0);
      expect(s.state.trusted.size).toBe(0);
    });
  });
});
