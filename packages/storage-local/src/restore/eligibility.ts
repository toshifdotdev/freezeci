import { freemem } from 'node:os';
import { readFileSync } from 'node:fs';
import { canonical, type Manifest } from '@freezeci/contracts/v1';
import { find, verifyCapture } from '../evidence.js';
import { verifyObject } from '../objects.js';
import type { Session } from '../ledger.js';
import { sha } from '../keys.js';
import { pending } from '../model.js';
import { drift } from '../catalog.js';
import { usage } from '../accounting.js';
import { free } from '../files.js';
import { ArchiveCheck, databaseBase, recipe } from '../capture/archive.js';
import { docker, inspect, version, dockerArgs, run } from '../capture/process.js';
import { profile } from './profiles.js';
import { demand, elapsed, progress, type Mode } from './types.js';

export function capacity(disk: number, required: number, reserve: number) {
  demand(disk >= required + reserve + 4194304, 'capacity');
}
export async function machine(launch = false, peak = 0) {
  const info = JSON.parse(await docker(['info', '--format', '{{json .}}']));
  demand(
    process.platform === 'linux' &&
      process.arch === 'x64' &&
      info.OSType === 'linux' &&
      ['x86_64', 'amd64'].includes(info.Architecture),
    'platform',
  );
  demand(info.ID && info.DockerRootDir, 'daemon');
  if (launch) {
    capacity(free(info.DockerRootDir), peak, 536870912);
    const split = readFileSync('/proc/self/mountinfo', 'utf8')
      .split('\n')
      .some((row) => row.split(' ')[4]?.startsWith(info.DockerRootDir + '/volumes'));
    demand(!split, 'capacity');
    demand(
      info.ID &&
        info.DockerRootDir &&
        parseInt(info.ServerVersion) >= 28 &&
        JSON.stringify(info.DriverStatus).includes('io.containerd.snapshotter.v1') &&
        parseInt(version(await docker(['compose', 'version', '--short']))) >= 2,
      'daemon',
    );
  }
  return sha(
    JSON.stringify([readFileSync('/etc/machine-id', 'utf8').trim(), info.ID, info.DockerRootDir]),
  );
}
export function qualify(doc: Manifest, mode: Mode, db: string) {
  demand(mode === 'full' || mode === 'database-only', 'mode');
  const { recipe: r, runtime: t, build: b, policy: p } = doc;
  demand(
    doc.timing.order === 'proved' &&
      doc.timing.before === true &&
      doc.timing.after === false &&
      doc.timing.cleanup === 'succeeded',
    'timing',
  );
  demand(
    t.server === '17.11' &&
      t.exportTool === t.server &&
      t.importTool === t.server &&
      t.adapter === '0.1.0-m1.3' &&
      t.engine === t.adapter &&
      t.integration === '1.66.0' &&
      t.host === 'linux' &&
      t.locale === 'C' &&
      t.encoding === 'UTF8',
    'tools',
  );
  demand(!t.extensions.length, 'extensions');
  demand(!p.application.mocks.length && r.mode !== 'absent' && r.smoke === 'readonly', 'graph');
  demand(
    doc.components.some((x) => x.role === 'database' && x.result.state === 'saved') &&
      !doc.components.some((x) => x.requiredFor === 'optional' && x.result.state === 'saved'),
    'dump',
  );
  const dbSpec = {
    name: p.data.service,
    role: 'database',
    image: db.slice(7),
    dependsOn: [],
    health: 'ready',
    memoryBytes: 402653184,
    pids: 96,
    cpuMilli: 1000,
  };
  const im = doc.components.find((x) => x.role === 'image');
  if (r.mode === 'database-only') {
    demand(mode === 'database-only', 'mode');
    demand(
      b.state === 'unavailable' &&
        b.reason === 'missing' &&
        im?.result.state === 'failed' &&
        im.result.reason === 'missing' &&
        canonical(r.services) === canonical([dbSpec]),
      'graph',
    );
  } else {
    demand(
      b.state === 'verified' && b.platform === 'linux-amd64' && im?.result.state === 'saved',
      'image',
    );
    const app = {
      name: p.application.service,
      role: 'application',
      image: b.image,
      dependsOn: [p.data.service],
      health: 'ready',
      memoryBytes: 201326592,
      pids: 96,
      cpuMilli: 1000,
    };
    demand(canonical(r.services) === canonical([dbSpec, app]), 'graph');
  }
}
export function verifyHeader(dump: Buffer, p: Awaited<ReturnType<typeof profile>>) {
  demand(
    dump.subarray(0, 5).toString() === 'PGDMP' &&
      dump[5] === 1 &&
      dump[6] === 16 &&
      dump[10] === 1 &&
      dump[11] === 0,
    'dump',
  );

  // An early consistency gate only. pg_restore must still validate the full inventory in isolation.
  const schema = p.definition.schema;
  const keys = { ...p.columns, consistency_probe: 'id' };
  for (const [name, columns] of Object.entries(keys)) {
    const table = schema + '.' + name;
    demand(
      dump.includes('CREATE TABLE ' + table + ' (') &&
        dump.includes('COPY ' + table + ' (' + columns + ') FROM stdin;'),
      'schema',
    );
  }
  demand(!dump.includes('CREATE EXTENSION '), 'extensions');
}
export async function authenticate(s: Session, id: string, mode: Mode) {
  const start = performance.now(),
    c = find(s, id);
  demand(
    !c.fixture &&
      c.producer &&
      (!!c.imported || s.state.ops.get(c.producer.grant)?.status === 'committed'),
    'provenance',
  );
  progress.getStore()?.('authentication');
  const doc = await verifyCapture(s, c);
  demand(c.completeness === doc.completeness, 'provenance');
  const approved = await profile(doc);
  const verified = elapsed(start);
  const base = await inspect('image', databaseBase);
  demand(
    base.RepoDigests.includes(databaseBase) &&
      base.Os === 'linux' &&
      base.Architecture === 'amd64' &&
      /^sha256:[a-f0-9]{64}$/.test(base.Id),
    'image',
  );
  const db = String(base.Id);
  qualify(doc, mode, db);
  const begin = performance.now();
  progress.getStore()?.('decryption');
  const part = c.parts.find((x) => x.role === 'database')!;
  demand(part.size <= 1048576, 'dump');
  const chunks: Buffer[] = [];
  verifyObject(s.root, s.ring, part, undefined, (buf) => chunks.push(Buffer.from(buf)));
  const dump = Buffer.concat(chunks);
  verifyHeader(dump, approved);
  const b = doc.build;
  let manifest = '',
    image = '',
    config = '',
    archive: Buffer | undefined;
  const layers: string[] = [];
  if (c.imported?.index.selection === 'database-only') demand(mode === 'database-only', 'mode');
  else if (b.state === 'verified') {
    demand(b.inputs === sha(JSON.stringify([doc.profileDigest, recipe, b.context])), 'image');
    const reader = new ArchiveCheck();
    const obj = c.parts.find((x) => x.role === 'image')!;
    demand(obj.size <= 100000000, 'archive');
    if (mode === 'full') archive = Buffer.alloc(obj.size);
    let offset = 0;
    verifyObject(s.root, s.ring, obj, undefined, (block) => {
      reader.push(block);
      if (archive) block.copy(archive, offset);
      offset += block.length;
    });
    layers.push(...b.layers.map((x) => 'sha256:' + x));
    image = 'sha256:' + b.image;
    config = 'sha256:' + b.config;
    const actual = reader.finish(
      {
        daemon: doc.runtime.daemon,
        compose: doc.runtime.compose,
        manifest: image,
        config,
        image,
        database: db,
        layers,
        bundle: b.context,
        inputs: b.inputs,
      },
      (v) => {
        manifest = v;
      },
    );
    demand(config === actual && manifest && [manifest, config].includes(image), 'image');
  }
  return {
    c,
    doc,
    approved,
    dump,
    archive,
    db,
    image,
    manifest,
    config,
    layers,
    verified,
    decrypt: elapsed(begin),
  };
}
export type Evidence = Awaited<ReturnType<typeof authenticate>>;
export async function preflight(s: Session, id: string, mode: Mode, peak: number) {
  const u = usage(s.root, s.state);
  demand(
    !pending(s.state).length &&
      drift(s.root, s.state) === 'ok' &&
      !u.missingOrWrongLength &&
      !u.residualFiles,
    'history',
  );
  demand(freemem() > 268435456, 'capacity');
  capacity(u.diskFree, peak, u.minimumFree);
  return authenticate(s, id, mode);
}
export async function loaded(e: Pick<Evidence, 'config' | 'image' | 'manifest' | 'layers'>) {
  const listing = await docker(['image', 'ls', '-aq', '--no-trunc']);
  if (!listing.split('\n').some((id) => [e.image, e.config, e.manifest].includes(id))) return false;
  const a = await inspect('image', e.manifest);
  demand(
    a.Id === e.image &&
      a.Architecture === 'amd64' &&
      a.Os === 'linux' &&
      a.Config.User === '1000:1000' &&
      canonical(a.Config.Entrypoint) === canonical(['node', '/app.cjs']) &&
      canonical(a.RootFS.Layers) === canonical(e.layers),
    'image',
  );
  return true;
}
export async function ensureImage(e: Evidence) {
  demand(e.archive, 'mode');
  if (await loaded(e)) return 'warm' as const;
  await run('docker', dockerArgs(['image', 'load', '--quiet']), e.archive, 90000, 16384);
  demand(await loaded(e), 'image');
  return 'cold' as const;
}
