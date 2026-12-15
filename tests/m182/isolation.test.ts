import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import { sha } from '../../packages/storage-local/src/keys.ts';
import {
  lease,
  dispose,
  provision,
  verifySource,
  type Lease,
} from '../../packages/storage-local/src/capture/compose.ts';
import { reviewTarget } from '../../packages/storage-local/src/capture/profile.ts';
import * as engine from '../../packages/storage-local/src/capture/process.ts';

const owner = 'io.freezeci.m13.owner';
const project = 'com.docker.compose.project';
const service = 'com.docker.compose.service';
function model(l: Lease) {
  const p = {
    daemon: '28',
    compose: '2',
    database: 'sha256:' + sha('database'),
    image: 'sha256:' + sha('application'),
    manifest: sha('manifest'),
    config: sha('config'),
    bundle: sha('bundle'),
    inputs: sha('inputs'),
    layers: [],
  };
  const network = l.project + '_private',
    volume = l.project + '_data';
  const tags = { [owner]: l.owner, [project]: l.project };
  const container = (db: boolean) => ({
    Id: sha(db ? l.db : l.app),
    Image: db ? p.database : p.image,
    Config: { Labels: { ...tags, [service]: db ? l.db : l.app } },
    State: { Running: true },
    HostConfig: {
      Privileged: false,
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      PublishAllPorts: false,
      PortBindings: {},
    },
    NetworkSettings: { Networks: { [network]: {} }, Ports: { '80/tcp': null, '3000/tcp': [] } },
    Mounts: db
      ? [
          { Type: 'tmpfs', Name: '', Destination: '/tmp' },
          { Type: 'volume', Name: volume, Destination: '/var/lib/postgresql/data' },
        ]
      : [],
  });
  const db = container(true),
    app = container(false);
  const net = {
    Name: network,
    Labels: { ...tags },
    Internal: true,
    Containers: { [db.Id]: {}, [app.Id]: {} },
  };
  const vol = {
    Name: volume,
    Labels: { ...tags },
    Driver: 'local',
    Options: {
      device: 'tmpfs',
      type: 'tmpfs',
      o: 'size=192m,uid=70,gid=70,mode=0700,nosuid,nodev,noexec',
    },
  };
  return { db, app, p, net, vol };
}

function identity(): Lease {
  const id = randomUUID();
  return {
    owner: id,
    project: 'fz13' + id.replaceAll('-', ''),
    db: 'db',
    app: 'app',
    run: randomUUID(),
  };
}

// Only daemon responses are synthetic. Keep the full ownership predicate and
// exact resource selections in the production verifier.
it('Q6 confines the capture source to the leased containers, mounts, network and memory volume', async () => {
  const l = identity(),
    original = model(l);
  const dbId = original.db.Id,
    appId = original.app.Id;
  const signal = new AbortController().signal;
  const snapshot = structuredClone(original);
  const seen: string[] = [];
  const lookup = vi.spyOn(engine, 'inspect').mockImplementation(async (kind, name, stop) => {
    expect(stop).toBe(signal);
    seen.push(kind);
    if (kind === 'network' && name === l.project + '_private') return structuredClone(original.net);
    if (kind === 'volume' && name === l.project + '_data') return structuredClone(original.vol);
    if (kind === 'container' && name === l.project + '-' + l.db + '-1')
      return structuredClone(original.db);
    if (kind === 'container' && name === l.project + '-' + l.app + '-1')
      return structuredClone(original.app);
    throw Error('unscoped daemon read');
  });
  const calls = vi.spyOn(engine, 'docker').mockRejectedValue(Error('unexpected mutation'));
  const verify = () => verifySource(l, original.p, dbId, appId, signal);
  try {
    await verify();
    expect(seen).toEqual(['container', 'container', 'network', 'volume']);
    const { db, app, net, vol } = original;
    for (const [obj, key, invalid, reason = 'ownership'] of [
      [db.Config.Labels, owner, randomUUID()],
      [db.Config.Labels, service, l.app],
      [db.Config.Labels, project, 'different'],
      [db.State, 'Running', false],
      [db, 'Id', appId],
      [app, 'Id', dbId],
      [app, 'Image', db.Image, 'identity'],
      [db.HostConfig, 'Privileged', true],
      [db.HostConfig, 'ReadonlyRootfs', false],
      [db.HostConfig, 'CapDrop', []],
      [db.HostConfig, 'SecurityOpt', []],
      [db.HostConfig, 'PublishAllPorts', true],
      [db.HostConfig, 'PortBindings', { '80/tcp': [] }],
      [app.NetworkSettings, 'Ports', { '80/tcp': [{}] }],
      [db.NetworkSettings, 'Ports', { '80/tcp': {} }],
      [db.NetworkSettings, 'Networks', { outside: {} }],
      [db, 'Mounts', []],
      [app, 'Mounts', [db.Mounts[0]]],
      [db.Mounts[0]!, 'Type', 'bind'],
      [db.Mounts[0]!, 'Destination', '/var/tmp'],
      [db.Mounts[1]!, 'Name', 'foreign'],
      [db.Mounts[1]!, 'Destination', '/tmp'],
      [net, 'Internal', false],
      [net.Labels, owner, randomUUID()],
      [net, 'Containers', { ...net.Containers, foreign: {} }],
      [vol.Labels, owner, randomUUID()],
      [vol, 'Driver', 'remote'],
      [vol.Options, 'device', 'disk'],
      [vol.Options, 'type', 'ext4'],
      [vol.Options, 'o', 'rw'],
    ] as const) {
      const saved = Reflect.get(obj, key);
      Reflect.set(obj, key, invalid);
      await expect(verify(), key).rejects.toMatchObject({ reason });
      Reflect.set(obj, key, saved);
    }
    expect(original).toEqual(snapshot);
    await verify();
    expect(calls).not.toHaveBeenCalled();
  } finally {
    calls.mockRestore();
    lookup.mockRestore();
  }
});

