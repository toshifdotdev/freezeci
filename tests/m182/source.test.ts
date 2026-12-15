import type * as Config from '@freezeci/config';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { sha } from '../../packages/storage-local/src/keys.ts';
import {
  prepare,
  nodeBase,
  databaseBase,
  recipe,
} from '../../packages/storage-local/src/capture/archive.ts';
import { reviewTarget } from '../../packages/storage-local/src/capture/profile.ts';
import * as engine from '../../packages/storage-local/src/capture/process.ts';

// Exercise the independent checks *after* the real resolver. Each injection
// models one unapproved change to an otherwise valid resolved policy.
const fault = vi.hoisted(() => ({ key: '', value: undefined as unknown, applied: 0 }));
vi.mock('@freezeci/config', async (load) => {
  const real = await load<typeof Config>();
  return {
    ...real,
    async resolvePolicy(...args: Parameters<typeof real.resolvePolicy>) {
      const result = await real.resolvePolicy(...args);
      if (!fault.key) return result;
      const policy = structuredClone(result.policy);
      const [area, name] = fault.key.split('.');
      const at = name ? Reflect.get(policy, area!) : policy;
      if (!Object.hasOwn(at, name ?? area!)) throw Error('unknown field');
      Reflect.set(at, name ?? area!, fault.value);
      fault.applied++;
      return { ...result, policy };
    },
  };
});
function input() {
  return {
    project: 'checkout',
    mode: 'local' as const,
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    shard: 'single',
    retries: 1,
  };
}
it('Q4 refuses resolver drift in a tracked application before allocating a source', async () => {
  const target = input();
  const baseline = await reviewTarget(target);
  try {
    for (const [key, value] of [
      ['project', 'reservation'],
      ['profile', 'reservation-pg17'],
      ['data.adapter', 'other'],
      ['data.schemaProfile', 'other-v1'],
      ['data.credentialRef', 'other-reader'],
      ['application.imageProfile', 'unreviewed'],
      ['application.mocks', ['other']],
      ['capture.framework', 'other'],
      ['capture.project', 'other'],
      ['capture.boundary', 'manual'],
      ['data.service', 'bad-name'],
      ['application.service', 'bad-name'],
    ] as const) {
      Object.assign(fault, { key, value, applied: 0 });
      await expect(reviewTarget(target), key).rejects.toThrow(/^profile$/);
      expect(fault.applied, key).toBe(1);
    }
  } finally {
    Object.assign(fault, { key: '', value: undefined, applied: 0 });
  }
  const after = await reviewTarget(target);
  expect(after.profileDigest).toBe(baseline.profileDigest);
  expect(after.policyDigest).toBe(baseline.policyDigest);
});
// Independent fixture for the reviewed Linux base image's unpacked layer chain.
const baseLayers = [
  'sha256:1d69a5fd31932841d7825ef4780c06f008eea65aaa9f3110fe09d5832ed5c7d8',
  'sha256:34a6e01aec8a29f1c6b30df6b31b6f9f29acc2ae09836b79ef277eb8c031904b',
  'sha256:4a5c8e86ffd87d3cd001f89d12232d8c05732179df4e4304a64bb9d106d2f5ac',
  'sha256:baa7a8b2ed766b8037ad8abaad028064bcb8f110bd82472d8bb90cce62e07233',
  'sha256:72d01f9cb3224c5bad0234a61ae0213799c495812719428a63c1a32020e9fd67',
];
it('Q4 stops on version, platform, base layer and reviewed source mismatches before issuing a build', async () => {
  const e = await reviewTarget(input());
  for (const point of [
    'platform',
    'old-daemon',
    'old-compose',
    'node',
    'postgres',
    'architecture',
    'os',
    'layers',
    'empty',
    'changed',
    'review',
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'fz-build-'));
    try {
      const calls: string[] = [];
      vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
        const [cmd] = args;
        calls.push(cmd!);
        if (cmd === 'version')
          return point === 'platform'
            ? 'linux/arm64 28.0'
            : point === 'old-daemon'
              ? 'linux/amd64 27.0'
              : 'linux/amd64 28.0';
        if (cmd === 'compose') return point === 'old-compose' ? '1.9' : '2.39';
        throw Error('unexpected build');
      });
      vi.spyOn(engine, 'inspect').mockImplementation(async (kind, id) => {
        if (kind !== 'image') throw Error('unexpected resource');
        calls.push(id);
        if (id === nodeBase)
          return {
            RepoDigests: point === 'node' ? [] : [nodeBase],
            RootFS: { Layers: point === 'layers' ? baseLayers.slice(1) : baseLayers },
          };
        if (id === databaseBase)
          return {
            RepoDigests: point === 'postgres' ? [] : [databaseBase],
            Architecture: point === 'architecture' ? 'arm64' : 'amd64',
            Os: point === 'os' ? 'other' : 'linux',
          };
        throw Error('unexpected image');
      });
      const built = vi
        .spyOn(engine, 'run')
        .mockResolvedValue(Buffer.from(point === 'empty' ? '' : 'synthetic'));
      const version = ['platform', 'old-daemon', 'old-compose'].includes(point);
      const bundle = ['empty', 'changed', 'review'].includes(point);
      const target = point === 'changed' ? { ...e, source: Buffer.from('different') } : e;
      await expect(
        prepare(target, dir, point === 'review' ? sha('wrong') : undefined),
        point,
      ).rejects.toThrow(version ? /^profile$/ : /^identity$/);
      expect(calls).toEqual(['version', 'compose', ...(version ? [] : [nodeBase, databaseBase])]);
      expect(built.mock.calls.length).toBe(bundle ? 1 : 0);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
      expect(existsSync(dir)).toBe(false);
    }
  }
});

