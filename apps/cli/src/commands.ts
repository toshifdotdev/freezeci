import { developer } from './developer.js';
import { options as setupOptions } from './setup.js';
import { randomUUID } from 'node:crypto';
import { failure, openService, Rejection } from '@freezeci/local';
import { Notice, Id } from '@freezeci/contracts/v1';
import { environmentCommand, environmentHelp } from './environments.js';
import { createInterface } from 'node:readline/promises';
import { captureSample, previewCapture, type SampleOptions } from '@freezeci/local';
import { storageCommand, isLibrary, libraryHelp } from './library.js';
import { ContractError } from '@freezeci/contracts/v1';
import { preview, sanitized, projects, SetupError, advice, editorSchema } from '@freezeci/local';
import { options, guide } from './setup.js';
export const version = '0.1.0-m1.4';
export async function command(argv: readonly string[]) {
  const [first, second, third] = argv.filter((x) => x !== '--json');
  const setup =
    first !== 'help' &&
    argv.some((x) => ['config', 'init', 'doctor', 'prepare', 'status'].includes(x)) &&
    !argv.some((x) => ['--help', '-h'].includes(x));
  if (
    setup &&
    (argv.includes('--events') ||
      argv.includes('--request-id') ||
      argv.includes('--ascii') ||
      argv.includes('--verbose') ||
      argv.includes('--color')) &&
    second !== 'schema' &&
    !argv.includes('--approve')
  ) {
    const api = openService();
    let id: string = randomUUID();
    const events = argv.includes('--events') && !argv.includes('--json');
    let output = '';
    try {
      const index = argv.indexOf('--request-id');
      if (index >= 0) id = Id.parse(argv[index + 1]);
      if ((argv.includes('--events') && argv.includes('--json')) || argv.includes('--apply'))
        throw new Rejection('usage');
      const options = setupOptions(
        argv.filter(
          (x, i) =>
            !(index >= 0 && (i === index || i === index + 1)) &&
            !['--events', '--verbose', '--ascii', '--color'].includes(x),
        ),
      );
      const result = await api.projects(options, {
        requestId: id,
        onEvent: (n) => {
          if (events) output += JSON.stringify(n) + '\n';
        },
      });
      const json = argv.includes('--json');
      return {
        exit: result.exit,
        stdout: events ? output.trim() : json ? JSON.stringify(result) : (result.data?.human ?? ''),
        stderr: events || json ? '' : (result.problem?.next ?? ''),
      };
    } catch (error) {
      const result = failure('project', id, error);
      return {
        exit: result.exit,
        stdout: events
          ? JSON.stringify(
              Notice.parse({
                schema: 'freezeci.progress/1',
                stream: randomUUID(),
                operation: id,
                sequence: 1,
                elapsedMs: 0,
                stage: 'finished',
                terminal: true,
                result,
              }),
            )
          : argv.includes('--json')
            ? JSON.stringify(result)
            : '',
        stderr: events || argv.includes('--json') ? '' : result.problem!.next,
      };
    } finally {
      api.close();
    }
  }
  const compatibility =
    setup ||
    first === 'schema' ||
    first === 'environment' ||
    (first === 'restore' && ['full', 'database-only'].includes(third ?? '')) ||
    ((first === 'ci' || first === 'capture') && second !== 'run' && argv.length >= 6) ||
    (argv.length === 1 && ['version', '--version', '-V'].includes(first ?? '')) ||
    argv.includes('--approve');
  if (
    !compatibility ||
    argv.includes('--events') ||
    (argv.includes('--apply') &&
      (!!process.env.CI || argv.includes('--help') || argv.includes('-h')))
  )
    return developer(argv, version);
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
      return success(
        guide +
          libraryHelp +
          environmentHelp +
          '\n  capture | ci PROJECT REVISION HOME PROVIDER RETRIES [--apply] · reviewed synthetic sample only',
        {
          help:
            guide +
            libraryHelp +
            environmentHelp +
            '\n  capture | ci PROJECT REVISION HOME PROVIDER RETRIES [--apply] · reviewed synthetic sample only',
        },
      );
    if (args.length === 1 && ['--version', 'version', '-V'].includes(args[0]!))
      return success(version, { version });
    if (args.length === 2 && args[0] === 'config' && args[1] === 'schema')
      return { exit: 0, stderr: '', stdout: JSON.stringify(editorSchema(), null, 2) };
    if (args.length === 3 && args[0] === 'schema' && args[1] === 'preview') {
      const data = await preview(args[2]!);
      return success(data.version + ' valid structure. Unauthenticated. Execution disabled.', data);
    }
    if ((args[0] === 'restore' || args[0] === 'environment') && !args.includes('--approve')) {
      process.once('SIGINT', stop);
      return await environmentCommand(args, json, abort.signal);
    }
    if ((args[0] === 'capture' || args[0] === 'ci') && !args.includes('--approve')) {
      const [mode, project, revision, home, provider, retries, apply] = args;
      if (
        !project ||
        !revision ||
        !home ||
        !provider ||
        !['secret-service', 'headless', 'protected-file'].includes(provider) ||
        !retries ||
        !/^\d$/.test(retries) ||
        args.length > 7 ||
        (apply && apply !== '--apply')
      )
        throw new ContractError('invalid-contract');
      const input: SampleOptions = {
        mode: mode === 'ci' ? 'ci' : 'local',
        project,
        revision,
        home,
        provider: provider as SampleOptions['provider'],
        retries: Number(retries),
        enabled: true,
        shard: 'single',
      };
      if (!apply) {
        const plan = await previewCapture(input);
        return success(JSON.stringify(plan, null, 2), plan);
      }
      if (json || !process.stdin.isTTY || !process.stderr.isTTY)
        throw new ContractError('unavailable-operation');
      process.once('SIGINT', stop);
      const result = await captureSample(
        input,
        async (review) => {
          const terminal = createInterface({ input: process.stdin, output: process.stderr });
          try {
            return (
              (await terminal.question(
                JSON.stringify(review, null, 2) +
                  '\nExecute this synthetic sample and remove its disposable services? Type the project name to approve. ',
                { signal: abort.signal },
              )) === project
            );
          } finally {
            terminal.close();
          }
        },
        abort.signal,
      );
      return success(
        JSON.stringify(result, null, 2),
        result,
        result.child.kind === 'exit' ? result.child.code : result.child.kind === 'signal' ? 130 : 4,
      );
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
