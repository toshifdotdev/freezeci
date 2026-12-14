import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

// The probe and the paired route have separate static hosts. New routes, lazy modules or integration
// points require an explicit inventory change and an impact review.
const edges = new Map<string, string[]>([
  ['app/layout.tsx', ['react', 'geist/font/sans', 'geist/font/mono', './shell.css']],
  ['app/page.tsx', ['../src/compatibility', '@freezeci/contracts/local-web/v1']],
  ['src/assets.d.ts', []],
  ['app/pair/page.tsx', ['../../src/paired']],
  [
    'src/paired.tsx',
    [
      'react',
      '@heroui/react/button',
      '@freezeci/contracts/local-web/v1/protected',
      './client',
      './session',
    ],
  ],
  ['src/session.ts', ['@freezeci/contracts/local-web/v1/protected', './client.ts', './events.ts']],
  [
    'src/events.ts',
    [
      '@freezeci/contracts/local-web/v1/protected',
      '@freezeci/contracts/local-web/v1/codec',
      '../dist/descriptor.js',
    ],
  ],
  [
    'src/client.ts',
    [
      'openapi-fetch',
      '../dist/protocol.js',
      '../dist/descriptor.js',
      '@freezeci/contracts/local-web/v1/protected',
      '@freezeci/contracts/local-web/v1/codec',
    ],
  ],
  [
    'src/compatibility.tsx',
    ['react', '@heroui/react/button', 'react-resizable-panels', './detail'],
  ],
  ['src/detail.tsx', ['react']],
]);

export function inspectModule(file: string, source: string) {
  const permitted = edges.get(file);
  if (!permitted) throw new Error('Unreviewed browser module');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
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
        if (
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text === './detail' &&
          (!ts.isImportDeclaration(node) || !node.importClause?.isTypeOnly)
        )
          throw new Error('Eager detail module');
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

export function inspectShell(folder: string, graph: Map<string, string[]>) {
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
      const local = specs.filter((s) => s.startsWith('.') && !s.endsWith('.css'));
      graph.set(
        path,
        local.map((s) =>
          resolve(
            dirname(path),
            s.endsWith('.ts')
              ? s
              : s.replace(/\.js$/, '') +
                  (s.startsWith('../dist/')
                    ? '.d.ts'
                    : ['./events', './client', './session'].includes(s)
                      ? '.ts'
                      : '.tsx'),
          ),
        ),
      );
    }
  }
  for (const file of edges.keys()) assert(graph.has(resolve(folder, file)));
  assert(lstatSync(join(folder, 'app/shell.css')).isFile());
  const files = readdirSync(folder);
  const known = [
    'app',
    'src',
    'package.json',
    'next.config.mjs',
    'postcss.config.mjs',
    'tsconfig.json',
    'next-env.d.ts',
    'dist',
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
