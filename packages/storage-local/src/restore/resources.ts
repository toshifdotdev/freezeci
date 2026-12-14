import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { docker, inspect, run, dockerArgs } from '../capture/process.js';
import { signature, sha } from '../keys.js';
import type { Session } from '../ledger.js';
import { demand, checkpoint, refuse, type Work } from './types.js';
import { machine } from './eligibility.js';

const label = 'io.freezeci.m15.owner';
const root = '/var/lib/postgresql/data';
const mark = root + '/.freeze-generation';
export const data = root + '/cluster';
const flags = [
  '--pull',
  'never',
  '--read-only',
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges:true',
  '--restart',
  'no',
  '--cpus',
  '1',
  '--pids-limit',
  '96',
  '--log-driver',
  'none',
  '--platform',
  'linux/amd64',
];
const id = /^[a-f0-9]{64}$/;
const names = (w: Work) => 'fz15-' + w.copy + (w.generation > 1 ? '-' + w.owner : '');
function tags(w: Work) {
  return [
    '--label',
    label + '=' + w.owner,
    '--label',
    'io.freezeci.m15.generation=' + w.copy + '-' + w.generation,
  ];
}
export async function ids() {
  return (await docker(['ps', '-aq', '--no-trunc'])).split('\n').filter(Boolean);
}
export async function volumes() {
  return (await docker(['volume', 'ls', '-q'])).split('\n');
}
async function related(w: Work) {
  return (await docker(['ps', '-aq', '--no-trunc', '--filter', 'label=' + label + '=' + w.owner]))
    .split('\n')
    .filter(Boolean);
}
async function volume(w: Work) {
  const v = await inspect('volume', w.volume);
  demand(
    v.Driver === 'local' &&
      v.Scope === 'local' &&
      !Object.keys(v.Options ?? {}).length &&
      v.Name === w.volume &&
      v.Labels?.[label] === w.owner &&
      !!v.CreatedAt,
    'ownership',
  );
  const stamp = sha(JSON.stringify([v.Name, v.CreatedAt, v.Driver, v.Mountpoint, v.Labels[label]]));
  demand(!w.volumeStamp || stamp === w.volumeStamp, 'ownership');
  return stamp;
}
async function assertMark(w: Work) {
  demand(w.sealed && !!w.sentinel, 'ownership');
  // docker cp reads from the selected stopped or running container. Never extract host paths.
  const tar = await run(
    'docker',
    dockerArgs(['cp', w.db + ':' + mark, '-']),
    undefined,
    12000,
    16384,
  );
  demand(
    tar.length >= 2048 &&
      tar.subarray(0, 18).toString() === '.freeze-generation' &&
      tar[156] === 48 &&
      parseInt(tar.subarray(124, 136).toString(), 8) === 128 &&
      tar.subarray(512, 640).toString() === w.sentinel &&
      !tar.subarray(640).some(Boolean),
    'ownership',
  );
}
async function owned(w: Work, app: boolean) {
  const target = app ? w.app : w.db;
  demand(id.test(target), 'ownership');
  const c = await inspect('container', target),
    h = c.HostConfig;
  demand(
    c.Id === target &&
      c.Name === '/' + names(w) + (app ? '-app' : '-db') &&
      c.Config.Labels[label] === w.owner &&
      c.Config.Labels['io.freezeci.m15.generation'] === w.copy + '-' + w.generation &&
      c.Created === (app ? w.appCreated : w.dbCreated) &&
      c.Image === (app ? w.image : w.dbImage),
    'ownership',
  );
  demand(
    !h.Privileged &&
      h.ReadonlyRootfs &&
      h.CapDrop.includes('ALL') &&
      !h.CapAdd?.length &&
      h.SecurityOpt.includes('no-new-privileges:true') &&
      h.RestartPolicy.Name === 'no' &&
      h.LogConfig.Type === 'none' &&
      !h.PublishAllPorts &&
      !Object.keys(h.PortBindings ?? {}).length &&
      !h.Devices?.length &&
      !h.Binds?.length &&
      !h.PidMode &&
      h.IpcMode !== 'host' &&
      h.PidsLimit === 96 &&
      h.NanoCpus === 1000000000 &&
      h.Memory === (app ? 201326592 : 402653184) &&
      c.Config.User === (app ? '1000:1000' : 'postgres'),
    'isolation',
  );
  demand(
    h.NetworkMode === (app ? 'container:' + w.db : 'none') &&
      Object.keys(c.NetworkSettings.Networks).every((n) => !app && n === 'none'),
    'isolation',
  );
  const disk = c.Mounts.filter((m: { Type: string }) => m.Type !== 'tmpfs');
  demand(
    disk.length === (app ? 0 : 1) &&
      (app ||
        (disk[0].Type === 'volume' &&
          disk[0].Name === w.volume &&
          disk[0].Destination === root &&
          disk[0].RW === true)),
    'ownership',
  );
  return !!c.State.Running;
}
export async function inventory(w: Work, checkMark = true) {
  demand((await machine()) === w.machine, 'daemon');
  const family = await related(w);
  demand(
    family.length === Number(!!w.db) + Number(!!w.app) &&
      family.every((x) => x === w.db || x === w.app),
    'ownership',
  );
  if (w.volumeStamp) {
    await volume(w);
    const users = await docker(['ps', '-aq', '--no-trunc', '--filter', 'volume=' + w.volume]);
    demand(users === w.db, 'ownership');
  } else demand(!(await volumes()).includes(w.volume), 'ownership');
  const db = w.db ? await owned(w, false) : false;
  const app = w.app ? await owned(w, true) : false;
  if (checkMark && w.db) await assertMark(w);
  if (w.db) {
    // Include stopped namespace sharers. The daemon must be dedicated to trusted work.
    for (const x of await ids()) {
      if (x === w.app || x === w.db) continue;
      const mode = await docker([
        'inspect',
        '--type',
        'container',
        '--format',
        '{{.HostConfig.NetworkMode}}',
        x,
      ]);
      if (mode.startsWith('container:')) {
        const peer = await inspect('container', mode.slice(10));
        demand(peer.Id !== w.db && peer.Id !== w.app, 'isolation');
      }
    }
  }
  return { db, app };
}
export async function allocate(s: Session, w: Work) {
  demand(
    !w.volumeStamp &&
      !w.app &&
      !w.db &&
      !(await volumes()).includes(w.volume) &&
      !(await related(w)).length,
    'collision',
  );
  const existing = (await docker(['ps', '-a', '--format', '{{.Names}}'])).split('\n');
  demand(!existing.some((n) => n.startsWith(names(w))), 'collision');
  checkpoint(s, w, 'create-volume');
  await docker(['volume', 'create', '--driver', 'local', ...tags(w), w.volume]);
  w.volumeStamp = await volume(w);
  checkpoint(s, w, 'create-db');
  const db = await docker([
    'create',
    ...flags,
    ...tags(w),
    // Reap orphaned watchdog processes between repeated PostgreSQL inspections.
    '--init',
    '--name',
    names(w) + '-db',
    '--network',
    'none',
    '--user',
    'postgres',
    '--memory',
    '384m',
    '--tmpfs',
    '/tmp:size=16m,nosuid,nodev,noexec',
    '--tmpfs',
    '/var/run/postgresql:uid=70,gid=70,mode=0770,size=2m,nosuid,nodev,noexec',
    '--mount',
    'type=volume,src=' + w.volume + ',dst=' + root,
    '--entrypoint',
    '/bin/sh',
    w.dbImage,
    '-ec',
    'exec tail -f /dev/null',
  ]);
  demand(id.test(db), 'ownership');
  w.db = db;
  w.dbCreated = String((await inspect('container', db)).Created);
  checkpoint(s, w, 'mark');
  await inventory(w, false);
  await docker(['start', db]);
  w.sentinel = signature(
    s.ring.ledger.private,
    Buffer.from(
      'freezeci.volume/1/' +
        JSON.stringify([w.copy, w.generation, w.machine, w.owner, w.volumeStamp, w.db]),
    ),
  );
  await docker(['exec', '-i', db, 'sh', '-ec', 'umask 077;set -C;cat > ' + mark], w.sentinel);
  w.sealed = true;
  await assertMark(w);
  checkpoint(s, w, 'empty-volume');
}
const bootstrap =
  "const fs=require('fs');let n=0;const t=setInterval(()=>{if(++n>600)process.exit(1);if(!fs.existsSync('/tmp/key'))return;clearInterval(t);const key=fs.readFileSync('/tmp/key','utf8');fs.unlinkSync('/tmp/key');if(!/^[0-9a-f]{48}$/.test(key))process.exit(1);process.env.APP_PASSWORD=key;require('/app.cjs')},100)";
