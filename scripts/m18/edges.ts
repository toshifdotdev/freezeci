import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const descriptor = '@freezeci/contracts/descriptor';
const protocol = '@freezeci/contracts/protocol';
const limit = '@freezeci/contracts/limit';
const controls = '@freezeci/ui';
const button = '@heroui/react/button';

// The probe and the paired route have separate static hosts. New routes, lazy modules or integration
// points require an explicit inventory change and an impact review.
const edges = new Map<string, string[]>([
  ['app/layout.tsx', ['react', 'geist/font/sans', 'geist/font/mono', './shell.css']],
  ['app/page.tsx', ['../src/compatibility', limit]],
  ['src/assets.d.ts', []],
  ['app/pair/page.tsx', ['../../src/paired']],
  [
    'src/paired.tsx',
    [
      'react',
      controls,
      descriptor,
      './client',
      './session',
      './dashboard',
      './welcome',
      './runner',
      './database',
    ],
  ],
  ['src/configuration.tsx', ['react', controls, descriptor, './session', './client']],
  [
    'src/welcome.tsx',
    ['react', controls, descriptor, './client', './session', './configuration', './exchange'],
  ],
  [
    'src/dashboard.tsx',
    [
      'react',
      descriptor,
      controls,
      '@tanstack/react-query',
      'react-hook-form',
      'zustand',
      './appearance',
      './diagnostics',
      './settings',
      './storage',
      './workbench',
      './environments',
      './investigations',
      './controls',
      './foundation',
      './session',
    ],
  ],
  [
    'src/investigations.tsx',
    ['react', controls, descriptor, './attempts', './investigation', './client', './session'],
  ],
  [
    'src/investigation.tsx',
    [
      'react',
      controls,
      descriptor,
      './session',
      './attempts',
      './evidence',
      './foundation',
      './exchange',
    ],
  ],
  ['src/exchange.tsx', ['react', descriptor]],
  ['src/runner.tsx', ['react', controls, descriptor]],
  ['src/diagnostics.tsx', ['react', controls, descriptor, './session']],
  ['src/settings.tsx', ['react', descriptor, './session']],
  ['src/storage.tsx', ['react', controls, descriptor, './session', './client']],
  ['src/logs.tsx', ['react', descriptor]],
  ['src/query.ts', [descriptor]],
  ['src/database.tsx', ['react', controls, descriptor, './session', './query.ts']],
  [
    'src/workbench.tsx',
    [
      'react',
      controls,
      descriptor,
      'react-resizable-panels',
      './session',
      './database',
      './logs',
      './runner',
    ],
  ],
  ['src/environments.tsx', ['react', controls, descriptor, './session', './checkpoints']],
  ['src/checkpoints.tsx', ['react', controls, descriptor, './session']],
  ['src/evidence.tsx', ['react', controls, descriptor, './attempts']],
  ['src/attempts.tsx', ['react', controls, descriptor]],
  ['src/appearance.tsx', ['react', controls, descriptor]],
  ['src/controls.tsx', ['react', controls, './foundation']],
  ['src/session.ts', [descriptor, './client.ts', './events.ts', './foundation.ts']],
  ['src/foundation.ts', [descriptor, './client.ts']],
  ['src/events.ts', [descriptor]],
  ['src/client.ts', ['openapi-fetch', protocol, descriptor, './query.ts']],
  ['src/compatibility.tsx', ['react', controls, 'react-resizable-panels', './detail']],
  ['src/detail.tsx', ['react']],
]);

export function browserAllows(owner: 'local-ui' | 'ui', specifier: string) {
  if (owner === 'ui') return [button, 'react', 'lucide-react', 'motion'].includes(specifier);
  return !specifier.startsWith('.') && [...edges.values()].some((list) => list.includes(specifier));
}

