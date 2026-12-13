import { join } from 'node:path';
import { rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { extract, pack } from 'tar-stream';
import { z } from 'zod';
import {
  AppBuild,
  BASE,
  Digest,
  MAX,
  NODE_VERSION,
  PLATFORM,
  POSTGRES,
  Sha,
} from '@freezeci/contracts';
import { fail } from './errors.js';
import { docker, dockerText } from './process.js';
import { inspectImage } from './docker.js';
import {
  atomicState,
  encode,
  hashInputs,
  json,
  privateDir,
  readBounded,
  sha256,
  validated,
  withScratch,
} from './files.js';
import { attest, authenticate, localSigner, publicPath, trustedKey } from './authority.js';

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
const inputFiles = ['controller', 'index', 'main', 'service', 'view']
  .map((name) => 'examples/checkout/src/' + name + '.ts')
  .concat(['examples/checkout/package.json', 'examples/checkout/Dockerfile', 'pnpm-lock.yaml']);

export async function buildInputs(root: string) {
  const base = join(root, 'examples/checkout');
  const dockerfile = (await readBounded(join(base, 'Dockerfile'), 1024))
    .toString()
    .replaceAll('\r\n', '\n');
  const expected = [
    'FROM ' + BASE,
    'COPY --chown=1000:1000 --chmod=0444 checkout.cjs /checkout.cjs',
    'USER 1000:1000',
    'ENTRYPOINT ["node", "/checkout.cjs"]',
    '',
  ].join('\n');
  if (expected !== dockerfile)
    fail('PERM', 'Fixture recipe changed', 'Review and pin a new fixture before use.');
  const bundle = await readBounded(join(base, 'dist/checkout.cjs'), 8 * 1024 ** 2);
  return {
    dockerfile,
    bundle,
    hashes: {
      inputSha256: await hashInputs(root, inputFiles),
      bundleSha256: sha256(bundle),
      dockerfileSha256: sha256(dockerfile),
    },
  };
}

/** Build from exactly two generated inputs. No ambient workspace, credentials, network or cache exports. */
async function buildContext(dockerfile: string, bundle: Buffer) {
  const tar = pack();
  const chunks: Buffer[] = [];
  const collect = (async () => {
    for await (const chunk of tar) chunks.push(chunk as Buffer);
  })();
  tar.entry({ name: 'Dockerfile', mtime: new Date(0) }, dockerfile);
  tar.entry({ name: 'checkout.cjs', mtime: new Date(0) }, bundle);
  tar.finalize();
  await collect;
  return Buffer.concat(chunks);
}
// BuildKit exporters can omit the secondary configuration digest. Bind the
// explicit IID to the exported digests, then require the exact runtime image
// and validate its entire archive before signing the preparation receipt.
export function buildReferences(metadata: unknown, iid: string) {
  const id = validated(Digest, iid, 'BuildKit image ID');
  const meta = validated(
    z.object({
      'containerimage.digest': Digest.optional(),
      'containerimage.config.digest': Digest.optional(),
    }),
    metadata,
    'BuildKit metadata',
  );
  const manifest = meta['containerimage.digest'];
  const config = meta['containerimage.config.digest'];
  if (manifest && config && id !== manifest && id !== config)
    fail('ENV', 'BuildKit identity mismatch', 'Rebuild with a single-platform local exporter.');
  return { manifest: manifest ?? id, config: config ?? id };
}
export async function buildCheckout(root: string, home: string, experimentId?: string) {
  const [{ layers }] = await Promise.all([inspectImage(BASE), inspectImage(POSTGRES)]);
  if (JSON.stringify(layers) !== JSON.stringify(baseDiffIds))
    fail('ENV', 'Wrong base layers', 'Install the pinned AMD64 Node image.');
  const { dockerfile, bundle, hashes } = await buildInputs(root);
  const { imageId, reported } = await withScratch(join(home, 'scratch'), async (dir) => {
    const metadata = join(dir, 'build.json');
    const iid = join(dir, 'image.id');
    await dockerText(
      [
        'build',
        ...(experimentId
          ? ['--label', 'io.freezeci.m0.experiment=' + z.uuidv4().parse(experimentId)]
          : []),
        '--iidfile',
        iid,
        '--metadata-file',
        metadata,
        '--platform',
        PLATFORM,
        '--network=none',
        '--pull=false',
        '--provenance=false',
        '--sbom=false',
        '--build-arg',
        'SOURCE_DATE_EPOCH=1704067200',
        '--quiet',
        '-',
      ],
      { input: await buildContext(dockerfile, bundle), timeout: 300_000 },
    );
    const { manifest, config } = buildReferences(
      json(await readBounded(metadata, 32768)),
      (await readBounded(iid, 128)).toString().trim(),
    );
    // Containerd identifies this image by its manifest, while classic stores use the configuration.
    const reported = [manifest, config];
    try {
      return { imageId: (await inspectImage(manifest)).id, reported };
    } catch (error) {
      if (manifest === config) throw error;
      return { imageId: (await inspectImage(config)).id, reported };
    }
  });
  const image = await inspectImage(imageId);
  assertLayers(image.layers);
  const build = AppBuild.parse({ ...hashes, base: BASE, imageId });
  await privateDir(join(home, 'build'));
  const archive = await snapshotImage(build, home, reported);
  const receipt = { build, archive };
  await atomicState(join(home, 'build', 'checkout.json'), {
    ...receipt,
    signature: attest(encode(receipt), await localSigner(home)).toString('base64'),
  });
  return build;
}
export async function prepared(root: string, home: string) {
  const record = validated(
    z.strictObject({ build: AppBuild, archive: Archive, signature: z.string().base64() }),
    json(await readBounded(join(home, 'build', 'checkout.json'), 4096)),
    'build receipt',
  );
  authenticate(
    encode({ build: record.build, archive: record.archive }),
    Buffer.from(record.signature, 'base64'),
    await trustedKey(publicPath(home)),
  );
  const { hashes } = await buildInputs(root);
  for (const key of ['inputSha256', 'bundleSha256', 'dockerfileSha256'] as const) {
    if (hashes[key] !== record.build[key])
      fail('ENV', 'Stale checkout build', 'Rebuild the TypeScript bundle and rerun prepare.');
  }
  assertLayers((await inspectImage(record.build.imageId)).layers);
  return { build: record.build, archive: record.archive };
}

function rejectImage(): never {
  fail(
    'PERM',
    'Unsafe or incompatible checkout image',
    'Use the untagged, single-platform image from the trusted M0 producer.',
  );
}
function assertLayers(layers: string[]) {
  if (layers.length !== 6 || !baseDiffIds.every((id, i) => id === layers[i])) rejectImage();
}
export async function readTar(data: Buffer, limit: number, entryBytes: number) {
  const files = new Map<string, Buffer>();
  const archive = extract();
  const collect = (async () => {
    let count = 0;
    for await (const stream of archive) {
      const header = stream.header;
      const name = header.name;
      if (
        ++count > limit ||
        files.has(name) ||
        !name ||
        name.length > 160 ||
        name.includes('..') ||
        name.startsWith('/') ||
        name.includes('\\') ||
        header.linkname ||
        header.pax ||
        (header.size ?? 0) > entryBytes
      )
        rejectImage();
      if (header.type === 'directory' && (name === 'blobs/' || name === 'blobs/sha256/')) {
        stream.resume();
        continue;
      }
      if (header.type !== 'file') rejectImage();
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of stream) {
        length += (chunk as Buffer).length;
        if (length > entryBytes) rejectImage();
        chunks.push(chunk as Buffer);
      }
      if (header.size !== length) rejectImage();
      files.set(name, chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, length));
    }
  })();
  archive.end(data);
  try {
    await collect;
  } catch {
    rejectImage();
  }
  return files;
}
export function checkArchiveIds(manifest: string, config: string, expected: readonly string[]) {
  if (expected.some((id) => id !== manifest && id !== config))
    fail(
      'PERM',
      'Image identity absent from archive',
      'Check the build and the local image store.',
    );
}
export async function validateImage(
  data: Buffer,
  build: AppBuild,
  reported: readonly string[] = [],
) {
  if (data.length > MAX.imageBytes || data.length < 1024) rejectImage();
  const files = await readTar(data, 24, 90_000_000);
  const jsonFile = (name: string) => {
    const file = files.get(name);
    if (!file || file.length > 128 * 1024) rejectImage();
    return json(file);
  };
  const allowed = new Set(['manifest.json', 'index.json', 'oci-layout']);
  for (const [name, bytes] of files) {
    if (allowed.has(name)) continue;
    const digest = name.replace(/^blobs\/sha256\//, '');
    if (digest === name || !Sha.safeParse(digest).success || sha256(bytes) !== digest)
      rejectImage();
  }
  const blob = (digest: string) => 'blobs/sha256/' + Digest.parse(digest).slice(7);
  const [legacy] = validated(
    z.tuple([
      z.object({
        RepoTags: z.array(z.never()).nullish(),
        Config: z.string(),
        Layers: z.array(z.string()).length(6),
      }),
    ]),
    jsonFile('manifest.json'),
    'untagged Docker archive',
  );
  validated(
    z.strictObject({ imageLayoutVersion: z.literal('1.0.0') }),
    jsonFile('oci-layout'),
    'OCI layout',
  );
  const index = validated(
    z.object({
      schemaVersion: z.literal(2),
      manifests: z.tuple([
        z.object({ digest: Digest, annotations: z.record(z.string(), z.string()).optional() }),
      ]),
    }),
    jsonFile('index.json'),
    'OCI index',
  );
  const descriptor = index.manifests[0];
  if (
    Object.keys(descriptor.annotations ?? {}).some(
      (k) => !['containerd.io/distribution.source.docker.io', 'config.digest'].includes(k),
    )
  )
    rejectImage();
  const manifest = validated(
    z.object({
      schemaVersion: z.literal(2),
      config: z.object({ digest: Digest }),
      layers: z.array(z.object({ digest: Digest })).length(6),
    }),
    jsonFile(blob(descriptor.digest)),
    'single-platform image',
  );
  checkArchiveIds(descriptor.digest, manifest.config.digest, [build.imageId, ...reported]);
  if (
    legacy.Config !== blob(manifest.config.digest) ||
    manifest.layers.some((layer, i) => blob(layer.digest) !== legacy.Layers[i])
  )
    rejectImage();
  const config = validated(
    z.object({
      architecture: z.literal('amd64'),
      os: z.literal('linux'),
      rootfs: z.object({ diff_ids: z.array(Digest) }),
      config: z.strictObject({
        User: z.literal('1000:1000'),
        Entrypoint: z.tuple([z.literal('node'), z.literal('/checkout.cjs')]),
        Env: z.tuple([
          z.literal('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'),
          z.literal('NODE_VERSION=' + NODE_VERSION),
          z.literal('YARN_VERSION=1.22.22'),
        ]),
        Labels: z.strictObject({ 'io.freezeci.m0.experiment': z.uuidv4() }).optional(),
      }),
    }),
    jsonFile(legacy.Config),
    'checkout image configuration',
  );
  assertLayers(config.rootfs.diff_ids);
  const used = new Set([...allowed, legacy.Config, blob(descriptor.digest), ...legacy.Layers]);
  if ([...files.keys()].some((k) => !used.has(k))) rejectImage();
  let total = 0;
  for (const [i, path] of legacy.Layers.entries()) {
    const layer = files.get(path);
    if (!layer) rejectImage();
    // These exact compressed digests came from the pinned Node AMD64 base. Its
    // uncompressed diff IDs are verified above. Avoid inflating it on every restore.
    if (i < 5 && path === 'blobs/sha256/' + baseBlobs[i]) continue;
    const unpacked =
      layer[0] === 31 && layer[1] === 139
        ? gunzipSync(layer, { maxOutputLength: 180_000_000 })
        : layer;
    total += unpacked.length;
    if (total > 300_000_000 || 'sha256:' + sha256(unpacked) !== config.rootfs.diff_ids[i])
      rejectImage();
    if (i === 5) {
      const content = await readTar(unpacked, 1, 8 * 1024 ** 2);
      const app = content.get('checkout.cjs');
      if (!app || sha256(app) !== build.bundleSha256) rejectImage();
    }
  }
}
const Archive = z.strictObject({
  id: z.uuidv4(),
  bytes: z.int().positive().max(MAX.imageBytes),
  sha256: Sha,
});
export type Archive = z.infer<typeof Archive>;
async function snapshotImage(build: AppBuild, home: string, reported: readonly string[]) {
  return withScratch(join(home, 'scratch'), async (dir) => {
    const file = join(dir, 'checkout.tar');
    await docker(['image', 'save', '--output', file, build.imageId], { timeout: 420_000 });
    const tar = await readBounded(file, MAX.imageBytes);
    await validateImage(tar, build, reported);
    const archive = { id: randomUUID(), bytes: tar.length, sha256: sha256(tar) };
    await rename(file, join(home, 'build', archive.id + '.tar'));
    return archive;
  });
}
export async function stagedImage(home: string, archive: Archive, maxBytes: number) {
  Archive.parse(archive);
  const tar = await readBounded(
    join(home, 'build', archive.id + '.tar'),
    Math.min(archive.bytes, maxBytes),
  );
  if (tar.length !== archive.bytes || sha256(tar) !== archive.sha256) rejectImage();
  return tar;
}
export async function loadCheckout(build: AppBuild, tar: Buffer, timing?: { loadMs: number }) {
  await validateImage(tar, build);
  let cached = false;
  try {
    cached = (await inspectImage(build.imageId)).id === build.imageId;
  } catch {
    /* loading is explicit */
  }
  if (!cached) {
    const started = performance.now();
    await docker(['image', 'load', '--quiet'], { input: tar, timeout: 240_000 });
    if (timing) timing.loadMs = Math.round(performance.now() - started);
  }
  assertLayers((await inspectImage(build.imageId)).layers);
  return cached ? 'warm' : 'image-load';
}
