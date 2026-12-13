import { SetupError, type Options } from '@freezeci/local';

export const guide = `FreezeCI · offline project setup
  init [--dry-run | --apply] [--sample] [--selector test-alias] [--profile profile]
  config show | validate | explain | diff | migrate | schema
  config rollback ID | recover ID [--apply]
  doctor | status | prepare [--dry-run]
  schema preview <relative.json> | --version | --help

Selection   --root . or apps/web   --config freezeci.yaml
Automation  --non-interactive --json (preview only)
Advanced    --export-ms N --capture-bytes N --days N --no-trace --no-ci
New files   --trace --ci --comparison (explicit requests only)

Start in a trusted workspace. Use a short public test alias with --selector.
Preview is the default. --apply requires a fresh terminal review and yes.
Nothing enrolls a project or executes services. Enter or Ctrl+C cancels a prompt.
After interruption, preview config recover ID with the same root and file.`;
function bad(): never {
  throw new SetupError('invalid-options');
}
export function options(argv: readonly string[]): Options {
  const args: string[] = [];
  const flags = new Map<string, string>();
  const values = [
    '--root',
    '--config',
    '--profile',
    '--selector',
    '--export-ms',
    '--capture-bytes',
    '--days',
  ];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('-')) {
      args.push(a);
      continue;
    }
    if (flags.has(a)) bad();
    if (values.includes(a)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) bad();
      flags.set(a, value);
    } else if (
      [
        '--non-interactive',
        '--json',
        '--dry-run',
        '--apply',
        '--no-ci',
        '--no-trace',
        '--trace',
        '--ci',
        '--comparison',
        '--sample',
        '--offline',
        '--no-color',
      ].includes(a)
    )
      flags.set(a, 'true');
    else bad();
  }
  const has = (k: string) => flags.has('--' + k);
  const check = (k: string) => flags.get('--' + k)!;
  const rollback = args[0] === 'config' && ['recover', 'rollback'].includes(args[1] ?? '');
  if (rollback && args.length !== 3) bad();
  const command = rollback ? 'rollback' : args.join(' ');
  if (
    ![
      'init',
      'config show',
      'config validate',
      'config explain',
      'config diff',
      'config migrate',
      'status',
      'doctor',
      'prepare',
      'rollback',
    ].includes(command)
  )
    bad();
  if (
    has('apply') &&
    (has('dry-run') || has('non-interactive') || has('json') || !(command === 'init' || rollback))
  )
    bad();
  if ((has('sample') && command !== 'init') || (command === 'rollback' && !rollback)) bad();
  const options: Options = {
    command,
    sample: has('sample'),
    config: check('config') ?? 'freezeci.yaml',
    interactive: !has('non-interactive') && !has('json'),
    write: has('apply'),
    trace: has('trace'),
    comparison: has('comparison'),
    ci: has('ci'),
    limits: {},
  };
  if (has('root')) options.root = check('root');
  if (rollback) options.rollback = args[2]!;
  if (has('selector')) options.selector = check('selector');
  if (has('profile')) options.profile = check('profile');
  if ((options.trace && has('no-trace')) || (options.ci && has('no-ci'))) bad();
  if (has('no-trace')) options.limits.trace = 'excluded';
  if (has('no-ci')) options.limits.ci = 'disabled';
  for (const [flag, k] of [
    ['export-ms', 'exportMs'],
    ['capture-bytes', 'captureBytes'],
    ['days', 'unpinnedDays'],
  ] as const) {
    if (has(flag)) {
      if (!/^[1-9][0-9]{0,8}$/.test(check(flag))) bad();
      options.limits[k] = Number(check(flag));
    }
  }
  const proposal = command === 'init' || command === 'config diff';
  if (
    !proposal &&
    (options.selector || options.profile || options.trace || options.ci || options.comparison)
  )
    bad();
  if (!proposal && command !== 'config explain' && Object.keys(options.limits).length) bad();
  return options;
}
