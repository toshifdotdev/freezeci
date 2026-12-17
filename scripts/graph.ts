import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { parse } from 'yaml';
import { browserAllows, inspectShell, checkGenerator } from './m18/edges.ts';

export function acyclic(graph: Map<string, string[]>) {
  const done = new Set<string>(),
    active = new Set<string>();
  function visit(name: string) {
    if (active.has(name)) throw new Error('Dependency cycle at ' + name);
    if (done.has(name)) return;
    active.add(name);
    for (const next of graph.get(name) ?? []) visit(next);
    active.delete(name);
    done.add(name);
  }
  for (const name of graph.keys()) visit(name);
}
// Only producer projects participate in the root TypeScript reference graph.
const edges: Record<string, string[]> = {
  contracts: ['zod'],
  'local-api': ['@freezeci/contracts', '@freezeci/local', 'express'],
  'storage-local': [
    '@freezeci/config',
    '@freezeci/contracts',
    '@freezeci/core',
    '@freezeci/trust',
    'zod',
  ],
  config: ['@freezeci/contracts', 'yaml', 'zod'],
  trust: ['@freezeci/contracts', 'zod'],
  core: ['@freezeci/contracts'],
  runtime: ['@freezeci/contracts', '@freezeci/core'],
  local: [
    '@freezeci/storage-local',
    '@freezeci/config',
    '@freezeci/trust',
    '@freezeci/contracts',
    '@freezeci/core',
    '@freezeci/runtime',
  ],
  sdk: ['@freezeci/contracts', '@freezeci/local'],
  cli: ['@freezeci/local', '@freezeci/contracts'],
  engine: ['@freezeci/contracts', 'fflate', 'tar-stream', 'yaml', 'yauzl', 'zod'],
  reservation: ['express', 'pg', 'zod'],
  checkout: ['express', 'pg', 'zod'],
};
function exact(actual: string[], expected: string[]) {
  if ([...actual].sort().join('|') !== [...expected].sort().join('|'))
    throw new Error('Unexpected dependency set: ' + actual.join(','));
}
export function allowed(owner: string, specifier: string) {
  if (owner === 'local-ui' || owner === 'ui') return browserAllows(owner, specifier);
  if (specifier === '@freezeci/local/dashboard') return owner === 'local-api' || owner === 'cli';
  if (owner === 'local-api' && specifier === '@freezeci/local') return false;
  if (isBuiltin(specifier))
    return (
      ['runtime', 'local', 'local-api', 'cli', 'node', 'storage-local'].includes(owner) &&
      specifier.startsWith('node:')
    );
  if (
    specifier === '@freezeci/contracts/local-web/v1' ||
    specifier === '@freezeci/contracts/local-web/v1/protected' ||
    specifier === '@freezeci/contracts/local-web/v1/codec'
  )
    return ['local', 'local-api'].includes(owner);
  if (specifier === '@freezeci/contracts/m0') return owner === 'config';
  if (specifier === '@freezeci/contracts/v1')
    return ['storage-local', 'config', 'trust', 'core', 'local', 'runtime', 'cli', 'sdk'].includes(
      owner,
    );
  if (specifier === '@freezeci/contracts') return false;
  return (edges[owner] ?? []).includes(specifier);
}
const read = (file: string) => readFileSync(file, 'utf8');