export function inspectModule(file: string, source: string) {
  if (file === 'packages/ui/index.ts') {
    if (
      source.trim() !==
      "export { Button } from '" +
        button +
        "';\nexport { FilterBar, Glyph, Hierarchy, Notice, Stepper, usePaneMotion } from './src/primitives';\nexport { ProductMark, useDeviceMotionLimit } from './src/primitives';"
    )
      throw new Error('Unexpected control export');
    return [button, './src/primitives'];
  }
  const permitted =
    file === 'packages/ui/src/primitives.tsx'
      ? ['react', 'lucide-react', 'motion']
      : file === 'dev/gallery/page.tsx'
        ? ['react', controls]
        : edges.get(file);
  if (!permitted) throw new Error('Unreviewed browser module');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (
    ast.referencedFiles.length ||
    ast.typeReferenceDirectives.length ||
    ast.libReferenceDirectives.length ||
    /@jsxImportSource\b/.test(source)
  )
    throw new Error('Unexpected UI directive');
  const used = new Set<string>();
  let lazy = false;
  function check(value: ts.Node) {
    if (!ts.isStringLiteral(value) || !permitted!.includes(value.text))
      throw new Error('Unexpected UI dependency');
    used.add(value.text);
  }
  function walk(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        check(node.moduleSpecifier);
        if (ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text;
          const typeOnly = ts.isImportDeclaration(node) && node.importClause?.isTypeOnly;
          if (spec === './detail' && !typeOnly) throw new Error('Eager detail module');
          if (
            (spec === protocol ||
              (spec === descriptor &&
                [
                  'src/paired.tsx',
                  'src/welcome.tsx',
                  'src/dashboard.tsx',
                  'src/appearance.tsx',
                  'src/session.ts',
                ].includes(file))) &&
            !typeOnly
          )
            throw new Error('Expected type-only browser contract');
        }
      }
    } else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) throw new Error('Dynamic type');
      check(node.argument.literal);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0];
      if (
        node.arguments.length !== 1 ||
        !arg ||
        !ts.isStringLiteral(arg) ||
        arg.text !== './detail'
      )
        throw new Error('Unreviewed lazy module');
      lazy = true;
      check(arg);
    } else if (
      ts.isImportEqualsDeclaration(node) ||
      ts.isMetaProperty(node) ||
      (ts.isIdentifier(node) &&
        !(file === 'src/client.ts' && node.text === 'fetch') &&
        /^(require|process|Buffer|eval|Function|fetch|WebSocket|Worker|EventSource|XMLHttpRequest|localStorage|sessionStorage|dangerouslySetInnerHTML|innerHTML)$/.test(
          node.text,
        ))
    ) {
      throw new Error('Unexpected browser capability');
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  if (file === 'src/compatibility.tsx' && !lazy) throw new Error('Missing lazy import');
  assert.deepEqual([...used].sort(), [...permitted].sort());
  return [...used];
}

