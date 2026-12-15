import { sha } from '../../packages/storage-local/src/keys.ts';
import type { Lease } from '../../packages/storage-local/src/capture/compose.ts';
export const owner = 'io.freezeci.m13.owner';
export const project = 'com.docker.compose.project';
export const service = 'com.docker.compose.service';
export function prepared() {
  return {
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
}
export function model(l: Lease) {
  const p = prepared();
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
