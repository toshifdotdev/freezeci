import { stripVTControlCharacters } from 'node:util';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync, openSync, closeSync, readSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';

const [label, rc] = process.argv.slice(2);
assert(
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' && /^\d+$/.test(process.env.GITHUB_RUN_ID!),
);
const tmp = '/tmp/freezeci-182-' + process.env.GITHUB_RUN_ID;
assert(readFileSync(tmp + '/.owned', 'utf8') === process.env.GITHUB_SHA);
const git = new Set(execFileSync('git', ['ls-files'], { encoding: 'utf8' }).trim().split('\n'));
const source = tmp + '/log';
const st = lstatSync(source);
assert(st.isFile() && st.nlink === 1);
const fd = openSync(source, 'r');
const output = Buffer.alloc(Math.min(1048576, st.size));
try {
  assert.equal(readSync(fd, output, 0, output.length, st.size - output.length), output.length);
} finally {
  closeSync(fd);
}
const lines = output.toString().split('\n');
const notes = new Set<string>();
const counters: string[] = [];
const gaps: string[] = [];
const coord = (tag: string, file: string, n: string) => {
  if (git.has(file) && /^[a-zA-Z0-9_./-]{1,100}$/.test(file) && /^\d{1,6}$/.test(n))
    notes.add(tag + ' ' + file + ' ' + n);
};
function inspect(line: string) {
  for (const hit of line.matchAll(
    /(?:^|[ /])((?:ci|scripts|tests|apps|frontend|packages)\/[a-zA-Z0-9._/-]+\.(?:[cm]?tsx?|js)):(\d{1,6})(?::\d+)?/g,
  )) {
    const path = hit[1]!;
    coord(
      'frame',
      path.includes('/dist/') ? path.replace('/dist/', '/src/').replace(/\.js$/, '.ts') : path,
      hit[2]!,
    );
  }
  const copied = /\/freezeci-paired-[a-zA-Z0-9]{6}\/live\.ts:(\d{1,6}):/.exec(line);
  if (copied) coord('frame', 'tests/integration/m18.ts', copied[1]!);
}
let current = '';
const allowed = [
  /^M182 ports verified$/,
  /^M182 companion accepted 2 rejected 6$/,
  /^M182 native verified 2 3 [1-9]\d{0,5}$/,
  /^M182 consumer ports verified$/,
  /^M18 (?:dependency inventory [0-9a-f]{64}|installed \d+ licensed \d+ notices \d+|verified (?:checkout|reservation)|browser \d+ \d+ gzip \d+ raw \d+ transfer \d+ css \d+ fonts \d+ lazy \d+)$/,
  /^M182 (?:app inventory (?:checkout|reservation) restored|advisory index \d+ \d+ (?:low|moderate|high|critical)|advisory packages 482 hits \d+|pack packages \d+ files 4 host \d+ assets \d+|isolated principals 2 projects 1 foreign reads 0|consumer (?:bare|pair) verified|mutation killed \d+ total \d+|browser clean 4 axe 32 faults 10|setup samples 2 workspace 1 recent 1 layers 2 axe 6|lost post 1 accepted 1 dropped 1 read 1|recovery cuts 9 writers 2 races 2 cleanup 1)$/,
  /^M182 (?:view|axe|page|reconnect|live (?:checkout|reservation)|coverage (?:cli|contracts|local|storage-local|local-api|local-ui|controls|authority|business|hooks|ui|tests|gates|all))(?: \d{1,12}){2,12}$/,
  /^M182 coverage parts [01] [01]$/,
  /^M182 coverage (?:child|suite|host|components|ports|sdk|native|companion)(?: \d{1,6}){4}$/,
  /^M182 coverage sources 140 \d{1,3} \d{1,3}$/,
  /^M182 coverage rows (?:1|5|9|13|17|21|25|29|33|37|41|45|49|53|57|61|65|69|73|77|81|85|89|93|97|101|105|109|113|117|121)(?: \d{1,6}){16}$/,
  /^M182 coverage rows 137(?: \d{1,6}){16}$/,
  /^M182 coverage rows 133(?: \d{1,6}){16}$/,
  /^M182 coverage rows 129(?: \d{1,6}){16}$/,
  /^M182 coverage rows 125(?: \d{1,6}){16}$/,
  /^M183 inventory (?:core 354 302 293 4|ui 320 216 208 3)$/,
  /^M183 capacity (?:ui|core) \d{1,6} \d{1,6} [0-3]$/,
  /^M182 focus (?:opened|stale|hidden(?: [01]){3}|detached|restored|(?:before|narrow|wide)(?: [01]){8})$/,
  /^M183 active (?:checkout|reservation)(?: [1-9]\d{0,9}){3} 1$/,
  /^M183 history (?:checkout|reservation) 1 1 1 restore denied$/,
  /^M183 recovery (?:checkout|reservation) full 1 submit 1 reconnect 1 remaining 0$/,
  /^M183 presentation (?:checkout|reservation)(?: \d{1,6}){5}$/,
  /^M182 memory (?:before|after|controlBefore|controlAfter) [0-2](?: \d{1,12}){7}$/,
  /^M182 memory (?:activity(?: \d{1,6}){4}|operations(?: \d{1,6}){2})$/,
];
for (const source of lines) {
  const line = stripVTControlCharacters(source);
  if (line.length > 1024) continue;
  if (label === 'coverage' && line === 'M182 phase coverage-timeout') notes.add(line);
  if (
    label === 'nested' &&
    /^M183 nested (?:client|order|pair|stage|verified|drift)(?: \d{1,6}){2,3}$/.test(line)
  )
    counters.push(line);
  if (label === 'notices' && /^M183 license(?: \d{1,5}){8}$/.test(line)) counters.push(line);
  if (
    label === 'baseline' &&
    /^M183 (?:index [a-f0-9]{64}|gaps(?: \d{1,3}){1,24}|observation [a-f0-9]{64})$/.test(line)
  )
    counters.push(line);
  if (label === 'controls' && /^M183 controls (?:hooks|ui) \d{1,5} \d{1,5}$/.test(line))
    counters.push(line);
  if (
    (label === 'controls' || label === 'coverage') &&
    /^M183 hooks floor 75\.10 retained [01] advisory target 85 met [01]$/.test(line)
  )
    counters.push(line);
  if (
    (label === 'styles' || label === 'gallery') &&
    /^M183 styles (?:stage|summary|regression|bytes|usage|compare|frames|narrow|failure|imports)(?: (?:compat|paired|gallery|-?\d{1,10})){2,14}$/.test(
      line,
    )
  )
    counters.push(line);
  if (label === 'export') {
    if (line.includes('Unexpected client payload')) notes.add('export client-closure');
    if (line.includes('Module not found')) notes.add('export module');
    if (line.includes('Type error:')) notes.add('export type');
    if (line.includes('prerendering page')) notes.add('export prerender');
    if (line.includes('Unsafe static export')) notes.add('export inventory');
    if (line.includes('Next changed project settings')) notes.add('export settings');
  }
  if (
    (label === 'coverage' || label === 'controls') &&
    rc !== '0' &&
    // Leave room for all 35 aggregate file-count rows on failure.
    gaps.length < (label === 'coverage' ? 477 : 512) &&
    /^M182 gaps (?:[1-9]\d?|10\d|11\d|12[0-9]|13[0-9]|140)(?: [1-9]\d{0,3}[012]){1,24}$/.test(line)
  )
    gaps.push(line);
  if (
    label === 'live' &&
    /^M183 paint (?:checkout|reservation) (?:palette|input|navigation|theme) (?:incomplete|30 \d{1,5} \d{1,5}(?:\.5)? \d{1,5} \d{1,5} \d{1,2})$/.test(
      line,
    )
  )
    counters.push(line);
  if (
    (label === 'coverage' || label === 'controls') &&
    /^M182 phase screen-(?:setup|history|detail|evidence|restore|config|checkpoint|copies|workbench|database|logs|runner|storage|diagnostic|settings)-[01]$/.test(
      line,
    )
  )
    notes.add(line);
  if (
    (label === 'coverage' || label === 'controls') &&
    line === 'M183 measured screens 15 gestures 30'
  )
    counters.push(line);
  if (
    label === 'live' &&
    /^M183 cold (?:checkout|reservation) (?:root|overview)(?: \d{1,9}){6} lazy 0$/.test(line)
  )
    counters.push(line);
  if (
    label === 'live' &&
    /^M183 visits (?:checkout|reservation) (?:(?:roundtrip|useful|server) 30 \d{1,5} \d{1,5}(?:\.5)? \d{1,5} \d{1,5} \d{1,2} \d{1,5}|incomplete \d{1,2})$/.test(
      line,
    )
  )
    counters.push(line);
  if (label === 'live' && /^M183 spans (?:checkout|reservation) p95-us(?: \d{1,8}){3}$/.test(line))
    counters.push(line);
  if (
    label === 'live' &&
    /^M183 draft (?:checkout|reservation) update insert delete discard revoke unchanged$/.test(line)
  )
    counters.push(line);
  if (line.startsWith('M183 active ') && label !== 'live') continue;
  if (
    label === 'live' &&
    /^M183 samples (?:checkout|reservation) (?:overview|detail|desk) 5(?: [1-9]\d{0,9}){8} workers 0$/.test(
      line,
    )
  )
    counters.push(line);
  if (line.startsWith('M183 history ') && label !== 'live') continue;
  if (line.startsWith('M183 recovery ') && label !== 'live') continue;
  if (line.startsWith('M183 presentation ') && label !== 'live') continue;
  if (line.startsWith('M182 native ') && label !== 'native') continue;
  if (line.startsWith('M182 memory ') && label !== 'live') continue;
  if (/^M182 (?:focus|coverage) /.test(line) && label !== 'coverage') continue;
  if (line.length <= 180 && allowed.some((r) => r.test(line))) {
    // Failed qualification can add 35 count rows. Keep all of them inside
    // the bounded diagnostics channel without truncating required receipts.
    if (line.startsWith('M182 coverage rows ')) {
      if (label === 'coverage' && rc !== '0' && gaps.length < 512) gaps.push(line);
    } else counters.push(line);
  }
  if (
    /^M182 (?:contrast (?:Frost|Carbon|System) (?:quiet-action|action|activity|decision|feedback|focus-record|topline|intro|other)|phase (?:status-(?:untrusted|corrupt|conflict|revoked|denied|busy|unavailable|locked|backup-stale|other)|drop-[0-6]|browser-(?:pair|review|mask|recheck|restore)|live-(?:scope|tty|cancel|kill|lost|cuts)|cut-(?:journal|queue|start|authorized|claim|commit|receipt|space|display)|fault-(?:revoke|hidden|offline|freeze|history|delayed|lost|absent|trust|disconnect))|issue (?:reply|script|page|network|worker|socket|policy)|mutant \d+ (?:survived|unrelated|killed)|mutation-stage [0-9] (?:worker|transform|report|selection|assertion))$/.test(
      line,
    )
  )
    notes.add(line);
  if (
    /^M18 (?:phase (?:consumer-(?:install|types|runtime)|intake-(?:closure|direct|runtimes)|live-(?:capture|restore|study|cleanup)|browser-(?:navigation|shell|palette|dialog|recovery|axe))|status \d{3} (?:fetch|xhr|document|script|stylesheet|font)|axe (?:color-contrast|aria-[a-z-]{1,32}|label|link-name|button-name|target-size|nested-interactive|bypass|tabindex|role-img-alt)|issue (?:socket attempted|service worker|unexpected page|worker|script error|browser error|asset aborted|forbidden request|upgrade|asset failed)|policy (?:style|script|connect|img|font|worker)-src(?:-attr|-elem)? (?:inline|eval|other))$/.test(
      line,
    )
  )
    notes.add(line);
  if (line.startsWith(process.cwd() + '/')) current = line.slice(process.cwd().length + 1);
  const lint = /^\s+(\d+):\d+\s+(?:error|warning)\s+.+?\s+([a-z@/-]{2,70})\s*$/.exec(line);
  if (lint) coord('lint ' + lint[2], current, lint[1]!);
  const ts = /^([a-zA-Z0-9._/-]+)\((\d+),\d+\): error (TS\d{3,6})/.exec(line);
  if (ts) {
    const path = ts[1]!;
    const prefix = /^(?:apps\/local-ui|packages\/ui)\//.test(path) ? 'frontend/' : '';
    coord(ts[3]!, prefix + path, ts[2]!);
  }
  const fmt = /^\[warn\] ([a-zA-Z0-9._/-]+)$/.exec(line);
  if (fmt && git.has(fmt[1]!)) notes.add('format ' + fmt[1]);
  const err =
    /\b(TS\d{3,6}|ERR_PNPM_[A-Z_]{1,60}|ERR_MODULE_NOT_FOUND|ERR_INVALID_ARG_TYPE|ERR_ASSERTION|EACCES|ENOENT|ENOSPC|ECONNRESET|ERR_INVALID_URL|ERR_PACKAGE_PATH_NOT_EXPORTED)\b/.exec(
      line,
    );
  if (err) notes.add(err[1]!);
  inspect(line);
}
const once = (pattern: RegExp, count = 1) =>
  assert.equal(counters.filter((k) => pattern.test(k)).length, count);
