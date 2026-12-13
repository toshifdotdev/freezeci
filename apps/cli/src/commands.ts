import { ContractError } from '@freezeci/contracts/v1';
import { preview, sanitized } from '@freezeci/local';

export const version = '0.1.0-m1.1';
const help =
  'Usage: freezeci [--help | --version | schema preview <relative.json>] [--json]\nValidates structure offline. No trust, execution or writes.';
export async function command(argv: readonly string[]) {
  const json = argv.includes('--json');
  const args = json && argv.at(-1) === '--json' ? argv.slice(0, -1) : argv;
  function success(text: string, data: object) {
    return {
      exit: 0,
      stdout: json ? JSON.stringify({ schema: 'freezeci.cli/1', ok: true, data }) : text,
      stderr: '',
    };
  }
  try {
    if (!args.length || (args.length === 1 && ['--help', 'help', '-h'].includes(args[0]!)))
      return success(help, { help });
    if (args.length === 1 && ['--version', 'version', '-V'].includes(args[0]!))
      return success(version, { version });
    if (args.length === 3 && args[0] === 'schema' && args[1] === 'preview') {
      const data = await preview(args[2]!);
      return success(data.version + ' valid structure. Unauthenticated. Execution disabled.', data);
    }
    throw new ContractError('unavailable-operation');
  } catch (error) {
    const problem = sanitized(error);
    return {
      exit: problem.exit,
      stdout: json ? JSON.stringify({ schema: 'freezeci.cli/1', ok: false, problem }) : '',
      stderr: json ? '' : problem.code + ' ' + problem.reason + '. ' + problem.action,
    };
  }
}
