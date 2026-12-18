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
import { Id, Exchange, SupportDestination, type SelectedReport } from '@freezeci/contracts/v1';
import { installed, type Host } from './companion.js';

const help =
  'freezeci ui [--root DIRECTORY] [--port 4747] [--open]\nfreezeci ui --project checkout|reservation --capture UUID [--home DIRECTORY] [--port 4747] [--open] [--project-history [--export-mode full|database-only|support|field --export-recipient PUBLIC_KEY --export-file NAME.freezeci] [--machine-summary] [--storage-summary] [--working-copies [--review-facts] [--review-database [--edit-database]] [--review-restore] [--manage-copies] [--review-checkpoints] [--review-runs] [--review-application [--review-logs]]] [--organize]]';
function options(args: readonly string[]) {
  if (
    new Set(args.filter((x) => x.startsWith('--'))).size !==
    args.filter((x) => x.startsWith('--')).length
  )
    return;
  let home = join(homedir(), '.freezeci'),
    project: string | undefined,
    root: string | undefined,
    exportMode: string | undefined,
    recipient: string | undefined,
    file: string | undefined,
    capture: string | undefined,
    port: 0 | 4747 = 0,
    history = false,
    organize = false,
    workingCopies = false,
    editDatabase = false,
    reviewDatabase = false,
    reviewFacts = false,
    reviewRestore = false,
    manageCopies = false,
    reviewCheckpoints = false,
    reviewRuns = false,
    reviewLogs = false,
    reviewApplication = false,
    storageSummary = false,
    machineSummary = false,
    open = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--review-runs') {
      reviewRuns = true;
      continue;
    }
    if (flag === '--review-logs') {
      reviewLogs = true;
      continue;
    }
    if (flag === '--review-application') {
      reviewApplication = true;
      continue;
    }
    if (flag === '--review-checkpoints') {
      reviewCheckpoints = true;
      continue;
    }
    if (flag === '--manage-copies') {
      manageCopies = true;
      continue;
    }
    if (flag === '--review-restore') {
      reviewRestore = true;
      continue;
    }
    if (flag === '--edit-database') {
      editDatabase = true;
      continue;
    }
    if (flag === '--review-database') {
      reviewDatabase = true;
      continue;
    }
    if (flag === '--review-facts') {
      reviewFacts = true;
      continue;
    }
    if (flag === '--working-copies') {
      workingCopies = true;
      continue;
    }
    if (flag === '--organize') {
      organize = true;
      continue;
    }
    if (flag === '--storage-summary') {
      storageSummary = true;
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
    else if (flag === '--export-mode') exportMode = value;
    else if (flag === '--export-recipient') recipient = value;
    else if (flag === '--export-file') file = value;
    else if (flag === '--root') root = value;
    else if (flag === '--project') project = value;
    else if (flag === '--capture') capture = value;
    else if (flag === '--port' && value === '4747') port = 4747;
    else return;
  }
  if (
    (reviewDatabase ||
      reviewFacts ||
      reviewRestore ||
      manageCopies ||
      reviewRuns ||
      reviewCheckpoints ||
      reviewApplication) &&
    !workingCopies
  )
    return;
  if (reviewLogs && !reviewApplication) return;
  if (editDatabase && !reviewDatabase) return;
  if ((storageSummary || machineSummary || workingCopies || organize) && !history) return;
  const exporting = exportMode !== undefined || recipient !== undefined || file !== undefined;
  if (exporting && !history) return;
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
  const support =
    exportMode === 'support' || exportMode === 'field'
      ? SupportDestination.safeParse({ recipient, file })
      : undefined;
  if (support && !support.success) return;
  if (exportMode === 'field' && !reviewDatabase) return;
  const prepared =
    exporting && !support
      ? Exchange.safeParse({
          command: 'exchange export',
          target: capture,
          selection: exportMode,
          recipient,
          file,
        })
      : undefined;
  if (prepared && (!prepared.success || prepared.data.command !== 'exchange export')) return;
  return {
    ...(support?.success
      ? exportMode === 'field'
        ? { field: support.data }
        : { support: support.data }
      : {}),
    ...(prepared?.success && prepared.data.command === 'exchange export'
      ? { outgoing: prepared.data }
      : {}),
    setup: false as const,
    home,
    project: project as 'checkout' | 'reservation',
    capture,
    port,
    open,
    ...(reviewRuns ? { reviewRuns: true as const } : {}),
    ...(reviewLogs ? { reviewLogs: true as const } : {}),
    ...(reviewApplication ? { reviewApplication: true as const } : {}),
    ...(reviewCheckpoints ? { reviewCheckpoints: true as const } : {}),
    ...(manageCopies ? { manageCopies: true as const } : {}),
    ...(reviewRestore ? { reviewRestore: true as const } : {}),
    ...(editDatabase ? { editDatabase: true as const } : {}),
    ...(reviewDatabase ? { reviewDatabase: true as const } : {}),
    ...(reviewFacts ? { reviewFacts: true as const } : {}),
    ...(workingCopies ? { workingCopies: true as const } : {}),
    ...(organize ? { organize: true as const } : {}),
    ...(storageSummary ? { storageSummary: true as const } : {}),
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
    ...(subject?.exportAction
      ? [
          'Selected encrypted archive operation. No repeat export or delivery.',
          'Destination and recipient binding ' + subject.exportBinding,
          'Signed disposition ' + (subject.disposition ?? 'still queued'),
        ]
      : []),
    ...(subject?.databaseAction ? ['Selected database operation · ' + subject.databaseAction] : []),
    ...(subject?.applicationAction
      ? ['Selected application operation · ' + subject.applicationAction]
      : []),
    ...(subject?.runAction ? ['Selected experiment operation · ' + subject.runAction] : []),
    ...(subject?.checkpointAction
      ? ['Selected checkpoint operation · ' + subject.checkpointAction]
      : []),
    challenge.disclosure
      ? 'Destination protected local exchange directory. The recipient may retain the data indefinitely. Delivery and decryption remain unverified.'
      : challenge.run
        ? effect === 'finding list'
          ? 'Destination only this paired tab. Redacted receipt and one bounded experiment history view.'
          : effect === 'rerun'
            ? 'Destination temporary synthetic working copy. Retain the signed local observation after cleanup.'
            : 'Destination local signed history. Check the finding and any linked observations.'
        : challenge.mutation
          ? 'Destination only the named local synthetic working copy. Never modify the signed original.'
          : challenge.database
            ? 'Destination only the requesting paired tab. One read, no export, redacted receipt.'
            : effect === 'app logs'
              ? 'Destination only the requesting paired tab, one use. Keep a redacted receipt.'
              : challenge.application
                ? 'Destination the selected synthetic project on this machine.'
                : effect === 'checkpoint compare'
                  ? 'Destination only the requesting paired tab. Send the selection below once. Keep a redacted receipt.'
                  : effect === 'facts'
                    ? 'Destination only the requesting paired tab. Keep a redacted operation receipt.'
                    : challenge.checkpoint
                      ? 'Review the checkpoint source, destination and effects below. New copies retain a plaintext database on this machine.'
                      : challenge.environment
                        ? 'Destination selected local working copy only.'
                        : challenge.restore
                          ? 'Destination new local working copy with a persistent plaintext volume.'
                          : 'Destination selected local library only',
    challenge.disclosure
      ? 'Check the exact original capture, intended recipient fingerprint against an independent record, selected components, exclusions and encrypted bytes. No recall after disclosure.\n' +
        JSON.stringify(challenge.disclosure, null, 2)
      : challenge.run
        ? 'Review the source, disclosure and effects. Live verification reads all approved synthetic tables locally.\n' +
          JSON.stringify(challenge.run, null, 2)
        : challenge.mutation
          ? 'Review the revision, effect and recovery. The tab receives the operation outcome, never a reusable ticket.\n' +
            JSON.stringify(challenge.mutation, null, 2)
          : challenge.database
            ? 'Verify services, read the approved synthetic relations locally and disclose only this page in stable key order. Review projection and filter.\n' +
              JSON.stringify(challenge.database, null, 2)
            : effect === 'facts'
              ? 'Check live services and read all approved synthetic tables locally. Send only the listed fields from one row to the requesting tab. No edits or exports.\n' +
                JSON.stringify(challenge.facts, null, 2)
              : challenge.application
                ? 'Review the exact source, local effects, build and data access.\n' +
                  JSON.stringify(challenge.application, null, 2)
                : challenge.checkpoint
                  ? 'Original evidence stays read-only. Review any data loss and local service access.\n' +
                    JSON.stringify(challenge.checkpoint, null, 2)
                  : challenge.environment
                    ? 'Check the exact copy, generation, resource ownership and loss below.\n' +
                      JSON.stringify(challenge.environment, null, 2)
                    : challenge.restore
                      ? 'Restore the selected signed capture. Review the services, resource limits, network and retained volume. No edits to the original.\n' +
                        JSON.stringify(challenge.restore, null, 2)
                      : effect === 'organize'
                        ? 'Change private project organization only. Keep the encrypted change in local receipts.\n' +
                          JSON.stringify(challenge.change, null, 2)
                        : effect === 'pin'
                          ? 'Retain this synthetic original until explicitly unpinned.'
                          : effect === 'cancel'
                            ? subject?.phase === 'started'
                              ? 'Request cancellation during database import for ' +
                                subject.id +
                                '. The importer owns cleanup. Check its final receipt.\n' +
                                JSON.stringify(subject.restore, null, 2)
                              : 'Stop only the queued operation ' +
                                subject?.id +
                                ' before it starts.'
                            : 'Reconcile ' +
                              subject?.id +
                              ' from the signed record without repeating the effect.' +
                              (subject?.restore
                                ? '\n' +
                                  JSON.stringify(
                                    {
                                      destination: subject.restore,
                                      disposition: subject.disposition,
                                    },
                                    null,
                                    2,
                                  )
                                : ''),
    'Digest ' + digest + ' · Expires ' + new Date(expires).toISOString(),
    'Type approve ' + reference + ' or deny ' + reference,
  ].join('\n');
}

