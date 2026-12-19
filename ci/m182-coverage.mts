// Separate runner-only instrumentation pass after product and pack tests.
// No npm additions, application hooks, source changes or instrumented tarballs.
import { pairedWorkflow } from './paired-workflow.mts';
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
import { exerciseCompanion } from './m182-companion.mts';
import { exerciseNative, nativeHits } from './m182-native.mts';

const native = process.argv[2] === '--native';
const controls = process.argv[2] === '--controls';
assert.deepEqual(process.argv.slice(2), native ? ['--native'] : controls ? ['--controls'] : []);
if (controls)
  assert(
    process.env.FREEZECI_M182_TIER === 'browser' &&
      process.env.GITHUB_WORKFLOW_REF?.endsWith('/m1-8-3.yml@refs/heads/main'),
  );
if (native)
  assert(process.env.FREEZECI_M182_TIER === 'live' && process.env.FREEZECI_M182_LIVE === 'true');

assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.env.GITHUB_RUN_ATTEMPT === '1' &&
    pairedWorkflow(process.env.GITHUB_WORKFLOW_REF) &&
    process.env.GITHUB_SHA === process.env.FREEZECI_APPROVED_SHA,
);
const input = JSON.parse(readFileSync('ci/m182-coverage.json', 'utf8')) as Record<string, string[]>;
const packageIds = [
  'cli',
  'local-api',
  'local-ui',
  'controls',
  'contracts',
  'local',
  'storage-local',
];
const files = Object.values(input).flat().sort();
const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
  .split('\n')
  .filter(
    (path) =>
      (path === 'frontend/packages/ui/index.ts' ||
        /^frontend\/packages\/ui\/src\/.*\.tsx?$/.test(path) ||
        /^(?:apps\/(?:local-api|cli)|frontend\/apps\/local-ui|packages\/(?:contracts|local|storage-local))\/(?:src|app)\/.*\.tsx?$/.test(
          path,
        )) &&
      !path.endsWith('.d.ts'),
  );