function tests(discovery = false) {
  const path = tmp + (discovery ? '/discovery.json' : '/suites.json');
  if (!existsSync(path)) {
    assert(rc !== '0');
    return;
  }
  const meta = lstatSync(path);
  assert(meta.isFile() && meta.nlink === 1 && meta.size <= 8388608);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const manifest = JSON.parse(readFileSync('ci/m182-suites.json', 'utf8'));
  const found = new Set<string>();
  let old = 0,
    fresh = 0,
    failures = 0;
  for (const file of data.testResults) {
    const name = relative(process.cwd(), resolve(file.name));
    assert(git.has(name) && !found.has(name));
    found.add(name);
    if (name.startsWith('tests/m182/')) fresh += file.assertionResults.length;
    else old += file.assertionResults.length;
    for (const [n, c] of file.assertionResults.entries()) {
      if (c.status !== 'passed') {
        coord('case', name, String(n + 1));
        failures++;
        for (const m of c.failureMessages ?? [])
          for (const line of m.split('\n')) if (line.length <= 1024) inspect(line);
      }
    }
    if (rc === '0') {
      assert.equal(file.status, 'passed');
      assert(file.assertionResults.length > 0);
      if (manifest.exact[name]) {
        const expected = manifest.exact[name];
        const actual = file.assertionResults.length;
        if (actual !== expected && Number.isSafeInteger(actual) && actual > 0 && actual <= 99999) {
          const ordinal = manifest.files.indexOf(name) + 1;
          if (ordinal > 0 && ordinal <= 999)
            console.log('M182 diagnostic test count', ordinal, expected, actual);
        }
        assert.equal(actual, expected);
      }
    }
  }
  console.log('M182 tests', old, fresh, failures, found.size, Number(data.numPassedTestSuites));
  if (rc === '0') {
    if (discovery) {
      const expected = [
        'client',
        'contracts',
        'dashboard',
        'discovery',
        'dispatch',
        'foundation',
        'http',
        'interaction',
        'metadata',
        'terminal',
        'welcome',
        'workflow',
      ].map((k) => 'tests/m182/' + k + '.test.ts');
      assert.deepEqual([...found].sort(), expected);
      assert.equal(old, 0);
      assert.equal(
        fresh,
        expected.reduce((n, name) => n + manifest.exact[name], 0),
      );
      assert(
        data.success &&
          !failures &&
          data.numTotalTests === fresh &&
          data.numPassedTests === fresh &&
          data.numPassedTestSuites === expected.length,
      );
      return;
    }
    assert.equal(old, 269);
    assert.equal(fresh, manifest.added);
    assert.equal(data.numTotalTests, old + fresh);
    assert.equal(data.numPassedTests, old + fresh);
    assert.equal(data.numTotalTestSuites, manifest.files.length + 6);
    assert.equal(data.numPassedTestSuites, manifest.files.length + 6);
    for (const tag of [
      'numPendingTests',
      'numFailedTests',
      'numTodoTests',
      'numPendingTestSuites',
      'numFailedTestSuites',
    ])
      assert.equal(data[tag], 0);
    assert(data.success && !failures);
    assert.deepEqual([...found].sort(), manifest.files);
  }
}
try {
  if (label === 'tests') tests();
  if (label === 'discovery') tests(true);
  for (const line of gaps) console.log(line);
  for (const value of counters.slice(0, 65)) console.log(value);
  if (rc === '0') {
    assert(counters.length < 66);
    if (label === 'controls' || label === 'coverage') {
      once(/^M183 hooks floor /);
      once(/^M183 hooks floor 75\.10 retained 1 advisory target 85 met [01]$/);
    }
    if (label === 'notices') {
      once(/^M183 license /, 12);
      for (const id of [25, 47, 61, 116, 127, 145, 225, 226, 310, 361, 386, 388])
        once(new RegExp('^M183 license ' + id + ' '));
    }
    if (label === 'nested') {
      once(/^M183 nested drift 0 \d{1,6}$/);
      once(/^M183 nested verified 2 1 0$/);
      once(/^M183 nested client /, 3);
      once(/^M183 nested pair 1 5$/, 3);
      once(/^M183 inventory core 354 302 293 4$/, 2);
      once(/^M183 inventory ui 320 216 208 3$/, 2);
      once(/^M183 nested order 1 12 378$/);
      once(/^M183 nested order 2 12 378$/);
    }
    if (label === 'controls') {
      once(/^M183 measured screens 15 gestures 30$/);
      once(/^M183 controls hooks /);
      once(/^M183 controls ui /);
    }
    if (label === 'gallery') {
      once(/^M183 styles summary 1 0$/);
      once(/^M183 styles bytes 4 gallery /);
      once(/^M183 styles usage 4 gallery /);
    }
    if (label === 'styles') {
      once(/^M183 styles summary 10 0$/);
      once(/^M183 styles regression [01] 1 [1-9]\d{0,6}$/, 2);
      once(/^M183 styles bytes /, 10);
      once(/^M183 styles usage /, 10);
      const usage = '(?: \\d{1,7}){7}';
      const masks = '(?: (?:[0-9]|1[0-5])){4}$';
      for (const index of [0, 1, 2, 3, 4, 5]) {
        const prefix = '^M183 styles usage ' + index + ' ';
        if (index < 4) {
          for (const kind of ['compat', 'paired'])
            once(new RegExp(prefix + kind + usage + ' 0' + masks));
        } else once(new RegExp(prefix + 'gallery' + usage + ' 12' + masks));
      }
      once(/^M183 styles compare /, 9);
      once(/^M183 styles frames /, 9);
      once(/^M183 styles narrow /, 4);
      const byte = '(?: (?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5]))';
      for (const index of [1, 2, 3, 4])
        once(new RegExp('^M183 styles narrow ' + index + byte + '{4} [01] [01]$'));
      for (const kind of ['compat', 'paired', 'gallery']) {
        for (const index of kind === 'gallery' ? [5] : [1, 2, 3, 4]) {
          const scope = index + ' ' + kind + ' ';
          const stats = '(?:\\d{1,6} ){5}(?:-?\\d{1,10} ){3}\\d{1,6} [01] \\d{1,6} [01]$';
          once(new RegExp('^M183 styles compare ' + scope + stats));
          once(new RegExp('^M183 styles frames ' + scope + '(?:\\d{1,6} ){11}\\d{1,6}$'));
        }
      }
    }
    if (label === 'baseline') {
      once(/^M183 capacity core 107574 42426 0$/);
      once(/^M183 capacity ui 111308 38692 0$/);
      once(/^M183 index /);
      once(/^M183 gaps /);
      once(/^M183 observation /);
      once(/^M18 installed 378 licensed 366 notices 4$/);
    }
    if (label === 'inventory') {
      once(/^M18 dependency inventory /);
      once(/^M183 inventory core 354 302 293 4$/);
      once(/^M183 inventory ui 320 216 208 3$/);
      once(/^M18 installed /);
    }
    if (label === 'advisory') once(/^M182 advisory packages 482 hits 0$/);
    if (label === 'pack') once(/^M182 pack packages /);
    if (label === 'consumer' || label === 'live') {
      once(/^M182 consumer bare verified$/);
      once(/^M182 consumer pair verified$/);
    }
    if (label === 'compatibility' || label === 'paired')
      for (const width of [1440, 768, 390, 320]) {
        once(
          new RegExp((label === 'compatibility' ? '^M18 browser ' : '^M182 view ') + width + ' '),
        );
        if (label === 'paired') {
          once(new RegExp('^M182 page ' + width + ' 50 '));
          once(new RegExp('^M182 axe ' + width + ' 8 '));
        }
      }
    if (label === 'paired' || label === 'live')
      once(/^M182 lost post 1 accepted 1 dropped 1 read 1$/, label === 'live' ? 2 : 1);
    if (label === 'paired') once(/^M182 reconnect 3 /);
    if (label === 'paired') {
      once(/^M182 browser clean 4 axe 32 faults 10$/);
      once(/^M182 setup samples 2 workspace 1 recent 1 layers 2 axe 6$/);
    }
    if (label === 'live') {
      for (const phase of ['before', 'after', 'controlBefore', 'controlAfter'])
        for (const index of [0, 1, 2])
          once(new RegExp('^M182 memory ' + phase + ' ' + index + ' '));
      once(/^M182 memory activity /);
      once(/^M182 memory operations /);
      once(/^M182 isolated principals 2 projects 1 foreign reads 0$/);
      for (const project of ['checkout', 'reservation']) {
        once(new RegExp('^M182 app inventory ' + project + ' restored$'));
        {
          once(new RegExp('^M182 live ' + project + ' '));
          once(new RegExp('^M183 active ' + project + ' '));
          for (const [view, limit] of Object.entries({ overview: 60, detail: 120, desk: 250 })) {
            const prefix = 'M183 samples ' + project + ' ' + view + ' 5 ';
            const rows = counters.filter((line) => line.startsWith(prefix));
            assert.equal(rows.length, 1);
            const pairs = rows[0]!
              .slice(prefix.length, -' workers 0'.length)
              .split(' ')
              .map(Number);
            assert.equal(pairs.length, 8);
            assert(pairs[0]! <= limit * 1048576);
            for (let i = 0; i < 8; i += 2) assert(pairs[i]! <= pairs[i + 1]!);
          }
          once(new RegExp('^M183 draft ' + project + ' '));
          for (const entry of ['root', 'overview']) {
            const prefix = 'M183 cold ' + project + ' ' + entry + ' ';
            const values = counters.filter((line) => line.startsWith(prefix));
            assert.equal(values.length, 1);
            const counts = values[0]!
              .slice(prefix.length, -' lazy 0'.length)
              .split(' ')
              .map(Number);
            assert(counts.every((v) => v > 0) && counts[2]! <= 350 * 1024);
          }
          once(new RegExp('^M183 spans ' + project + ' p95-us '));
          for (const task of ['roundtrip', 'useful', 'server']) {
            const prefix = 'M183 visits ' + project + ' ' + task + ' ';
            const rows = counters.filter((line) => line.startsWith(prefix));
            assert.equal(rows.length, 1);
            const [n, min, mid, p95, high, misses, bytes] = rows[0]!
              .slice(prefix.length)
              .split(' ')
              .map(Number);
            assert(
              n === 30 &&
                min &&
                mid &&
                p95 &&
                high &&
                bytes &&
                min > 0 &&
                min <= mid &&
                mid <= p95 &&
                p95 <= high &&
                high <= 10000 &&
                bytes > 0 &&
                bytes <= 32768,
            );
            if (task !== 'useful') assert(p95 <= 250 && (misses === 0 || misses === 1));
            else assert(misses === 0 && high <= 2000);
          }
          once(new RegExp('^M183 history ' + project + ' 1 1 1 restore denied$'));
          if (
            process.env.GITHUB_WORKFLOW_REF ===
            'toshifdotdev/freezeci/.github/workflows/m1-8-3.yml@refs/heads/main'
          ) {
            once(
              new RegExp('^M183 recovery ' + project + ' full 1 submit 1 reconnect 1 remaining 0$'),
            );
          }
          once(new RegExp('^M183 presentation ' + project + ' '));
          for (const [task, limit] of Object.entries({
            palette: 100,
            input: 100,
            navigation: 200,
            theme: 350,
          })) {
            const prefix = 'M183 paint ' + project + ' ' + task + ' ';
            const rows = counters.filter((row) => row.startsWith(prefix));
            assert.equal(rows.length, 1);
            const [count, min, median, p95, max, misses] = rows[0]!
              .slice(prefix.length)
              .split(' ')
              .map(Number);
            assert(
              count === 30 &&
                min &&
                median &&
                p95 &&
                max &&
                min > 0 &&
                min <= median &&
                median <= p95 &&
                p95 <= max &&
                max <= limit &&
                misses === 0,
            );
          }
        }
        once(new RegExp('^M18 verified ' + project + '$'));
      }
      once(/^M182 recovery cuts 9 writers 2 races 2 cleanup 1$/, 2);
    }
    if (label === 'consumer') once(/^M182 consumer ports verified$/);
    if (label === 'companion') once(/^M182 companion accepted 2 rejected 6$/);
    if (label === 'ports') once(/^M182 ports verified$/);
    if (label === 'mutation') once(/^M182 mutation killed 10 total 10$/);
    if (label === 'native') once(/^M182 native verified /);
    if (label === 'coverage') {
      once(/^M182 coverage native /, process.env.FREEZECI_M182_TIER === 'live' ? 1 : 0);
      once(/^M182 coverage sources /);
      once(/^M182 coverage companion /);
      once(/^M182 coverage child /);
      once(/^M182 coverage ports /);
      once(/^M182 coverage sdk /);
      once(/^M182 coverage suite /);
      once(/^M182 coverage host /);
      if (process.env.FREEZECI_M182_TIER !== 'fast') once(/^M183 measured screens 15 gestures 30$/);
      once(/^M182 coverage components /);
      if (process.env.FREEZECI_M182_TIER !== 'fast')
        for (const tag of [
          'opened',
          'stale',
          'hidden',
          'detached',
          'restored',
          'before',
          'narrow',
          'wide',
        ])
          once(new RegExp('^M182 focus ' + tag + '( |$)'));
      once(
        process.env.FREEZECI_M182_TIER === 'fast'
          ? /^M182 coverage parts 1 0$/
          : /^M182 coverage parts 1 1$/,
      );
      for (const tag of [
        'cli',
        'contracts',
        'local',
        'storage-local',
        'local-api',
        'local-ui',
        'controls',
        'authority',
        'business',
        'hooks',
        'ui',
        'all',
      ])
        once(new RegExp('^M182 coverage ' + tag + ' '));
      once(/^M182 coverage gates 140 0$/);
      const { added } = JSON.parse(readFileSync('ci/m182-suites.json', 'utf8'));
      assert(Number.isSafeInteger(added) && added >= 70);
      once(new RegExp('^M182 coverage tests ' + (269 + added) + ' 0$'));
    }
  }
} finally {
  if (rc !== '0')
    for (const v of [...notes].slice(-75))
      if (/^[a-zA-Z0-9 ./_@-]{1,180}$/.test(v)) console.log('M182 diagnostic ' + v);
}
