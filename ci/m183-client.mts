// Inspect actual installed and bundled modules, including lazy App Router chunks.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const app = 'apps/local-ui';
const controls = 'packages/ui';
const contract = 'packages/contracts/dist';
const read = (file: string) => readFileSync(file, 'utf8');
const create = (file: string, body: string) =>
  writeFileSync(file, body, { flag: 'wx', mode: 0o600 });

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

export function inventory(ui: string) {
  installation(ui);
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
        path === join(ui, controls, 'src/primitives.tsx') ||
        generated.includes(path),
    );
    assert(!/\/(?:@testing-library|msw|is-node-process)\//.test(path));
    all.add(path);
    if (included) initial.add(path);
    if (used) reachable.add(path);
  }
  assert(all.has(entry));
  assert(all.has(join(ui, controls, 'src/primitives.tsx')));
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
  console.log('M183 nested client', all.size, initial.size, reachable.size);
}

export function probe(ui: string) {
  const { tool } = installation(ui);
  const cwd = join(ui, app, 'check');
  mkdirSync(cwd, { mode: 0o700 });
  try {
    create(join(cwd, 'verify.ts'), consumer);
    create(
      join(cwd, 'tsconfig.json'),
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
    const options = { cwd, timeout: 30000, stdio: 'inherit' as const };
    execFileSync(process.execPath, [tool('typescript/bin/tsc'), '-p', '.'], options);
    execFileSync(process.execPath, ['verify.js'], options);
  } finally {
    assert.equal(realpathSync(cwd), cwd);
    rmSync(cwd, { recursive: true });
  }
}
