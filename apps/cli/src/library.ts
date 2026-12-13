import { createInterface } from 'node:readline/promises';
import {
  library,
  initialize,
  problem,
  StorageError,
  type Provider,
  type Command,
} from '@freezeci/local';

export const libraryHelp = `
Local evidence library · supply --home /private/path --provider secret-service|headless|protected-file
  storage init | usage | check | reconcile | rebuild | migrate | operations
  storage limits <capacityBytes> <minimumFreeBytes> <days> [warningPercent criticalPercent]
  list | inspect ID | verify ID | compare ID ID | pin ID | unpin ID | cleanup --capture ID
  trust list | rotate-signing | rotate-encryption | rewrap | revoke FINGERPRINT
  trust backup | verify-backup ID | recover ID
Changes preview by default. --apply requires the owner's terminal. Storage commands never launch a capture or restore.`;
export function isLibrary(args: string[]) {
  return [
    'storage',
    'trust',
    'list',
    'inspect',
    'verify',
    'compare',
    'pin',
    'unpin',
    'cleanup',
  ].includes(args[0] ?? '');
}
export async function storageCommand(tokens: readonly string[], signal: AbortSignal) {
  const args = [...tokens];
  const json = args.includes('--json');
  function reply(value: unknown, exit = 0) {
    const output = json
      ? JSON.stringify({
          schema: 'freezeci.cli/1',
          ok: !exit,
          ...(exit && typeof value === 'object' && value && 'reason' in value
            ? { problem: value }
            : { data: value }),
        })
      : JSON.stringify(value, null, 2);
    return { exit, stdout: exit && !json ? '' : output, stderr: exit && !json ? output : '' };
  }
  function bad(): never {
    throw new StorageError('unsupported');
  }
  function flag(name: string) {
    const i = args.indexOf(name);
    if (i === -1) return false;
    args.splice(i, 1);
    return true;
  }
  function value(name: string) {
    const i = args.indexOf(name);
    if (i === -1 || !args[i + 1] || args[i + 1]!.startsWith('-')) bad();
    return args.splice(i, 2)[1]!;
  }
  try {
    flag('--json');
    const home = value('--home'),
      provider = value('--provider') as Provider;
    if (!['secret-service', 'headless', 'protected-file'].includes(provider)) bad();
    const apply = flag('--apply');
    if (apply && (json || !process.stdin.isTTY || !process.stderr.isTTY || flag('--dry-run')))
      throw new StorageError('denied');
    flag('--dry-run');
    const [verb, sub, id] = args;
    const action = verb === 'storage' || verb === 'trust' ? sub : verb;
    const options = { home, provider };
    const api = library(options);
    async function approve(detail: unknown) {
      const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
      const cancel = new AbortController();
      rl.once('SIGINT', () => cancel.abort());
      rl.once('close', () => cancel.abort());
      try {
        const response = await rl.question(
          'Review local ' +
            action +
            ' on ' +
            JSON.stringify(home) +
            ' with ' +
            provider +
            '\n' +
            JSON.stringify(detail, null, 2) +
            '\nDeletion permanently releases unshared objects. Rotation requires a new backup. Protect key inputs separately.\nType ' +
            action +
            ' to approve this exact change [cancel]: ',
          { signal: AbortSignal.any([signal, cancel.signal]) },
        );
        if (response !== action) throw new StorageError('cancelled');
        return true;
      } catch {
        throw new StorageError('cancelled');
      } finally {
        rl.close();
      }
    }
    try {
      const line = args.join(' ');
      if (line === 'storage init')
        return reply(
          apply
            ? await initialize(options, approve)
            : { action: 'initialize', ...options, private: true, apply: false },
        );
      if (verb === 'trust' && sub === 'recover' && args.length === 3)
        return reply(
          apply
            ? await api.recoverKeys(id!, approve)
            : { action: 'recover vault from verified backup', backup: id },
        );
      let input: Command | undefined;
      if ((verb === 'pin' || verb === 'unpin') && args.length === 2)
        input = { action: verb, target: sub! };
      if (verb === 'cleanup' && sub === '--capture' && args.length === 3)
        input = { action: 'remove', target: id! };
      if (verb === 'storage' && sub === 'limits' && (args.length === 5 || args.length === 7))
        input = {
          action: 'limits',
          limits: {
            capacity: Number(id),
            minimumFree: Number(args[3]),
            days: Number(args[4]),
            ...(args.length === 7 ? { warning: Number(args[5]), critical: Number(args[6]) } : {}),
          },
        };
      if (verb === 'trust' && sub === 'revoke' && args.length === 3)
        input = { action: 'revoke', target: id! };
      if (
        [
          'storage reconcile',
          'storage rebuild',
          'storage migrate',
          'trust backup',
          'trust rotate-signing',
          'trust rotate-encryption',
          'trust rewrap',
        ].includes(line)
      )
        input = { action: sub as Command['action'] };
      if (input) {
        const plan = await api.plan(input);
        return reply(apply ? await api.execute(plan, approve, undefined, signal) : plan);
      }
      if (apply) bad();
      if (line === 'storage check') {
        const health = await api.diagnose();
        return reply(health, health.healthy ? 0 : 'problem' in health ? health.problem.exit : 4);
      }
      if (line === 'storage usage') return reply(await api.usage());
      if (line === 'storage operations') return reply(await api.operations());
      if (line === 'list') return reply(await api.list());
      if (line === 'trust list') return reply(await api.trust());
      if (verb === 'trust' && sub === 'verify-backup' && args.length === 3)
        return reply(await api.verifyBackup(id!));
      if (verb === 'compare' && args.length === 3) return reply(await api.compare(sub!, id!));
      if ((verb === 'inspect' || verb === 'verify') && args.length === 2) {
        const report = await api[verb](sub!);
        return reply(report, report.status === 'verified' ? 0 : 4);
      }
      return bad();
    } finally {
      api.close();
    }
  } catch (error) {
    const p = problem(error);
    return reply(p, p.exit);
  }
}
