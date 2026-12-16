// Build the disposable client from its own installation and the sealed browser files.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const app = 'apps/local-ui';
const controls = 'packages/ui';
const contract = 'packages/contracts/dist';
const read = (file: string) => readFileSync(file, 'utf8');
const create = (file: string, body: string) =>
  writeFileSync(file, body, { flag: 'wx', mode: 0o600 });

function copyOnly(file: string, change: (original: string) => string) {
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(file) === file);
  const source = read(file);
  const changed = change(source);
  assert.notEqual(changed, source);
  writeFileSync(file, changed);
}

function once(source: string, before: string, after: string) {
  assert.equal(source.split(before).length, 2);
  return source.replace(before, () => after);
}

// Retain the ordinary client exclusions. Capture physical resources before module
// concatenation and distinguish App Router entries from Next's internal error pages.
const observer = `
      config.plugins.push({
        apply(compiler) {
          compiler.hooks.thisCompilation.tap('ClientInventory', (compilation) => {
            compilation.hooks.afterOptimizeChunks.tap('ClientInventory', () => {
              const initial = new Set();
              const groups = new Set();
              const reachable = new Set();
              for (const name of ['main-app','app/page','app/pair/page']) {
                const entry = compilation.entrypoints.get(name);
                if (!entry) throw new Error('Missing application entry');
                groups.add(entry);
                for (const chunk of entry.chunks)
                  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk))
                    initial.add(module);
              }
              for (const group of groups) {
                for (const child of group.getChildren()) groups.add(child);
                for (const chunk of group.chunks)
                  for (const module of compilation.chunkGraph.getChunkModulesIterable(chunk))
                    reachable.add(module);
              }
              const files = [];
              for (const module of compilation.modules) {
                const path = module.resource?.split(/[?#]/, 1)[0];
                if (path?.startsWith('/')) files.push([path, initial.has(module), reachable.has(module)]);
              }
              writeFileSync('.next/client.json', JSON.stringify(files), { flag: 'wx' });
            });
          });
        },
      });`;

const consumer = `import type { paths } from '@freezeci/contracts/protocol';
import { versionLimit } from '@freezeci/contracts/limit';
import {
  descriptor,
  encode,
  negotiate,
  parse,
  type Shape,
  type Wire,
} from '@freezeci/contracts/descriptor';

const route: keyof paths = '/local/v1/version';
const shape: Shape = descriptor.schemas.Version;
const version: Wire['Version'] = {
  schema: 'freezeci.local-web.version/1',
  build: descriptor.build,
  challenge: 'a'.repeat(64),
};
const bytes = encode('Version', version, versionLimit);
if (
  !route ||
  !shape ||
  !negotiate(bytes) ||
  parse('Version', bytes, versionLimit).challenge !== version.challenge ||
  negotiate(new TextEncoder().encode('{"challenge":"a",' + JSON.stringify(version).slice(1)))
)
  throw new Error('Generated browser contract mismatch');
`;

export function prepareClient(ui: string, revision: string) {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.match(ui, /^\/tmp\/freezeci-182-\d+\//);
  assert.equal(realpathSync(ui), ui);
  const cwd = join(ui, app);
  assert(!existsSync(join(cwd, 'dist')) && !existsSync(join(ui, 'node_modules')));
  const rewrites: Record<string, string[]> = {
    'app/page.tsx': ['limit'],
    'src/session.ts': ['descriptor'],
    'src/client.ts': ['protocol', 'descriptor'],
    'src/events.ts': ['descriptor'],
    'src/foundation.ts': ['descriptor'],
    'src/paired.tsx': ['descriptor', 'button'],
    'src/compatibility.tsx': ['button'],
  };
  for (const [file, names] of Object.entries(rewrites)) {
    copyOnly(join(cwd, file), (source) => {
      for (const name of names)
        source =
          name === 'button'
            ? once(source, "from '@heroui/react/button';", "from '@freezeci/ui';")
            : once(
                source,
                "from '../dist/" + name + ".js';",
                "from '@freezeci/contracts/" + name + "';",
              );
      return source;
    });
  }
  copyOnly(join(cwd, 'tsconfig.json'), (body) => {
    const config = JSON.parse(body);
    assert.deepEqual(config.references, [{ path: '../../packages/contracts' }]);
    delete config.references;
    const index = config.include.indexOf('dist/*.d.ts');
    assert(index >= 0);
    config.include[index] = '../../packages/ui/index.ts';
    config.compilerOptions.rootDir = '../..';
    return JSON.stringify(config);
  });
  copyOnly(join(cwd, 'next.config.mjs'), (body) => {
    const anchor = 'config.devtool = false;';
    assert(body.includes("compilation.hooks.finishModules.tap('FreezeCIClosure'"));
    return (
      "import { writeFileSync } from 'node:fs';\n" +
      once(body, anchor, anchor + observer) +
      "\nconfig.transpilePackages = ['@freezeci/ui', '@freezeci/contracts'];\n" +
      'config.generateBuildId = async () => ' +
      JSON.stringify(revision) +
      ';\n'
    );
  });
  create(join(ui, controls, 'index.ts'), "export { Button } from '@heroui/react/button';\n");
  create(
    join(ui, controls, 'tsconfig.json'),
    JSON.stringify({
      extends: '../../tsconfig.base.json',
      compilerOptions: {
        lib: ['esnext', 'dom', 'dom.iterable'],
        types: ['react', 'react-dom'],
        module: 'esnext',
        moduleResolution: 'bundler',
        noEmit: true,
      },
      files: ['index.ts'],
    }),
  );
  const check = join(cwd, 'check');
  mkdirSync(check);
  create(join(check, 'verify.ts'), consumer);
  create(
    join(check, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        skipLibCheck: false,
        types: [],
        target: 'ES2023',
        module: 'NodeNext',
        noEmitOnError: true,
      },
      files: ['verify.ts'],
    }),
  );
}

