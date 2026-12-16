// Join two disposable builds only at the generated contract and static export.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function file(path: string) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path);
  const data = readFileSync(path);
  assert.equal(data.length, stat.size);
  return data;
}
const write = (path: string, data: Buffer | string) =>
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 });

function tree(source: string, target: string, copy: boolean) {
  assert(lstatSync(source).isDirectory() && realpathSync(source) === source);
  if (copy) {
    assert.equal(realpathSync(dirname(target)), dirname(target));
    mkdirSync(target, { mode: 0o700 });
  }
  assert(lstatSync(target).isDirectory() && realpathSync(target) === target);
  const names = readdirSync(source).sort();
  if (!copy) assert.deepEqual(names, readdirSync(target).sort());
  for (const name of names) {
    const from = join(source, name);
    const to = join(target, name);
    if (lstatSync(from).isDirectory()) tree(from, to, copy);
    else if (copy) write(to, file(from));
    else assert(file(from).equals(file(to)));
  }
}

// Keep the original host checks, tar inventory and CLI pinning. Resolve only
// direct client notices in the frontend install and extend the pinned header.
function adapt(original: string, ui: string) {
  let text = original;
  function edit(before: string, after: string) {
    const parts = text.split(before);
    assert.equal(parts.length, 2);
    text = parts.join(after);
  }
  edit(
    "const client = resolve('apps/local-ui');",
    [
      'const ui = ' + JSON.stringify(ui) + ';',
      "const client = join(ui, 'apps/local-ui');",
      "const uiBytes = readFileSync(join(ui, 'pnpm-lock.yaml'));",
      'const frontend = parse(uiBytes.toString());',
    ].join('\n'),
  );
  edit(
    "assert(lock.packages[name + '@' + version]?.resolution.integrity);",
    "assert(at.startsWith(join(ui, 'node_modules') + '/'));\n  assert(frontend.packages[name + '@' + version]?.resolution.integrity);",
  );
  const assets = "const assets = snapshot('apps/local-ui/out', identity, undefined, true);";
  const notices = 'const notices: string[] = [';
  edit(assets, '');
  edit(notices, assets + '\n' + notices);
  const lock = "    lock: sha(readFileSync('pnpm-lock.yaml')),";
  edit(
    lock,
    [
      lock,
      '    uiLock: sha(uiBytes),',
      "    contractManifest: sha(readFileSync(join(ui, 'packages/contracts/package.json'))),",
      '    assetManifest: assets.digest,',
    ].join('\n'),
  );
  return text;
}

async function load(source: string, dir: string) {
  const scope = join(dir, 'node_modules/@freezeci');
  const dist = join(scope, 'cli/dist');
  const api = join(scope, 'local-api');
  mkdirSync(dist, { recursive: true, mode: 0o700 });
  mkdirSync(api, { mode: 0o700 });
  write(join(scope, 'cli/package.json'), '{"type":"module"}');
  for (const name of ['anchor.js', 'companion.js'])
    write(join(dist, name), file(join(source, 'apps/cli/dist', name)));
  const pack = join(source, '.m18/freezeci-local-api-0.1.0-m1.8.2.tgz');
  assert(lstatSync(pack).isFile() && lstatSync(pack).nlink === 1 && realpathSync(pack) === pack);
  for (const name of ['NOTICES.txt', 'assets.json', 'host.mjs', 'package.json'])
    write(
      join(api, name),
      execFileSync('tar', ['-xOf', pack, 'package/' + name], {
        timeout: 15000,
        maxBuffer: 48 * 1048576,
      }),
    );
  const { installed } = await import(join(dist, 'companion.js'));
  const { anchor } = await import(join(dist, 'anchor.js'));
  assert.equal(typeof installed(), 'function');
  const header = JSON.parse(file(join(api, 'NOTICES.txt')).toString().split('\n')[0]!);
  return { installed, anchor, api, header };
}

export async function bindPair(
  core: string,
  ui: string,
  run: (cwd: string, cmd: string, args: string[], env?: NodeJS.ProcessEnv) => void,
): Promise<void> {
  const env = process.env;
  assert(env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_RUN_ATTEMPT === '1');
  assert(env.GITHUB_SHA === env.FREEZECI_APPROVED_SHA && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA!));
  assert(/^\d+$/.test(env.GITHUB_RUN_ID!));
  const root = '/tmp/freezeci-182-' + env.GITHUB_RUN_ID;
  assert.equal(file(join(root, '.owned')).toString(), env.GITHUB_SHA);
  assert.equal(tmpdir(), join(root, 'tmp'));
  for (const path of [core, ui, tmpdir()])
    assert(path.startsWith(root + '/') && realpathSync(path) === path && path !== process.cwd());
  assert.notEqual(core, ui);
  const { snapshot, sha } = await import(join(core, 'scripts/m18/assets.ts'));
  const { buildFor } = await import(join(core, 'scripts/m18/spec.ts'));
  const client = 'apps/local-ui';
  const contract = join(ui, 'packages/contracts');
  tree(join(core, client, 'dist'), join(contract, 'dist'), false);
  const out = join(core, client, 'out');
  tree(join(ui, client, 'out'), out, true);
  const compat = snapshot(out, buildFor(env.GITHUB_SHA));
  mkdirSync(join(core, '.m18'), { mode: 0o700 });
  write(join(core, '.m18/manifest.json'), JSON.stringify(compat.manifest));
  write(join(core, '.m18/digest'), compat.digest);

  const script = 'scripts/m182/pack.ts';
  const target = join(core, script);
  const original = file(target);
  assert(original.equals(file(join(process.cwd(), script))));
  const patched = adapt(original.toString(), ui);
  writeFileSync(target, patched);
  try {
    run(core, 'pnpm', ['m182:pack']);
  } finally {
    assert.equal(file(target).toString(), patched);
    writeFileSync(target, original);
  }

  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  const identity = lstatSync(dir);
  assert(identity.uid === process.getuid!() && (identity.mode & 0o777) === 0o700);
  try {
    const control = await load(process.cwd(), join(dir, 'control'));
    const split = await load(core, join(dir, 'split'));
    assert.notEqual(control.anchor, split.anchor);
    assert.equal(control.header.build.revision, env.GITHUB_SHA);
    assert.deepEqual(split.header, {
      ...control.header,
      lock: sha(file(join(core, 'pnpm-lock.yaml'))),
      uiLock: sha(file(join(ui, 'pnpm-lock.yaml'))),
      contractManifest: sha(file(join(contract, 'package.json'))),
      assetManifest: snapshot(join(ui, client, 'out'), control.header.build, undefined, true)
        .digest,
    });

    // Only the two authenticated directories change places. Both loaders
    // and anchors stay in their original, already accepted installations.
    const stage = join(dir, 'swap');
    renameSync(control.api, stage);
    renameSync(split.api, control.api);
    renameSync(stage, split.api);
    for (const pair of [control, split])
      assert.throws(() => pair.installed(), { message: 'Companion unavailable' });
  } finally {
    const after = lstatSync(dir);
    assert(after.isDirectory() && realpathSync(dir) === dir);
    assert(after.dev === identity.dev && after.ino === identity.ino);
    rmSync(dir, { recursive: true });
    assert(!existsSync(dir));
  }
  console.log('M183 split pairs 2 2');
}
