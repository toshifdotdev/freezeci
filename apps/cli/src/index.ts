#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { Command, CommanderError } from 'commander';
import { Fault, POSTGRES, RELEASE, RecipeValue } from '@freezeci/contracts';
import {
  cleanup,
  diagnostic,
  doctor,
  examine,
  eligibility,
  preview,
  transferEligibility,
  fetchCapture,
  loadPolicy,
  localPath,
  localReference,
  observe,
  prepare,
  publicPath,
  restore,
  runTrial,
  summary,
  view,
  workspace,
} from '@freezeci/engine';

const program = new Command()
  .name('freezeci')
  .description('PR 184 handoff • local synthetic evidence only')
  .version(RELEASE)
  .exitOverride()
  .option('--home <dir>', 'private local evidence directory', '.m0')
  .option('--json', 'machine-readable output')
  .option('--dry-run', 'show the plan without starting services')
  .option('--approve', 'approve this operation on this machine')
  .option('--trust-key <file>', 'out-of-band producer Ed25519 public key')
  .configureOutput({
    writeErr: () => {
      /* Normalize errors without reproducing arbitrary input. */
    },
  });
const flags = () =>
  program.opts<{
    home: string;
    json?: boolean;
    dryRun?: boolean;
    approve?: boolean;
    trustKey?: string;
  }>();
const ws = () => workspace(process.cwd(), flags().home);
const key = () => (flags().trustKey ? localPath(flags().trustKey!) : publicPath(ws().home));
const accepted = () => !flags().dryRun && flags().approve === true;
function emit(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, flags().json ? 0 : 2) + '\n');
}
async function plan(command: string) {
  if (!flags().dryRun) return false;
  emit({
    command,
    dryRun: true,
    policy: await loadPolicy(ws().root),
    recipe: RecipeValue,
    source:
      command === 'prepare'
        ? 'Pinned public base and reviewed checkout bundle'
        : 'One isolated synthetic source',
    effects:
      'RAM-backed disposable database. Loopback browser only. No host mounts, external uploads or real payments.',
  });
  return true;
}
program
  .command('doctor')
  .description('Check local tools, policy, image pins and disk space')
  .action(async () => {
    emit(await doctor(ws()));
  });
program
  .command('prepare')
  .description('Initialize a local signer and build the reviewed image offline')
  .action(async () => {
    if (!(await plan('prepare'))) emit(await prepare(ws(), accepted()));
  });
program
  .command('capture')
  .description("Run the failed checkout and its retry, preserving Playwright's exit code")
  .option('--baseline', 'same checkout and trace settings, capture off')
  .option('--fault <name>', 'inject a documented M0 control', 'none')
  .action(async (options: { baseline?: boolean; fault: string }) => {
    if (await plan('capture')) return;
    const result = await runTrial(ws(), {
      approved: accepted(),
      baseline: Boolean(options.baseline),
      fault: Fault.parse(options.fault),
    });
    process.exitCode = result.runExit ?? 5;
    if (!flags().json) process.stdout.write(summary(result));
    emit(result);
  });
program
  .command('inspect <reference>')
  .description('Check a capture ID or flat local directory without running it')
  .option('--metadata-only', 'show untrusted metadata without loading payloads')
  .action(async (ref: string, options: { metadataOnly?: boolean }) => {
    const path = localReference(ws().home, ref);
    if (options.metadataOnly) {
      const metadata = await preview(path);
      emit(metadata);
      if (metadata.compatibility !== 'recognized') process.exitCode = 2;
      return;
    }
    const { review } = await examine(path, key());
    emit(review);
    if (
      review.manifest.capture !== 'complete' ||
      Object.values(review.availability).some((a) => !['available', 'excluded'].includes(a))
    )
      process.exitCode = 4;
  });
program
  .command('fetch <directory>')
  .description('Verify and copy authorized signed evidence to a new local ID')
  .action(async (path: string) => {
    const home = ws().home;
    const review = flags().dryRun
      ? (await examine(localPath(path), key())).review
      : await fetchCapture(home, localPath(path), key());
    if (flags().dryRun) transferEligibility(review);
    emit({
      dryRun: Boolean(flags().dryRun),
      captureId: review.manifest.attempt.captureId,
      manifestSha256: review.manifestSha256,
      historical: review.manifest.capture,
      current: review.availability,
    });
    if (review.availability.image !== 'available' || review.availability.database !== 'available')
      process.exitCode = 4;
  });
program
  .command('restore <reference>')
  .description('Verify and start a new isolated working copy')
  .action(async (ref: string) => {
    if (flags().dryRun) {
      const { review } = await examine(localReference(ws().home, ref), key());
      eligibility(review.manifest, review.availability);
      emit({
        dryRun: true,
        review,
        requiredImage: POSTGRES,
        localExecution:
          'Fresh RAM-backed volume, internal Compose network, no host mounts. Only the view command opens a loopback port.',
      });
      return;
    }
    const result = await restore(ws(), ref, key(), accepted());
    emit(result);
    process.exitCode = result.exit;
  });
program
  .command('observe <project>')
  .description('Read the three synthetic tables on a working copy')
  .action(async (project: string) => {
    if (flags().dryRun) emit({ dryRun: true, action: 'Read-only query on one signed local copy' });
    else emit(await observe(ws(), project, accepted()));
  });
program
  .command('view <project>')
  .description('Open a foreground loopback bridge until Ctrl+C')
  .action(async (project: string) => {
    if (flags().dryRun) {
      emit({ dryRun: true, action: 'Loopback-only read-only receipt, closed on interrupt' });
      return;
    }
    if (!process.stdout.isTTY || flags().json) {
      emit({ error: 'Interactive terminal required to display the local session URL.' });
      process.exitCode = 3;
      return;
    }
    const bridge = await view(ws(), project, accepted());
    process.stdout.write(
      'Open ' + bridge.launchUrl + ' in a private browser window. Ctrl+C closes the bridge.\n',
    );
    const stop = () => {
      void bridge.close();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
program
  .command('cleanup <project>')
  .description('Preview or remove only the selected owned environment')
  .action(async (project: string) => {
    emit(await cleanup(ws(), project, accepted(), Boolean(flags().dryRun)));
  });
try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    if (error.exitCode !== 0) {
      emit({ error: 'FZ-CFG Invalid command. Run freezeci --help.' });
      process.exitCode = 2;
    }
  } else {
    const issue = diagnostic(error);
    emit({
      requestId: randomUUID(),
      error: issue.message,
      action: issue.action,
      guide: 'README.md',
    });
    process.exitCode = issue.exit;
  }
}
