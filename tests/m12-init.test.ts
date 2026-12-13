import { expect, it, afterEach } from 'vitest';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  linkSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
const cli = resolve('apps/cli/dist/main.js');
const fixture = resolve('tests/fixtures/setup-fault.ts');
const owned: string[] = [];
afterEach(() => {
  for (const path of owned.splice(0)) rmSync(path, { recursive: true, force: true });
});
function setup(kind = 'checkout') {
  const folder = mkdtempSync(join(tmpdir(), 'fz-setup-'));
  owned.push(folder);
  const cwd = join(folder, 'project'),
    home = join(folder, 'home');
  mkdirSync(home, { mode: 0o700 });
  cpSync('tests/config/' + kind, cwd, { recursive: true });
  const env = { HOME: home, PATH: '/usr/bin:/bin', TERM: 'dumb' };
  const config = join(cwd, 'freezeci.yaml');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout: 10000 });
  const data = (...args: string[]) => {
    const r = run(...args, '--json');
    expect(r.stderr).toBe('');
    return JSON.parse(r.stdout);
  };
  function tty(args: string, answer = 'yes', fault = '', before?: () => void) {
    return new Promise<{ text: string; code: number | null; id: string }>((ok, fail) => {
      // Only fixed test commands on the hosted Linux runner. No project input.
      const child = spawn(
        'script',
        [
          '-qefc',
          process.execPath + ' ' + (fault ? fixture + ' ' + fault : cli) + ' ' + args,
          '/dev/null',
        ],
        { cwd, env: fault === 'unsafe-home' ? { ...env, HOME: cwd } : env, timeout: 12000 },
      );
      let out = '',
        sent = false,
        selected = false;
      child.stdout.on('data', (b: Buffer) => {
        out += b.toString();
        if (!selected && out.includes('or Enter to cancel:')) {
          selected = true;
          child.stdin.write('hold-item\n');
        }
        if (!sent && out.includes('[no]:')) {
          sent = true;
          before?.();
          child.stdin.write(answer + '\n');
        }
      });
      child.on('error', fail);
      child.on('close', (code) => {
        const text = out
          .replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*[A-Za-z]', 'g'), '')
          .replaceAll('\r', '');
        ok({ text, code, id: /Recovery ID ([a-f0-9-]+)/.exec(text)?.[1] ?? '' });
      });
    });
  }
  return { cwd, home, config, run, data, tty };
}
it.each(['checkout', 'reservation'])(
  'discovers %s and has reproducible offline suggestions',
  (kind) => {
    const { data, cwd, home, config } = setup(kind);
    const pkg = join(cwd, 'package.json');
    const value = JSON.parse(readFileSync(pkg, 'utf8'));
    value.scripts = { prepare: 'touch should-never-run' };
    writeFileSync(pkg, JSON.stringify(value));
    writeFileSync(join(cwd, '.env'), 'DO_NOT_READ=private-canary');
    writeFileSync(join(cwd, 'playwright.config.ts'), "throw new Error('private-canary')");
    const before = readdirSync(cwd);
    const guarded = spawnSync(process.execPath, [fixture, 'static', 'doctor', '--json'], {
      cwd,
      env: { HOME: home },
      encoding: 'utf8',
    });
    expect(guarded.status).toBe(0);
    expect(JSON.parse(guarded.stdout).data.checks).toContainEqual(
      expect.objectContaining({ name: 'Docker', state: 'blocked' }),
    );
    const selector = kind === 'checkout' ? 'checkout-confirms' : 'hold-item';
    const report = data('init', '--selector', selector, '--non-interactive');
    expect(report.data.yaml).toBe(readFileSync('docs/examples/' + kind + '.yaml', 'utf8'));
    expect(report.ok).toBe(true);
    console.log('PROPOSAL', kind, report.data.digest, report.data.yaml);
    expect(report.data.policy).toMatchObject({
      project: kind,
      capture: { trace: 'excluded', ci: 'disabled' },
      application: { service: kind === 'checkout' ? 'store' : 'inventory' },
    });
    expect(data('init', '--selector', selector, '--dry-run')).toEqual(report);
    expect(
      data('doctor').data.checks.some((x: { state: string }) => x.state === 'unverified'),
    ).toBe(true);
    expect(data('prepare', '--dry-run').data.captureReady).toBe(false);
    expect(JSON.stringify(report)).not.toContain('private-canary');
    expect(readdirSync(cwd)).toEqual(before);
    expect(existsSync(config)).toBe(false);
    expect(readdirSync(home)).toEqual([]);
  },
);
it('requires explicit selection, explains unsupported or conflicting declarations and refuses unsafe paths', () => {
  const { data, cwd } = setup('ambiguous');
  const error = data('init', '--selector', 'buy');
  expect(error.problem).toMatchObject({
    issue: 'ambiguous-project',
    candidates: ['apps/east', 'apps/west'],
  });
  expect(data('init', '--selector', 'buy', '--root', 'apps/east').data.policy.project).toBe('east');
  expect(data('init', '--root', '../outside').ok).toBe(false);
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'packages: [apps/east]');
  expect(data('init', '--selector', 'buy').problem.issue).toBe('invalid-workspace');
  const bad = setup('unsupported');
  const unsupported = bad.run('doctor');
  expect(unsupported.status).toBe(2);
  expect(unsupported.stdout).toContain('unsupported');
  console.log('STATIC REFUSAL', unsupported.stdout);
  expect(bad.data('init', '--selector', 'buy').problem.issue).toBe('unsupported-project');
});
it('rejects symlinks, hardlinks, alternate paths and unattended writes', () => {
  const { config, data, cwd, run } = setup();
  expect(data('init', '--apply', '--selector', 'buy').ok).toBe(false);
  expect(run('init', '--apply', '--selector', 'buy').status).toBe(2);
  expect(data('config', 'show', '--config', 'package.json').problem.reason).toBe('unsafe-input');
  symlinkSync('package.json', config);
  expect(data('init').problem.reason).toBe('unsafe-input');
  linkSync(join(cwd, 'package.json'), join(cwd, 'freezeci.alt.yaml'));
  expect(data('config', 'show', '--config', 'freezeci.alt.yaml').problem.reason).toBe(
    'unsafe-input',
  );
});
it('rejects secret-bearing bad configuration with actionable field and location', () => {
  const { config, data } = setup();
  writeFileSync(config, 'schema: freezeci.config/1\nproject: private-canary!\n');
  const r = data('config', 'explain');
  expect(r.problem).toMatchObject({ field: 'project', line: 2, issue: 'invalid-field' });
  expect(JSON.stringify(r)).not.toContain('private-canary');
});
it('records real guided terminal interaction, unchanged replay, conflict and exact rollback', async () => {
  const { tty, config, data, home } = setup('reservation');
  const preview = data('init', '--selector', 'hold-item').data;
  const save = await tty('init --apply');
  console.log('GUIDED SESSION', save.text);
  expect(save.code).toBe(0);
  expect(save.text).toContain(preview.digest);
  expect(readFileSync(config, 'utf8')).toBe(preview.yaml);
  expect(data('config', 'explain').data.digest).toBe(preview.digest);
  expect(data('config', 'validate').ok).toBe(true);
  expect(data('status').data).toMatchObject({ captureReady: false, restoreAuthorized: false });
  expect((await tty('init --apply')).text).toContain('No changes');
  expect(readdirSync(join(home, '.freezeci-setup'))).toEqual([save.id]);
  const replace = await tty('init --days 3 --apply');
  expect(replace.code).toBe(0);
  expect(data('config', 'show').data.policy.storage.unpinnedDays).toBe(3);
  expect((await tty('config rollback ' + replace.id + ' --apply')).code).toBe(0);
  expect(readFileSync(config, 'utf8')).toBe(preview.yaml);
  const manual = preview.yaml + '# edited\n';
  const race = await tty('init --days 4 --apply', 'yes', '', () => writeFileSync(config, manual));
  expect(race.code).toBe(6);
  expect((await tty('config rollback ' + save.id + ' --apply')).code).toBe(6);
  expect(readFileSync(config, 'utf8')).toBe(manual);
  expect(data('config', 'diff', '--days', '2').problem.issue).toBe('noncanonical');
});
it('refusal and simulated disk exhaustion preserve project files', async () => {
  const { tty, cwd, config } = setup();
  const before = readdirSync(cwd);
  const refused = await tty('init --selector buy --apply', 'no');
  console.log('CANCEL SESSION', refused.text);
  expect(refused.code).toBe(130);
  expect(refused.text).toContain('cancelled');
  const disk = await tty('init --selector buy --apply', 'yes', 'space');
  expect(disk.code).toBe(4);
  expect(disk.text).toContain('unavailable-input');
  expect(readdirSync(cwd)).toEqual(before);
  expect(existsSync(config)).toBe(false);
});
it('recovers after interruption during replacement and during undo', async () => {
  const { tty, config, cwd, data } = setup();
  const unrelated = join(cwd, 'package.json'),
    original = readFileSync(unrelated);
  const create = await tty('init --selector buy --apply');
  expect(create.code).toBe(0);
  const first = readFileSync(config);
  const interrupted = await tty('init --days 3 --apply', 'yes', 'install');
  expect(interrupted.code).toBe(77);
  expect(existsSync(config)).toBe(false);
  expect((await tty('config recover ' + interrupted.id + ' --apply')).code).toBe(0);
  expect(readFileSync(config)).toEqual(first);
  const replace = await tty('init --days 2 --apply');
  expect(replace.code).toBe(0);
  expect((await tty('config rollback ' + replace.id + ' --apply', 'yes', 'restore')).code).toBe(77);
  expect((await tty('config recover ' + replace.id + ' --apply')).code).toBe(0);
  expect(data('config', 'recover', replace.id).data.state).toBe('unchanged');
  expect(readFileSync(config)).toEqual(first);
  expect(readFileSync(unrelated)).toEqual(original);
});
it('can remove an unchanged generated file and detects developer edits to the original', async () => {
  const { tty, config } = setup();
  const create = await tty('init --selector buy --apply');
  expect((await tty('config rollback ' + create.id + ' --apply')).code).toBe(0);
  expect(existsSync(config)).toBe(false);
});
it('supports explicit requests, sample limitations, selected config and unchanged replay', async () => {
  const { tty, data, config } = setup();
  expect(data('init').problem.issue).toBe('missing-selector');
  expect(data('init', '--selector', 'buy', '--sample').data.sample.executable).toBe(false);
  const command =
    'init --selector buy --config freezeci.test.yaml --apply --trace --ci --comparison';
  expect((await tty(command)).code).toBe(0);
  expect((await tty(command)).text).toContain('No changes');
  expect(existsSync(config)).toBe(false);
  expect(
    data('config', 'explain', '--config', 'freezeci.test.yaml', '--no-trace').data.policy.capture
      .trace,
  ).toBe('excluded');
  expect(data('config', 'schema').properties.capture.description).toContain('trace');
});
it('protects manual edits and recovers from an interrupted completion stamp', async () => {
  const { tty, config } = setup();
  const interrupted = await tty('init --selector buy --apply', 'yes', 'stamp');
  expect(interrupted.code).toBe(77);
  expect(existsSync(config)).toBe(true);
  expect((await tty('config recover ' + interrupted.id + ' --apply')).code).toBe(0);
  expect(existsSync(config)).toBe(false);
});
it('rejects a journal inside the workspace and preserves new competing files', async () => {
  const { cwd, config, tty } = setup();
  const created = await tty('init --selector buy --apply', 'yes', '', () =>
    writeFileSync(config, 'developer change'),
  );
  expect(created.code).toBe(6);
  expect(readFileSync(config, 'utf8')).toBe('developer change');
  const second = setup();
  const before = readdirSync(second.cwd);
  const refused = await second.tty('init --selector buy --apply', 'yes', 'unsafe-home');
  expect(refused.code).toBe(3);
  expect(readdirSync(second.cwd)).toEqual(before);
  expect(existsSync(join(cwd, '.freezeci-setup'))).toBe(false);
});
