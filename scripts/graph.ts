import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { inspectShell, checkGenerator } from './m18/edges.ts';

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
// Install HeroUI's peers without allowing the shell to import them directly.
const uiPeers = {
  '@internationalized/date': '3.12.4',
  'react-aria': '3.54.0',
  'react-aria-components': '1.23.0',
};
const edges: Record<string, string[]> = {
  contracts: ['zod'],
  'local-api': ['@freezeci/contracts', '@freezeci/local', 'express'],
  'local-ui': [
    '@freezeci/contracts',
    '@heroui/react',
    '@heroui/styles',
    'geist',
    'next',
    'openapi-fetch',
    'react',
    'react-dom',
    'react-resizable-panels',
  ],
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
    return ['local-ui', 'local', 'local-api'].includes(owner);
  if (specifier === '@freezeci/contracts/m0') return owner === 'config';
  if (specifier === '@freezeci/contracts/v1')
    return ['storage-local', 'config', 'trust', 'core', 'local', 'runtime', 'cli', 'sdk'].includes(
      owner,
    );
  if (specifier === '@freezeci/contracts') return false;
  return (edges[owner] ?? []).includes(specifier);
}
const read = (file: string) => readFileSync(file, 'utf8');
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
            file === join('developer', 'presentation.ts') &&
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
    if (name === 'local-ui') {
      exact(Object.keys(p.dependencies), [...edges[name]!, ...Object.keys(uiPeers)]);
      for (const [pkg, pin] of Object.entries({
        ...uiPeers,
        'openapi-fetch': '0.17.0',
        '@heroui/react': '3.2.9',
        '@heroui/styles': '3.2.9',
        react: '19.3.1',
        'react-dom': '19.3.1',
      })) {
        if (p.dependencies[pkg] !== pin) throw new Error('Unexpected UI pin for ' + pkg);
      }
    } else if (name === 'local-api') {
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
      'local-ui': [
        '@tailwindcss/postcss',
        '@types/node',
        '@types/react',
        '@types/react-dom',
        'postcss',
        'tailwindcss',
        'typescript',
      ],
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
    if (name === 'local-ui') inspectShell(folder, files);
    else if (!['engine', 'checkout'].includes(name)) inspectSource(folder, name, files);
  }
  exact([...packages.keys()], Object.keys(edges));
  packages.get('cli')!.push('local-api');
  acyclic(packages);
  acyclic(files);
}
