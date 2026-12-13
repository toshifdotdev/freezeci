import { storageCommand, isLibrary, libraryHelp } from './library.js';
import { ContractError } from '@freezeci/contracts/v1';
import { preview, sanitized, projects, SetupError, advice, editorSchema } from '@freezeci/local';
import { options, guide } from './setup.js';
export const version = '0.1.0-m1.4';
export async function command(argv: readonly string[]) {
  const json = argv.includes('--json');
  const args = argv.filter((x) => x !== '--json');
  function success(text: string, data: object, exit = 0) {
    return {
      exit,
      stdout: json ? JSON.stringify({ schema: 'freezeci.cli/1', ok: exit === 0, data }) : text,
      stderr: '',
    };
  }
  const abort = new AbortController();
  const stop = () => abort.abort();
  try {
    if (
      !args.length ||
      (args.length === 1 && ['--help', 'help', '-h'].includes(args[0]!)) ||
      (args.length === 2 &&
        args[1] === '--help' &&
        ['init', 'config', 'doctor', 'prepare', 'status'].includes(args[0]!))
    )
      return success(guide + libraryHelp, { help: guide + libraryHelp });
    if (args.length === 1 && ['--version', 'version', '-V'].includes(args[0]!))
      return success(version, { version });
    if (args.length === 2 && args[0] === 'config' && args[1] === 'schema')
      return { exit: 0, stderr: '', stdout: JSON.stringify(editorSchema(), null, 2) };
    if (args.length === 3 && args[0] === 'schema' && args[1] === 'preview') {
      const data = await preview(args[2]!);
      return success(data.version + ' valid structure. Unauthenticated. Execution disabled.', data);
    }
    if (isLibrary(args) && !args.includes('--approve')) {
      process.once('SIGINT', stop);
      return await storageCommand(argv, abort.signal);
    }
    if (
      !args.some((a) => ['config', 'init', 'status', 'doctor', 'prepare'].includes(a)) ||
      args.includes('--approve')
    )
      throw new ContractError('unavailable-operation');
    const request = options(argv);
    process.once('SIGINT', stop);
    const result = await projects(request, abort.signal);
    return success(result.human, result.data, result.exit);
  } catch (error) {
    if (error instanceof SetupError) {
      const { issue, field, line, column, candidates } = error;
      const action = advice[issue];
      const problem = {
        schema: 'freezeci.setup-problem/1',
        issue,
        field,
        line,
        column,
        candidates,
        action,
        exit: 2,
      };
      const msg = [
        issue,
        field,
        line ? 'line ' + line + ':' + column : '',
        action,
        candidates.join(', '),
      ]
        .filter(Boolean)
        .join(' ');
      return {
        exit: 2,
        stdout: json ? JSON.stringify({ schema: 'freezeci.cli/1', ok: false, problem }) : '',
        stderr: json ? '' : msg,
      };
    }
    const problem = sanitized(error);
    if (problem.reason === 'cancelled' && !json)
      return {
        exit: 130,
        stdout: '',
        stderr: 'Review cancelled before changing the project. No configuration applied.',
      };
    return {
      exit: problem.exit,
      stdout: json ? JSON.stringify({ schema: 'freezeci.cli/1', ok: false, problem }) : '',
      stderr: json
        ? ''
        : problem.code +
          ' ' +
          problem.reason +
          '. ' +
          problem.action +
          (argv.includes('--apply')
            ? ' If interrupted, preview config recover with the displayed ID.'
            : ''),
    };
  } finally {
    process.removeListener('SIGINT', stop);
  }
}