// The two contracts packages share a name. Keep their manifests and their
// resolution roots separate, including declaration-only edges.
function verifyFrontend() {
  const workspace = (path: string) =>
    parse(read(join(path, 'pnpm-workspace.yaml')), { maxAliasCount: 0 });
  assert.deepEqual(workspace('.').packages, [
    'apps/*',
    'packages/*',
    'examples/*',
    'tools/schema',
    '!frontend/**',
  ]);
  assert.deepEqual(workspace('frontend').packages, ['apps/*', 'packages/*']);
  exact(readdirSync('frontend/apps'), ['local-ui']);
  exact(readdirSync('frontend/packages'), ['contracts', 'ui']);
  const manifest = (dir: string) => {
    const path = resolve('frontend', dir, 'package.json');
    assert.equal(realpathSync(path), path);
    return JSON.parse(read(path));
  };
  const base = { private: true, type: 'module' };
  const root = JSON.parse(read('package.json'));
  const tools = [
    '@playwright/test',
    'axe-core',
    'vitest',
    'vite',
    'fast-check',
    '@types/node',
    'esbuild',
    '@eslint/js',
    'eslint',
    'typescript-eslint',
    'prettier',
    'typescript',
  ];
  assert.deepEqual(manifest('.'), {
    ...base,
    name: '@freezeci/frontend',
    version: root.version,
    packageManager: root.packageManager,
    engines: root.engines,
    scripts: {
      typecheck: 'tsc -p packages/ui --noEmit && tsc -p apps/local-ui --noEmit',
      lint: 'eslint . --max-warnings=0',
    },
    devDependencies: Object.fromEntries(tools.map((name) => [name, root.devDependencies[name]])),
  });
  assert.deepEqual(manifest('packages/contracts'), {
    ...base,
    name: '@freezeci/contracts',
    version: JSON.parse(read('packages/contracts/package.json')).version,
    exports: {
      './descriptor': { types: './dist/descriptor.d.ts', default: './dist/descriptor.js' },
      './limit': { types: './dist/limit.d.ts', default: './dist/limit.js' },
      './protocol': { types: './dist/protocol.d.ts' },
    },
  });
  // Installation includes HeroUI's peers, direct source imports do not.
  const shared = {
    '@heroui/react': '3.2.9',
    '@heroui/styles': '3.2.9',
    '@internationalized/date': '3.12.4',
    'react-aria': '3.54.0',
    'react-aria-components': '1.23.0',
    react: '19.3.1',
    'react-dom': '19.3.1',
  };
  const dev = {
    tailwindcss: '4.3.5',
    '@types/react': '19.2.14',
    '@types/react-dom': '19.2.3',
  };
  assert.deepEqual(manifest('packages/ui'), {
    ...base,
    name: '@freezeci/ui',
    version: '0.0.0',
    exports: { '.': './index.ts' },
    dependencies: { ...shared, 'lucide-react': '1.92.0', motion: '15.0.3' },
    devDependencies: dev,
  });
  assert.deepEqual(manifest('apps/local-ui'), {
    ...base,
    name: '@freezeci/local-ui',
    version: '0.1.0-m1.8.1',
    dependencies: {
      ...shared,
      '@freezeci/contracts': 'workspace:*',
      '@freezeci/ui': 'workspace:*',
      '@tanstack/react-query': '5.108.7',
      'react-hook-form': '7.93.0',
      zustand: '5.1.0',
      geist: '1.9.2',
      next: '16.5.1',
      'openapi-fetch': '0.17.0',
      'react-resizable-panels': '4.27.3',
    },
    devDependencies: {
      ...dev,
      '@testing-library/dom': '10.4.2',
      '@testing-library/react': '16.3.3',
      '@testing-library/user-event': '14.6.15',
      '@tailwindcss/postcss': '4.3.5',
      '@types/node': '22.20.8',
      postcss: '8.5.35',
      typescript: '6.0.3',
    },
  });
  const files = new Map<string, string[]>();
  inspectShell('frontend/apps/local-ui', files);
  acyclic(files);
}

