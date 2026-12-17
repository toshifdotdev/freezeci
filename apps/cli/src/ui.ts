import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import {
  openWelcome,
  type Dashboard,
  openDashboard,
  type Review,
  type Terminal,
} from '@freezeci/local/dashboard';
import { Id } from '@freezeci/contracts/v1';
import { installed, type Host } from './companion.js';

const help =
  'freezeci ui [--root DIRECTORY] [--port 4747] [--open]\nfreezeci ui --project checkout|reservation --capture UUID [--home DIRECTORY] [--port 4747] [--open] [--project-history [--machine-summary] [--organize]]';
function options(args: readonly string[]) {
  if (
    new Set(args.filter((x) => x.startsWith('--'))).size !==
    args.filter((x) => x.startsWith('--')).length
  )
    return;
  let home = join(homedir(), '.freezeci'),
    project: string | undefined,
    root: string | undefined,
    capture: string | undefined,
    port: 0 | 4747 = 0,
    history = false,
    organize = false,
    machineSummary = false,
    open = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--organize') {
      organize = true;
      continue;
    }
    if (flag === '--machine-summary') {
      machineSummary = true;
      continue;
    }
    if (flag === '--project-history') {
      history = true;
      continue;
    }
    if (flag === '--open') {
      open = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith('--') || /[\p{Cc}\p{Cf}]/u.test(value)) return;
    if (flag === '--home') home = value;
    else if (flag === '--root') root = value;
    else if (flag === '--project') project = value;
    else if (flag === '--capture') capture = value;
    else if (flag === '--port' && value === '4747') port = 4747;
    else return;
  }
  if ((machineSummary || organize) && !history) return;
  if (project === undefined && capture === undefined && !history && !args.includes('--home')) {
    if (
      root !== undefined &&
      root !== '.' &&
      (root.split('/').length > 6 ||
        root
          .split('/')
          .some((part) => !/^[a-z][a-z0-9-]{0,31}$/.test(part) || part === 'node-modules'))
    )
      return;
    return { setup: true as const, root, port, open };
  }
  if (
    root !== undefined ||
    (project !== 'checkout' && project !== 'reservation') ||
    !capture ||
    !Id.safeParse(capture).success
  )
    return;
  return {
    setup: false as const,
    home,
    project: project as 'checkout' | 'reservation',
    capture,
    port,
    open,
    ...(organize ? { organize: true as const } : {}),
    ...(machineSummary ? { machineSummary: true as const } : {}),
    ...(history ? { history: true as const } : {}),
  };
}
export function foreground() {
  if (
    process.platform !== 'linux' ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY ||
    process.getuid!() === 0 ||
    process.getuid!() !== process.geteuid!()
  )
    return false;
  const name = realpathSync('/proc/self/fd/0');
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const data = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
  return (
    data[2] === data[5] &&
    Number(data[4]) !== 0 &&
    /^\/dev\/(pts\/\d+|tty\d+)$/.test(name) &&
    realpathSync('/proc/self/fd/1') === name &&
    realpathSync('/proc/self/fd/2') === name
  );
}
function launch(origin: string) {
  const file = '/opt/google/chrome/chrome';
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || realpathSync(file) !== file)
    throw Error('launcher');
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o022) throw Error('launcher');
  const proc = spawn(file, ['--incognito', '--disable-extensions', origin], {
    shell: false,
    stdio: 'ignore',
    detached: true,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: homedir(),
      DISPLAY: process.env.DISPLAY,
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    },
  });
  proc.on('error', () => {
    process.stderr.write('Open the displayed local address manually.\n');
  });
  proc.unref();
}
function summary(challenge: Review) {
  const { owner, operation, digest, reference, project, effect, session, expires, subject } =
    challenge;
  return [
    'Decision ' + reference + ' · ' + effect + ' · ' + project,
    'Operation ' + operation + ' · Session ' + session,
    'Capture ' + owner.target + ' · Project ' + owner.project,
    'Principal ' + owner.principal + ' · Library ' + owner.library,
    'Machine ' + owner.machine + ' · Trust ' + owner.epoch + ' · Generation ' + owner.generation,
    'Revision ' + owner.revision,
    'Destination selected local library only',
    effect === 'organize'
      ? 'Change private project organization only. Keep the encrypted change in local receipts.\n' +
        JSON.stringify(challenge.change, null, 2)
      : effect === 'pin'
        ? 'Retain this synthetic original until explicitly unpinned.'
        : effect === 'cancel'
          ? 'Stop only the queued pin ' + subject?.id + ' before it starts.'
          : 'Reconcile ' + subject?.id + ' from the signed record without repeating the effect.',
    'Digest ' + digest + ' · Expires ' + new Date(expires).toISOString(),
    'Type approve ' + reference + ' or deny ' + reference,
  ].join('\n');
}

