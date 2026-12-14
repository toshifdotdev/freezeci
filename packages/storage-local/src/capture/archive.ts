import { decodeDocument } from '@freezeci/contracts/v1';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha } from '../keys.js';
import { docker, dockerArgs, inspect, requireCheck, run, stream, version } from './process.js';
import type { Enrollment } from './profile.js';
const baseDiffIds = [
  '1d69a5fd31932841d7825ef4780c06f008eea65aaa9f3110fe09d5832ed5c7d8',
  '34a6e01aec8a29f1c6b30df6b31b6f9f29acc2ae09836b79ef277eb8c031904b',
  '4a5c8e86ffd87d3cd001f89d12232d8c05732179df4e4304a64bb9d106d2f5ac',
  'baa7a8b2ed766b8037ad8abaad028064bcb8f110bd82472d8bb90cce62e07233',
  '72d01f9cb3224c5bad0234a61ae0213799c495812719428a63c1a32020e9fd67',
].map((hex) => 'sha256:' + hex);
const baseBlobs = [
  'a8ac7f6c67abc236e4c745052c404112b8fab6fe8ac3a329d1ef3b867ad67c71',
  'cea7eb9bbe80eabf8356efb28b3796ab904f36a32049aeb6b435920ca93f9285',
  '51c53f95c2cae3d00dfc0350297c92dea913fe129ec38b8deb8313e5f3e0297d',
  '3cddab114edadc7cf5a7b0b591e59f6312aade3dc4fb68e88aacca5eb1cc1c03',
  '0282d618b52cd2eb8fcf041e780cd66b15e7ebae519a4054c5d293eae6b6d34f',
];

export const nodeBase =
  'node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5';
export const databaseBase =
  'postgres@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73';
export const recipe = [
  'FROM ' + nodeBase,
  'COPY --chown=1000:1000 --chmod=0444 app.cjs /app.cjs',
  'USER 1000:1000',
  'ENTRYPOINT ["node", "/app.cjs"]',
  '',
].join('\n');
function equal(x: unknown, y: unknown) {
  return JSON.stringify(x) === JSON.stringify(y);
}
function check(ok: unknown): asserts ok {
  requireCheck(ok, 'archive');
}
export async function prepare(e: Enrollment, dir: string, approvedOriginal?: string) {
  const versionLine = await docker([
    'version',
    '--format',
    '{{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}',
  ]);
  const daemon = version(versionLine),
    compose = version(await docker(['compose', 'version', '--short']));
  requireCheck(
    versionLine.startsWith('linux/amd64 ') && parseInt(daemon) >= 28 && parseInt(compose) >= 2,
    'profile',
  );
  const base = await inspect('image', nodeBase),
    db = await inspect('image', databaseBase);
  requireCheck(
    base.RepoDigests.includes(nodeBase) &&
      db.RepoDigests.includes(databaseBase) &&
      db.Architecture === 'amd64' &&
      db.Os === 'linux' &&
      equal(base.RootFS.Layers, baseDiffIds),
    'identity',
  );
  let bundle = await run(
    resolve('node_modules/.bin/esbuild'),
    [
      e.root + '/src/live.ts',
      '--bundle',
      '--platform=node',
      '--target=node22',
      '--format=cjs',
      '--external:pg-native',
      '--legal-comments=inline',
    ],
    undefined,
    30000,
    8388608,
  );
  requireCheck(
    bundle.length > 0 && readFileSync(e.root + '/src/live.ts').equals(e.source),
    'identity',
  );
  if (approvedOriginal !== undefined) {
    requireCheck(sha(bundle) === approvedOriginal, 'identity');
    bundle = Buffer.concat([Buffer.from("process.env.VARIANT='retry';\n"), bundle]);
  }
  const ctx = join(dir, 'build');
  mkdirSync(ctx, { mode: 0o700 });
  writeFileSync(join(ctx, 'Dockerfile'), recipe, { mode: 0o600 });
  writeFileSync(join(ctx, 'app.cjs'), bundle, { mode: 0o600 });
  const meta = join(dir, 'meta.json'),
    iid = join(dir, 'iid');
  await docker(
    [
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
      meta,
      '--iidfile',
      iid,
      '--quiet',
      ctx,
    ],
    undefined,
    180000,
  );
  const result = JSON.parse(readFileSync(meta, 'utf8'));
  const id = readFileSync(iid, 'utf8').trim();
  for (const name of ['containerimage.digest', 'containerimage.config.digest']) {
    if (name in result)
      requireCheck(
        typeof result[name] === 'string' && /^sha256:[a-f0-9]{64}$/.test(result[name]),
        'identity',
      );
  }
  const manifest: string = result['containerimage.digest'] ?? id,
    config: string = result['containerimage.config.digest'] ?? id;
  requireCheck(
    [id, manifest, config].every((x) => /^sha256:[a-f0-9]{64}$/.test(x)) &&
      [manifest, config].includes(id),
    'identity',
  );
  const image = await inspect('image', manifest);
  const layers: string[] = image.RootFS.Layers;
  requireCheck(
    [manifest, config].includes(image.Id) &&
      layers.length === 6 &&
      equal(layers.slice(0, 5), baseDiffIds) &&
      image.Os === 'linux' &&
      image.Architecture === 'amd64',
    'identity',
  );
  return {
    daemon,
    compose,
    manifest,
    config,
    image: String(image.Id),
    database: String(db.Id),
    layers,
    bundle: sha(bundle),
    inputs: sha(JSON.stringify([e.profileDigest, recipe, sha(bundle)])),
  };
}
export type Prepared = Awaited<ReturnType<typeof prepare>>;

