import { initialize, library, problem, type Provider, type Command } from '@freezeci/storage-local';
import { sample } from './library-sample.ts';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const [home, provider, verb, point = '', value = ''] = process.argv.slice(2);
const opts = { home: home!, provider: provider as Provider };
const yes = async () => true;
function interrupt() {
  process.exit(77);
}
// Process-local instrumentation in a disposable child. No production fault APIs.
if (point && point !== 'rendezvous') {
  const original = DatabaseSync.prototype.exec;
  // Read-only authentication snapshots also COMMIT. Only a successful
  // BEGIN IMMEDIATE on this same handle can arm a write interruption.
  const writing = new WeakSet<DatabaseSync>();
  let commits = 0;
  DatabaseSync.prototype.exec = function (sql) {
    const writeCommit = sql === 'COMMIT' && writing.has(this);
    let stop = false;
    if (writeCommit) {
      commits++;
      const expected =
        point === 'reservation' && commits === 1
          ? 'claim'
          : (point === 'before-commit' || point === 'after-commit') && commits === 2
            ? 'commit'
            : point === 'released' && commits === 3
              ? 'released'
              : null;
      if (expected) {
        const data = this.prepare('SELECT data FROM ledger ORDER BY seq DESC LIMIT 1').get()?.data;
        if (typeof data !== 'string' || JSON.parse(data).type !== expected)
          throw Error('Unexpected recovery boundary');
        if (point === 'before-commit') interrupt();
        stop = true;
      }
    }
    const result = original.call(this, sql);
    if (sql === 'BEGIN IMMEDIATE') writing.add(this);
    if (sql === 'ROLLBACK' || sql === 'COMMIT') writing.delete(this);
    if (stop) interrupt();
    if (sql.includes('CREATE TABLE head') && point === 'migration') interrupt();
    return result;
  };
  const rename = fs.renameSync;
  fs.renameSync = (a, b) => {
    if (point === 'flush' && String(a).includes('/staging/')) interrupt();
    rename(a, b);
    if (point === 'promotion' && String(b).includes('/objects/')) interrupt();
    if (point === 'rebuild' && String(b).endsWith('/catalog.sqlite')) interrupt();
  };
  const unlink = fs.unlinkSync;
  fs.unlinkSync = (p) => {
    unlink(p);
    if (point === 'release') interrupt();
  };
  const write = fs.writeSync;
  fs.writeSync = new Proxy(write, {
    apply(fn, self, args) {
      if (point === 'space') throw Object.assign(new Error(), { code: 'ENOSPC' });
      const result = Reflect.apply(fn, self, args);
      if (point === 'write') interrupt();
      return result;
    },
  });
  syncBuiltinESMExports();
}
async function main() {
  if (verb === 'init') return initialize(opts, yes);
  const lib = library(opts);
  try {
    if (verb === 'check') return await lib.check();
    if (verb === 'list') return await lib.list();
    if (verb === 'verify') return await lib.verify(value);
    if (verb === 'restore') return await lib.recoverKeys(value, yes);
    if (verb === 'verify-backup') return await lib.verifyBackup(value);
    const item = sample(value || 'one');
    const input: Command =
      verb === 'publish'
        ? item.input
        : verb === 'remove' || verb === 'pin'
          ? { action: verb, target: value }
          : { action: verb as Command['action'] };
    const plan = await lib.plan(input);
    if (point === 'rendezvous') {
      process.stdout.write('ready\n');
      await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
      process.stdin.pause();
    }
    return await lib.execute(plan, yes, item.parts);
  } finally {
    lib.close();
  }
}
try {
  process.stdout.write(JSON.stringify(await main()));
} catch (error) {
  const p = problem(error);
  process.stdout.write(JSON.stringify(p));
  process.exitCode = p.exit;
}