export function checkCss(source: string) {
  const directives = source.match(/@(?:import|source)\b[^;]*;/gi) ?? [];
  assert.deepEqual(directives, [
    "@import 'tailwindcss' source(none);",
    "@import '@heroui/styles';",
    "@source '../src';",
  ]);
  if (/url\s*\(|https?:|@plugin|@config|\\|\/\*/i.test(source))
    throw new Error('Unexpected stylesheet input');
}

function project(folder: string) {
  const config = JSON.parse(readFileSync(join(folder, 'tsconfig.json'), 'utf8'));
  assert.equal(config.extends, '../../tsconfig.base.json');
  const project = ts.parseJsonConfigFileContent(config, ts.sys, resolve(folder));
  const { options } = project;
  assert.equal(project.errors.length, 0);
  assert.equal(project.projectReferences, undefined);
  assert.equal(options.moduleResolution, ts.ModuleResolutionKind.Bundler);
  assert(options.noEmit && !options.paths && !options.baseUrl && !options.rootDirs);
  return project;
}

export function inspectShell(folder: string, graph: Map<string, string[]>) {
  const workspace = resolve(folder, '../..');
  const ui = join(workspace, 'packages/ui');
  const entry = join(ui, 'index.ts');
  const generated = join(workspace, 'packages/contracts/dist');
  const app = project(folder);
  assert.equal(app.options.rootDir, workspace);
  assert(app.fileNames.includes(entry));
  const primitives = join(ui, 'src/primitives.tsx');
  assert(app.fileNames.includes(primitives));
  assert.deepEqual(project(ui).fileNames, [entry, primitives]);
  assert(lstatSync(join(ui, 'src')).isDirectory() && lstatSync(primitives).isFile());
  assert.deepEqual(readdirSync(join(ui, 'src')), ['primitives.tsx']);
  assert.equal(realpathSync(primitives), primitives);
  assert.equal(
    ts.resolveModuleName('./src/primitives', entry, app.options, ts.sys).resolvedModule
      ?.resolvedFileName,
    primitives,
  );
  inspectModule('packages/ui/src/primitives.tsx', readFileSync(primitives, 'utf8'));
  graph.set(primitives, []);
  const knownUi = [
    'src',
    'index.ts',
    'package.json',
    'tsconfig.json',
    'tsconfig.tsbuildinfo',
    'node_modules',
  ];
  assert(readdirSync(ui).every((file) => knownUi.includes(file)));
  assert.equal(realpathSync(entry), entry);
  inspectModule('packages/ui/index.ts', readFileSync(entry, 'utf8'));
  graph.set(entry, [primitives]);

  // Check both resolvers at the consuming app. A root or stale local copy
  // must not satisfy the generated declarations or runtime imports.
  const fromApp = createRequire(resolve(folder, 'package.json'));
  assert.equal(fromApp.resolve(controls), entry);
  for (const name of ['descriptor', 'limit'])
    assert.equal(fromApp.resolve('@freezeci/contracts/' + name), join(generated, name + '.js'));
  for (const name of [protocol, '@freezeci/contracts', '@freezeci/contracts/local-web/v1'])
    assert.throws(() => fromApp.resolve(name), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const targets = new Map([
    [controls, entry],
    [protocol, join(generated, 'protocol.d.ts')],
    [descriptor, join(generated, 'descriptor.d.ts')],
    [limit, join(generated, 'limit.d.ts')],
  ]);
  const localFiles = new Set([...edges.keys()].map((file) => resolve(folder, file)));
  for (const sub of ['app', 'src']) {
    const root = join(folder, sub);
    assert(lstatSync(root).isDirectory());
    for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const file = sub + '/' + entry.replaceAll('\\', '/');
      const path = resolve(root, entry);
      if (file === 'app/pair') {
        assert(lstatSync(path).isDirectory());
        continue;
      }
      assert(lstatSync(path).isFile());
      const source = readFileSync(path, 'utf8');
      if (file === 'app/shell.css') {
        checkCss(source);
        continue;
      }
      const specs = inspectModule(file, source);
      const imports: string[] = [];
      for (const spec of specs) {
        const target = targets.get(spec);
        if (!target && (!spec.startsWith('.') || spec.endsWith('.css'))) continue;
        const result = ts.resolveModuleName(spec, path, app.options, ts.sys).resolvedModule;
        assert(result);
        const physical = realpathSync(result.resolvedFileName);
        if (target) assert.equal(physical, target);
        else assert(localFiles.has(physical));
        imports.push(physical);
      }
      graph.set(path, imports);
    }
  }
  for (const file of edges.keys()) assert(graph.has(resolve(folder, file)));
  assert(lstatSync(join(folder, 'app/shell.css')).isFile());
  const dev = join(folder, 'dev'),
    gallery = join(dev, 'gallery');
  assert(lstatSync(dev).isDirectory() && lstatSync(gallery).isDirectory());
  assert.deepEqual(readdirSync(dev), ['gallery']);
  assert.deepEqual(readdirSync(gallery).sort(), ['gallery.css', 'page.tsx', 'tsconfig.json']);
  for (const name of readdirSync(gallery)) assert(lstatSync(join(gallery, name)).isFile());
  inspectModule('dev/gallery/page.tsx', readFileSync(join(gallery, 'page.tsx'), 'utf8'));
  assert(
    !/url\s*\(|https?:|@import|@source|@plugin|@config|\\|\/\*/i.test(
      readFileSync(join(gallery, 'gallery.css'), 'utf8'),
    ),
  );
  const files = readdirSync(folder);
  const known = [
    'dev',
    'app',
    'src',
    'package.json',
    'next.config.mjs',
    'postcss.config.mjs',
    'tsconfig.json',
    'next-env.d.ts',
    'out',
    '.next',
    'node_modules',
  ];
  assert(files.every((file) => known.includes(file)));
}

export function checkGenerator() {
  const value = JSON.parse(readFileSync('tools/schema/package.json', 'utf8'));
  assert.deepEqual(value, {
    name: '@freezeci/schema-tools',
    private: true,
    version: '0.1.0-m1.8.1',
    devDependencies: { 'openapi-typescript': '7.13.0', typescript: '5.9.3' },
  });
}