// Narrow USTAR reader for Docker's untagged containerd export. Never extract paths.
export function header(b: Buffer) {
  const field = (at: number, n: number) => {
    const raw = b.subarray(at, at + n);
    const end = raw.indexOf(0);
    check(end < 0 || !raw.subarray(end).some(Boolean));
    const value = raw.subarray(0, end < 0 ? raw.length : end);
    check(value.every((byte) => byte >= 33 && byte <= 126));
    return value.toString('ascii');
  };
  const oct = (at: number, n: number) => {
    const value = b.subarray(at, at + n).toString('latin1');
    check(/^ *[0-7]+ *$/.test(value.replaceAll(String.fromCharCode(0), ' ')));
    return parseInt(value, 8);
  };
  const size = oct(124, 12);
  check(
    b.length === 512 &&
      Number.isSafeInteger(size) &&
      size >= 0 &&
      size <= 90000000 &&
      oct(148, 8) === b.reduce((sum, v, i) => sum + (i >= 148 && i < 156 ? 32 : v), 0) &&
      !field(345, 155) &&
      !field(157, 100),
  );
  const type = field(156, 1);
  check(['', '0', '5'].includes(type));
  return {
    name: field(0, 100),
    size,
    dir: type === '5',
    mode: oct(100, 8),
    uid: oct(108, 8),
    gid: oct(116, 8),
  };
}
export class ArchiveCheck {
  private pending: Buffer = Buffer.alloc(0);
  private left = 0;
  private pad = 0;
  private ends = 0;
  private name = '';
  private members = new Map<string, Buffer>();
  private sizes = new Map<string, number>();
  private hash = createHash('sha256');
  private keep: Buffer[] = [];
  private retained = 0;
  push(chunk: Buffer) {
    let data: Buffer = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    this.pending = Buffer.alloc(0);
    while (data.length) {
      if (this.left) {
        const part = data.subarray(0, this.left);
        data = data.subarray(part.length);
        this.left -= part.length;
        this.hash.update(part);
        if (!baseBlobs.includes(this.name.slice(13))) {
          this.retained += part.length;
          check(this.retained <= 12582912);
          this.keep.push(Buffer.from(part));
        }
        if (!this.left) {
          if (this.name.startsWith('blobs/'))
            check(this.hash.digest('hex') === this.name.slice(13));
          this.members.set(this.name, Buffer.concat(this.keep));
          this.keep = [];
        }
      } else if (this.pad) {
        const n = Math.min(this.pad, data.length);
        check(!data.subarray(0, n).some(Boolean));
        this.pad -= n;
        data = data.subarray(n);
      } else {
        if (data.length < 512) {
          this.pending = Buffer.from(data);
          return;
        }
        const block = data.subarray(0, 512);
        data = data.subarray(512);
        if (!block.some(Boolean)) {
          this.ends++;
          continue;
        }
        check(!this.ends);
        const { size, name, dir } = header(block);
        if (dir) {
          check(/^blobs(\/sha256)?\/?$/.test(name) && !size);
          continue;
        }
        check(
          size > 0 &&
            this.members.size < 16 &&
            !this.members.has(name) &&
            /^(manifest\.json|index\.json|oci-layout|blobs\/sha256\/[a-f0-9]{64})$/.test(name),
        );
        this.sizes.set(name, size);
        this.left = size;
        this.pad = (512 - (size % 512)) % 512;
        this.name = name;
        this.hash = createHash('sha256');
      }
    }
  }
  finish(p: Prepared, record?: (id: string) => void) {
    check(!this.pending.length && !this.left && !this.pad && this.ends >= 2);
    const get = (name: string) => {
      const b = this.members.get(name);
      check(b);
      return b;
    };
    const json = (name: string) => {
      const b = get(name);
      check(b.length <= 131072);
      decodeDocument(b);
      return JSON.parse(b.toString());
    };
    const blob = (d: string) => 'blobs/sha256/' + d.slice(7);
    const index = json('index.json'),
      legacy = json('manifest.json');
    check(
      index.schemaVersion === 2 &&
        index.manifests.length === 1 &&
        /^sha256:[a-f0-9]{64}$/.test(index.manifests[0].digest) &&
        legacy.length === 1 &&
        !legacy[0].RepoTags?.length &&
        json('oci-layout').imageLayoutVersion === '1.0.0',
    );
    const manifest = String(index.manifests[0].digest);
    const m = json(blob(manifest)),
      conf = json(blob(m.config.digest));
    check(
      [p.manifest, p.config, p.image].every((x) => [manifest, m.config.digest].includes(x)) &&
        m.layers.length === 6 &&
        legacy[0].Config === blob(m.config.digest) &&
        equal(
          legacy[0].Layers,
          m.layers.map((l: { digest: string }) => blob(l.digest)),
        ) &&
        this.members.size === 11,
    );
    check(
      conf.os === 'linux' &&
        conf.architecture === 'amd64' &&
        equal(conf.rootfs.diff_ids, p.layers) &&
        equal(p.layers.slice(0, 5), baseDiffIds) &&
        conf.config.User === '1000:1000' &&
        equal(conf.config.Entrypoint, ['node', '/app.cjs']) &&
        equal(conf.config.Env, [
          'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          'NODE_VERSION=22.23.2',
          'YARN_VERSION=1.22.22',
        ]) &&
        Object.keys(conf.config).every((k) => ['Entrypoint', 'User', 'Env'].includes(k)),
    );
    for (let i = 0; i < 5; i++)
      check(
        m.layers[i].digest === 'sha256:' + baseBlobs[i] &&
          this.members.has(blob(m.layers[i].digest)),
      );
    for (const entry of [index.manifests[0], m.config, ...m.layers]) {
      check(
        /^sha256:[a-f0-9]{64}$/.test(entry.digest) &&
          this.sizes.get(blob(entry.digest)) === entry.size &&
          !entry.urls &&
          !entry.data &&
          !entry.annotations?.['org.opencontainers.image.ref.name'] &&
          !entry.annotations?.['io.containerd.image.name'],
      );
    }
    const layer = get(blob(m.layers[5].digest));
    const raw = layer[0] === 31 ? gunzipSync(layer, { maxOutputLength: 9437184 }) : layer;
    check('sha256:' + sha(raw) === p.layers[5]);
    const file = header(raw.subarray(0, 512));
    check(
      !file.dir &&
        file.name === 'app.cjs' &&
        file.uid === 1000 &&
        file.gid === 1000 &&
        file.mode === 292 &&
        raw.length % 512 === 0 &&
        raw.length >= 1536 + Math.ceil(file.size / 512) * 512 &&
        sha(raw.subarray(512, 512 + file.size)) === p.bundle &&
        !raw.subarray(512 + file.size).some(Boolean),
    );
    if (record) {
      // OCI exports may carry metadata. Tag-bearing descriptors are rejected above.
      check(!m.subject && !m.artifactType && !index.subject && !index.artifactType);
      record(manifest);
    }
    return String(m.config.digest);
  }
}
export async function* archive(p: Prepared, record: (config: string) => void) {
  const reader = new ArchiveCheck();
  for await (const b of stream(
    'docker',
    dockerArgs(['image', 'save', p.image]),
    200000000,
    90000,
  )) {
    reader.push(b);
    yield b;
  }
  record(reader.finish(p));
}
