import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { build } from 'esbuild';
import { versionLimit } from '@freezeci/contracts/local-web/v1';
import { operations, protocol, type hostDescriptor } from './spec.ts';

type Identity = ReturnType<typeof hostDescriptor>;
const out = resolve('apps/local-ui/dist');
const modules = ['local-web/v1/codec', 'v1/json', 'v1/errors'];
const expected = [
  'openapi.json',
  'protocol.d.ts',
  'limit.js',
  'limit.d.ts',
  'descriptor.js',
  'descriptor.d.ts',
  ...modules.flatMap((n) => ['wire/' + n + '.js', 'wire/' + n + '.d.ts']),
].sort();

function inventory(dir: string) {
  const entries = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((n) => n.replaceAll('\\', '/'))
    .sort();
  assert.deepEqual(
    entries,
    [...expected, 'wire', 'wire/local-web', 'wire/local-web/v1', 'wire/v1'].sort(),
  );
  const hash = createHash('sha256');
  for (const item of ['', ...entries]) {
    const file = join(dir, item);
    const stat = lstatSync(file);
    assert.equal(realpathSync(file), file);
    if (!expected.includes(item)) {
      assert(stat.isDirectory());
      continue;
    }
    assert(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size < 1048576);
    hash.update(item + '\0' + stat.size + '\0').update(readFileSync(file));
  }
  return hash.digest('hex');
}

function write(path: string, body: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
}
function emit(dir: string, descriptor: Identity) {
  const source = join(dir, 'openapi.json');
  write(source, JSON.stringify(protocol));
  const generator = resolve('tools/schema/node_modules/openapi-typescript');
  const pkg = JSON.parse(readFileSync(join(generator, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '7.13.0');
  const executable = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin['openapi-typescript'];
  assert(typeof executable === 'string' && /^(?:\.\/)?bin\/[a-zA-Z0-9._-]+$/.test(executable));
  execFileSync(
    process.execPath,
    [join(generator, executable), source, '--output', join(dir, 'protocol.d.ts')],
    { stdio: 'pipe' },
  );
  for (const name of modules)
    for (const ext of ['.js', '.d.ts']) {
      const file = resolve('packages/contracts/dist', name + ext);
      assert(lstatSync(file).isFile() && realpathSync(file) === file);
      const body = readFileSync(file, 'utf8').replace(/^\/\/# sourceMappingURL=.*$/gm, '');
      write(join(dir, 'wire', name + ext), body);
    }
  write(join(dir, 'limit.js'), 'export const versionLimit=' + versionLimit + ';\n');
  write(join(dir, 'limit.d.ts'), 'export declare const versionLimit:' + versionLimit + ';\n');
  const codec = './wire/local-web/v1/codec.js';
  write(
    join(dir, 'descriptor.js'),
    `export {accepts,decode,instruction,reasons,responseLimit,transcript} from '${codec}';
import {bindWire} from '${codec}';
import {versionLimit} from './limit.js';
export const descriptor=${JSON.stringify(descriptor)};
export const operations=${JSON.stringify(operations)};
export const {parse,encode,negotiate}=bindWire(descriptor,versionLimit);
`,
  );
  write(
    join(dir, 'descriptor.d.ts'),
    `export {accepts,decode,instruction,reasons,responseLimit,transcript,type Shape} from '${codec}';
import type {components} from './protocol.js';
import type {Shape} from '${codec}';
export type Wire=components['schemas'];
export declare const descriptor:{build:Wire['Build'];schemas:Record<keyof Wire,Shape>};
export declare const operations: readonly ${JSON.stringify(operations)};
export declare function parse<K extends keyof Wire>(name:K,bytes:Uint8Array,max:number):Wire[K];
export declare function encode<K extends keyof Wire>(name:K,value:Wire[K],max:number):Uint8Array;
export declare function negotiate(bytes:Uint8Array):Wire['Version']|null;
`,
  );
  for (const name of expected.filter((n) => n.endsWith('.ts') || n.endsWith('.js'))) {
    const scan = ts.preProcessFile(readFileSync(join(dir, name), 'utf8'), true, true);
    assert(
      !scan.referencedFiles.length &&
        !scan.typeReferenceDirectives.length &&
        !scan.libReferenceDirectives.length,
    );
    for (const edge of scan.importedFiles) {
      const target = resolve(dir, dirname(name), edge.fileName);
      assert(
        edge.fileName.startsWith('.') &&
          expected
            .filter((n) => n.endsWith('.js') || n === 'protocol.d.ts')
            .some((n) => resolve(dir, n.replace('protocol.d.ts', 'protocol.js')) === target),
      );
    }
  }
  return inventory(dir);
}

function consumer(parent: string, poison: boolean) {
  write(join(parent, 'package.json'), '{"type":"module"}');
  if (poison)
    for (const pkg of ['@freezeci/contracts', 'zod']) {
      const stub = join(parent, 'node_modules', pkg);
      write(
        join(stub, 'package.json'),
        '{"type":"module","exports":{".":"./index.js","./*":"./index.js"}}',
      );
      write(join(stub, 'index.js'), "throw Error('ancestor import')");
      write(join(stub, 'index.d.ts'), 'type Poison = neverResolved;');
    }
  write(
    join(parent, 'check.ts'),
    `import {descriptor,encode,negotiate,parse,operations,type Wire,type Shape} from './client/descriptor.js';
import {versionLimit} from './client/limit.js';
const schema:Shape=descriptor.schemas.Version;
const version:Wire['Version']={schema:'freezeci.local-web.version/1',build:descriptor.build,challenge:'a'.repeat(64)};
const bytes=encode('Version',version,versionLimit);
if(!schema || !operations.length || !negotiate(bytes) || parse('Version',bytes,versionLimit).challenge!==version.challenge ||
negotiate(encode('Version',{...version,build:{...version.build,contract:'b'.repeat(64)}},versionLimit)) ||
negotiate(new TextEncoder().encode('{"challenge":"'+version.challenge+'",'+JSON.stringify(version).slice(1)))) throw Error('decoder mismatch');
`,
  );
  write(
    join(parent, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        types: [],
        target: 'ES2023',
        module: 'NodeNext',
        strict: true,
        noEmitOnError: true,
        skipLibCheck: false,
      },
      files: ['check.ts'],
    }),
  );
  const options = {
    cwd: parent,
    stdio: 'pipe' as const,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
  };
  try {
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/typescript/bin/tsc'),
        '--project',
        'tsconfig.json',
        '--pretty',
        'false',
      ],
      options,
    );
  } catch (error) {
    const output = (error as { stdout?: Buffer }).stdout?.toString('utf8') ?? '';
    for (const match of Array.from(
      output.matchAll(/(?:^|\n)(?:([a-zA-Z0-9./_-]+)\((\d{1,5}),\d+\): )?error (TS\d{3,6})/g),
    ).slice(0, 6)) {
      console.error('Isolated declarations ' + match[3]);
    }
    throw Error('Isolated declaration check failed');
  }
  execFileSync(process.execPath, [join(parent, 'check.js')], options);
}

