// Separate runner-only instrumentation pass after product and pack tests.
// No npm additions, application hooks, source changes or instrumented tarballs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  readFileSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_RUN_ATTEMPT === '1' &&
    process.env.GITHUB_WORKFLOW_REF ===
      'toshifdotdev/freezeci/.github/workflows/m1-8-2.yml@refs/heads/main' &&
    process.env.GITHUB_SHA === process.env.FREEZECI_APPROVED_SHA,
);
const input = JSON.parse(readFileSync('ci/m182-coverage.json', 'utf8')) as Record<string, string[]>;
const packageIds = ['cli', 'local-api', 'local-ui', 'contracts', 'local', 'storage-local'];
const files = Object.values(input).flat().sort();
const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter(
    (path) =>
      /^(?:apps\/(?:local-api|local-ui|cli)|packages\/(?:contracts|local|storage-local))\/(?:src|app)\/.*\.tsx?$/.test(
        path,
      ) && !path.endsWith('.d.ts'),
  );
assert.deepEqual(files, tracked.sort());
const dir = resolve('.m18/measure');
mkdirSync(dir, { mode: 0o700 });
assert.equal(realpathSync(dir), dir);
const recording = join(dir, 'observations');
const setup = join(dir, 'write.mjs');
const counter = '__freezeciCoverage182';
const write = (file: string, text: string) =>
  writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