assert.deepEqual(files, tracked.sort());
// Keep the SDK as a separate ledger. It may never change the 140-file gates.
const sdk = 'packages/sdk/src/index.ts';
assert.deepEqual(
  execFileSync('git', ['ls-files', 'packages/sdk/src'], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .filter((x) => x.endsWith('.ts') && !x.endsWith('.d.ts')),
  [sdk],
);
const dir = resolve(native ? '.m18/native' : controls ? '.m18/controls' : '.m18/measure');
mkdirSync(dir, { mode: 0o700 });
assert.equal(realpathSync(dir), dir);
const recording = join(dir, 'observations');
const setup = join(dir, 'write.mjs');
const counter = '__freezeciCoverage182';
const write = (file: string, text: string) =>
  writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
if (native)
  write(
    setup,
    "import {recorder} from '../../ci/m182-native.mts';export const " + counter + '=recorder();',
  );
else {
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
}
type Probe = { file: string; line: number; kind: 'line' | 'branch'; side: number };
const probes: Probe[] = [];
const nodes = new Map<string, string>();
const browser = new Map<string, string>();
const original = new Map<string, Buffer>();
function transform(path: string, source: string, sites: Probe[] = probes) {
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
          const probe = (node: ts.Node, kind: Probe['kind'], side = 0) =>
            sites.push({
              file: path,
              line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
              kind,
              side,
            }) - 1;
          function call(n: number, exp?: ts.Expression, mode = 0) {
            return f.createCallExpression(f.createIdentifier(counter), undefined, [
              f.createNumericLiteral(n),
              ...(exp ? [exp, f.createNumericLiteral(mode)] : []),
            ]);
          }
          function condition(node: ts.Node, exp: ts.Expression, mode = 1) {
            const first = probe(node, 'branch', 1);
            probe(node, 'branch', 2);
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
// Calibrate a separate source domain with a real Node child. No calibration site
// can enter the production inventory. Compare outcomes, branch polarity, exact
// original lines and the uncalled branch after TS erasure and UTF-8 text.
function calibrate() {
  const sites: Probe[] = [];
  const file = 'calibration.ts';
  const source = [
    '// λ',
    'function value(input: number | null) {',
    '  if (input === null) return -1;',
    '  return input ?? 9;',
    '}',
  ].join('\n');
  const body = transform(file, source, sites);
  const path = join(dir, 'calibration.mjs');
  write(
    path,
    'const hits=new Set();function ' +
      counter +
      '(id,x,mode){if(mode)id+=Number(mode===2?x!=null:!!x);hits.add(id);return x;}\n' +
      body +
      '\nconsole.log(JSON.stringify([value(JSON.parse(process.argv[2])),[...hits]]))',
  );
  for (const input of [null, 0]) {
    const [result, ids] = JSON.parse(
      execFileSync(process.execPath, [path, JSON.stringify(input)], {
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 4096,
      }),
    );
    assert.equal(result, input === null ? -1 : 0);
    assert(Array.isArray(ids) && ids.every((i) => Number.isInteger(i) && sites[i]?.file === file));
    const hit = new Set(ids);
    for (const line of [3, 4]) {
      const pair = sites.flatMap((p, i) =>
        p.kind === 'branch' && p.line === line ? [hit.has(i)] : [],
      );
      assert.deepEqual(
        pair,
        line === 3 ? [input !== null, input === null] : [false, input !== null],
      );
      assert.equal(
        sites.some((p, i) => p.line === line && p.kind === 'line' && hit.has(i)),
        line === 3 || input !== null,
      );
    }
  }
}
// M1.8 screen and aggregate measurements use the same floor. Compare the
// integer counts before display rounding (4,033/5,370 in run 50461869501).
const hookTarget = 85;
function retainsHooks(covered: number, total: number) {
  return total > 0 && covered * 10000 >= total * 7510;
}
function meetsGate(group: string, covered: number, total: number, percent: number) {
  if (group !== 'hooks') return total > 0 && covered * 100 >= total * percent;
  const retained = retainsHooks(covered, total);
  console.log(
    'M183 hooks floor 75.10 retained',
    Number(retained),
    'advisory target',
    hookTarget,
    'met',
    Number(total > 0 && covered * 100 >= total * hookTarget),
  );
  return retained;
}
assert(retainsHooks(4033, 5370));
assert(retainsHooks(751, 1000));
assert(!retainsHooks(4032, 5370));
assert(!retainsHooks(75099, 100000));
assert(!retainsHooks(0, 0));
calibrate();
assert.equal(
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  process.env.GITHUB_SHA,
);
execFileSync('git', ['diff', '--quiet', 'HEAD', '--', ...files, sdk]);
// Emit only one-based file ordinals and original line numbers. The last digit
// is 0 for a clause, 1 for false/nullish or 2 for true/present.
function reportBranches(scope: string[], hits: Set<number>) {
  assert.equal(files.length, 140);
  for (const file of scope) {
    const ordinal = files.indexOf(file) + 1;
    assert(ordinal > 0);
    const missed = probes.flatMap((p, j) =>
      p.file === file && p.kind === 'branch' && !hits.has(j) ? [p.line * 10 + p.side] : [],
    );
    assert(missed.every((v) => v >= 10 && v < 100000));
    for (let k = 0; k < missed.length; k += 24)
      console.log('M182 gaps', ordinal, ...missed.slice(k, k + 24));
  }
}

// The screen tier has no native inputs. Exercise only the real component bundle
// and report its own two branch floors, never an aggregate qualification.
if (controls) {
  for (const name of files) {
    if (!name.startsWith('frontend/') && !name.startsWith('packages/contracts/')) continue;
    assert.equal(realpathSync(name), resolve(name));
    browser.set(resolve(name), transform(name, readFileSync(name, 'utf8')));
  }
  const { exercise } = await import('./m182-components.mts');
  const hits = await exercise(browser, counter);
  for (const id of hits) assert(Number.isInteger(id) && id >= 0 && id < probes.length);
  let failed = 0;
  for (const [group, target] of Object.entries({ hooks: hookTarget, ui: 80 })) {
    const sites = probes.flatMap((probe, i) =>
      probe.kind === 'branch' && input[group]!.includes(probe.file) ? [i] : [],
    );
    const covered = sites.filter((id) => hits.has(id)).length;
    console.log('M183 controls', group, covered, sites.length);
    if (!meetsGate(group, covered, sites.length, target)) {
      reportBranches(input[group]!, hits);
      failed++;
    }
  }
  assert.equal(failed, 0);
  process.exit(0);
}
const count = () => probes.length;
const manifest = JSON.parse(readFileSync('ci/m182-suites.json', 'utf8'));
const runner = resolve('node_modules/.bin/vitest');
let family: ReturnType<typeof exerciseNative> | undefined;
let complete = false;
let componentsComplete = false;
let componentFailure: unknown;
let suiteEnd = 0;
let childEnd = 0;
let portsEnd = 0;
let companionEnd = 0;
const browserHits = new Set<number>();
try {
  for (const name of files) {
    assert.equal(realpathSync(name), resolve(name));
    const source = readFileSync(name, 'utf8');
    assert(!source.includes(counter));
    const code = transform(name, source);
    const body = 'import {' + counter + '} from ' + JSON.stringify(setup) + ';\n' + code;
    // Preserve the shebang as the first line when present.
    const inserted =
      body.includes('#!') && code.startsWith('#!')
        ? code.split('\n')[0] + '\n' + body.replace(code.split('\n')[0] + '\n', '')
        : body;
    const file = join(dir, nodes.size + '.mjs');
    write(file, inserted);
    nodes.set(resolve(name), file);
    if (name.startsWith('frontend/') || name.startsWith('packages/contracts/'))
      browser.set(resolve(name), code);
    if (name.startsWith('frontend/')) continue;
    const dist = resolve(name.replace('/src/', '/dist/').replace(/\.ts$/, '.js'));
    assert(!original.has(dist));
    if (!existsSync(dist)) continue; // Still in the denominator.
    const meta = lstatSync(dist);
    assert(meta.isFile() && meta.nlink === 1 && realpathSync(dist) === dist);
    original.set(dist, readFileSync(dist));
    writeFileSync(dist, inserted);
    assert.equal(readFileSync(dist, 'utf8'), inserted);
  }
  assert.equal(nodes.size, 140);
  assert.equal(original.size, 108);
  if (!native) {
    // Independent attribution witness for the existing non-TTY consumer case.
    // This is workspace code. The separately installed, sealed pair stays clean.
    const refusal = spawnSync(
      process.execPath,
      [
        'apps/cli/dist/main.js',
        'ui',
        '--project',
        'checkout',
        '--capture',
        '11111111-1111-4111-8111-111111111111',
      ],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 65536 },
    );
    assert.equal(refusal.status, 2);
    assert(refusal.stderr.includes('trusted foreground terminal'));
    assert(!/Local address|Pairing code/.test(refusal.stdout + refusal.stderr));
    childEnd = lstatSync(recording).size;
  }
  const dist = resolve('packages/sdk/dist/index.js');
  assert.equal(realpathSync(sdk), resolve(sdk));
  assert.equal(realpathSync(dist), dist);
  assert(lstatSync(dist).isFile() && lstatSync(dist).nlink === 1);
  const source = readFileSync(sdk, 'utf8');
  assert(!source.includes(counter));
  const emitted =
    'import {' + counter + '} from ' + JSON.stringify(setup) + ';\n' + transform(sdk, source);
  const pristine = readFileSync(dist);
  try {
    writeFileSync(dist, emitted);
    assert.equal(readFileSync(dist, 'utf8'), emitted);
    if (native) family = exerciseNative();
    else {
      const result = spawnSync(process.execPath, ['ci/m182-ports.mts'], {
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 65536,
      });
      assert(
        !result.error &&
          !result.signal &&
          result.status === 0 &&
          result.stdout === 'M182 ports verified\n',
      );
      portsEnd = lstatSync(recording).size;
    }
  } finally {
    writeFileSync(dist, pristine);
    assert(pristine.equals(readFileSync(dist)));
  }
  if (!native) {
    const anchor = original.get(resolve('apps/cli/dist/anchor.js'));
    assert(anchor);
    await exerciseCompanion(anchor);
    companionEnd = lstatSync(recording).size;
    await exerciseOffline();
  }
} finally {
  for (const [path, bytes] of original) {
    writeFileSync(path, bytes);
    assert(bytes.equals(readFileSync(path)));
  }
}
async function exerciseOffline() {
  const config = join(dir, 'config.mts');
  write(
    config,
    "import {readFileSync} from 'node:fs';const paths=new Map(" +
      JSON.stringify([
        ...nodes,
        ...['local-web/v1/codec', 'v1/json', 'v1/errors'].map((name) => {
          const instrumented = nodes.get(resolve('packages/contracts/src/' + name + '.ts'));
          assert(instrumented);
          return [resolve('frontend/packages/contracts/dist/wire/' + name + '.js'), instrumented];
        }),
      ]) +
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
    { stdio: 'pipe', maxBuffer: 1048576, timeout: 300000 },
  );
  if (run.error && 'code' in run.error && run.error.code === 'ETIMEDOUT')
    console.log('M182 phase coverage-timeout');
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
}

if (native) {
  assert(family);
  const observed = nativeHits([...files, sdk], probes, family);
  console.log('M182 native verified 2 3', observed.size);
} else aggregate();

function aggregate() {
  assert(lstatSync(recording).size < 16777216);
  const live = process.env.FREEZECI_M182_TIER === 'live';
  const workspace = live ? nativeHits([...files, sdk], probes) : new Set<number>();
  const hits = new Set<number>([...browserHits, ...workspace]);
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
  assert(childEnd > 0 && childEnd < suiteEnd && record[childEnd - 1] === 10);
  const childHits = partition(record.subarray(0, childEnd));
  assert(
    probes.some(
      (p, i) => p.file === 'apps/cli/src/main.ts' && p.kind === 'branch' && childHits.has(i),
    ),
  );
  assert(portsEnd > childEnd && portsEnd < suiteEnd && record[portsEnd - 1] === 10);
  const portsHits = partition(record.subarray(childEnd, portsEnd));
  for (const path of [
    sdk,
    'apps/cli/src/developer.ts',
    'packages/storage-local/src/developer/plans.ts',
  ]) {
    assert(probes.some((p, i) => p.file === path && p.kind === 'branch' && portsHits.has(i)));
  }
  assert(companionEnd > portsEnd && companionEnd < suiteEnd && record[companionEnd - 1] === 10);
  const companionHits = partition(record.subarray(portsEnd, companionEnd));
  assert([...companionHits].every((id) => probes[id]!.file === 'apps/cli/src/companion.ts'));
  assert([...companionHits].some((id) => probes[id]!.kind === 'branch'));
  const suiteHits = partition(record.subarray(companionEnd, suiteEnd));
  const hostHits = partition(record.subarray(suiteEnd));
  const totals = { authority: 95, business: 90, hooks: hookTarget, ui: 80, all: 85 };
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
      if (!meetsGate(name, num, den, minimum)) shortfalls++;
    }
  }
  for (const id of packageIds)
    measure(
      id,
      files.filter(
        (v) =>
          (v.startsWith('frontend/packages/ui/')
            ? 'controls'
            : v.startsWith('frontend/apps/')
              ? v.split('/')[2]
              : v.split('/')[1]) === id,
      ),
    );
  for (const [tag, min] of Object.entries(totals))
    measure(tag, tag === 'all' ? files : input[tag]!, min);
  console.log('M182 coverage gates', files.length, shortfalls);
  // Diagnostic partition only. Retain the existing union as the sole gate.
  console.log('M182 coverage sources', nodes.size, original.size, browser.size);
  console.log('M182 coverage companion', ...tally(files, companionHits));
  console.log('M182 coverage child', ...tally(files, childHits));
  console.log('M182 coverage ports', ...tally(files, portsHits));
  console.log('M182 coverage sdk', ...tally([sdk], portsHits));
  if (live) console.log('M182 coverage native', ...tally(files, workspace));
  console.log('M182 coverage suite', ...tally(files, suiteHits));
  console.log('M182 coverage host', ...tally(files, hostHits));
  console.log('M182 coverage components', ...tally(files, browserHits));
  if (shortfalls) {
    // Return only bounded counts grouped by one-based ordinal in the approved inventory.
    reportBranches(files, hits);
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
}