// Stage completely before switching. Never remove unknown files or linked output.
function publishFiles(source: string, seal: string) {
  const stage = mkdtempSync(join(dirname(out), '.wire-'));
  const next = join(stage, 'next'),
    old = join(stage, 'old');
  try {
    for (const path of expected) write(join(next, path), readFileSync(join(source, path)));
    assert.equal(inventory(next), seal);
    if (lstatSync(out, { throwIfNoEntry: false })) {
      assert(lstatSync(out).isDirectory() && realpathSync(out) === out);
      const entries = readdirSync(out).sort();
      if (entries.includes('repeat.d.ts')) {
        assert.deepEqual(entries, [
          'descriptor.d.ts',
          'descriptor.js',
          'openapi.json',
          'protocol.d.ts',
          'repeat.d.ts',
        ]);
        for (const entry of entries) {
          const st = lstatSync(join(out, entry));
          assert(st.isFile() && st.nlink === 1);
        }
        assert(
          readFileSync(join(out, 'repeat.d.ts')).equals(readFileSync(join(out, 'protocol.d.ts'))),
        );
      } else if (entries.length) inventory(out);
      renameSync(out, old);
    }
    try {
      renameSync(next, out);
    } catch (error) {
      if (existsSync(old)) renameSync(old, out);
      throw error;
    }
    if (existsSync(old)) rmSync(old, { recursive: true });
  } finally {
    // On an unsuccessful rollback, preserve the previous output for recovery.
    if (!existsSync(old)) rmSync(stage, { recursive: true, force: true });
  }
}
async function checked(descriptor: Identity, publish: boolean) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'freeze-wire-'));
  try {
    const dir = join(root, 'clean', 'client');
    const seal = emit(dir, descriptor);
    if (publish) {
      const other = join(root, 'hostile', 'client');
      assert.equal(emit(other, descriptor), seal);
      for (const path of expected)
        assert(readFileSync(join(dir, path)).equals(readFileSync(join(other, path))));
      for (const folder of [dir, other]) {
        const result = await build({
          absWorkingDir: folder,
          entryPoints: ['descriptor.js'],
          platform: 'browser',
          bundle: true,
          format: 'esm',
          write: false,
          metafile: true,
        });
        assert.deepEqual(
          Object.keys(result.metafile.inputs).sort(),
          expected.filter((n) => n.endsWith('.js')),
        );
        assert(Object.values(result.metafile.outputs).every((o) => !o.imports.length));
        const outputs = Object.values(result.metafile.outputs);
        assert.equal(outputs.length, 1);
        assert.deepEqual(outputs[0]!.exports.sort(), [
          'accepts',
          'decode',
          'descriptor',
          'encode',
          'instruction',
          'negotiate',
          'operations',
          'parse',
          'reasons',
          'responseLimit',
          'transcript',
        ]);
        consumer(dirname(folder), folder === other);
        assert.equal(inventory(folder), seal);
      }
      publishFiles(dir, seal);
    }
    assert.equal(inventory(out), seal);
    return seal;
  } finally {
    rmSync(root, { recursive: true, force: true });
    assert(!existsSync(root));
  }
}
export const generate = (descriptor: Identity) => checked(descriptor, true);
export const verify = (descriptor: Identity) => checked(descriptor, false);
