import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { it, expect, vi } from 'vitest';
import { sha } from '../../packages/storage-local/src/keys.ts';
import * as engine from '../../packages/storage-local/src/capture/process.ts';
import {
  clearSource,
  initializeSource,
  snapshot,
  type SourceDB,
} from '../../packages/storage-local/src/capture/postgres.ts';
import { reviewTarget } from '../../packages/storage-local/src/capture/profile.ts';

it('Q4 refuses invalid lease inputs, mixed PostgreSQL tools and inconsistent database settings before initialization', async () => {
  const e = await reviewTarget({
    project: 'checkout',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    mode: 'local',
    shard: 'single',
    retries: 1,
  });
  const id = sha('db'),
    owner = randomUUID(),
    run = randomUUID(),
    placeholder = '0'.repeat(48);
  let fault = '';
  const calls: string[] = [];
  const docker = vi.spyOn(engine, 'docker').mockImplementation(async (args, input) => {
    let step = '';
    if (input?.startsWith('show server_version')) step = 'server';
    if (args[2] === 'pg_restore') step = 'restore';
    if (args[2] === 'pg_dump') step = 'dump';
    if (input?.startsWith('select current_database()')) step = 'settings';
    calls.push(step);
    if (!step) throw Error('unexpected write');
    if (step === 'settings') return 'sample|UTF8|C|2';
    return step === fault ? '17.10' : '17.11';
  });
  try {
    for (const inputs of [
      [owner, run, 'bad'],
      ['bad', run, placeholder],
      [owner, 'bad', placeholder],
    ] as const)
      await expect(initializeSource(id, e, inputs[0], inputs[1], inputs[2])).rejects.toMatchObject({
        reason: 'profile',
      });
    expect(calls).toEqual([]);
    for (fault of ['server', 'restore', 'dump', 'settings']) {
      calls.length = 0;
      await expect(initializeSource(id, e, owner, run, placeholder)).rejects.toMatchObject({
        reason: 'schema',
      });
      expect(calls).toEqual([
        'server',
        'dump',
        'restore',
        ...(fault === 'settings' ? ['settings'] : []),
      ]);
    }
  } finally {
    docker.mockRestore();
  }
});
const source: SourceDB = {
  container: sha('source'),
  owner: randomUUID(),
  schema: 'checkout',
  witness: 'true',
  reset: '',
  empty: 'true',
  run: randomUUID(),
  server: '17.11',
  exportTool: '17.11',
  importTool: '17.11',
  fingerprint: sha('shape'),
};
it('Q6 rolls back the snapshot reader on a broken lease, unsafe schema, missing marker, short dump or cancellation', async () => {
  const witness = {
    database: 'sample',
    owner: source.owner,
    safe: true,
    schema: 'shape',
    marker: true,
    snapshot: '00000001-00000002-3',
  };
  const forbidden = vi.spyOn(engine, 'docker').mockRejectedValue(Error('unexpected SQL'));
  const launch = vi.spyOn(engine, 'launch');
  const stream = vi.spyOn(engine, 'stream');
  const collect = async (input: AsyncIterable<Buffer>) => {
    const chunks: Buffer[] = [];
    for await (const chunk of input) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  };
  try {
    launch.mockImplementation(() => {
      throw Error('unexpected reader');
    });
    stream.mockImplementation(() => {
      throw Error('unexpected writer');
    });
    await expect(snapshot(source, AbortSignal.abort(), collect)).rejects.toMatchObject({
      reason: 'timeout',
    });
    await expect(clearSource(source, AbortSignal.abort())).rejects.toMatchObject({
      reason: 'timeout',
    });
    await expect(clearSource({ ...source, owner: 'foreign' })).rejects.toMatchObject({
      reason: 'ownership',
    });
    expect(launch.mock.calls.length + stream.mock.calls.length + forbidden.mock.calls.length).toBe(
      0,
    );
    for (const [fault, reason] of [
      ['owner', 'ownership'],
      ['database', 'ownership'],
      ['unsafe', 'schema'],
      ['schema', 'schema'],
      ['marker', 'boundary'],
      ['token', 'snapshot'],
      ['eof', 'snapshot'],
      ['abort', 'timeout'],
      ['short', 'snapshot'],
      ['ok', null],
    ] as const) {
      launch.mockClear();
      stream.mockClear();
      const controller = new AbortController();
      const changes: Record<string, Partial<typeof witness>> = {
        owner: { owner: randomUUID() },
        database: { database: 'other' },
        unsafe: { safe: false },
        schema: { schema: 'other' },
        marker: { marker: false },
        token: { snapshot: 'malformed' },
      };
      const frame = Buffer.from(JSON.stringify({ ...witness, ...changes[fault] }) + '\x1e');
      async function* output() {
        yield frame.subarray(0, 11);
        if (fault === 'abort') {
          controller.abort();
          throw Error('closed');
        }
        if (fault !== 'eof') yield frame.subarray(11);
      }
      const sent: string[] = [];
      const stdin = {
        write: (value: string) => sent.push(value),
        end: (value: string) => sent.push(value),
      };
      const child = { stdin, stdout: output() } as unknown as ReturnType<
        typeof engine.launch
      >['child'];
      launch.mockReturnValue({
        child,
        done: Promise.resolve(true),
        cancelled: new AbortController().signal,
      });
      stream.mockImplementation(async function* () {
        yield Buffer.from('PG');
        yield Buffer.from(fault === 'short' ? 'D' : 'DMP');
      });
      const consume = vi.fn(collect);
      const pending = snapshot(source, controller.signal, consume);
      if (reason) await expect(pending, fault).rejects.toMatchObject({ reason });
      else expect(await pending).toBe('PGDMP');
      expect(launch.mock.calls.length).toBe(1);
      expect(sent.length).toBe(2);
      expect(sent[0]).toContain('REPEATABLE READ READ ONLY');
      expect(sent[1]).toBe('ROLLBACK;\n');
      const exported = fault === 'short' || fault === 'ok';
      expect(consume.mock.calls.length).toBe(Number(exported));
      expect(stream.mock.calls.length).toBe(Number(exported));
      if (exported) expect(stream.mock.calls[0]![1]).toContain('--snapshot=' + witness.snapshot);
    }
    expect(forbidden.mock.calls.length).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