export async function application(s: Session, w: Work, password: string, passed: boolean) {
  demand(w.mode === 'full' && /^[0-9a-f]{48}$/.test(password), 'mode');
  checkpoint(s, w, 'start-app');
  if (!w.app) {
    const app = await docker([
      'create',
      ...flags,
      ...tags(w),
      '--name',
      names(w) + '-app',
      '--network',
      'container:' + w.db,
      '--memory',
      '192m',
      '--user',
      '1000:1000',
      '--tmpfs',
      '/tmp:size=1m,nosuid,nodev,noexec,mode=1777',
      '--env',
      'RUN=' + w.copy,
      '--env',
      'DB_SERVICE=localhost',
      '--env',
      'VARIANT=' + (passed ? 'retry' : 'first'),
      '--entrypoint',
      'node',
      w.image,
      '--dns-result-order=ipv4first',
      '-e',
      bootstrap,
    ]);
    demand(id.test(app), 'startup');
    w.app = app;
    w.appCreated = String((await inspect('container', app)).Created);
    checkpoint(s, w, 'app-created');
  }
  demand(!(await owned(w, true)), 'ownership');
  await docker(['start', w.app]);
  await docker(
    ['exec', '-i', w.app, 'sh', '-ec', 'umask 077; cat > /tmp/init; mv /tmp/init /tmp/key'],
    password,
  );
  for (let i = 0; i < 30; i++) {
    if (await probe(w)) return;
    await delay(100);
  }
  refuse('health');
}
export async function probe(w: Work) {
  return (
    (await docker(
      [
        'exec',
        w.app,
        'node',
        '-e',
        "fetch('http://127.0.0.1:3000/ready',{redirect:'error',signal:AbortSignal.timeout(1500)}).then(async r=>{if(r.status===200&&await r.text()==='ready')process.stdout.write('ok')}).catch(()=>{})",
      ],
      undefined,
      3500,
    )) === 'ok'
  );
}
export async function isolated(w: Work, app: boolean) {
  const active = await inventory(w);
  demand(active.db && active.app === app, 'isolation');
  const probe = `test "$(ls /sys/class/net)" = lo; test "$(wc -l </proc/net/route)" -le 1; test -z "$(awk '$NF!~ /^(lo|)$/ {print}' /proc/net/if_inet6)"`;
  await docker(['exec', w.db, 'sh', '-ec', probe]);
  if (app) {
    await docker(['exec', w.app, 'sh', '-ec', probe]);
    await docker([
      'exec',
      w.app,
      'node',
      '-e',
      `const net=require('net');async function denied(host){return new Promise((done,fail)=>{const s=net.connect(443,host,()=>{s.destroy();fail()});s.on('error',e=>(host==='example.invalid'?['ENOTFOUND','EAI_AGAIN']:['ENETUNREACH','EHOSTUNREACH','EADDRNOTAVAIL']).includes(e.code)?done():fail());s.setTimeout(800,()=>{s.destroy();fail()})})}
 Promise.all(['192.0.2.1','169.254.169.254','172.17.0.1','2001:db8::1','example.invalid'].map(denied)).catch(()=>process.exit(1))`,
    ]);
  }
}
export function credential() {
  return randomBytes(24).toString('hex');
}
export async function disk(w: Work) {
  const size = Number((await docker(['exec', w.db, 'du', '-sk', root])).split(/\s/)[0]) * 1024;
  demand(Number.isSafeInteger(size) && size > 0, 'capacity');
  return size;
}
export async function stop(s: Session, w: Work) {
  const active = await inventory(w);
  checkpoint(s, w, 'stop-app');
  if (active.app) await docker(['stop', '--time', '2', w.app]);
  checkpoint(s, w, 'stop-db');
  if (active.db) {
    await docker(
      [
        'exec',
        w.db,
        'sh',
        '-ec',
        'if test -f ' +
          data +
          '/postmaster.pid;then pg_ctl -D ' +
          data +
          ' -m fast -w -t 15 stop;fi',
      ],
      undefined,
      20000,
    );
    w.diskBytes = await disk(w);
    await docker(['stop', '--time', '1', w.db]);
  }
  const after = await inventory(w);
  demand(!after.db && !after.app, 'cleanup');
}
export async function remove(s: Session, w: Work) {
  w.deleting = true;
  if (w.detach) {
    demand(w.machine === (await machine()), 'daemon');
    if (w.detach === 'volume' && !(await volumes()).includes(w.volume)) {
      demand(!w.db && w.volumeCleared, 'ownership');
      w.volumeStamp = '';
      w.diskBytes = 0;
      w.detach = null;
    } else if (w.detach !== 'volume' && !(await ids()).includes(w[w.detach])) {
      demand(
        !(await docker(['ps', '-a', '--format', '{{.Names}}']))
          .split('\n')
          .includes(names(w) + '-' + w.detach),
        'ownership',
      );
      if (w.detach === 'db') demand(w.volumeCleared, 'ownership');
      w[w.detach] = '';
      w.detach = null;
    }
  }

  const active = await inventory(w);
  if (w.app) {
    w.detach = 'app';
    checkpoint(s, w, 'remove-app');
    if (active.app) await docker(['stop', '--time', '2', w.app]);
    await docker(['rm', w.app]);
    demand(!(await ids()).includes(w.app), 'cleanup');
    w.app = '';
    w.detach = null;
    checkpoint(s, w, 'app-absent');
  }
  if (w.db) {
    checkpoint(s, w, 'remove-db');
    if (active.db) await docker(['stop', '--time', '1', w.db]);
    await inventory(w);
    w.volumeCleared = true;
    w.detach = 'db';
    checkpoint(s, w, 'detach-db');
    await docker(['rm', w.db]);
    demand(!(await ids()).includes(w.db), 'cleanup');
    w.db = '';
    w.detach = null;
    checkpoint(s, w, 'db-absent');
  }
  if (w.volumeStamp) {
    demand(w.volumeCleared && w.sealed, 'ownership');
    await inventory(w);
    w.detach = 'volume';
    checkpoint(s, w, 'remove-volume');
    await docker(['volume', 'rm', w.volume]);
    demand(!(await volumes()).includes(w.volume), 'cleanup');
    w.volumeStamp = '';
    w.detach = null;
    w.diskBytes = 0;
  }
  checkpoint(s, w, 'absent');
  w.phase = 'removed';
}
