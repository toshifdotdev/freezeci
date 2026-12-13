import { randomBytes, randomUUID } from 'node:crypto';
import { databaseBase, type Prepared } from './archive.js';
import { docker, inspect, requireCheck, reject, reason } from './process.js';
import type { Enrollment } from './profile.js';
import { initializeSource } from './postgres.js';
const label = 'io.freezeci.m13.owner';
export function lease(e: Enrollment) {
  const owner = randomUUID(),
    project = 'fz13' + owner.replaceAll('-', '');
  return {
    owner,
    project,
    db: e.policy.data.service,
    app: e.policy.application.service,
    run: randomUUID(),
  };
}
export type Lease = ReturnType<typeof lease>;
function configuration(l: Lease, p: Prepared, retry: number, password: string) {
  const labels = { [label]: l.owner };
  const common = {
    platform: 'linux/amd64',
    read_only: true,
    pull_policy: 'never',
    restart: 'no',
    networks: ['private'],
    labels,
    pids_limit: 96,
    cpus: 1,
    cap_drop: ['ALL'],
    security_opt: ['no-new-privileges:true'],
    logging: { driver: 'none' },
  };
  const health = {
    start_period: '40s',
    start_interval: '1s',
    interval: '30s',
    timeout: '5s',
    retries: 3,
  };
  return JSON.stringify({
    services: {
      [l.db]: {
        ...common,
        image: databaseBase,
        user: 'postgres',
        mem_limit: '384m',
        environment: {
          POSTGRES_DB: 'sample',
          POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
          POSTGRES_INITDB_ARGS:
            '--encoding=UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=trust',
        },
        command: [
          'postgres',
          '-c',
          'max_connections=15',
          '-c',
          'shared_buffers=24MB',
          '-c',
          'log_min_error_statement=panic',
          '-c',
          'log_statement=none',
        ],
        tmpfs: [
          '/tmp:size=16m,nosuid,nodev,noexec',
          '/var/run/postgresql:uid=70,gid=70,mode=0770,size=2m,nosuid,nodev,noexec',
        ],
        volumes: ['data:/var/lib/postgresql/data'],
        healthcheck: {
          ...health,
          test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'sample'],
        },
      },
      [l.app]: {
        ...common,
        image: p.image,
        user: '1000:1000',
        mem_limit: '192m',
        depends_on: { [l.db]: { condition: 'service_healthy' } },
        environment: {
          APP_PASSWORD: password,
          DB_SERVICE: l.db,
          RUN: l.run,
          VARIANT: retry ? 'retry' : 'first',
        },
        healthcheck: {
          ...health,
          test: [
            'CMD',
            'node',
            '-e',
            "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
          ],
        },
      },
    },
    networks: { private: { internal: true, labels } },
    volumes: {
      data: {
        labels,
        driver: 'local',
        driver_opts: {
          type: 'tmpfs',
          device: 'tmpfs',
          o: 'size=192m,uid=70,gid=70,mode=0700,nosuid,nodev,noexec',
        },
      },
    },
  });
}
async function inventory(l: Lease, kind: 'container' | 'volume' | 'network') {
  const value = await docker([
    kind,
    'ls',
    ...(kind === 'container' ? ['--all', '--no-trunc'] : kind === 'network' ? ['--no-trunc'] : []),
    '--filter',
    'label=com.docker.compose.project=' + l.project,
    '--format',
    kind === 'volume' ? '{{.Name}}' : '{{.ID}}',
  ]);
  return value ? value.split('\n') : [];
}
export async function dispose(l: Lease) {
  for (const kind of ['container', 'network', 'volume'] as const) {
    const names = await inventory(l, kind);
    requireCheck(names.length <= (kind === 'container' ? 2 : 1), 'cleanup');
    for (const name of names) {
      const item = await inspect(kind, name);
      const labels = kind === 'container' ? item.Config.Labels : item.Labels;
      requireCheck(
        labels[label] === l.owner && labels['com.docker.compose.project'] === l.project,
        'ownership',
      );
      if (kind === 'container')
        requireCheck([l.app, l.db].includes(labels['com.docker.compose.service']), 'ownership');
      else
        requireCheck(
          item.Name === l.project + (kind === 'volume' ? '_data' : '_private'),
          'ownership',
        );
      await docker([kind, 'rm', ...(kind === 'container' ? ['--force'] : []), name]);
    }
    requireCheck(!(await inventory(l, kind)).length, 'cleanup');
  }
}
async function service(l: Lease, name: string, image: string, signal?: AbortSignal) {
  const c = await inspect('container', l.project + '-' + name + '-1', signal);
  requireCheck(
    c.Config.Labels[label] === l.owner &&
      c.Config.Labels['com.docker.compose.service'] === name &&
      c.Config.Labels['com.docker.compose.project'] === l.project &&
      c.State.Running &&
      !c.HostConfig.Privileged &&
      c.HostConfig.ReadonlyRootfs &&
      c.HostConfig.CapDrop.includes('ALL') &&
      c.HostConfig.SecurityOpt.includes('no-new-privileges:true') &&
      !c.HostConfig.PublishAllPorts &&
      !Object.keys(c.HostConfig.PortBindings ?? {}).length &&
      Object.values(c.NetworkSettings.Ports ?? {}).every(
        (v) => v === null || (Array.isArray(v) && v.length === 0),
      ) &&
      Object.keys(c.NetworkSettings.Networks).join() === l.project + '_private' &&
      (name !== l.db ||
        c.Mounts.filter((m: { Type: string }) => m.Type === 'volume').length === 1) &&
      c.Mounts.every(
        (m: { Type: string; Name: string; Destination: string }) =>
          (m.Type === 'tmpfs' &&
            name === l.db &&
            ['/tmp', '/var/run/postgresql'].includes(m.Destination)) ||
          (name === l.db &&
            m.Type === 'volume' &&
            m.Name === l.project + '_data' &&
            m.Destination === '/var/lib/postgresql/data'),
      ),
    'ownership',
  );
  requireCheck(c.Image === image, 'identity');
  return String(c.Id);
}
export async function verifySource(
  l: Lease,
  p: Prepared,
  db: string,
  app: string,
  signal?: AbortSignal,
) {
  requireCheck(
    (await service(l, l.db, p.database, signal)) === db &&
      (await service(l, l.app, p.image, signal)) === app,
    'ownership',
  );
  await inspectIsolation(l, [db, app], signal);
}
async function inspectIsolation(l: Lease, members: string[], signal?: AbortSignal) {
  const net = await inspect('network', l.project + '_private', signal),
    vol = await inspect('volume', l.project + '_data', signal);
  requireCheck(
    net.Internal &&
      net.Labels[label] === l.owner &&
      Object.keys(net.Containers).sort().join() === members.sort().join() &&
      vol.Labels[label] === l.owner &&
      vol.Driver === 'local' &&
      vol.Options.device === 'tmpfs' &&
      vol.Options.type === 'tmpfs' &&
      vol.Options.o === 'size=192m,uid=70,gid=70,mode=0700,nosuid,nodev,noexec',
    'ownership',
  );
}
export async function provision(l: Lease, e: Enrollment, p: Prepared, retry: number) {
  for (const kind of ['container', 'volume', 'network'] as const)
    requireCheck(!(await inventory(l, kind)).length, 'ownership');
  const password = randomBytes(24).toString('hex');
  const spec = configuration(l, p, retry < e.initialFailures ? 0 : 1, password);
  const start = async (name: string, image: string) => {
    await docker(
      [
        'compose',
        '--project-name',
        l.project,
        '-f',
        '-',
        'up',
        '--detach',
        '--no-deps',
        '--wait',
        '--wait-timeout',
        '70',
        '--no-build',
        '--pull',
        'never',
        name,
      ],
      spec,
      95000,
    ).catch(() => reject(name === l.db ? 'db-start' : 'app-start'));
    return service(l, name, image);
  };
  const db = await start(l.db, p.database);
  await inspectIsolation(l, [db]);
  const source = await initializeSource(db, e, l.owner, l.run, password).catch((error) => {
    if (reason(error) === 'tool') reject('db-init');
    throw error;
  });
  const app = await start(l.app, p.image);
  await verifySource(l, p, db, app);
  return { db, app, source };
}
export async function submit(app: string) {
  const html = await docker([
    'exec',
    app,
    'node',
    '-e',
    "fetch('http://127.0.0.1:3000/submit',{method:'POST'}).then(async r=>{if(!r.ok)process.exit(1);process.stdout.write(await r.text())})",
  ]);
  requireCheck(/^<main>[a-z0-9 ]{1,64}<\/main>$/.test(html), 'framework');
  return html;
}
