import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { BASE, Digest, Id, PLATFORM, POSTGRES, Project, Version } from '@freezeci/contracts';
import { fail, FreezeError } from './errors.js';
import { docker, dockerText } from './process.js';
import { encode, json, privateDir, readBounded, validated, writeNew } from './files.js';
import { attest, authenticate, localSigner, publicPath, trustedKey } from './authority.js';

export const HexId = z.string().regex(/^[a-f0-9]{64}$/);
const Owner = 'io.freezeci.m0.owner';
export const Lease = z.strictObject({
  project: Project,
  owner: Id,
  runId: Id,
  image: Digest,
  mode: z.enum(['source', 'restored']),
  captureId: Id.nullable(),
});
export type Lease = z.infer<typeof Lease>;
export type Secrets = { postgres: string; app: string };
export function freshSecrets(): Secrets {
  return { postgres: randomBytes(24).toString('hex'), app: randomBytes(24).toString('hex') };
}

export async function checkDaemon() {
  if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT || process.env.DOCKER_TLS_VERIFY)
    fail('ENV', 'Docker overrides are disabled', 'Use the default local Docker context.');
  const host = await dockerText(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^unix:\/\/\//.test(host) && !/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/.test(host))
    fail('ENV', 'Remote Docker denied', 'Use a local Unix socket or named pipe.');
  const [server, compose] = await Promise.all([
    dockerText(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}']),
    dockerText(['compose', 'version', '--short']),
  ]);
  const [platform, version] = server.split(' ');
  const engine = validated(Version, version, 'engine version');
  const plugin = validated(Version, compose.replace(/^v/, ''), 'Compose version');
  if (platform !== PLATFORM || Number.parseInt(engine) < 28 || Number.parseInt(plugin) < 2)
    fail('ENV', 'Unsupported engine', 'Use Docker Engine 28+ on Linux AMD64 and Compose v2.24+.');
  if (Number.parseInt(plugin) === 2 && Number(plugin.split('.')[1]) < 24)
    fail('ENV', 'Unsupported Compose', 'Use Compose v2.24+.');
  return { docker: engine, compose: plugin };
}
export async function inspectImage(ref: string) {
  const data = json(
    await docker([
      'image',
      'inspect',
      '--format',
      '[{{json .Id}},{{json .Os}},{{json .Architecture}},{{json .RootFS.Layers}},{{json .RepoDigests}}]',
      ref,
    ]),
  );
  const [id, os, arch, layers, repos] = validated(
    z.tuple([
      Digest,
      z.literal('linux'),
      z.literal('amd64'),
      z.array(Digest),
      z.array(z.string()).nullable(),
    ]),
    data,
    'image',
  );
  if (ref === POSTGRES || ref === BASE ? !repos?.includes(ref) : ref !== id)
    fail('ENV', 'Image identity mismatch', 'Install the pinned Linux AMD64 digest.');
  return { id, os, arch, layers };
}