function installation(ui: string) {
  const cwd = join(ui, app);
  const fromApp = createRequire(join(cwd, 'package.json'));
  const fromControls = createRequire(join(ui, controls, 'package.json'));
  const store = join(ui, 'node_modules/.pnpm') + '/';
  const installed = (path: string) => {
    const physical = realpathSync(path);
    assert(physical.startsWith(store));
    return physical;
  };
  assert.equal(fromApp.resolve('@freezeci/ui'), join(ui, controls, 'index.ts'));
  for (const name of ['limit', 'descriptor'])
    assert.equal(fromApp.resolve('@freezeci/contracts/' + name), join(ui, contract, name + '.js'));
  assert.throws(() => fromApp.resolve('@freezeci/contracts/protocol'), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  });
  const hero = '@heroui/react/button';
  assert.equal(fromControls.resolve(hero), installed(fromApp.resolve(hero)));
  const react = installed(fromApp.resolve('react'));
  const dom = installed(fromApp.resolve('react-dom'));
  assert.equal(createRequire(dom).resolve('react'), react);
  for (const peer of [
    fromControls,
    createRequire(fromControls.resolve(hero)),
    ...['next', 'react-aria', 'react-aria-components', 'react-resizable-panels'].map((name) =>
      createRequire(installed(join(cwd, 'node_modules', name, 'package.json'))),
    ),
  ]) {
    assert.equal(peer.resolve('react'), react);
    assert.equal(peer.resolve('react-dom'), dom);
  }
  return {
    next: installed(fromApp.resolve('next/dist/bin/next')),
    tool: (bin: string) => installed(join(ui, 'node_modules', bin)),
  };
}

function inventory(ui: string) {
  const receipt = join(ui, app, '.next/client.json');
  const stat = lstatSync(receipt);
  assert(stat.isFile() && stat.size < 8 * 1024 * 1024 && realpathSync(receipt) === receipt);
  const all = new Set<string>();
  const initial = new Set<string>();
  const reachable = new Set<string>();
  const generated = [
    'descriptor.js',
    'limit.js',
    'wire/local-web/v1/codec.js',
    'wire/v1/json.js',
    'wire/v1/errors.js',
  ].map((file) => join(ui, contract, file));
  const entry = join(ui, controls, 'index.ts');
  for (const [raw, included, used] of JSON.parse(read(receipt))) {
    if (!/\.[cm]?[jt]sx?$/.test(raw)) continue;
    const path = realpathSync(raw);
    assert(
      path.startsWith(join(ui, 'node_modules/.pnpm') + '/') ||
        path.startsWith(join(ui, app, 'app') + '/') ||
        path.startsWith(join(ui, app, 'src') + '/') ||
        path === entry ||
        generated.includes(path),
    );
    all.add(path);
    if (included) initial.add(path);
    if (used) reachable.add(path);
  }
  assert(all.has(entry));
  for (const path of generated) assert(initial.has(path));
  const files = [...reachable];
  assert(files.some((path) => path === join(ui, app, 'src/detail.tsx')));
  assert(files.some((path) => /\/@heroui\/react\/.*\/button[./]/.test(path)));
  for (const runtime of ['react', 'react-dom']) {
    const marker = '/' + runtime + '/cjs/';
    const roots = new Set(
      files.filter((path) => path.includes(marker)).map((path) => path.split(marker)[0]),
    );
    assert.equal(roots.size, 1);
  }
  console.log('M183 split client', all.size, initial.size, reachable.size);
}

export function buildClient(
  ui: string,
  run: (cwd: string, cmd: string, args: string[], env?: NodeJS.ProcessEnv) => void,
): void {
  const cwd = join(ui, app);
  const { tool, next } = installation(ui);
  const sources = [app + '/app', app + '/src', controls + '/index.ts'];
  // Imports have changed length in these disposable copies only.
  run(ui, process.execPath, [tool('prettier/bin/prettier.cjs'), '--write', ...sources]);
  run(ui, process.execPath, [tool('prettier/bin/prettier.cjs'), '--check', ...sources]);
  run(ui, process.execPath, [tool('eslint/bin/eslint.js'), '--max-warnings=0', ...sources]);
  const tsc = tool('typescript/bin/tsc');
  run(ui, process.execPath, [tsc, '-p', app + '/check']);
  run(cwd, process.execPath, ['check/verify.js']);
  assert(!existsSync(join(cwd, '.next')) && !existsSync(join(cwd, 'out')));
  for (const project of [controls, app])
    run(ui, process.execPath, [tsc, '-p', project, '--noEmit']);
  const config = join(cwd, 'tsconfig.json');
  const original = read(config);
  const home = mkdtempSync(join(ui, '.next-home-'));
  try {
    run(cwd, process.execPath, [next, 'build', '--webpack'], {
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      HOME: home,
      TMPDIR: home,
      XDG_CACHE_HOME: join(home, 'cache'),
      CI: 'true',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_UNUSED_CANARY: 'FREEZECI_PRIVATE_CANARY',
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(read(config), original);
  for (const file of ['index.html', 'pair/index.html'])
    assert(lstatSync(join(cwd, 'out', file)).isFile());
  inventory(ui);
}