function inspectSource(folder: string, name: string, graph: Map<string, string[]>) {
  const root = resolve(folder, 'src');
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || (name === 'cli' && file === 'index.ts')) continue;
    const path = join(root, file);
    const owner = name === 'contracts' && file === 'node.ts' ? 'node' : name;
    const imports: string[] = [];
    graph.set(path, imports);
    const companion = name === 'cli' && file === 'companion.ts';
    let factories = 0;
    function check(spec: string) {
      if (spec === 'node:vm' && !companion) throw Error('Unexpected code compiler');
      if (
        name === 'contracts' &&
        file.startsWith('local-web' + sep) &&
        spec !== 'zod' &&
        !(file === join('local-web', 'v1', 'protected.ts') && spec === './index.js') &&
        spec !== '../../v1/json.js'
      )
        throw new Error('Unexpected web schema import');
      if (!spec.startsWith('.')) {
        if (
          !(
            owner === 'storage-local' &&
            [join('developer', 'presentation.ts'), join('developer', 'organization.ts')].includes(
              file,
            ) &&
            spec === '@freezeci/contracts/local-web/v1/protected'
          ) &&
          !allowed(owner, spec)
        )
          throw new Error('Blocked import ' + spec + ' in ' + file);
        return;
      }
      const target = resolve(dirname(path), spec.replace(/\.js$/, '.ts'));
      const local = relative(root, target).split(sep).join('/');
      if (
        !spec.endsWith('.js') ||
        !target.startsWith(root + sep) ||
        (file.startsWith('v1' + sep) && !local.startsWith('v1/')) ||
        (name === 'cli' && local === 'index.ts')
      )
        throw new Error('Escaped module boundary: ' + file);
      imports.push(target);
    }
    const ast = ts.createSourceFile(file, read(path), ts.ScriptTarget.Latest, true);
    function walk(node: ts.Node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (
          name === 'local-api' &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text === '@freezeci/local/dashboard' &&
          (!ts.isImportDeclaration(node) || !node.importClause?.isTypeOnly)
        )
          throw Error('Companion may depend only on the injected dashboard port');
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
          check(node.moduleSpecifier.text);
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        check(node.argument.literal.text);
      else if (ts.isCallExpression(node) && node.expression.getText(ast) === 'compileFunction') {
        const source = ast.getFullText();
        const digest = source.indexOf("insist(hash.digest('hex') === anchor);");
        if (
          !companion ||
          digest < 0 ||
          digest >= node.getStart(ast) ||
          node.arguments.length !== 3 ||
          node.arguments[0]!.getText(ast) !==
            "input[2]!.toString('utf8') + '\\nreturn freezeHost;'" ||
          node.arguments[1]!.getText(ast) !== "['require']" ||
          node.arguments[2]!.getText(ast) !== "{ filename: 'freezeci-host.mjs' }"
        )
          throw Error('Only the verified in-memory companion may be compiled');
        factories++;
      } else if (
        ts.isImportEqualsDeclaration(node) ||
        (ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            node.expression.getText(ast) === 'require'))
      )
        throw new Error('Dynamic dependency in ' + file);
      ts.forEachChild(node, walk);
    }
    walk(ast);
    if (companion && factories !== 1) throw Error('Unexpected companion loader');
  }
}
export function verifyGraph() {
  checkGenerator();
  const packages = new Map<string, string[]>(),
    files = new Map<string, string[]>();
  const folders = ['apps', 'packages', 'examples'].flatMap((base) =>
    readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(base, d.name)),
  );
  if (folders.includes(join('apps', 'local-ui')))
    throw Error(
      'Retired apps/local-ui directory detected. Use a clean checkout or review its contents before migration.',
    );
  const config = (file: string) => JSON.parse(read(file)) as { references?: { path: string }[] };
  const references = (file: string) =>
    (config(file).references ?? []).map((r) => resolve(dirname(file), r.path));
  exact(
    references('tsconfig.json'),
    folders.map((f) => resolve(f)),
  );
  for (const folder of folders) {
    const p = JSON.parse(read(join(folder, 'package.json'))) as {
      name: string;
      private: boolean;
      dependencies: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: unknown;
      peerDependencies?: unknown;
      peerDependenciesMeta?: unknown;
      version: string;
    };
    const name = p.name.replace(/^@freezeci\//, '');
    if (
      !Object.hasOwn(edges, name) ||
      !p.private ||
      p.name !== '@freezeci/' + name ||
      packages.has(name) ||
      JSON.stringify(p.peerDependencies) !==
        JSON.stringify(name === 'cli' ? { '@freezeci/local-api': '0.1.0-m1.8.2' } : undefined) ||
      JSON.stringify(p.peerDependenciesMeta) !==
        JSON.stringify(
          name === 'cli' ? { '@freezeci/local-api': { optional: true } } : undefined,
        ) ||
      p.optionalDependencies
    )
      throw new Error('Unapproved package ' + name);
    if (name === 'local-api') {
      if (
        p.dependencies !== undefined ||
        p.version !== '0.1.0-m1.8.2' ||
        p.devDependencies?.express !== '5.3.0' ||
        p.devDependencies['@types/express'] !== '5.0.6'
      )
        throw new Error('Unexpected companion closure');
    } else exact(Object.keys(p.dependencies), edges[name]!);
    const dev: Record<string, string[]> = {
      'local-api': [...edges['local-api']!, '@types/express'],
      engine: ['@types/tar-stream', '@types/yauzl'],
      reservation: ['@types/express', '@types/pg', 'esbuild'],
      checkout: ['@types/express', '@types/pg', 'esbuild'],
      cli: ['@freezeci/engine', 'commander', 'zod'],
    };
    exact(Object.keys(p.devDependencies ?? {}), dev[name] ?? []);
    const deps = { ...p.dependencies, ...p.devDependencies };
    const children = Object.keys(deps).filter((d) => d.startsWith('@freezeci/'));
    for (const key of Object.keys(deps)) {
      if (
        children.includes(key) ? deps[key] !== 'workspace:*' : !/^\d+\.\d+\.\d+$/.test(deps[key]!)
      )
        throw new Error('Unexpected dependency source');
    }
    packages.set(
      name,
      children.map((d) => d.split('/')[1]!),
    );
    exact(
      references(join(folder, 'tsconfig.json')),
      children.map((d) => resolve('packages', d.split('/')[1]!)),
    );
    if (!['engine', 'checkout'].includes(name)) inspectSource(folder, name, files);
  }
  exact([...packages.keys()], Object.keys(edges));
  packages.get('cli')!.push('local-api');
  acyclic(packages);
  acyclic(files);
  verifyFrontend();
}