it('Q6 stops capture cleanup before removing a foreign resource or an ambiguous inventory', async () => {
  const l = identity();
  for (const [kind, reason, change] of [
    ['container', 'ownership', 'service'],
    ['container', 'ownership', 'project'],
    ['container', 'ownership', 'owner'],
    ['volume', 'ownership', 'name'],
    ['network', 'ownership', 'name'],
    ['container', 'cleanup', 'extra'],
    ['network', 'cleanup', 'extra'],
    ['volume', 'cleanup', 'extra'],
  ] as const) {
    const { db, net, vol } = model(l);
    const name = kind === 'container' ? db.Id : kind === 'network' ? sha('network') : vol.Name;
    if (change === 'service') db.Config.Labels[service] = 'different';
    if (change === 'project') db.Config.Labels[project] = 'another';
    if (change === 'owner') db.Config.Labels[owner] = randomUUID();
    if (change === 'name') (kind === 'volume' ? vol : net).Name = 'substitute';
    const inspect = vi.spyOn(engine, 'inspect').mockImplementation(async (type, id) => {
      expect([type, id]).toEqual([kind, name]);
      return kind === 'volume' ? vol : kind === 'network' ? net : db;
    });
    const daemon = vi.spyOn(engine, 'docker').mockImplementation(async (args) => {
      expect(args[1]).toBe('ls');
      expect(args).toContain('label=' + project + '=' + l.project);
      if (args[0] !== kind) return '';
      return change === 'extra'
        ? [name, sha('second'), ...(kind === 'container' ? [sha('third')] : [])].join('\n')
        : name;
    });
    try {
      await expect(dispose(l)).rejects.toMatchObject({ reason });
      expect(inspect).toHaveBeenCalledTimes(change === 'extra' ? 0 : 1);
      expect(daemon.mock.calls.every(([a]) => a[1] === 'ls')).toBe(true);
    } finally {
      inspect.mockRestore();
      daemon.mockRestore();
    }
  }
});

it('Q6 refuses lease collisions, failed starts and unverified database tools before the application is admitted', async () => {
  const enrollment = await reviewTarget({
    project: 'checkout',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    mode: 'local',
    shard: 'single',
    retries: 1,
  });
  for (const [cut, reason, starts] of [
    ['collision', 'ownership', 0],
    ['db', 'db-start', 1],
    ['version', 'db-version', 1],
    ['tool', 'db-init', 1],
    ['mismatch', 'schema', 1],
    ['app', 'app-start', 2],
  ] as const) {
    const l = lease(enrollment),
      { db, net, vol, p } = model(l);
    net.Containers = { [db.Id]: {} };
    const started: string[] = [],
      tools: string[] = [];
    let fault = '';
    const inspect = vi.spyOn(engine, 'inspect').mockImplementation(async (kind, id) => {
      if (kind === 'network' && id === net.Name) return net;
      if (kind === 'volume' && id === vol.Name) return vol;
      if (kind === 'container' && id === l.project + '-' + l.db + '-1') return db;
      throw Error('unexpected probe');
    });
    const fail = (stage: string): never => {
      fault = stage;
      throw Error('injected process failure');
    };
    const daemon = vi.spyOn(engine, 'docker').mockImplementation(async (args, input) => {
      if (args[1] === 'ls' && args.includes('label=' + project + '=' + l.project)) {
        if (cut === 'collision' && args[0] === 'network') {
          fault = cut;
          return sha('foreign');
        }
        return '';
      }
      if (args[0] === 'compose' && args[2] === l.project && args.includes('up')) {
        const name = args.at(-1)!;
        started.push(name);
        if (name === l.db && cut === 'db') fail('db');
        if (name === l.app && cut === 'app') fail('app');
        return '';
      }
      if (args[0] === 'exec' && args[2] === db.Id && args.includes('psql')) {
        if (input?.startsWith('show server_version')) {
          if (cut === 'version') fail('version');
          return '17.11';
        }
        if (input?.startsWith('select current_database()')) return 'sample|UTF8|C|1';
        if (input?.startsWith('REVOKE ALL ON SCHEMA')) return '';
        if (input?.startsWith('SET search_path')) return 'structure';
      }
      if (args[0] === 'exec' && args[1] === db.Id && args[3] === '--version') {
        tools.push(args[2]!);
        if (cut === 'tool' && args[2] === 'pg_dump') fail('tool');
        if (cut === 'mismatch' && args[2] === 'pg_restore') {
          fault = cut;
          return '17.10';
        }
        return '17.11';
      }
      throw Error('unexpected request');
    });
    try {
      await expect(provision(l, enrollment, p, 0)).rejects.toMatchObject({ reason });
      expect(fault).toBe(cut);
      expect(tools).toEqual(
        cut === 'tool'
          ? ['pg_dump']
          : cut === 'mismatch' || cut === 'app'
            ? ['pg_dump', 'pg_restore']
            : [],
      );
      expect(started).toEqual([l.db, l.app].slice(0, starts));
      expect(daemon.mock.calls.some(([a]) => a.includes('rm'))).toBe(false);
      if (cut === 'collision') expect(inspect).not.toHaveBeenCalled();
    } finally {
      daemon.mockRestore();
      inspect.mockRestore();
    }
  }
});