it('Q4 verifies the retry bundle, offline build command, content identifiers and final image layout independently', async () => {
  const e = await reviewTarget(input());
  const image = 'sha256:' + sha('image'),
    config = 'sha256:' + sha('config'),
    db = 'sha256:' + sha('db');
  const bundle = Buffer.from('synthetic');
  const retry = Buffer.concat([Buffer.from("process.env.VARIANT='retry';\n"), bundle]);
  const layers = [...baseLayers, 'sha256:' + sha('application')];
  for (const point of [
    'manifest',
    'config',
    'format',
    'mismatch',
    'other',
    'count',
    'chain',
    'os',
    'arch',
    'fallback',
    'complete',
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'fz-image-'));
    const context = join(dir, 'build');
    const id = point === 'format' ? 'bad' : point === 'mismatch' ? 'sha256:' + sha('other') : image;
    const metadata =
      point === 'fallback'
        ? {}
        : {
            'containerimage.digest': point === 'manifest' ? 100 : image,
            'containerimage.config.digest': point === 'config' ? 'invalid' : config,
          };
    try {
      const built = vi.spyOn(engine, 'run').mockResolvedValue(bundle);
      const daemon = vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
        if (args[0] === 'version') return 'linux/amd64 28.1';
        if (args[0] === 'compose') return '2.39';
        if (args[0] !== 'build') throw Error('unexpected daemon operation');
        writeFileSync(join(dir, 'meta.json'), JSON.stringify(metadata), {
          flag: 'wx',
          mode: 0o600,
        });
        writeFileSync(join(dir, 'iid'), id + '\n', { flag: 'wx', mode: 0o600 });
        return '';
      });
      const inspected = vi.spyOn(engine, 'inspect').mockImplementation(async (kind, id) => {
        if (kind !== 'image') throw Error('unexpected resource');
        if (id === nodeBase) return { RepoDigests: [nodeBase], RootFS: { Layers: baseLayers } };
        if (id === databaseBase)
          return { RepoDigests: [databaseBase], Architecture: 'amd64', Os: 'linux', Id: db };
        if (id !== image) throw Error('unexpected image');
        return {
          Id: point === 'other' ? db : image,
          Os: point === 'os' ? 'other' : 'linux',
          Architecture: point === 'arch' ? 'arm64' : 'amd64',
          RootFS: {
            Layers:
              point === 'count' ? baseLayers : point === 'chain' ? [...layers].reverse() : layers,
          },
        };
      });
      const result = prepare(e, dir, sha(bundle));
      if (point === 'complete' || point === 'fallback') {
        await expect(result).resolves.toEqual({
          daemon: '28.1',
          compose: '2.39',
          manifest: image,
          config: point === 'fallback' ? image : config,
          image,
          database: db,
          layers,
          bundle: sha(retry),
          inputs: sha(JSON.stringify([e.profileDigest, recipe, sha(retry)])),
        });
      } else await expect(result, point).rejects.toThrow(/^identity$/);
      expect(built.mock.calls.length).toBe(1);
      expect(built.mock.calls[0]![0]).toBe(resolve('node_modules/.bin/esbuild'));
      expect(inspected.mock.calls.length).toBe(
        ['manifest', 'config', 'format', 'mismatch'].includes(point) ? 2 : 3,
      );
      expect(daemon.mock.calls.length).toBe(3);
      expect(daemon.mock.calls[2]![0]).toEqual([
        'build',
        '--network=none',
        '--pull=false',
        '--platform',
        'linux/amd64',
        '--provenance=false',
        '--sbom=false',
        '--build-arg',
        'SOURCE_DATE_EPOCH=1704067200',
        '--metadata-file',
        join(dir, 'meta.json'),
        '--iidfile',
        join(dir, 'iid'),
        '--quiet',
        context,
      ]);
      expect(readdirSync(context).sort()).toEqual(['Dockerfile', 'app.cjs']);
      expect(readFileSync(join(context, 'Dockerfile'), 'utf8')).toBe(recipe);
      expect(readFileSync(join(context, 'app.cjs'))).toEqual(retry);
    } finally {
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
      expect(existsSync(dir)).toBe(false);
    }
  }
});
