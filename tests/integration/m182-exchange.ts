// Additional private runner-local workspace assertions using the real synthetic
// capture. All files remain inside the live driver's disposable root.
import assert from 'node:assert/strict';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  readdirSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { openLocal, unwrap, type Exchange, type LocalClient, type Response } from '@freezeci/sdk';
import { access } from '../../packages/storage-local/dist/developer/plans.js';
import { find, verifyCapture } from '../../packages/storage-local/dist/evidence.js';
import { sha } from '../../packages/storage-local/dist/keys.js';
import { databaseLifecycle } from './m182-lifecycle.ts';
import { cases, mutations, verifyReports } from './m19-faults.ts';

function denied(r: Response, reason: string) {
  assert(!r.ok && r.problem?.reason === reason);
}
async function change(client: LocalClient, a: Exchange) {
  const p = unwrap(await client.exchange.plan(a));
  assert.deepEqual(p.action, a);
  const r = await client.exchange.execute(p, {
    decide: async (v) => v.id === p.id && v.digest === p.digest,
  });
  assert(r.ok && r.requestId === p.id);
  const details = r.data as Record<string, unknown>;
  if (a.command === 'exchange adopt' && details.action !== 'existing')
    assert.equal(details.receipt, p.id);
  return details;
}
export async function localArchive(sender: LocalClient, home: string, target: string) {
  const root = dirname(home);
  assert(process.env.FREEZECI_M182_TIER === 'live' && process.env.FREEZECI_M182_LIVE === 'true');
  assert.equal(process.argv[2], '--workspace-native');
  assert.equal(realpathSync(root), root);
  assert.equal(dirname(root), process.env.TMPDIR);
  const st = lstatSync(root);
  assert(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o777) === 0o700);
  // Exercise and fully retire database-only copies before archiving the same original.
  await databaseLifecycle(sender, target);
  const from = { home, provider: 'secret-service' as const };
  const to = { ...from, home: join(root, 'recipient') };
  const receiver = openLocal(to);
  const input = to.home + '.exchange',
    output = home + '.exchange';
  const adopt = (file: string): Exchange => ({
    command: 'exchange adopt',
    file: file + '.freezeci',
  });
  const verify = (store: typeof from) =>
    access(store, false, async (s) => {
      const c = find(s, target);
      await verifyCapture(s, c);
      return {
        project: c.project,
        capture: c.id,
        signature: sha(c.signature),
        manifest: c.manifest,
        parts: c.parts.map((p) => [p.role, p.component, p.hash, p.size]),
      };
    });
  const baseline = await verify(from);
  try {
    unwrap(
      await receiver.storage.initialize({
        confirm: async (c) =>
          c.action === 'storage init' && c.target === to.home && c.expires > Date.now(),
      }),
    );
    denied(await receiver.exchange.plan(adopt('absent')), 'missing-key');
    for (const c of [sender, receiver]) {
      await change(c, { command: 'exchange init' });
      denied(await c.exchange.plan({ command: 'exchange init' }), 'destination');
    }
    const author = unwrap(await sender.exchange.identity());
    const { recipient } = unwrap(await receiver.exchange.identity());
    assert.notEqual(recipient, author.recipient);
    assert.notEqual(author.producer, author.exporter);
    for (const dir of [input, output]) {
      assert.equal(realpathSync(dir), dir);
      assert.equal(lstatSync(dir).mode & 0o777, 0o700);
    }
    for (const selection of ['database-only', 'full'] as const) {
      const file = selection === 'full' ? 'checkout-full.freezeci' : 'checkout-db.freezeci';
      const a = { command: 'exchange export', target, file, selection, recipient } as const;
      const p = unwrap(await sender.exchange.plan(a));
      denied(await sender.exchange.execute(p, { decide: async () => false }), 'denied');
      assert(!existsSync(join(output, file)));
      const published = await change(sender, a);
      assert.equal(published.recipientDecryption, 'unverified');
      assert.equal(published.wireBytes, lstatSync(join(output, file)).size);
      denied(await sender.exchange.plan(a), 'destination');
    }
    for (const kind of ['diagnostic', 'log', 'table'] as const) {
      const report = await change(sender, {
        command: 'exchange report',
        kind,
        target,
        recipient,
        file: kind + '.freezeci',
      });
      assert(Number(report.wireBytes) < 9000);
    }
    await access(from, false, (s) => mutations(s, target, recipient));
    const faults = {
      ...cases,
      diagnostic: 'archive-format',
      table: 'archive-format',
      log: 'archive-format',
    };
    const names = ['checkout-db', 'checkout-full', 'collision', 'conflict', ...Object.keys(faults)]
      .map((x) => x + '.freezeci')
      .sort();
    assert.deepEqual(
      readdirSync(output)
        .filter((v) => v.endsWith('.freezeci'))
        .sort(),
      names,
    );
    for (const name of names) {
      const file = join(output, name),
        dest = join(input, name);
      const meta = lstatSync(file);
      assert(
        meta.isFile() &&
          meta.nlink === 1 &&
          (meta.mode & 0o777) === 0o600 &&
          meta.uid === process.getuid!(),
      );
      copyFileSync(file, dest, constants.COPYFILE_EXCL);
      assert.equal(sha(readFileSync(dest)), sha(readFileSync(file)));
    }
    const db = adopt('checkout-db'),
      full = adopt('checkout-full');
    const trust = (role: 'exporter' | 'producer', allow = true): Exchange => ({
      command: allow ? 'exchange trust' : 'exchange revoke',
      project: baseline.project,
      role,
      fingerprint: author[role],
    });
    denied(await receiver.exchange.plan(db), 'exporter');
    await change(receiver, trust('exporter'));
    denied(await receiver.exchange.plan(db), 'producer');
    await change(receiver, trust('producer'));
    await access(to, false, (s) => verifyReports(s, author.exporter));
    for (const [name, why] of Object.entries(faults)) {
      denied(await receiver.exchange.plan(adopt(name)), why);
      const u = unwrap(await receiver.storage.usage());
      assert.equal(u.physical + u.reserved + u.residualFiles, 0);
      assert.equal(unwrap(await receiver.investigations.list()).total, 0);
    }
    const receipt = await change(receiver, db);
    assert.equal(receipt.action, 'adopt');
    const selected = await verify(to);
    assert.deepEqual(selected, {
      ...baseline,
      parts: baseline.parts.filter((p) => p[0] !== 'image'),
    });
    const repeat = await change(receiver, db);
    assert.equal(repeat.action, 'existing');
    assert.equal(repeat.receipt, receipt.receipt);
    for (const name of ['conflict', 'collision'])
      denied(await receiver.exchange.plan(adopt(name)), 'conflict');
    denied(await receiver.restores.plan(target, 'full', 0), 'mode');
    await change(receiver, trust('exporter', false));
    denied(await receiver.exchange.plan(full), 'exporter');
    denied(await receiver.investigations.overview(target), 'exporter');
    await change(receiver, trust('exporter'));
    const supplemented = await change(receiver, full);
    assert.equal(supplemented.action, 'supplement');
    const size = unwrap(await receiver.storage.usage()).physical;
    const repeatedFull = await change(receiver, full);
    assert.equal(repeatedFull.action, 'existing');
    assert.equal(repeatedFull.receipt, supplemented.receipt);
    assert.equal(unwrap(await receiver.storage.usage()).physical, size);
    assert.deepEqual(await verify(to), baseline);
    assert.deepEqual(await verify(from), baseline);
    assert.equal(unwrap(await receiver.environments.list()).total, 0);
  } finally {
    receiver.close();
  }
}