type ReviewCommand = (
  args: readonly string[],
  support?: SelectedReport,
) => Promise<{ exit: number; stderr: string; stdout: string }>;

// These are foreground terminal commands only. Never accept tokens from a tab,
// a plan, a URL or a dashboard message. Hand back to the ordinary CLI after drain.
function handoff(line: string, selection: NonNullable<ReturnType<typeof options>>) {
  const apply = line.endsWith(' --apply');
  const command = apply ? line.slice(0, -8) : line;
  const flags = apply ? ['--apply'] : [];
  if (!selection.setup) {
    if (!selection.storageSummary || selection.home.startsWith('-')) return;
    const limits =
      /^review limits ([1-9][0-9]{0,15}) ([1-9][0-9]{0,15}) ([1-9][0-9]{0,4}) ([1-9][0-9]?) ([1-9][0-9]{0,2})$/.exec(
        command,
      );
    if (limits) {
      const values = limits.slice(1);
      if (
        !values.every((n) => Number.isSafeInteger(Number(n))) ||
        Number(values[1]) < 536870912 ||
        Number(values[2]) > 36500 ||
        Number(values[3]) >= Number(values[4]) ||
        Number(values[4]) > 100
      )
        return;
      return ['storage', 'limits', ...values, '--home', selection.home, ...flags];
    }
    if (command !== 'review cleanup') return;
    return ['storage', 'sweep', selection.capture, '--home', selection.home, ...flags];
  }
  if (selection.root || !command.startsWith('review import ')) return;
  const request = Exchange.safeParse({
    command: 'exchange adopt',
    file: command.slice('review import '.length),
  });
  if (request.success && request.data.command === 'exchange adopt')
    return ['exchange', 'adopt', request.data.file, ...flags];
}