write(recording, '');
write(
  setup,
  "import {appendFileSync} from 'node:fs';const seen=new Set();" +
    'export function ' +
    counter +
    '(id,value,mode){' +
    'if(mode)id+=Number(mode===2?value!=null:!!value);' +
    'if(!seen.has(id)){appendFileSync(' +
    JSON.stringify(recording) +
    ",String(id)+'\\n');seen.add(id)}return value;}",
);
type Probe = { file: string; line: number; kind: 'line' | 'branch' };
const probes: Probe[] = [];
const nodes = new Map<string, string>();
const browser = new Map<string, string>();
const original = new Map<string, Buffer>();
function transform(path: string, source: string) {
  const result = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2023,
      jsx: ts.JsxEmit.ReactJSX,
      verbatimModuleSyntax: true,
    },
    reportDiagnostics: true,
    transformers: {
      before: [
        (context) => (file) => {
          const f = context.factory;
          const probe = (node: ts.Node, kind: Probe['kind']) =>
            probes.push({
              file: path,
              line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
              kind,
            }) - 1;
          function call(n: number, exp?: ts.Expression, mode = 0) {
            return f.createCallExpression(f.createIdentifier(counter), undefined, [
              f.createNumericLiteral(n),
              ...(exp ? [exp, f.createNumericLiteral(mode)] : []),
            ]);
          }
          function condition(node: ts.Node, exp: ts.Expression, mode = 1) {
            const first = probe(node, 'branch');
            probe(node, 'branch');
            return call(probe(node, 'line'), call(first, exp, mode));
          }
          function statements(list: ts.NodeArray<ts.Statement>, old: ts.NodeArray<ts.Statement>) {
            const out: ts.Statement[] = [];
            for (let i = 0; i < list.length; i++) {
              const stmt = list[i]!,
                site = old[i]!;
              if (
                (ts.isExpressionStatement(site) && !ts.isStringLiteral(site.expression)) ||
                ts.isVariableStatement(site) ||
                ts.isReturnStatement(site) ||
                ts.isThrowStatement(site) ||
                ts.isTryStatement(site) ||
                ts.isBreakStatement(site) ||
                ts.isContinueStatement(site) ||
                ts.isSwitchStatement(site) ||
                ts.isForOfStatement(site) ||
                ts.isForInStatement(site) ||
                ts.isClassDeclaration(site) ||
                ts.isExportAssignment(site)
              ) {
                out.push(f.createExpressionStatement(call(probe(site, 'line'))));
              }
              out.push(stmt);
            }
            return out;
          }
          function visit(node: ts.Node): ts.Node {
            if (
              ts.isTypeNode(node) ||
              ts.isInterfaceDeclaration(node) ||
              ts.isTypeAliasDeclaration(node)
            )
              return node;
            const n = ts.visitEachChild(node, visit, context);
            if (ts.isSourceFile(n) && ts.isSourceFile(node))
              return f.updateSourceFile(n, statements(n.statements, node.statements));
            if (ts.isBlock(n) && ts.isBlock(node))
              return f.updateBlock(n, statements(n.statements, node.statements));
            if (ts.isIfStatement(n))
              return f.updateIfStatement(
                n,
                condition(node, n.expression),
                n.thenStatement,
                n.elseStatement,
              );
            if (ts.isWhileStatement(n))
              return f.updateWhileStatement(n, condition(node, n.expression), n.statement);
            if (ts.isDoStatement(n))
              return f.updateDoStatement(n, n.statement, condition(node, n.expression));
            if (ts.isForStatement(n) && n.condition)
              return f.updateForStatement(
                n,
                n.initializer,
                condition(node, n.condition),
                n.incrementor,
                n.statement,
              );
            if (ts.isConditionalExpression(n)) {
              return f.updateConditionalExpression(
                n,
                condition(node, n.condition),
                n.questionToken,
                n.whenTrue,
                n.colonToken,
                n.whenFalse,
              );
            }
            if (
              ts.isBinaryExpression(n) &&
              [
                ts.SyntaxKind.BarBarToken,
                ts.SyntaxKind.AmpersandAmpersandToken,
                ts.SyntaxKind.QuestionQuestionToken,
              ].includes(n.operatorToken.kind)
            ) {
              return f.updateBinaryExpression(
                n,
                condition(
                  node,
                  n.left,
                  n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? 2 : 1,
                ),
                n.operatorToken,
                n.right,
              );
            }
            if (ts.isCaseOrDefaultClause(n) && ts.isCaseOrDefaultClause(node)) {
              const rows = [
                f.createExpressionStatement(call(probe(node, 'branch'))),
                ...statements(n.statements, node.statements),
              ];
              return ts.isCaseClause(n)
                ? f.updateCaseClause(n, n.expression, rows)
                : f.updateDefaultClause(n, rows);
            }
            if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) {
              const body = ts.isArrowFunction(node) ? node.body : node;
              return f.updateArrowFunction(
                n,
                n.modifiers,
                n.typeParameters,
                n.parameters,
                n.type,
                n.equalsGreaterThanToken,
                f.createBlock(
                  [
                    f.createExpressionStatement(call(probe(body, 'line'))),
                    f.createReturnStatement(n.body),
                  ],
                  true,
                ),
              );
            }
            if (
              (ts.isReturnStatement(n) || ts.isThrowStatement(n) || ts.isExpressionStatement(n)) &&
              node.parent &&
              !ts.isBlock(node.parent) &&
              !ts.isCaseOrDefaultClause(node.parent) &&
              !ts.isSourceFile(node.parent)
            ) {
              return f.createBlock(
                [f.createExpressionStatement(call(probe(node, 'line'))), n],
                true,
              );
            }
            return n;
          }
          return visit(file) as ts.SourceFile;
        },
      ],
    },
  });
  assert.equal(result.diagnostics?.length ?? 0, 0);
  return result.outputText;
}
const count = () => probes.length;
const manifest = JSON.parse(readFileSync('ci/m182-suites.json', 'utf8'));
const runner = resolve('node_modules/.bin/vitest');
let complete = false;
let componentsComplete = false;
let componentFailure: unknown;
let suiteEnd = 0;
const browserHits = new Set<number>();
try {
  for (const name of files) {
    const code = transform(name, readFileSync(name, 'utf8'));
    const body = 'import {' + counter + '} from ' + JSON.stringify(setup) + ';\n' + code;
    // Preserve the shebang as the first line when present.
    const inserted =
      body.includes('#!') && code.startsWith('#!')
        ? code.split('\n')[0] + '\n' + body.replace(code.split('\n')[0] + '\n', '')
        : body;
    const file = join(dir, nodes.size + '.mjs');
    write(file, inserted);
    nodes.set(resolve(name), file);
    if (name.startsWith('apps/local-ui/') || name.startsWith('packages/contracts/'))
      browser.set(resolve(name), code);
    if (name.startsWith('apps/local-ui/')) continue;
    const dist = resolve(name.replace('/src/', '/dist/').replace(/\.ts$/, '.js'));
    assert(!original.has(dist));
    if (!existsSync(dist)) continue; // Still in the denominator.
    const meta = lstatSync(dist);
    assert(meta.isFile() && meta.nlink === 1 && realpathSync(dist) === dist);
    original.set(dist, readFileSync(dist));
    writeFileSync(dist, inserted);
  }
  const config = join(dir, 'config.mts');
  write(
    config,
    "import {readFileSync} from 'node:fs';const paths=new Map(" +
      JSON.stringify([...nodes]) +
      ');\n' +
      "export default {test:{include:['tests/**/*.test.ts'],exclude:['tests/integration/**'],testTimeout:90000,hookTimeout:90000}," +
      "plugins:[{name:'measure-typescript',enforce:'pre',transform(code,id){const path=paths.get(id);return path?readFileSync(path,'utf8'):null}}]};",
  );
  const out = join(dir, 'run.json');
  const run = spawnSync(
    runner,
    [
      'run',
      '--config',
      config,
      '--maxWorkers=1',
      '--no-file-parallelism',
      '--reporter=json',
      '--outputFile=' + out,
    ],
    { stdio: 'pipe', maxBuffer: 1048576, timeout: 160000 },
  );
  if (existsSync(out)) {
    const data = JSON.parse(readFileSync(out, 'utf8'));
    console.log('M182 coverage tests', Number(data.numPassedTests), Number(data.numFailedTests));
    for (const group of data.testResults) {
      if (
        group.status === 'failed' &&
        manifest.files.includes(group.name.slice(process.cwd().length + 1))
      ) {
        console.log(group.name + ':1:1');
        // Only emit numeric coordinates in the failed tracked test.
        for (const test of group.assertionResults) {
          if (test.status === 'passed') continue;
          for (const reason of test.failureMessages ?? []) {
            if (typeof reason !== 'string') continue;
            const frame = reason
              .slice(0, 8192)
              .split(group.name + ':')
              .slice(1)
              .map((v) => /^(\d{1,6}):(\d{1,6})/.exec(v))
              .find(Boolean);
            if (frame) console.log(group.name + ':' + frame[1] + ':' + frame[2]);
          }
        }
      }
    }
    complete =
      run.status === 0 &&
      data.success &&
      data.numPassedTests === 269 + manifest.added &&
      data.numTotalTests === data.numPassedTests &&
      JSON.stringify(
        data.testResults
          .map((t: { name: string }) => t.name.slice(process.cwd().length + 1))
          .sort(),
      ) === JSON.stringify(manifest.files);
  }
  // Snapshot the byte boundary before importing any component-host code.
  suiteEnd = lstatSync(recording).size;
  if (process.env.FREEZECI_M182_TIER !== 'fast') {
    try {
      const { exercise } = await import('./m182-components.mts');
      const hits = await exercise(browser, counter);
      for (const id of hits) {
        assert(Number.isInteger(id) && id >= 0 && id < count());
        browserHits.add(id);
      }
      componentsComplete = true;
    } catch (error) {
      browserHits.clear();
      componentFailure = error;
    }
  }
} finally {
  for (const [path, bytes] of original) {
    writeFileSync(path, bytes);
    assert(bytes.equals(readFileSync(path)));
  }
}
assert(lstatSync(recording).size < 16777216);
const hits = new Set<number>(browserHits);
const record = readFileSync(recording);
assert(suiteEnd <= record.length && (suiteEnd === 0 || record[suiteEnd - 1] === 10));
function partition(bytes: Buffer) {
  const seen = new Set<number>();
  if (bytes.length)
    for (const id of bytes.toString().trim().split('\n')) {
      assert(/^\d+$/.test(id) && Number(id) < count());
      hits.add(Number(id));
      seen.add(Number(id));
    }
  return seen;
}
assert(record.length > 0);
const suiteHits = partition(record.subarray(0, suiteEnd));
const hostHits = partition(record.subarray(suiteEnd));
const totals = { authority: 95, business: 90, hooks: 85, ui: 80, all: 85 };
console.log('M182 coverage parts', Number(complete), Number(componentsComplete));
let shortfalls = 0;
function tally(scope: string[], observedHits: Set<number>) {
  const paths = new Set(scope);
  const lines = new Set<string>(),
    observed = new Set<string>();
  let branches = 0,
    covered = 0;
  for (const [i, site] of probes.entries()) {
    if (!paths.has(site.file)) continue;
    if (site.kind === 'branch') {
      branches++;
      if (observedHits.has(i)) covered++;
    } else {
      const key = site.file + '#' + site.line;
      lines.add(key);
      if (observedHits.has(i)) observed.add(key);
    }
  }
  return [observed.size, lines.size, covered, branches] as const;
}
function measure(name: string, scope: string[], minimum?: number) {
  const counts = tally(scope, hits);
  console.log('M182 coverage', name, ...counts);
  if (minimum !== undefined) {
    const [num, den] = name === 'all' ? [counts[0], counts[1]] : [counts[2], counts[3]];
    if (!den || num * 100 < den * minimum) shortfalls++;
  }
}
for (const id of packageIds)
  measure(
    id,
    files.filter((v) => v.split('/')[1] === id),
  );
for (const [tag, min] of Object.entries(totals))
  measure(tag, tag === 'all' ? files : input[tag]!, min);
console.log('M182 coverage gates', files.length, shortfalls);
// Diagnostic partition only. Retain the existing union as the sole gate.
console.log('M182 coverage sources', nodes.size, original.size, browser.size);
console.log('M182 coverage suite', ...tally(files, suiteHits));
console.log('M182 coverage host', ...tally(files, hostHits));
console.log('M182 coverage components', ...tally(files, browserHits));
if (shortfalls) {
  // Return only bounded counts grouped by one-based ordinal in the approved inventory.
  // Four files per row keeps all 110 entries within the existing reporter budget.
  assert.equal(files.length, 110);
  for (let i = 0; i < files.length; i += 4) {
    const values = files.slice(i, i + 4).flatMap((file) => tally([file], hits));
    assert(values.every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 999999));
    console.log('M182 coverage rows', i + 1, ...values);
  }
}
if (componentFailure) throw componentFailure;
if (process.env.FREEZECI_M182_TIER !== 'fast') assert(componentsComplete);
assert(complete);
assert.equal(shortfalls, 0);