export function plan(lease: Lease, secrets: Secrets) {
  Lease.parse(lease);
  const labels = { [Owner]: lease.owner };
  const common = {
    pull_policy: 'never',
    platform: PLATFORM,
    read_only: true,
    security_opt: ['no-new-privileges:true'],
    cap_drop: ['ALL'],
    networks: ['private'],
    pids_limit: 96,
    cpus: 1,
    labels,
    restart: 'no',
    stop_grace_period: '3s',
    logging: { driver: 'local', options: { 'max-size': '1m', 'max-file': '1', compress: 'false' } },
  };
  return {
    services: {
      postgres: {
        ...common,
        image: POSTGRES,
        user: 'postgres',
        mem_limit: '384m',
        environment: {
          POSTGRES_DB: 'fixture',
          POSTGRES_PASSWORD: secrets.postgres,
          POSTGRES_INITDB_ARGS:
            '--encoding=UTF8 --locale=C --auth-host=scram-sha-256 --auth-local=trust',
        },
        command: [
          'postgres',
          '-c',
          'shared_buffers=24MB',
          '-c',
          'max_connections=15',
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
          test: ['CMD', 'pg_isready', '-h', '127.0.0.1', '-d', 'fixture', '-U', 'postgres'],
          start_period: '35s',
          start_interval: '1s',
          interval: '30s',
          timeout: '5s',
          retries: 3,
        },
      },
      checkout: {
        ...common,
        image: lease.image,
        user: '1000:1000',
        mem_limit: '192m',
        depends_on: { postgres: { condition: 'service_healthy' } },
        environment: {
          CHECKOUT_MODE: lease.mode,
          CHECKOUT_RUN: lease.runId.replaceAll('-', ''),
          CHECKOUT_PASSWORD: secrets.app,
        },
        healthcheck: {
          test: [
            'CMD',
            'node',
            '-e',
            "require('node:http').get('http://127.0.0.1:3000/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))",
          ],
          start_period: '35s',
          start_interval: '2s',
          interval: '30s',
          timeout: '20s',
          retries: 3,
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
  };
}

export function leasePath(home: string, project: string) {
  return join(home, 'environments', validated(Project, project, 'environment ID') + '.json');
}
export async function allocate(
  home: string,
  spec: Pick<Lease, 'mode' | 'image' | 'runId' | 'captureId'>,
) {
  const lease = Lease.parse({
    ...spec,
    owner: randomUUID(),
    project: 'fzm0' + randomUUID().replaceAll('-', ''),
  });
  await privateDir(join(home, 'environments'));
  const data = encode(lease);
  const signature = attest(data, await localSigner(home)).toString('base64');
  await writeNew(leasePath(home, lease.project), encode({ lease, signature }));
  return lease;
}
export async function readLease(home: string, project: string) {
  const path = leasePath(home, project);
  const record = validated(
    z.strictObject({ lease: Lease, signature: z.string().base64() }),
    json(await readBounded(path, 4096)),
    'environment receipt',
  );
  authenticate(
    encode(record.lease),
    Buffer.from(record.signature, 'base64'),
    await trustedKey(publicPath(home)),
  );
  if (record.lease.project !== project)
    fail('PERM', 'Wrong environment', 'Check the local receipt.');
  return record.lease;
}

export async function start(lease: Lease, secrets: Secrets, service: 'postgres' | 'checkout') {
  await docker(
    [
      'compose',
      '--project-name',
      lease.project,
      '-f',
      '-',
      'up',
      '--detach',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '90',
      '--no-build',
      '--pull',
      'never',
      service,
    ],
    { input: JSON.stringify(plan(lease, secrets)), timeout: 115_000 },
  );
  return serviceInfo(lease, service);
}
const Inspect = z.tuple([
  HexId,
  Digest,
  z.string(),
  z.string(),
  z.boolean(),
  z.boolean(),
  z.boolean(),
  z.array(z.string()),
  z.array(z.string()),
  z.array(z.string()),
  z.boolean(),
]);
export async function serviceInfo(lease: Lease, service: 'postgres' | 'checkout') {
  Lease.parse(lease);
  const name = lease.project + '-' + service + '-1';
  const data = json(
    await docker([
      'container',
      'inspect',
      '--format',
      '[{{json .Id}},{{json .Image}},{{json (index .Config.Labels "io.freezeci.m0.owner")}},{{json (index .Config.Labels "com.docker.compose.service")}},{{.HostConfig.Privileged}},{{.HostConfig.ReadonlyRootfs}},{{.State.Running}},{{json .HostConfig.CapDrop}},{{json .HostConfig.SecurityOpt}},[{{range $key, $value := .NetworkSettings.Networks}}{{json $key}}{{end}}],{{if .NetworkSettings.Ports}}true{{else}}false{{end}}]',
      name,
    ]),
  );
  const [
    id,
    image,
    owner,
    label,
    privileged,
    readonly,
    running,
    caps,
    security,
    networks,
    published,
  ] = validated(Inspect, data, 'container configuration');
  const expected = service === 'checkout' ? lease.image : (await inspectImage(POSTGRES)).id;
  if (
    owner !== lease.owner ||
    label !== service ||
    privileged ||
    !readonly ||
    !running ||
    !caps.includes('ALL') ||
    !security.some((s) => s.startsWith('no-new-privileges')) ||
    networks.length !== 1 ||
    networks[0] !== lease.project + '_private' ||
    (published && service === 'checkout') ||
    image !== expected
  )
    fail(
      'PERM',
      'Container does not match the approved plan',
      'Check the owned project, effective image, network and privileges.',
    );
  return id;
}
export async function verifyNetwork(lease: Lease, db: string, app: string) {
  const status = await dockerText([
    'network',
    'inspect',
    '--format',
    '{{.Internal}} {{index .Labels "io.freezeci.m0.owner"}} {{len .Containers}}',
    lease.project + '_private',
  ]);
  if (status !== 'true ' + lease.owner + ' 2')
    fail('PERM', 'Unexpected network membership', 'Recreate the isolated fixture.');
  for (const id of [db, app]) {
    const routes = await dockerText(['exec', HexId.parse(id), 'cat', '/proc/net/route']);
    const ports = await dockerText(['port', id]);
    if (
      ports !== '' ||
      !routes.includes('Destination') ||
      routes.split('\n').some((line) => line.trim().split(/\s+/)[1] === '00000000')
    )
      fail('PERM', 'Unexpected egress or exposed port', 'Check Docker network isolation.');
  }
  // Documentation-only IPv4 and IPv6 ranges. No DNS resolution or real service traffic.
  const probe = await dockerText([
    'exec',
    app,
    'node',
    '-e',
    `
    const net=require('node:net');
    for (const host of ['192.0.2.1','2001:db8::1']){
      const socket=net.connect({host,port:443,timeout:1500});
      socket.on('connect',()=>process.exit(1)).on('timeout',()=>process.exit(2));
      socket.on('error',e=>console.log(e.code));
    }`,
  ]);
  if (!/^(ENETUNREACH|EHOSTUNREACH)\r?\n(ENETUNREACH|EHOSTUNREACH)$/.test(probe))
    fail('PERM', 'Egress denial unproven', 'Check isolated routing on the Docker engine.');
}
export async function ownedResources(lease: Lease) {
  Lease.parse(lease);
  const filter = 'label=' + Owner + '=' + lease.owner;
  const resources = await Promise.all(
    (['container', 'network', 'volume'] as const).map(async (kind) => {
      const format =
        kind === 'volume'
          ? '{{.Name}}'
          : kind === 'network'
            ? '{{.ID}} {{.Name}}'
            : '{{.ID}} {{.Names}}';
      const list = await dockerText([
        kind,
        'ls',
        ...(kind === 'container' ? ['--all'] : []),
        ...(kind === 'volume' ? [] : ['--no-trunc']),
        '--filter',
        filter,
        '--filter',
        'label=com.docker.compose.project=' + lease.project,
        '--format',
        format,
      ]);
      return list
        ? list.split(/\r?\n/).map((line) => {
            const [id, name] = line.split(' ');
            const allowed =
              kind === 'volume'
                ? id === lease.project + '_data'
                : HexId.safeParse(id).success &&
                  (kind === 'network'
                    ? name === lease.project + '_private'
                    : [lease.project + '-postgres-1', lease.project + '-checkout-1'].includes(
                        name ?? '',
                      ));
            if (!allowed || !id)
              fail('PERM', 'Unknown resource', 'Inspect project labels before removal.');
            return { kind, id };
          })
        : [];
    }),
  );
  return resources.flat();
}
export async function removeOwned(lease: Lease) {
  // Removal by validated ID is idempotent. A timed-out CLI might still have
  // removed one resource. Re-list only this signed project's labels on retry.
  for (let pass = 0; pass < 2; pass++) {
    try {
      const owned = await ownedResources(lease);
      const containers = owned.filter((r) => r.kind === 'container').map((r) => r.id);
      if (containers.length)
        await docker(['container', 'rm', '--force', ...containers], { timeout: 60_000 });
      for (const { kind, id } of owned) {
        if (kind !== 'container') await docker([kind, 'rm', id], { timeout: 60_000 });
      }
      if (!(await ownedResources(lease)).length) return;
    } catch (error) {
      if (!(error instanceof FreezeError) || error.family !== 'ENV' || pass > 0) throw error;
    }
  }
  fail('ENV', 'Cleanup incomplete', 'Retry cleanup using the same environment ID.');
}