export async function ui(args: readonly string[]) {
  const result = (exit: number, stderr: string) => ({ exit, stderr, stdout: '' });
  if (args.length === 1 && args[0] === '--help') return result(0, help);
  const selection = options(args);
  if (!selection) return result(2, help);
  const stopped = result(0, 'Local service closed. Re-pair to inspect retained operation records.');
  let stop = () => {};
  let host: Host | undefined;
  let api: Dashboard | undefined;
  let decide: ((line: string) => void) | undefined;
  const answer: Terminal = async (review, signal) => {
    if (!foreground() || decide || signal.aborted) return false;
    return new Promise<boolean>((resolve) => {
      function finish(ok: boolean) {
        decide = undefined;
        signal.removeEventListener('abort', cancel);
        resolve(ok);
      }
      function cancel() {
        finish(false);
      }
      signal.addEventListener('abort', cancel, { once: true });
      decide = (line) => {
        if (line === 'approve ' + review.reference && foreground()) finish(true);
        else if (line === 'deny ' + review.reference) finish(false);
        else process.stderr.write('Check the exact decision reference.\n');
      };
      process.stderr.write(summary(review) + '\n');
    });
  };
  let rl: ReturnType<typeof createInterface> | undefined;
  let stopping = false;
  const shutdown = () => {
    stopping = true;
    host?.all();
    stop();
  };
  let monitor: NodeJS.Timeout | undefined;
  try {
    if (!foreground())
      return result(2, 'Use a trusted foreground terminal for pairing and every decision.');
    let load: ReturnType<typeof installed>;
    try {
      load = installed();
    } catch {
      return result(
        5,
        'Install the verified matching @freezeci/local-api 0.1.0-m1.8.2 offline beside this CLI.',
      );
    }
    const quit = new Promise<void>((done) => {
      stop = done;
    });
    process.on('SIGINT', shutdown);
    process.on('SIGHUP', shutdown);
    process.on('SIGTERM', shutdown);
    api = selection.setup
      ? await openWelcome(selection.root, () => !stopping && foreground())
      : await openDashboard(selection, answer, () => !stopping && foreground());
    if (stopping || !foreground()) return stopped;
    host = await load(api, selection.port);
    const active = host;
    if (stopping || !foreground()) return stopped;
    const print = (line: string) => {
      if (!stopping && foreground()) process.stderr.write(line + '\n');
      else shutdown();
    };
    const code = () => {
      if (stopping || !foreground()) return shutdown();
      print('Pairing code ' + active.issue() + ' · single use · 60 seconds');
    };
    rl = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: true,
      historySize: 0,
    });
    rl.once('SIGINT', shutdown);
    rl.once('close', shutdown);
    rl.on('line', (line) => {
      try {
        if (!foreground() || line.length > 80) return shutdown();
        if (line === 'stop') return shutdown();
        if (line === 'pair') return code();
        if (line === 'sessions') return print('Sessions ' + active.ids().join(' '));
        if (line === 'revoke all') {
          active.all();
          return print('Sessions revoked.');
        }
        if (line.startsWith('revoke ') && active.ids().includes(line.slice(7))) {
          active.revoke(line.slice(7));
          return print('Session revoked.');
        }
        if (line === 'memory') {
          const m = process.memoryUsage();
          return print(
            'Memory ' +
              m.rss +
              ' ' +
              m.external +
              ' ' +
              process.getActiveResourcesInfo().length +
              ' ' +
              m.heapUsed,
          );
        }
        if (decide) return decide(line);
        print('Commands · pair, sessions, revoke ID, revoke all, memory, stop');
      } catch {
        shutdown();
      }
    });
    monitor = setInterval(() => {
      try {
        if (!foreground()) shutdown();
      } catch {
        shutdown();
      }
    }, 250);
    if (selection.setup)
      print(
        selection.root
          ? 'Setup mode · static declarations from the selected root are visible to paired tabs on request. No automatic execution.'
          : 'Setup mode · no workspace selected. Samples are available.',
      );
    else if (selection.history)
      print(
        'Project history enabled for ' +
          selection.project +
          '. Read-only summaries in paired tabs. Pin approval still applies only to the selected capture.',
      );
    if (!selection.setup && selection.organize)
      print(
        'Project organization enabled. Paired tabs can read saved filters and collection names. Every change requires a separate terminal decision.',
      );
    if (!selection.setup && selection.machineSummary)
      print(
        'Overview can also show free space on the library volume and project copy counts from receipts. No live daemon inspection.',
      );
    print('Local address ' + host.origin);
    print(
      'Use a fresh extension-free browser. Commands · pair, sessions, revoke ID, revoke all, memory, stop',
    );
    code();
    if (!stopping && foreground() && selection.open)
      try {
        launch(host.origin);
      } catch {
        print('Open the displayed local address manually.');
      }
    await quit;
    return stopped;
  } catch {
    return result(
      5,
      'Local service unavailable. Check the terminal, selected synthetic capture, library and port.',
    );
  } finally {
    clearInterval(monitor);
    rl?.close();
    try {
      if (host) await host.close();
      else await api?.close();
    } catch {
      stopped.exit = 5;
      stopped.stderr = 'Shutdown incomplete. Inspect retained operation records before continuing.';
    }
    process.off('SIGINT', shutdown);
    process.off('SIGHUP', shutdown);
    process.off('SIGTERM', shutdown);
  }
}