export async function ui(args: readonly string[], review?: ReviewCommand) {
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
  let next: string[] | undefined;
  let support: SelectedReport | undefined;
  const shutdown = () => {
    next = undefined;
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
        if (stopping || next || !foreground() || line.length > 80) return shutdown();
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
        if (!decide && (line === 'timing' || line === 'timing on' || line === 'timing off')) {
          const sample = active.timing(line === 'timing' ? undefined : line === 'timing on');
          return print('Overview timing v1 host ' + (sample.length ? sample.join(' ') : 'off'));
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
        let command = review && handoff(line, selection);
        const match = /^review (support|field) ([a-f0-9]{12})( --apply)?$/.exec(line);
        if (
          match?.[2] &&
          review &&
          !selection.setup &&
          api?.support &&
          api.support.mode === match[1]
        ) {
          support = api.support.take(match[2]);
          if (!support) return print('Report preview unavailable. Request a fresh selection.');
          command = [
            'exchange',
            'report',
            selection.capture,
            '--home',
            selection.home,
            '--kind',
            support.kind,
            '--request-id',
            support.request,
            ...(match[3] ? ['--apply'] : []),
          ];
        }
        if (command) {
          next = command;
          print(
            'Closing every paired tab before a separate terminal review. No approval has been granted.',
          );
          active.all();
          return stop();
        }
        print('Commands · pair, sessions, revoke ID, revoke all, memory, timing [on|off], stop');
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
    if (!selection.setup && 'support' in selection && selection.support)
      print(
        'Support reports only. Use the preview reference from Diagnostics for a separate local export review. Verify the selected fields, recipient and filename in the terminal.',
      );
    if (!selection.setup && 'field' in selection && selection.field)
      print(
        'Single-field reports only. A one-column, one-row query can retain an eligible value for one minute. Review the exact value, destination and recipient separately before export.',
      );
    if (!selection.setup && selection.outgoing)
      print(
        'Export review enabled for the selected synthetic capture. The terminal fixes the file, selection and public recipient. Each encrypted local export requires a fresh decision. No delivery.',
      );
    if (!selection.setup && selection.reviewRuns)
      process.stderr.write(
        'Test runner enabled. Approve each isolated rerun, history view and finding separately.\n',
      );
    if (!selection.setup && selection.reviewLogs)
      print(
        'Service check events can be requested once per decision. No raw logs or daemon access.',
      );
    if (!selection.setup && selection.reviewApplication)
      print(
        'Paired tabs may request synthetic application inspection, isolated Chromium readiness, offline build preparation or generation replacement. Each requires a separate terminal decision.',
      );
    if (!selection.setup && selection.reviewCheckpoints)
      print(
        'Paired tabs can see checkpoint labels and ancestry for this capture. Each snapshot, duplicate, reset, branch, verification or deletion requires a separate terminal decision.',
      );
    if (!selection.setup && selection.manageCopies)
      print(
        'Management previews may inspect Docker, authenticate and decrypt the selected capture. Every action requires its own decision, including removal and recovery.',
      );
    if (!selection.setup && selection.reviewRestore)
      print(
        'Paired tabs can request local authentication, decryption and Docker readiness checks for restore previews. Each new persistent copy needs a separate terminal approval.',
      );
    if (!selection.setup && selection.editDatabase)
      print(
        'Temporary edits enabled for supported working copies only. Each change or reconciliation needs its own decision.',
      );
    if (!selection.setup && selection.reviewDatabase)
      print(
        'Paired tabs may browse approved synthetic fields. Each filtered page requires separate terminal approval. Reads cannot authorize edits or exports.',
      );
    if (!selection.setup && selection.reviewFacts)
      print(
        'A paired tab may request a synthetic database check. Review the exact copy, projection and recipient before approving each read.',
      );
    if (!selection.setup && selection.workingCopies)
      print(
        'Working copy receipts enabled for the selected capture only. Paired tabs can see copy state, checks and change counts. Opening the copy list does not inspect live services or read rows.',
      );
    if (!selection.setup && selection.organize)
      print(
        'Project organization enabled. Paired tabs can read saved filters and collection names. Every change requires a separate terminal decision.',
      );
    if (!selection.setup && selection.storageSummary)
      process.stderr.write(
        'Storage enabled. This tab can read whole-library usage totals, disk headroom and dependencies of the selected capture. No deletion grant.\n',
      );
    if (!selection.setup && selection.machineSummary)
      print(
        'Overview can also show free space on the library volume and project copy counts from receipts. No live daemon inspection.',
      );
    if (review && selection.setup && !selection.root)
      print(
        'Default library only · review import NAME.freezeci closes pairing and previews adoption. Append --apply to request a separate decision.',
      );
    if (review && !selection.setup && selection.storageSummary)
      print(
        'review cleanup closes pairing and previews removal of the selected capture. Append --apply to request a separate decision.',
      );
    print('Local address ' + host.origin);
    print(
      'Use a fresh extension-free browser. Commands · pair, sessions, revoke ID, revoke all, memory, timing [on|off], stop',
    );
    code();
    if (!stopping && foreground() && selection.open)
      try {
        launch(host.origin);
      } catch {
        print('Open the displayed local address manually.');
      }
    await quit;
    if (!next || stopping || !foreground()) return stopped;
    // New writes must remain blocked on an unresolved paired operation. The
    // native planner independently checks retention, dependencies and custody.
    const reason = selection.setup ? 'setup' : (await api.check()).reason;
    if (
      !selection.setup &&
      reason !== 'ready' &&
      !((support || next?.[1] === 'limits') && reason === 'pinned')
    ) {
      next = undefined;
      stopped.exit = 5;
      stopped.stderr =
        'Review unavailable. Check pins and unfinished operations before another review.';
    }
    stopping = true;
  } catch {
    return result(
      5,
      'Local service unavailable. Check the terminal, selected synthetic capture, library and port.',
    );
  } finally {
    clearInterval(monitor);
    rl?.removeListener('close', shutdown);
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
  if (!next || !review || stopped.exit !== 0) return stopped;
  try {
    if (foreground()) return support ? await review(next, support) : await review(next);
  } catch {
    return result(5, 'Review interrupted. Check the local operation record before continuing.');
  }
  return result(5, 'Terminal unavailable. No review started.');
}
